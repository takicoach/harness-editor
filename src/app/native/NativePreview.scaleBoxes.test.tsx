/** @vitest-environment jsdom */
import {createRef,forwardRef} from 'react';
import {act,cleanup,render,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativePreview,type NativePreviewHandle} from './NativePreview';
import type {NativeManipulationBindings} from './NativePreviewManipulation';
import type {SequenceClip,SequenceDocument} from '../../core/sequence/model';
import type {RenderedSceneGeometry} from '../../preview/native/renderGeometry';
import {rational as r} from '../../core/sequence/time';
import {DEFAULT_MAIN_LAYOUT} from '../../core/mainLayout';

// 部品の字幕の枠（設計書 §4.3 ②・2026-11-29 案 1）: 確定の描画の当たり判定から箱を逆算して、枠の層へ渡す経路を本物の NativePreview で通す。
const state=vi.hoisted(()=>({render:null as null|((document:unknown,temporary:boolean)=>Promise<RenderedSceneGeometry|undefined>),
  geometry:null as RenderedSceneGeometry|null,requests:0,serial:0}));
vi.mock('./NativePreviewManipulation',async original=>{
  const actual=await original<typeof import('./NativePreviewManipulation')>();
  return {...actual,NativePreviewManipulation:forwardRef<unknown,{render:(document:unknown,temporary:boolean)=>Promise<RenderedSceneGeometry|undefined>;geometry:RenderedSceneGeometry|null}>((props,_ref)=>{
    state.render=props.render;state.geometry=props.geometry;return null;})};
});
vi.mock('../../preview/native/previewBridge',()=>({NativePreviewBridge:class {
  async render(plan:{document:SequenceDocument},frame:number){state.serial++;return {documentId:plan.document.id,revision:plan.document.revision,frame,resolution:plan.document.resolution,videos:[],elements:[]};}
  drawSerial(){return state.serial;}
  // 描いた字幕は合成の (100,60) から 120×40。レイヤーの倍率 2 で置いている。
  measureHits(request:{documentId:string;revision:number;frame:number;drawSerial:number}){state.requests++;
    return {...request,resolution:{width:320,height:180},viewport:{left:0,top:0,width:320,height:180},
      items:[{clipId:'t',kind:'telop',hit:{x:100,y:60,width:120,height:40},scaleBox:{x:100,y:60,width:120,height:40}}]};}
  dispose(){}clear(){}
}}));
vi.mock('../../preview/native/audioTransport',()=>({NativeAudioTransport:class {
  sample=0;isPlaying=false;constructor(readonly context:{sampleRate:number}){}
  async prime(){}seek(sample:number){this.sample=sample;}currentSample(){return this.sample;}presentationSample(){return this.sample;}
  async play(){this.isPlaying=true;}pause(){this.isPlaying=false;}dispose(){this.pause();}
}}));
const caption:SequenceClip={id:'t',name:'字幕',trackId:'v',startFrame:0,durationFrames:300,clock:{offset:r(0),rate:r(1),duration:r(300)},anchor:{kind:'timeline'},
  content:{kind:'telop',textMode:'component',componentAssetId:'pack',data:{text:'字幕',animation:'none'}},visual:{layout:{...DEFAULT_MAIN_LAYOUT,scale:2},opacity:1,keyframes:[]}} as SequenceClip;
const base:SequenceDocument={schemaVersion:2,id:'boxes',name:'検証',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:300,
  background:'#000000',assets:[{id:'pack',kind:'component',name:'テロップスタイル',file:'a.mjs',fingerprint:'f1',streams:[]} as never],tracks:[{id:'v',name:'映像',kind:'visual',enabled:true}],clips:[caption],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
const manipulation:NativeManipulationBindings={selected:['t'],disabled:false,externalBusy:false,readDocument:()=>null,onBusy:()=>{},prepare:async()=>true,commit:async()=>true,commitShape:async()=>true};
beforeEach(()=>{
  state.render=null;state.geometry=null;state.requests=0;state.serial=0;
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  vi.stubGlobal('AudioContext',class {sampleRate=48000;resume(){}async close(){}});
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const view=(document:SequenceDocument,ref=createRef<NativePreviewHandle>())=><NativePreview ref={ref} projectId="boxes" document={document} onFrame={()=>{}} bypassLut={false} manipulation={manipulation}/>;
// 中心 (160,80)・120×40 を倍率 2 で割る → 60×20。中心は画面中心 (160,90) からの距離を半分にした (160,85)。
const LOCAL={x:130,y:75,width:60,height:20};
const derived=()=>state.geometry?.elements?.find(item=>item.clipId==='t');

it('derives the selected style caption box from the committed hits and hands it to the frame layer and its gesture-start render',async()=>{
  const ref=createRef<NativePreviewHandle>(),rendered=render(view(base,ref));
  await waitFor(()=>expect((rendered.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  await waitFor(()=>expect(derived()?.localBounds).toEqual(LOCAL));
  expect(derived()!.bounds).toEqual({x:100,y:60,width:120,height:40,rotation:0});
  // 枠の層は操作の始めに描き直しを頼み、返った形で枠を作り直す。その返り値にも同じ箱が要る。
  let started:RenderedSceneGeometry|undefined;await act(async()=>{started=await state.render!(base,false);});
  expect(started?.elements?.find(item=>item.clipId==='t')?.localBounds).toEqual(LOCAL);
});

it('does not re-read hits on every playback draw, drops the old frame while playing, and reads again when stopped',async()=>{
  const ref=createRef<NativePreviewHandle>(),rendered=render(view(base,ref));
  await waitFor(()=>expect((rendered.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  await waitFor(()=>expect(derived()).toBeDefined());
  await act(async()=>{await ref.current!.play();});
  const before=state.requests;
  // 再生中に新しい版が描かれる（再生中のコマ送りと同じく geometry が変わる）。読み口は呼ばない。古い箱は版が違うので枠に出さない。
  const next={...base,revision:1};
  await act(async()=>{rendered.rerender(view(next,ref));});
  await waitFor(()=>expect(state.geometry?.revision).toBe(1));
  expect(state.requests).toBe(before);expect(derived()).toBeUndefined();
  await act(async()=>{ref.current!.pause();});
  await waitFor(()=>expect(derived()?.localBounds).toEqual(LOCAL));
  expect(state.requests).toBeGreaterThan(before);
});
