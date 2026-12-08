/** @vitest-environment jsdom */
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {Profiler} from 'react';
import {act,cleanup,render} from '@testing-library/react';
import {NativeTimeline} from './NativeTimeline';
import {resetThumbs} from './frameThumbnails';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';

// タイムラインを滑らかにする 段階 1-2: スクロールでは React を描き直さない。見える範囲の区画（画面の半分）をまたいだ時だけ描き直す。
vi.mock('../audio/useWaveformSamples',()=>({useWaveformSamples:()=>({samples:null,failed:false})}));
const widthDescriptor=Object.getOwnPropertyDescriptor(HTMLElement.prototype,'clientWidth');
const heightDescriptor=Object.getOwnPropertyDescriptor(HTMLElement.prototype,'clientHeight');
let frames:FrameRequestCallback[]=[];
beforeEach(()=>{
  frames=[];
  vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>{frames.push(callback);return frames.length;});
  vi.stubGlobal('cancelAnimationFrame',()=>{});vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
  Object.defineProperty(HTMLElement.prototype,'clientWidth',{configurable:true,get:()=>1600});
  Object.defineProperty(HTMLElement.prototype,'clientHeight',{configurable:true,get:()=>400});
});
afterEach(()=>{cleanup();resetThumbs();vi.restoreAllMocks();vi.unstubAllGlobals();
  if(widthDescriptor)Object.defineProperty(HTMLElement.prototype,'clientWidth',widthDescriptor);else Reflect.deleteProperty(HTMLElement.prototype,'clientWidth');
  if(heightDescriptor)Object.defineProperty(HTMLElement.prototype,'clientHeight',heightDescriptor);else Reflect.deleteProperty(HTMLElement.prototype,'clientHeight');});

const clock=(n:number)=>({offset:r(0),rate:r(1),duration:r(n)});
/** 長い映像 1 本（全幅 約 9000px）。 */
function doc():SequenceDocument{
  return {schemaVersion:2,id:'d',name:'x',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:3000,background:'#000',transcripts:[],transitions:[],ducking:{enabled:false,strength:'mid'},
    assets:[{id:'take-a',kind:'media',file:'.harness/assets/take-a.mp4',name:'take-a.mp4',fingerprint:'a'.repeat(64),streams:[{index:0,kind:'video',codec:'h264',duration:r(100),frameRate:r(30),width:320,height:180}]}],
    tracks:[{id:'v-main',kind:'visual',name:'映像1',enabled:true}],main:{videoTrackId:'v-main'},
    clips:[{id:'a',name:'A',trackId:'v-main',startFrame:0,durationFrames:3000,clock:clock(3000),content:{kind:'video',assetId:'take-a',streamIndex:0,sourceIn:r(0),rate:r(1)}}]};
}
const base={projectId:'p',waveform:'standard' as const,frame:0,selected:[],range:null,tool:'select' as const,zoom:3,snap:false,ripple:false,beforeFirstPicture:true,
  onSelect:vi.fn(),onRange:vi.fn(),onSeek:vi.fn(),onDrop:vi.fn(),onCommand:vi.fn(async()=>true),onZoomChange:vi.fn()};

it('区画の中のスクロールでは描き直さず、区画をまたいだ時だけ描き直す（縦も同じ）',()=>{
  let commits=0;
  const view=render(<Profiler id="t" onRender={()=>{commits++;}}><NativeTimeline {...base} document={doc()}/></Profiler>);
  const scroller=view.container.querySelector<HTMLElement>('.native-timeline')!;
  const scroll=(left:number,top=scroller.scrollTop)=>act(()=>{
    scroller.scrollLeft=left;scroller.scrollTop=top;scroller.dispatchEvent(new Event('scroll'));
    const pending=frames;frames=[];for(const callback of pending)callback(0);
  });
  const settled=commits;
  // 区画は画面の幅 1600 の半分 = 800px。0〜799 は同じ区画。
  for(const left of [10,200,450,799])scroll(left);
  expect(commits).toBe(settled);
  scroll(800);
  expect(commits).toBe(settled+1);
  for(const left of [900,1200,1599])scroll(left);
  expect(commits).toBe(settled+1);
  scroll(700);
  expect(commits).toBe(settled+2);
  // 縦: 高さ 400 の半分 = 200px ごと
  scroll(700,150);
  expect(commits).toBe(settled+2);
  scroll(700,260);
  expect(commits).toBe(settled+3);
});

it('区画をまたいだ直後も、見えているクリップの名前とコマ絵の範囲は今の送り量を含む',()=>{
  const view=render(<NativeTimeline {...base} document={doc()}/>);
  const scroller=view.container.querySelector<HTMLElement>('.native-timeline')!;
  const scroll=(left:number)=>act(()=>{
    scroller.scrollLeft=left;scroller.dispatchEvent(new Event('scroll'));
    const pending=frames;frames=[];for(const callback of pending)callback(0);
  });
  scroll(1599);
  expect(view.container.querySelector('[data-native-clip-id="a"] .native-clip-name')).not.toBeNull();
  const strip=view.container.querySelector<HTMLElement>('[data-native-clip-id="a"] [data-native-filmstrip]');
  expect(strip?.getAttribute('data-native-filmstrip')).not.toBe('outside');
});

// 段階 1-4: 目盛りは描く範囲だけ（コマ絵・波形のタイルは filmstripPresentation.tiles・NativeWaveform.tiles の試験）。
it('目盛りは描く範囲の番号だけを描き、区画をまたぐと端の数本が入れ替わる',()=>{
  const view=render(<NativeTimeline {...base} document={doc()}/>);
  const scroller=view.container.querySelector<HTMLElement>('.native-timeline')!;
  const scroll=(left:number)=>act(()=>{
    scroller.scrollLeft=left;scroller.dispatchEvent(new Event('scroll'));
    const pending=frames;frames=[];for(const callback of pending)callback(0);
  });
  const labels=()=>[...view.container.querySelectorAll<HTMLElement>('.native-ruler > span')].map(span=>parseFloat(span.style.left));
  scroll(0);const first=labels();
  // 全幅（3000 コマ × 3px ＝ 9000px）ではなく、描く範囲（区画 800px＋見える幅＋余白 ≈ 2668px）＋縮める伸び縮みの分（見える幅 1468px・
  // zoomStretchReach）＋前後 1 本
  expect(first.length).toBeGreaterThan(3);expect(Math.max(...first)).toBeLessThan(132+2668+1468+400);expect(Math.max(...first)).toBeGreaterThan(132+2668+1468-400);
  scroll(4000);const later=labels();
  expect(Math.min(...later)).toBeGreaterThan(132+4000-200-1468-400);expect(Math.min(...later)).toBeLessThan(132+4000-200-1468+400);
  expect(Math.max(...later)).toBeGreaterThan(132+4000+1468*2);expect(Math.max(...later)).toBeLessThan(9000);
});

