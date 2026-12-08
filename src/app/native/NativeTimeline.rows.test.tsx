/** @vitest-environment jsdom */
// src/app/native/NativeTimeline.rows.test.tsx
import { trackLayoutInstalled } from './trackPlacement';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render} from '@testing-library/react';
import type {ComponentProps} from 'react';
import {NativeTimeline} from './NativeTimeline';
import {applySequenceCommand} from '../../core/sequence/commands';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';
import {labDocument,withMusic} from './editing/__fixtures__/lab';

beforeEach(()=>{
  localStorage.clear();
  vi.stubGlobal('ResizeObserver',class{observe(){} disconnect(){}});
  vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId:number;constructor(type:string,init:PointerEventInit={}){super(type,init);this.pointerId=init.pointerId??1;}});
  HTMLElement.prototype.setPointerCapture=vi.fn();HTMLElement.prototype.releasePointerCapture=vi.fn();
  HTMLElement.prototype.hasPointerCapture=()=>true;
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
type Props=ComponentProps<typeof NativeTimeline>;
function setup(extra:Partial<Props>={}){
  const props:Props={projectId:'p',document:withMusic(labDocument()),waveform:'standard',frame:0,selected:[],range:null,tool:'select',zoom:1,snap:false,
    onSelect:vi.fn(),onRange:vi.fn(),onSeek:vi.fn(),onDrop:vi.fn(),onCommand:vi.fn(async()=>true),...extra};
  const ui=render(<NativeTimeline {...props}/>);
  const row=(id:string)=>{const node=ui.container.querySelector<HTMLElement>(`[data-native-track="${id}"]`);if(!node)throw new Error(`${id} の段が無い`);return node;};
  const inner=(id:string)=>row(id).style.getPropertyValue('--native-visual-track-height');
  const outer=(id:string)=>row(id).style.getPropertyValue('--ptl-row-h');
  const hostTop=()=>ui.container.querySelector<HTMLElement>('.native-range-cut-host')?.style.top;
  return {ui,props,row,inner,outer,hostTop};
}
/** a2（3 段目）になぞった範囲。「カット」ボタンの位置は a2 の上端 − 目盛り 36 − 30。 */
const range={startFrame:100,endFrame:200,trackId:'a2'};
const withCaption=(doc:SequenceDocument):SequenceDocument=>{
  const next=structuredClone(doc);next.tracks.push({id:'v2',kind:'visual',name:'字幕',enabled:true});
  next.clips.push({id:'cap',trackId:'v2',name:'字幕A',startFrame:0,durationFrames:90,clock:{offset:r(0),rate:r(1),duration:r(90)},content:{kind:'telop',data:{text:'A'}}});
  return next;
};
const withCut=()=>applySequenceCommand(withMusic(labDocument()),{type:'ripple-delete',startFrame:60,endFrame:90});
const audioOnly=()=>{const doc=withMusic(labDocument());doc.clips=doc.clips.filter(clip=>clip.content.kind==='audio');return doc;};

