/** @vitest-environment jsdom */
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,render} from '@testing-library/react';
import {createRef,type ComponentProps} from 'react';
import {NativeTimeline,type NativeTimelineHandle} from './NativeTimeline';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';

beforeEach(()=>{
  vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  vi.stubGlobal('ResizeObserver',class{observe(){} disconnect(){}});
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
const doc:SequenceDocument={schemaVersion:2,id:'doc',name:'reveal',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:3000,
  background:'#000',assets:[],transcripts:[],transitions:[],ducking:{enabled:false,strength:'mid'},tracks:[{id:'v',kind:'visual',name:'字幕',enabled:true}],
  clips:[{id:'c',trackId:'v',name:'字幕A',startFrame:300,durationFrames:100,clock:{offset:r(0),rate:r(1),duration:r(100)},content:{kind:'telop',data:{text:'A'}}}]};
const rect=(top:number,height:number)=>({left:0,right:1000,top,bottom:top+height,width:1000,height,x:0,y:top,toJSON(){}});
function setup(rowTop:number){
  const ref=createRef<NativeTimelineHandle>();
  const props:ComponentProps<typeof NativeTimeline>={projectId:'p',document:doc,waveform:'standard',frame:0,selected:[],range:null,tool:'select',zoom:1,snap:false,
    onSelect:vi.fn(),onRange:vi.fn(),onSeek:vi.fn(),onDrop:vi.fn(),onCommand:vi.fn(async()=>true)};
  const ui=render(<NativeTimeline ref={ref} {...props}/>),scroller=ui.getByLabelText('タイムライン');
  Object.defineProperties(scroller,{clientTop:{configurable:true,value:0},clientHeight:{configurable:true,value:300},
    scrollTop:{configurable:true,writable:true,value:0},scrollLeft:{configurable:true,writable:true,value:50}});
  scroller.getBoundingClientRect=()=>rect(100,300);
  const row=ui.container.querySelector<HTMLElement>('[data-native-track="v"]')!;row.getBoundingClientRect=()=>rect(rowTop,40);
  return {ref,scroller};
}

it('scrolls the .native-timeline element down, vertically only, to show a hidden row',()=>{
  const test=setup(420);
  test.ref.current!.revealClipRow('c');
  expect(test.scroller.classList.contains('native-timeline')).toBe(true);
  expect(test.scroller.scrollTop).toBe(60);
  expect(test.scroller.scrollLeft).toBe(50);
});
it('does not scroll when the row is already visible, or the clip is unknown',()=>{
  const test=setup(200);
  test.ref.current!.revealClipRow('c');test.ref.current!.revealClipRow('missing');
  expect(test.scroller.scrollTop).toBe(0);
});
