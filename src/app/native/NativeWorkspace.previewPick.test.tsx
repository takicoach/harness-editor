/** @vitest-environment jsdom */
import {forwardRef,useImperativeHandle} from 'react';
import {act,cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativeWorkspace} from './NativeWorkspace';
import type {NativePreviewPickBindings} from './NativePreview';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';
import {AI_PICK_NOTICE} from './previewPick';

// プレビューに渡す pick（設計書 §4.2）の配線だけを見る。押下からの判定は NativePreview.pick.test.tsx。
const state=vi.hoisted(()=>({doc:null as unknown as SequenceDocument,saving:false,aiBusy:false,pick:undefined as undefined|NativePreviewPickBindings,
  revealed:[] as string[],flushed:0}));
vi.mock('./NativePreview',()=>({NativePreview:forwardRef((props:any,ref)=>{
  state.pick=props.pick;
  useImperativeHandle(ref,()=>({pause(){},seek(){},seekBy(){},frame:()=>0,flushManipulation:async()=>true}));return null;
})}));
vi.mock('./NativeInspector',()=>({NativeInspector:forwardRef((_props,ref)=>{useImperativeHandle(ref,()=>({blurDraft:()=>{},flush:async()=>true}));return null;})}));
vi.mock('./NativeTimeline',()=>({NativeTimeline:forwardRef((props:any,ref)=>{
  useImperativeHandle(ref,()=>({flush:async()=>{state.flushed++;return true;},restoreCut:async()=>true,fitZoom:()=>{},revealClipRow:(id:string)=>{state.revealed.push(id);}}));
  return <><output data-testid="timeline">{JSON.stringify({selected:props.selected,range:props.range})}</output>
    <button type="button" onClick={()=>props.onRange({startFrame:10,endFrame:20,trackId:null})}>live range</button></>;
})}));
vi.mock('../timeline/useFilmstrip',()=>({useFilmstrip:()=>[],STRIP_THUMB_PX:80}));
vi.mock('../audio/useWaveformSamples',()=>({useWaveformSamples:()=>({samples:null,failed:false})}));
vi.mock('./NativeProjectList',()=>({NativeProjectList:({onPick}:{onPick(id:string):void})=><button type="button" onClick={()=>onPick('other')}>別の作品を開く</button>}));
vi.mock('./NativeScriptPanel',()=>({NativeScriptPanel:forwardRef(()=>null)}));
vi.mock('./NativeExportControl',()=>({NativeExportControl:()=>null}));
vi.mock('./NativeTranscribeControl',()=>({NativeTranscribeControl:()=>null}));
vi.mock('../useAutoSave',()=>({useAutoSave:()=>{}}));
vi.mock('../layout/useTheme',()=>({useTheme:()=>({theme:'dark',toggle(){}})}));
vi.mock('../useEditorAgentConnection',()=>({useEditorAgentConnection:()=>({connection:'disconnected'})}));
vi.mock('./useNativeEditorBridge',()=>({useNativeEditorBridge:()=>({bridge:{},busy:state.aiBusy})}));
vi.mock('./useNativeSession',()=>({useNativeSession:()=>({state:{sessionId:'s',dirty:false,document:state.doc},busy:state.saving,execute:vi.fn(async()=>true),
  // 案件の切り替えの保存は終わらせない（切り替え中のまま止める）。
  save:()=>new Promise<boolean>(()=>{}),readCurrent:()=>({document:state.doc})})}));
beforeEach(()=>{
  state.saving=false;state.aiBusy=false;state.pick=undefined;state.revealed=[];state.flushed=0;sessionStorage.clear();
  const clock={offset:r(0),rate:r(1),duration:r(180)};
  state.doc={schemaVersion:2,id:'pick-wiring',name:'pick',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:180,background:'#000',
    tracks:[{id:'c',name:'字幕',kind:'visual',enabled:true}],assets:[],transcripts:[],transitions:[],ducking:{enabled:false,strength:'mid'},
    clips:[{id:'caption',name:'caption',trackId:'c',startFrame:0,durationFrames:180,clock,content:{kind:'telop',data:{text:'本文'}}}]};
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({status:'unchanged',autoSaveDefaultEnabled:false})})));
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
const open=(mode:'edit'|'finish'|'review')=>{
  sessionStorage.setItem('harness-native-view:pick-wiring',JSON.stringify({mode}));
  return render(<NativeWorkspace projectId="pick-wiring"/>);
};
const timeline=(view:ReturnType<typeof render>)=>JSON.parse(view.getByTestId('timeline').textContent!) as {selected:string[];range:unknown};

it.each(['edit','finish'] as const)('gives the preview a pick in the %s tab that selects like the timeline and reveals the row',async mode=>{
  const view=open(mode);await waitFor(()=>expect(state.pick).toBeDefined());
  expect(state.pick!.admission()).toEqual({select:true,drag:true,notice:null});
  expect(state.pick!.readDocument()).toBe(state.doc);
  expect(state.pick!.locks().size).toBe(0);
  fireEvent.click(view.getByText('live range'));await waitFor(()=>expect(timeline(view).range).not.toBeNull());
  act(()=>state.pick!.select(['caption']));
  await waitFor(()=>expect(timeline(view)).toEqual({selected:['caption'],range:null}));
  expect(state.pick!.selected()).toEqual(['caption']);
  expect(state.revealed).toEqual(['caption']);
  await act(async()=>{expect(await state.pick!.flush()).toBe(true);});
  expect(state.flushed).toBe(1); // タイムラインと同じ入力の確定（flushViewInputs）
});

it('clears only the clip selection on an empty click, keeping the range',async()=>{
  const view=open('edit');await waitFor(()=>expect(state.pick).toBeDefined());
  act(()=>state.pick!.select(['caption']));await waitFor(()=>expect(timeline(view).selected).toEqual(['caption']));
  fireEvent.click(view.getByText('live range'));await waitFor(()=>expect(timeline(view).range).not.toBeNull());
  act(()=>state.pick!.clear());
  await waitFor(()=>expect(timeline(view).selected).toEqual([]));
  expect(timeline(view).range).toEqual({startFrame:10,endFrame:20,trackId:null});
});

it('does not give the preview a pick in the review tab',async()=>{
  const view=open('review');await waitFor(()=>expect(view.getByTestId('timeline')).toBeTruthy());
  expect(state.pick).toBeUndefined();
});

it('refuses picks while saving, and picks without moving while the AI edits',async()=>{
  state.saving=true;
  const saving=open('edit');await waitFor(()=>expect(state.pick).toBeDefined());
  expect(state.pick!.admission()).toEqual({select:false,notice:null});
  saving.unmount();state.saving=false;state.aiBusy=true;state.pick=undefined;
  open('edit');await waitFor(()=>expect(state.pick).toBeDefined());
  expect(state.pick!.admission()).toEqual({select:true,drag:false,notice:AI_PICK_NOTICE});
});

it('refuses picks while switching to another project',async()=>{
  const view=open('edit');await waitFor(()=>expect(state.pick).toBeDefined());
  expect(state.pick!.admission()).toEqual({select:true,drag:true,notice:null});
  fireEvent.click(view.getByRole('button',{name:'別の作品を開く'}));
  // タイムラインと同じく、切り替え中（保存・サムネの保存を待つ間）は選ばない。
  await waitFor(()=>expect(state.pick!.admission()).toEqual({select:false,notice:null}));
});