it('Harness（chrome 省略）: 段は今の高さ（映像 46・音声 58）で、外寸の変数も間の帯も無い',()=>{
  const t=setup({range});
  expect([t.inner('v1'),t.inner('a1'),t.inner('a2')]).toEqual(['46px','58px','58px']);
  expect(t.outer('v1')).toBe('');
  expect(t.ui.container.querySelector('.native-ptl-kind-gap')).toBeNull();
  expect(t.hostTop()).toBe('74px'); // a2 の上端 36+46+58=140
});
it.skipIf(!trackLayoutInstalled)('Track: 段は 40＋区切り 1。映像と音声の間に 5 の帯を挟み、下の段の上端が帯の分だけ下がる',()=>{
  const t=setup({chrome:'track',range});
  for(const id of ['v1','a1','a2']){expect(t.inner(id)).toBe('40px');expect(t.outer(id)).toBe('41px');}
  const gap=t.ui.container.querySelector<HTMLElement>('.native-ptl-kind-gap')!;
  expect(gap.style.height).toBe('5px');
  expect(gap.previousElementSibling).toBe(t.row('v1'));expect(gap.nextElementSibling).toBe(t.row('a1'));
  expect(t.hostTop()).toBe('57px'); // a2 の上端 36+41+5+41=123
});
it.skipIf(!trackLayoutInstalled)('Track: 段の高さは設定から 40〜64 に写し、字幕を低くする扱いと波形の設定による違いをやめる（設計 §13-4）',()=>{
  let t=setup({chrome:'track',trackHeight:72});expect([t.inner('a1'),t.outer('a1')]).toEqual(['64px','65px']);cleanup();
  t=setup({chrome:'track',trackHeight:28});expect(t.inner('v1')).toBe('28px');cleanup();
  t=setup({chrome:'track',waveform:'large'});expect(t.inner('a1')).toBe('40px');cleanup();
  t=setup({waveform:'large'});expect(t.inner('a1')).toBe('96px');cleanup();
  t=setup({chrome:'track',document:withCaption(withMusic(labDocument()))});expect(t.inner('v2')).toBe('40px');cleanup();
  t=setup({document:withCaption(withMusic(labDocument()))});expect(t.inner('v2')).toBe('28px');
});
it.skipIf(!trackLayoutInstalled)('Track: 段ごとの倍率（つまみ）はそのまま掛かり、設定を変えても倍率を保つ',()=>{
  const t=setup({chrome:'track'});
  fireEvent.keyDown(t.ui.getByRole('separator',{name:'V1のトラック高さ'}),{key:'ArrowDown',shiftKey:true});
  expect([t.inner('v1'),t.outer('v1')]).toEqual(['60px','61px']);
  t.ui.rerender(<NativeTimeline {...t.props} trackHeight={72}/>);
  expect([t.inner('v1'),t.outer('v1')]).toEqual(['96px','97px']);
});
it('「カットした部分」の行: Harness と追加の編集配置は出し、同梱の track-only は出さない',()=>{
  const onOpenCut=vi.fn();
  let t=setup({document:withCut(),onOpenCut,range});
  expect(t.ui.container.querySelector('.native-cut-lane')).not.toBeNull();expect(t.hostTop()).toBe('108px');cleanup();
  t=setup({document:withCut(),onOpenCut,range,chrome:'track'});
  expect(t.ui.container.querySelector('.native-cut-lane')).not.toBeNull();expect(t.hostTop()).toBe(trackLayoutInstalled?'91px':'108px');cleanup();
  t=setup({document:withCut(),onOpenCut,range,chrome:'track-only'});
  if(trackLayoutInstalled)expect(t.ui.container.querySelector('.native-cut-lane')).toBeNull();
  else expect(t.ui.container.querySelector('.native-cut-lane')).not.toBeNull();
  expect(t.hostTop()).toBe(trackLayoutInstalled?'57px':'108px');
});
it('追加の編集配置の波形は段の高さ − 18（既定で 22）。Harness は今の 20 のまま',()=>{
  Object.defineProperty(HTMLElement.prototype,'clientWidth',{configurable:true,value:1000});
  Object.defineProperty(HTMLElement.prototype,'clientHeight',{configurable:true,value:300});
  vi.stubGlobal('fetch',vi.fn(()=>new Promise(()=>{})));
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
  try{
    const wave=(t:ReturnType<typeof setup>)=>t.ui.container.querySelector<HTMLElement>('[data-native-clip-id="a-a"] .native-waveform')?.style.height;
    expect(wave(setup({chrome:'track',document:audioOnly()}))).toBe(trackLayoutInstalled?'22px':'20px');cleanup();
    expect(wave(setup({document:audioOnly()}))).toBe('20px');
  }finally{
    Reflect.deleteProperty(HTMLElement.prototype,'clientWidth');Reflect.deleteProperty(HTMLElement.prototype,'clientHeight');
  }
});
