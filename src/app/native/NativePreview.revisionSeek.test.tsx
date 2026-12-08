/** @vitest-environment jsdom */
import {createRef} from 'react';
import {act,cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativePreview,type NativePreviewHandle} from './NativePreview';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';

// 命令の応答の後始末（seekTo）は、新しい版の文書が描画に届くより先に走る。未復号のコマはその間に描き終わらないので、
// 版の差し替えが描画を打ち切っても、最後に描けたコマではなく指定された位置で描き直すこと（G2: 編集の後に再生位置が移らない）。
const draws=vi.hoisted(()=>({hold:false,frames:[] as number[],release:[] as Array<()=>void>}));
vi.mock('../../preview/native/previewBridge',()=>({NativePreviewBridge:class {
  async render(plan:{document:SequenceDocument},frame:number){
    draws.frames.push(frame);
    if(draws.hold)await new Promise<void>(resolve=>draws.release.push(resolve));
    return {documentId:plan.document.id,revision:plan.document.revision,frame,resolution:plan.document.resolution,videos:[]};
  }
  dispose(){}clear(){}
}}));
vi.mock('../../preview/native/audioTransport',()=>({NativeAudioTransport:class {
  sample=0;constructor(readonly context:{sampleRate:number}){}
  async prime(){}
  seek(sample:number){this.sample=sample;}currentSample(){return this.sample;}
  presentationSample(){return this.sample;}
  get isPlaying(){return false;}async play(){}pause(){}dispose(){}
}}));
const doc:SequenceDocument={schemaVersion:2,id:'revision-seek',name:'検証',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:300,
  background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
beforeEach(()=>{
  vi.stubGlobal('AudioContext',class {sampleRate=48000;async resume(){}async close(){}});
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
  vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
});
afterEach(()=>{cleanup();draws.hold=false;draws.frames=[];draws.release=[];vi.unstubAllGlobals();});
async function mount(){
  const ref=createRef<NativePreviewHandle>(),onFrame=vi.fn();
  const element=(document:SequenceDocument)=><NativePreview ref={ref} projectId="revision-seek" document={document} initialFrame={150} onFrame={onFrame} bypassLut={false}/>;
  const view=render(element(doc));
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  draws.frames=[];draws.hold=true;onFrame.mockClear();
  // 応答の後始末の seek（未復号で描き終わらない）→ 新しい版の文書が届く、の順。
  act(()=>{void ref.current!.seek(60);});
  view.rerender(element({...doc,revision:1,sequenceEndFrame:210}));
  return {ref,view,onFrame};
}
const releaseAll=()=>act(async()=>{for(const release of draws.release)release();});

it('redraws the pending seek target, not the last drawn frame, when a new revision arrives before the seek is drawn',async()=>{
  const {ref,onFrame}=await mount();
  await releaseAll();
  expect({requested:draws.frames,displayed:ref.current!.frame(),notifications:onFrame.mock.calls.map(([frame])=>frame)})
    .toEqual({requested:[60,60],displayed:60,notifications:[60]});
});

it('counts a frame step from the pending seek target while the new revision is being drawn',async()=>{
  const {ref,view}=await mount();
  fireEvent.click(view.getByTitle('1フレーム進む（→）'));
  await releaseAll();
  expect({requested:draws.frames,displayed:ref.current!.frame()}).toEqual({requested:[60,60,61],displayed:61});
});

it('drops a pending seek of the previous document and draws the new document at its initial frame when the document id changes',async()=>{
  const ref=createRef<NativePreviewHandle>(),onFrame=vi.fn();
  const element=(document:SequenceDocument)=><NativePreview ref={ref} projectId="revision-seek" document={document} initialFrame={150} onFrame={onFrame} bypassLut={false}/>;
  const view=render(element(doc));
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  draws.frames=[];draws.hold=true;onFrame.mockClear();
  act(()=>{void ref.current!.seek(60);});
  // 描き終える前に、別の案件（id が違う文書）が届く。案件 A の移り先 60 は持ち込まない。
  view.rerender(element({...doc,id:'other-project',revision:0,sequenceEndFrame:300}));
  await releaseAll();
  expect({requested:draws.frames,displayed:ref.current!.frame(),notifications:onFrame.mock.calls.map(([frame])=>frame)})
    .toEqual({requested:[60,150],displayed:150,notifications:[150]});
});
