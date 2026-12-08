/** @vitest-environment jsdom */
import {createRef,forwardRef} from 'react';
import {act,cleanup,render,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativePreview,type NativePreviewHandle} from './NativePreview';
import type {NativeManipulationBindings} from './NativePreviewManipulation';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';

const state=vi.hoisted(()=>({render:null as null|((document:unknown,temporary:boolean)=>Promise<unknown>),requests:[] as unknown[],serial:0}));
vi.mock('./NativePreviewManipulation',async original=>{
  const actual=await original<typeof import('./NativePreviewManipulation')>();
  return {...actual,NativePreviewManipulation:forwardRef<unknown,{render:(document:unknown,temporary:boolean)=>Promise<unknown>}>((props,_ref)=>{state.render=props.render;return null;})};
});
vi.mock('../../preview/native/previewBridge',()=>({NativePreviewBridge:class {
  async render(plan:{document:SequenceDocument},frame:number){state.serial++;return {documentId:plan.document.id,revision:plan.document.revision,frame,resolution:plan.document.resolution,videos:[]};}
  drawSerial(){return state.serial;}
  measureHits(request:{documentId:string;revision:number;frame:number;drawSerial:number}){state.requests.push(request);return {...request,resolution:{width:320,height:180},items:[],viewport:{left:0,top:0,width:320,height:180}};}
  dispose(){}clear(){}
}}));
vi.mock('../../preview/native/audioTransport',()=>({NativeAudioTransport:class {
  sample=0;isPlaying=false;constructor(readonly context:{sampleRate:number}){}
  async prime(){}seek(sample:number){this.sample=sample;}currentSample(){return this.sample;}presentationSample(){return this.sample;}
  async play(){this.isPlaying=true;}pause(){this.isPlaying=false;}dispose(){this.pause();}
}}));
const base:SequenceDocument={schemaVersion:2,id:'hits',name:'検証',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:300,
  background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
const manipulation:NativeManipulationBindings={selected:[],disabled:false,externalBusy:false,readDocument:()=>null,onBusy:()=>{},prepare:async()=>true,commit:async()=>true,commitShape:async()=>true};
beforeEach(()=>{
  state.render=null;state.requests=[];state.serial=0;
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  vi.stubGlobal('AudioContext',class {sampleRate=48000;resume(){}async close(){}});
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const mount=(document=base)=>{const ref=createRef<NativePreviewHandle>();const view=render(<NativePreview ref={ref} projectId="hits" document={document} onFrame={()=>{}} bypassLut={false} manipulation={manipulation}/>);return {ref,view};};

it('reads the latest committed draw with its own draw serial',async()=>{
  const {ref,view}=mount();
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  // 起動時は文書と LUT の 2 つの効果がそれぞれ描く。読むのは最後に描き終えた方（描画ページの数え方と一致する方）。
  expect(ref.current!.readHits()?.drawSerial).toBe(state.serial);
  expect(state.requests.at(-1)).toEqual({documentId:'hits',revision:0,frame:0,drawSerial:state.serial});
});

it('refuses a provisional manipulation draw until the canonical draw is back',async()=>{
  const {ref,view}=mount();
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  await act(async()=>{await state.render!({...base,clips:[]},true);});
  expect(ref.current!.readHits()).toBeNull();
  await act(async()=>{await state.render!(null,true);});
  expect(ref.current!.readHits()?.revision).toBe(0);
});

it('waits for the committed draw of the expected revision and gives up after the timeout',async()=>{
  const {ref,view}=mount();
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  expect(await ref.current!.waitForCommittedHits({documentId:'hits',revision:1},50)).toBeNull();
  const waiting=ref.current!.waitForCommittedHits({documentId:'hits',revision:1},1000);
  view.rerender(<NativePreview ref={ref} projectId="hits" document={{...base,revision:1}} onFrame={()=>{}} bypassLut={false} manipulation={manipulation}/>);
  expect((await waiting)?.revision).toBe(1);
});
