/** @vitest-environment jsdom */
// src/app/native/NativeTimeline.chrome.test.tsx
import { trackLayoutInstalled } from './trackPlacement';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import type {ComponentProps} from 'react';
import {NativeTimeline} from './NativeTimeline';
import {labDocument,withMusic} from './editing/__fixtures__/lab';

let frames:Map<number,FrameRequestCallback>,serial:number;
beforeEach(()=>{
  localStorage.clear();frames=new Map();serial=0;
  vi.stubGlobal('requestAnimationFrame',(fn:FrameRequestCallback)=>{frames.set(++serial,fn);return serial;});
  vi.stubGlobal('cancelAnimationFrame',(id:number)=>frames.delete(id));
  vi.stubGlobal('ResizeObserver',class{observe(){} disconnect(){}});
  vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId:number;constructor(type:string,init:PointerEventInit={}){super(type,init);this.pointerId=init.pointerId??1;}});
  HTMLElement.prototype.setPointerCapture=vi.fn();HTMLElement.prototype.releasePointerCapture=vi.fn();
  HTMLElement.prototype.hasPointerCapture=()=>true;
  Object.defineProperty(document,'elementFromPoint',{configurable:true,value:()=>null});
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
function advance(count=1){for(let i=0;i<count;i++)act(()=>{const queued=[...frames.values()];frames.clear();queued.forEach(fn=>fn((serial+1)*16.667));});}
type Props=ComponentProps<typeof NativeTimeline>;
function setup(extra:Partial<Props>={}){
  const props:Props={projectId:'p',document:withMusic(labDocument()),waveform:'standard',frame:0,selected:[],range:null,tool:'select',zoom:1,snap:false,
    onSelect:vi.fn(),onRange:vi.fn(),onSeek:vi.fn(),onDrop:vi.fn(),onCommand:vi.fn(async()=>true),...extra};
  const ui=render(<NativeTimeline {...props}/>),scroller=ui.getByLabelText('タイムライン');
  Object.defineProperties(scroller,{clientWidth:{configurable:true,value:1000},clientHeight:{configurable:true,value:300},scrollWidth:{configurable:true,value:4000},scrollHeight:{configurable:true,value:600}});
  scroller.getBoundingClientRect=()=>({left:0,right:1000,top:0,bottom:300,width:1000,height:300,x:0,y:0,toJSON(){}});
  const pick=(selector:string)=>{const node=ui.container.querySelector<HTMLElement>(selector);if(!node)throw new Error(`${selector} が無い`);return node;};
  return {ui,props,scroller,pick};
}
const down=(node:Element,x:number)=>fireEvent.pointerDown(node,{button:0,buttons:1,pointerId:1,clientX:x,clientY:60});
const move=(x:number)=>fireEvent.pointerMove(window,{buttons:1,pointerId:1,clientX:x,clientY:60});
const up=(x:number)=>fireEvent.pointerUp(window,{button:0,pointerId:1,clientX:x,clientY:60});
const dragEvent=(target:Element,type:string,x:number)=>{const event=new MouseEvent(type,{bubbles:true,clientX:x,clientY:60});Object.defineProperty(event,'dataTransfer',{value:{types:['application/x-harness-asset'],getData:()=>'clipA',dropEffect:''}});fireEvent(target,event);};

