/** @vitest-environment jsdom */
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {Profiler} from 'react';
import {act,cleanup,render} from '@testing-library/react';
import {NativeTimeline} from './NativeTimeline';
import {resetThumbs} from './frameThumbnails';
import {createPlayheadStore} from './playheadStore';
import {timelineMetrics} from './timelineLayout';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';

// タイムラインを滑らかにする 段階 1-3: 再生中は React を描き直さず、再生ヘッドは rAF で transform、追従は scrollLeft を直接書く。
vi.mock('../audio/useWaveformSamples',()=>({useWaveformSamples:()=>({samples:null,failed:false})}));
const descriptors=Object.fromEntries(['clientWidth','clientHeight','scrollWidth'].map(name=>[name,Object.getOwnPropertyDescriptor(HTMLElement.prototype,name)]));
let frames:FrameRequestCallback[]=[];
const flush=()=>act(()=>{const pending=frames;frames=[];for(const callback of pending)callback(0);});
beforeEach(()=>{
  frames=[];
  vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>{frames.push(callback);return frames.length;});
  vi.stubGlobal('cancelAnimationFrame',()=>{});vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
  Object.defineProperty(HTMLElement.prototype,'clientWidth',{configurable:true,get:()=>1600});
  Object.defineProperty(HTMLElement.prototype,'clientHeight',{configurable:true,get:()=>400});
  Object.defineProperty(HTMLElement.prototype,'scrollWidth',{configurable:true,get:()=>20000});
});
afterEach(()=>{cleanup();resetThumbs();vi.restoreAllMocks();vi.unstubAllGlobals();
  for(const [name,descriptor] of Object.entries(descriptors))if(descriptor)Object.defineProperty(HTMLElement.prototype,name,descriptor);else Reflect.deleteProperty(HTMLElement.prototype,name);});

const clock=(n:number)=>({offset:r(0),rate:r(1),duration:r(n)});
function doc():SequenceDocument{
  return {schemaVersion:2,id:'d',name:'x',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:3000,background:'#000',transcripts:[],transitions:[],ducking:{enabled:false,strength:'mid'},
    assets:[{id:'take-a',kind:'media',file:'.harness/assets/take-a.mp4',name:'take-a.mp4',fingerprint:'a'.repeat(64),streams:[{index:0,kind:'video',codec:'h264',duration:r(100),frameRate:r(30),width:320,height:180}]}],
    tracks:[{id:'v-main',kind:'visual',name:'映像1',enabled:true}],main:{videoTrackId:'v-main'},
    clips:[{id:'a',name:'A',trackId:'v-main',startFrame:0,durationFrames:3000,clock:clock(3000),content:{kind:'video',assetId:'take-a',streamIndex:0,sourceIn:r(0),rate:r(1)}}]};
}
const base={projectId:'p',waveform:'standard' as const,selected:[],range:null,tool:'select' as const,zoom:3,snap:false,ripple:false,beforeFirstPicture:true,
  onSelect:vi.fn(),onRange:vi.fn(),onSeek:vi.fn(),onDrop:vi.fn(),onCommand:vi.fn(async()=>true),onZoomChange:vi.fn()};
const LABEL=timelineMetrics('harness').labelWidth;

it('再生中は描き直さずに再生ヘッドを transform で動かし、追従の送り量を書く。止まって確定したら transform を外す',()=>{
  const store=createPlayheadStore(0);
  let commits=0;
  const tree=(frame:number,playing:boolean)=><Profiler id="t" onRender={()=>{commits++;}}><NativeTimeline {...base} document={doc()} frame={frame} playing={playing} playheadStore={store}/></Profiler>;
  const view=render(tree(0,false));
  flush();
  const scroller=view.container.querySelector<HTMLElement>('.native-timeline')!;
  const playhead=()=>view.container.querySelector<HTMLElement>('.native-playhead')!;
  expect(playhead().style.left).toBe(`${LABEL}px`);
  act(()=>store.setPlaying(true));
  view.rerender(tree(0,true));flush();
  const settled=commits;
  for(let at=1;at<=60;at++){act(()=>store.set(at));flush();}
  expect(commits).toBe(settled);
  expect(playhead().style.left).toBe(`${LABEL}px`);
  expect(playhead().style.translate).toBe('180px');
  // 窓（1600）の 45% を越えたら追従: 再生位置（名前欄＋1000×3）が画面の左から 720 に来る
  act(()=>store.set(1000));flush();
  expect(playhead().style.translate).toBe('3000px');
  expect(scroller.scrollLeft).toBeCloseTo(LABEL+3000-1600*.45,6);
  expect(commits).toBe(settled);
  // 止まった: 上位が確定の値を渡して描き直す → 描いた位置が追いつき移動（translate）が外れる
  act(()=>store.setPlaying(false));
  view.rerender(tree(1000,false));flush();
  expect(playhead().style.left).toBe(`${LABEL+3000}px`);
  expect(playhead().style.translate).toBe('');
});

it('止まっている時のシークは、確定の描き直しを待たずに次の rAF で動き、確定後も同じ位置',()=>{
  const store=createPlayheadStore(0);
  const tree=(frame:number)=><NativeTimeline {...base} document={doc()} frame={frame} playheadStore={store}/>;
  const view=render(tree(0));flush();
  const playhead=()=>view.container.querySelector<HTMLElement>('.native-playhead')!;
  act(()=>store.set(200));flush();
  expect(playhead().getBoundingClientRect).toBeDefined();
  expect(playhead().style.translate).toBe('600px');
  view.rerender(tree(200));flush();
  expect(playhead().style.translate).toBe('');
  expect(playhead().style.left).toBe(`${LABEL+600}px`);
});

it('入れ物が無い時（今までの使い方）は frame の描き直しで動く',()=>{
  const view=render(<NativeTimeline {...base} document={doc()} frame={0}/>);
  view.rerender(<NativeTimeline {...base} document={doc()} frame={100}/>);
  const playhead=view.container.querySelector<HTMLElement>('.native-playhead')!;
  expect(playhead.style.left).toBe(`${LABEL+300}px`);
  expect(playhead.style.translate).toBe('');
});
