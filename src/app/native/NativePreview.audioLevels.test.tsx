/** @vitest-environment jsdom */
// src/app/native/NativePreview.audioLevels.test.tsx
import {createRef} from 'react';
import {act,cleanup,render,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativePreview,type NativePreviewHandle} from './NativePreview';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';

// NativePreview.transport.test.tsx と同じ最小モック（描画ブリッジと音声トランスポートを差し替える）。トランスポートには音声メーターの読み口を足す。
const state=vi.hoisted(()=>({meterReads:0}));
vi.mock('../../preview/native/previewBridge',()=>({NativePreviewBridge:class {
  async render(plan:{document:SequenceDocument},frame:number){return {documentId:plan.document.id,revision:plan.document.revision,frame,resolution:plan.document.resolution,videos:[]};}
  dispose(){}clear(){}
}}));
vi.mock('../../preview/native/audioTransport',()=>({NativeAudioTransport:class {
  sample=0;isPlaying=false;
  constructor(readonly context:{sampleRate:number},_plan:unknown,_pcm:unknown,_error:(error:Error)=>void,readonly playbackRate=1){}
  async prime(){}
  seek(sample:number){this.sample=sample;}currentSample(){return this.sample;}presentationSample(){return this.sample;}
  async play(){this.isPlaying=true;}pause(){this.isPlaying=false;}dispose(){this.pause();}
  meterLevels(){state.meterReads++;return {left:.5,right:.25};}
}}));
const document:SequenceDocument={schemaVersion:2,id:'levels',name:'検証',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:300,
  background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
beforeEach(()=>{
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
  vi.stubGlobal('requestAnimationFrame',()=>1);
  vi.stubGlobal('cancelAnimationFrame',()=>{});
  vi.stubGlobal('AudioContext',class {sampleRate=48000;async resume(){}async close(){}});
});
afterEach(()=>{cleanup();state.meterReads=0;vi.unstubAllGlobals();});

it('音声メーターの読み口: 再生前と止めた後は null（測らない）、再生中は再生の部品の左右の最大値',async()=>{
  const ref=createRef<NativePreviewHandle>();
  const view=render(<NativePreview ref={ref} projectId="levels" document={document} onFrame={()=>{}} bypassLut={false}/>);
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  expect(ref.current!.audioLevels()).toBeNull();
  await act(async()=>ref.current!.play());
  expect(ref.current!.audioLevels()).toEqual({left:.5,right:.25});
  act(()=>ref.current!.pause());
  expect(ref.current!.audioLevels()).toBeNull();
  expect(state.meterReads).toBe(1);
});

it('再生中にプレビューが片付けられたら、再生が止まったことを知らせる（親の playing が残らない）',async()=>{
  const ref=createRef<NativePreviewHandle>(),changed=vi.fn();
  const element=(projectId:string)=><NativePreview ref={ref} projectId={projectId} document={document} onFrame={()=>{}} bypassLut={false} onPlaybackChanged={changed}/>;
  const view=render(element('levels'));
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  await act(async()=>ref.current!.play());
  expect(changed).toHaveBeenLastCalledWith(true);
  changed.mockClear();
  view.unmount();
  expect(changed).toHaveBeenCalledWith(false);
});