it('Harness（chrome 省略）: 見出し 132 の右に描き、見た目の種類の印を付けない',()=>{
  const t=setup();
  expect(t.pick('[data-native-clip-id="b-v"]').style.left).toBe('1332px');
  expect(t.scroller.dataset.timelineChrome).toBeUndefined();
  expect(t.scroller.style.getPropertyValue('--native-track-label-w')).toBe('');
});
it.skipIf(!trackLayoutInstalled)('配置を切り替えても目盛り左端の DOM を同じまま更新する',()=>{
  const t=setup({mode:'edit'}), label=t.pick('.native-ruler-label');
  t.ui.rerender(<NativeTimeline {...t.props} chrome="track"/>);
  expect(t.pick('.native-ruler-label')).toBe(label);
  expect(label.querySelector('.native-ptl-timecode')).not.toBeNull();
  t.ui.rerender(<NativeTimeline {...t.props} chrome="harness"/>);
  expect(t.pick('.native-ruler-label')).toBe(label);
  expect(label.textContent).toBe('トラック');
});
it('Harness: 目盛りを見出しの右 450 で押すと 450 へ動き、左端 132+10 に載せると左へ送る',()=>{
  const t=setup();
  down(t.pick('.native-ruler'),132+450);
  expect(t.props.onSeek).toHaveBeenCalledWith(450);
  up(132+450);
  t.scroller.scrollLeft=500;
  fireEvent.pointerMove(t.scroller,{clientX:132+10,clientY:60});advance(3);
  expect(t.scroller.scrollLeft).toBeLessThan(500);
});
it.skipIf(!trackLayoutInstalled)('Track: 見出し 204 の右に描き、外側に見た目の種類と見出しの幅を出す',()=>{
  const t=setup({chrome:'track'});
  expect(t.pick('[data-native-clip-id="b-v"]').style.left).toBe('1404px');
  expect(t.scroller.dataset.timelineChrome).toBe('track');
  expect(t.scroller.style.getPropertyValue('--native-track-label-w')).toBe('204px');
  cleanup();
  expect(setup({chrome:'track-only'}).scroller.dataset.timelineChrome).toBe('track-only');
});
it.skipIf(!trackLayoutInstalled)('Track: 目盛りの押下・分割・素材を置く位置・イン〜アウトの帯が、見出し 204 で計算したコマになる',async()=>{
  let t=setup({chrome:'track'});
  down(t.pick('.native-ruler'),204+450);expect(t.props.onSeek).toHaveBeenCalledWith(450);up(204+450);cleanup();
  t=setup({chrome:'track',tool:'razor'});
  await act(async()=>{down(t.pick('[data-native-clip-id="a-v"]'),204+300);});
  expect(t.props.onCommand).toHaveBeenCalledWith({type:'split',clipIds:['a-v'],frame:300});cleanup();
  t=setup({chrome:'track'});
  const row=t.pick('[data-native-track="v1"]');
  dragEvent(row,'dragstart',204+300);dragEvent(row,'dragover',204+300);
  expect(t.pick('.native-asset-drop-marker').getAttribute('data-drop-frame')).toBe('300');
  dragEvent(row,'drop',204+300);
  expect(t.props.onDrop).toHaveBeenCalledExactlyOnceWith('clipA',300,'v1');cleanup();
  expect(setup({chrome:'track',inOut:{startFrame:60,endFrame:151}}).pick('.native-inout').style.left).toBe('264px');
});
it.skipIf(!trackLayoutInstalled)('Track: 端のスクロールは時間の領域の左端（204〜244）だけで効き、見出しの上（132+10）では効かない',()=>{
  const t=setup({chrome:'track'});
  t.scroller.scrollLeft=500;
  fireEvent.pointerMove(t.scroller,{clientX:132+10,clientY:60});advance(3);
  expect(t.scroller.scrollLeft).toBe(500);
  fireEvent.pointerMove(t.scroller,{clientX:204+10,clientY:60});advance(3);
  expect(t.scroller.scrollLeft).toBeLessThan(500);
});
it.skipIf(!trackLayoutInstalled)('ドラッグ中に見た目の種類が替わったら、ドラッグを取り消して命令を送らない（設計 §13-2）',async()=>{
  const t=setup({chrome:'track'});
  down(t.pick('[data-native-clip-id="b-v"]'),204+1300);move(204+1400);
  t.ui.rerender(<NativeTimeline {...t.props} chrome="harness"/>);
  await act(async()=>{up(204+1400);});
  expect(t.props.onCommand).not.toHaveBeenCalled();
});
