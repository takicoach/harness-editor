/** @vitest-environment jsdom */
// src/app/native/NativeTimeline.followPlayhead.test.tsx
import { trackLayoutInstalled } from './trackPlacement';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render} from '@testing-library/react';
import type {ComponentProps} from 'react';
import {NativeTimeline} from './NativeTimeline';
import {NATIVE_TIMELINE_GUTTER} from './useNativeTimelineViewport';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';

beforeEach(()=>{
  vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  vi.stubGlobal('ResizeObserver',class{observe(){} disconnect(){}});
  vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId:number;constructor(type:string,init:PointerEventInit={}){super(type,init);this.pointerId=init.pointerId??1;}});
  HTMLElement.prototype.setPointerCapture=vi.fn();HTMLElement.prototype.releasePointerCapture=vi.fn();
  HTMLElement.prototype.hasPointerCapture=()=>true;
  Object.defineProperty(document,'elementFromPoint',{configurable:true,value:()=>null});
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
function fixture():SequenceDocument{return {schemaVersion:2,id:'doc',name:'follow',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:3000,
  background:'#000',assets:[],transcripts:[],transitions:[],ducking:{enabled:false,strength:'mid'},tracks:[{id:'v',kind:'visual',name:'字幕',enabled:true}],
  clips:[{id:'c',trackId:'v',name:'字幕A',startFrame:300,durationFrames:100,clock:{offset:r(0),rate:r(1),duration:r(100)},content:{kind:'telop',data:{text:'A'}}}]};}
type Props=ComponentProps<typeof NativeTimeline>;
const CLIENT=1000,SCROLL_W=4000;
function setup(extra:Partial<Props>={}){
  const props:Props={projectId:'p',document:fixture(),waveform:'standard',frame:0,selected:[],range:null,tool:'select',zoom:1,snap:false,
    onSelect:vi.fn(),onRange:vi.fn(),onSeek:vi.fn(),onDrop:vi.fn(),onCommand:vi.fn(async()=>true),...extra};
  const ui=render(<NativeTimeline {...props}/>),scroller=ui.getByLabelText('タイムライン');
  Object.defineProperties(scroller,{clientWidth:{configurable:true,value:CLIENT},clientHeight:{configurable:true,value:300},scrollWidth:{configurable:true,value:SCROLL_W}});
  scroller.getBoundingClientRect=()=>({left:0,right:CLIENT,top:0,bottom:300,width:CLIENT,height:300,x:0,y:0,toJSON(){}});
  const move=(frame:number,more:Partial<Props>={})=>ui.rerender(<NativeTimeline {...props} frame={frame} {...more}/>);
  return {ui,props,scroller,move};
}

it('見える範囲の右の外へ動いたら、再生ヘッドが見える範囲の中央に来るようスクロールする',()=>{
  const t=setup({followPlayhead:true});
  t.move(2000);
  expect(t.scroller.scrollLeft).toBe(NATIVE_TIMELINE_GUTTER+2000-(NATIVE_TIMELINE_GUTTER+CLIENT)/2);
});
it.skipIf(!trackLayoutInstalled)('Track 系（見出し 204）でも、見える範囲の外へ動いたら時間の領域の中央へ送る',()=>{
  const t=setup({followPlayhead:true,chrome:'track'});
  t.move(2000);
  expect(t.scroller.scrollLeft).toBe(204+2000-(204+CLIENT)/2);
});
it('スクロール範囲の端を越えない',()=>{
  const t=setup({followPlayhead:true});
  t.move(3500);
  expect(t.scroller.scrollLeft).toBe(SCROLL_W-CLIENT);
});
it('左の外（ラベル欄の下）へ動いた時もスクロールする',()=>{
  const t=setup({followPlayhead:true});
  t.scroller.scrollLeft=1500;
  t.move(1000);
  expect(t.scroller.scrollLeft).toBe(NATIVE_TIMELINE_GUTTER+1000-(NATIVE_TIMELINE_GUTTER+CLIENT)/2);
});
it('見える範囲の中で動いた時はスクロールしない',()=>{
  const t=setup({followPlayhead:true});
  t.move(500);
  expect(t.scroller.scrollLeft).toBe(0);
});
it('指定しなければ（既定）スクロールしない',()=>{
  const t=setup();
  t.move(2000);
  expect(t.scroller.scrollLeft).toBe(0);
});
it('利用者が自分でスクロールしても戻さない（再生ヘッドが動いた時だけ見る）',()=>{
  const t=setup({followPlayhead:true,frame:500});
  t.scroller.scrollLeft=2500;fireEvent.scroll(t.scroller);
  t.move(500,{zoom:1});
  expect(t.scroller.scrollLeft).toBe(2500);
});
it('タイムラインの中でつまみ操作（再生ヘッドのドラッグ）をしている間は動かさない',()=>{
  const onDragStateChange=vi.fn();
  const t=setup({followPlayhead:true,onDragStateChange});
  // 実在するルーラーに限る。見つからなければここで失敗させ、スクロール欄での代用はしない
  const ruler=t.ui.container.querySelector('.native-ruler');
  expect(ruler).not.toBeNull();
  fireEvent.pointerDown(ruler!,{button:0,buttons:1,pointerId:1,clientX:300,clientY:5});
  // 「ドラッグ中」が本当に成立している（ジェスチャーが立ち、親へドラッグ中と通知された）ことを先に確かめる
  expect(onDragStateChange).toHaveBeenLastCalledWith(true);
  t.move(2000);
  expect(t.scroller.scrollLeft).toBe(0);
});
