/** @vitest-environment jsdom */
// src/app/native/NativePreview.solo.test.tsx
import {createRef} from 'react';
import {act,cleanup,render,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativePreview,type NativePreviewHandle} from './NativePreview';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';

// NativePreview.audioLevels.test.tsx と同じ最小モック。トランスポートは作られた順に覚え、6 番目の引数（ソロ）も持つ。
interface FakeTransport {sample:number;isPlaying:boolean;disposed:boolean;solo?:ReadonlySet<string>;playbackRate:number}
const state=vi.hoisted(()=>({transports:[] as FakeTransport[],hold:null as Promise<void>|null}));
vi.mock('../../preview/native/previewBridge',()=>({NativePreviewBridge:class {
  async render(plan:{document:SequenceDocument},frame:number){if(state.hold)await state.hold;return {documentId:plan.document.id,revision:plan.document.revision,frame,resolution:plan.document.resolution,videos:[]};}
  dispose(){}clear(){}
}}));
vi.mock('../../preview/native/audioTransport',()=>({NativeAudioTransport:class {
  sample=0;isPlaying=false;disposed=false;
  constructor(readonly context:{sampleRate:number},_plan:unknown,_pcm:unknown,_error:(error:Error)=>void,readonly playbackRate=1,readonly solo?:ReadonlySet<string>){state.transports.push(this);}
  async prime(){}
  seek(sample:number){this.sample=sample;}currentSample(){return this.sample;}presentationSample(){return this.sample;}
  async play(){this.isPlaying=true;}pause(){this.isPlaying=false;}dispose(){this.pause();this.disposed=true;}
  meterLevels(){return {left:state.transports.indexOf(this),right:0};}
}}));
const document:SequenceDocument={schemaVersion:2,id:'solo',name:'検証',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:300,
  background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
beforeEach(()=>{
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
  vi.stubGlobal('requestAnimationFrame',()=>1);
  vi.stubGlobal('cancelAnimationFrame',()=>{});
  vi.stubGlobal('AudioContext',class {sampleRate=48000;async resume(){}async close(){}});
});
afterEach(()=>{cleanup();state.transports=[];state.hold=null;vi.unstubAllGlobals();});
const solo=(...ids:string[])=>new Set(ids);
const ids=(value:ReadonlySet<string>|undefined)=>[...value!].sort();
async function mount(initial?:ReadonlySet<string>){
  const ref=createRef<NativePreviewHandle>(),changed=vi.fn();
  const element=(soloTrackIds?:ReadonlySet<string>,doc:SequenceDocument=document)=><NativePreview ref={ref} projectId="solo" document={doc} onFrame={()=>{}} bypassLut={false} soloTrackIds={soloTrackIds} onPlaybackChanged={changed}/>;
  const view=render(element(initial));
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  return {ref,changed,rerender:(next?:ReadonlySet<string>,doc?:SequenceDocument)=>view.rerender(element(next,doc))};
}

it('再生の部品にソロの段を渡す。渡されなければ空（全部の段）',async()=>{
  const t=await mount(solo('a1'));
  await act(async()=>t.ref.current!.play());
  expect(ids(state.transports[0]!.solo)).toEqual(['a1']);
  act(()=>t.ref.current!.pause());
  t.rerender(undefined);
  await act(async()=>t.ref.current!.play());
  expect(ids(state.transports[1]!.solo)).toEqual([]);
});

it('再生中にソロの段が変わったら、同じ位置から再生の部品を作り直して鳴らし直す（設計 §13-5・未決 U1）。メーターは新しい部品を読む',async()=>{
  const t=await mount(solo('a1'));
  await act(async()=>t.ref.current!.seek(90));
  await act(async()=>t.ref.current!.play());
  expect(state.transports[0]!.sample).toBe(144000);
  expect(t.ref.current!.audioLevels()).toEqual({left:0,right:0});
  // 開いた時・seek の時にも「止まった」が届くので、ここから数える
  t.changed.mockClear();
  await act(async()=>{t.rerender(solo('a1','a2'));});
  await waitFor(()=>expect(state.transports[1]?.isPlaying).toBe(true));
  expect(state.transports).toHaveLength(2);
  expect(state.transports[0]!.disposed).toBe(true);
  expect(ids(state.transports[1]!.solo)).toEqual(['a1','a2']);
  expect(state.transports[1]!.sample).toBe(144000);
  // 鳴らし直しは再生の通知を出さない（出すと、止まった隙に保留の読み直しが走って再生が止まる。最終レビュー 後 1）
  expect(t.changed.mock.calls.map(call=>call[0])).toEqual([]);
  expect(t.ref.current!.audioLevels()).toEqual({left:1,right:0});
});

it('止まっている間にソロが変わっても鳴らさず、次の再生が新しいソロを使う。中身が同じ集合（別のオブジェクト）では作り直さない',async()=>{
  const t=await mount(solo('a1'));
  await act(async()=>{t.rerender(solo('a2'));});
  expect(state.transports).toHaveLength(0);
  await act(async()=>t.ref.current!.play());
  expect(ids(state.transports[0]!.solo)).toEqual(['a2']);
  await act(async()=>{t.rerender(solo('a2'));});
  expect(state.transports).toHaveLength(1);
  expect(state.transports[0]!.isPlaying).toBe(true);
});

it('止める操作（一時停止）は今までどおり「止まった」を通知する',async()=>{
  const t=await mount(solo('a1'));
  await act(async()=>t.ref.current!.play());
  t.changed.mockClear();
  act(()=>t.ref.current!.pause());
  expect(t.changed.mock.calls.map(call=>call[0])).toEqual([false]);
});
it('版の描き直し中にソロが変わっても再生を止めない。描き終えたら 1 回だけ鳴らし直す（最終レビュー 後 2）',async()=>{
  const t=await mount(solo('a1'));
  await act(async()=>t.ref.current!.play());
  expect(state.transports).toHaveLength(1);
  t.changed.mockClear();
  let release=()=>{};state.hold=new Promise<void>(resolve=>{release=resolve;});
  // 音の計画が同じ新しい版: 描き直しの間（準備ができていない間）は今の音を鳴らし続ける
  await act(async()=>{t.rerender(solo('a1'),{...document,revision:1});});
  await act(async()=>{t.rerender(solo('a1','a2'),{...document,revision:1});});
  expect(state.transports).toHaveLength(1);
  expect(state.transports[0]!.isPlaying).toBe(true);expect(state.transports[0]!.disposed).toBe(false);
  expect(t.changed.mock.calls.map(call=>call[0])).toEqual([]);
  await act(async()=>{state.hold=null;release();});
  await waitFor(()=>expect(state.transports[1]?.isPlaying).toBe(true));
  expect(state.transports).toHaveLength(2);
  expect(ids(state.transports[1]!.solo)).toEqual(['a1','a2']);
  expect(state.transports[0]!.disposed).toBe(true);
  expect(t.changed.mock.calls.map(call=>call[0])).toEqual([]);
});

it('映像の描画が音より遅れている時にソロが変わっても、音は止めた位置（音の今の位置）から再開する。聞いた所を繰り返さない',async()=>{
  const t=await mount(solo('a1'));
  await act(async()=>t.ref.current!.seek(100));
  await act(async()=>t.ref.current!.play());
  expect(state.transports[0]!.sample).toBe(160000);
  // 音は 120 フレームまで進んだが、映像は 100 フレームまでしか描けていない
  state.transports[0]!.sample=192000;
  await act(async()=>{t.rerender(solo('a1','a2'));});
  await waitFor(()=>expect(state.transports[1]?.isPlaying).toBe(true));
  expect(state.transports[1]!.sample).toBe(192000);
  expect(t.ref.current!.frame()).toBe(100);
});

it('音の位置が取れない（まだ鳴り始めていない）時は、従来どおり映像の位置から再開する',async()=>{
  const t=await mount(solo('a1'));
  await act(async()=>t.ref.current!.seek(100));
  await act(async()=>t.ref.current!.play());
  state.transports[0]!.sample=192000;state.transports[0]!.isPlaying=false;
  await act(async()=>{t.rerender(solo('a1','a2'));});
  await waitFor(()=>expect(state.transports[1]?.isPlaying).toBe(true));
  expect(state.transports[1]!.sample).toBe(160000);
});
