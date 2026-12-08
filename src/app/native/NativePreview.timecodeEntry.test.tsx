/** @vitest-environment jsdom */
// src/app/native/NativePreview.timecodeEntry.test.tsx
import { TrackTimecodeEntry } from './trackPlacement';
import {createRef} from 'react';
import {cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativePreview,type NativePreviewHandle} from './NativePreview';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';

// NativePreview.transport.test.tsx と同じ最小モック（描画ブリッジと音声トランスポートを差し替える）。
const state=vi.hoisted(()=>({resume:vi.fn(),renderGate:vi.fn()}));
vi.mock('../../preview/native/previewBridge',()=>({NativePreviewBridge:class {
  async render(plan:{document:SequenceDocument},frame:number){await state.renderGate();return {documentId:plan.document.id,revision:plan.document.revision,frame,resolution:plan.document.resolution,videos:[]};}
  dispose(){}clear(){}
}}));
vi.mock('../../preview/native/audioTransport',()=>({NativeAudioTransport:class {
  sample=0;isPlaying=false;
  constructor(readonly context:{sampleRate:number}){}
  async prime(){}
  seek(sample:number){this.sample=sample;}currentSample(){return this.sample;}presentationSample(){return this.sample;}
  async play(){this.isPlaying=true;}pause(){this.isPlaying=false;}dispose(){this.pause();}
}}));
const document:SequenceDocument={schemaVersion:2,id:'transport',name:'検証',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:300,
  background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
beforeEach(()=>{
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
  vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  vi.stubGlobal('AudioContext',class {sampleRate=48000;resume(){return state.resume();}async close(){}});
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.resetAllMocks();});
const mount=async(timecodeEntry:boolean)=>{
  const view=render(<NativePreview ref={createRef<NativePreviewHandle>()} projectId="transport" document={document} onFrame={()=>{}} bypassLut={false} timecodeEntry={timecodeEntry}/>);
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  return view;
};

it.skipIf(!TrackTimecodeEntry)('timecodeEntry の時だけ時間表示を押して入力でき、Enter でその位置へ移る',async()=>{
  const view=await mount(true);
  fireEvent.click(view.getByRole('button',{name:'再生位置を入力'}));
  const input=view.getByRole('textbox',{name:'再生位置（時:分:秒:コマ）'});
  fireEvent.change(input,{target:{value:'00:00:05:00'}});fireEvent.keyDown(input,{key:'Enter'});
  await waitFor(()=>expect(view.getByLabelText('再生位置').textContent).toBe('00:05:00'));
});
it('timecodeEntry が無ければ時間表示は押せない（Harness 配置・他のタブ）',async()=>{
  const view=await mount(false);
  expect(view.queryByRole('button',{name:'再生位置を入力'})).toBeNull();
  expect(view.getByLabelText('再生位置').textContent).toBe('00:00:00');
});
