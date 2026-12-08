/** @vitest-environment jsdom */
import {forwardRef,useImperativeHandle} from 'react';
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativeWorkspace} from './NativeWorkspace';
import {availableEditNotesWorkspace} from './availableEditNotesWorkspace';

// 画面の案内は「離すと確定、Esc・保存・画面切替で取消」。保存を押した直後にポインターが離れても
// 取消が先に始まっているよう、ドラッグ（プレビューの直接操作・タイムライン）の取消は押した時点で始める。
// 入力欄の確定は、保存の進捗を描いてから（104bdee3 の意図）。
const state=vi.hoisted(()=>({order:[] as string[]}));
const notes=vi.hoisted(()=>({value:undefined as unknown, timeline:undefined as unknown}));
const flushed=(name:string)=>vi.fn(async()=>{state.order.push(name);return true;});
const handles=vi.hoisted(()=>({manipulation:null as null|ReturnType<typeof vi.fn>,timeline:null as null|ReturnType<typeof vi.fn>,inspector:null as null|ReturnType<typeof vi.fn>,save:null as null|ReturnType<typeof vi.fn>}));
vi.mock('./NativePreview',()=>({NativePreview:forwardRef((_props,ref)=>{useImperativeHandle(ref,()=>({pause(){},frame:()=>42,flushManipulation:handles.manipulation}));return null;})}));
vi.mock('./NativeTimeline',()=>({NativeTimeline:forwardRef((props:{ editNotes?: unknown },ref)=>{notes.timeline=props.editNotes;useImperativeHandle(ref,()=>({flush:handles.timeline,restoreCut:async()=>true,fitZoom(){}}));return null;})}));
vi.mock('./NativeInspector',()=>({NativeInspector:forwardRef((_props,ref)=>{useImperativeHandle(ref,()=>({flush:handles.inspector,blurDraft(){}}));return null;})}));
vi.mock('./NativeScriptPanel',()=>({NativeScriptPanel:forwardRef(()=>null)}));
vi.mock('./NativeExportControl',()=>({NativeExportControl:forwardRef(({trackExportEnabled}:{trackExportEnabled?:boolean},_ref)=>
  trackExportEnabled===false?null:<input aria-label="Track 書き出し設定"/>)}));
vi.mock('./NativeTranscribeControl',()=>({NativeTranscribeControl:()=>null}));
vi.mock('../useAutoSave',()=>({useAutoSave:()=>{}}));
vi.mock('../layout/useTheme',()=>({useTheme:()=>({theme:'dark',toggle(){}})}));
vi.mock('../useEditorAgentConnection',()=>({useEditorAgentConnection:()=>({connection:'disconnected'})}));
vi.mock('./useNativeEditorBridge',()=>({useNativeEditorBridge:()=>({bridge:{},busy:false,resumeAutoSave(){}})}));
vi.mock('./useNativeSession',()=>({useNativeSession:()=>({state:{sessionId:'test',dirty:true,document:{
  schemaVersion:2,id:'gesture',revision:1,name:'gesture',fps:{num:30,den:1},resolution:{width:320,height:180},sequenceEndFrame:300,
  background:'#000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'},editNotes:notes.value,
}},busy:false,execute:vi.fn(async()=>true),readCurrent:()=>({document:null}),save:handles.save})}));
beforeEach(()=>{
  notes.value=undefined;notes.timeline=undefined;sessionStorage.removeItem('harness-native-view:gesture');
  state.order=[];handles.manipulation=flushed('manipulation');handles.timeline=flushed('timeline');handles.inspector=flushed('inspector');
  handles.save=vi.fn(async()=>{state.order.push('save');return true;});
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({status:'unchanged',autoSaveDefaultEnabled:false})})));
});

it.skipIf(!availableEditNotesWorkspace)('同梱した指示の照会は設定を待たず、食い違っても指示タブと通常の保存を保つ',async()=>{
  notes.value=[{id:'n1',text:'保持する',frame:42,status:'requested',version:1,aiRequestId:'enr-1',createdAt:'2026-11-25T00:00:00Z',updatedAt:'2026-11-25T00:00:00Z',resolution:'frame-only'}];
  let respond!: () => void;
  const config = new Promise<void>(resolve => { respond = resolve; });
  const fetch=vi.fn(async (url: string)=>{
    if(url==='/api/config') await config;
    return {ok:true,json:async()=>({status:'unchanged',autoSaveDefaultEnabled:false,editNotes:false,request:null})};
  });
  vi.stubGlobal('fetch',fetch);
  sessionStorage.setItem('harness-native-view:gesture',JSON.stringify({mode:'finish',frame:42}));
  const carry={current:{leftTab:'projects' as const,rightTab:'notes' as const,lastDockTab:'notes' as const}};
  const view=render(<NativeWorkspace projectId="gesture" carry={carry}/>);
  await act(async()=>{});
  const noteTab=view.getByRole('tab',{name:/^指示/});
  expect(fetch.mock.calls.some(([url])=>url.includes('edit-note'))).toBe(true);
  await act(async()=>respond());
  expect(view.getByRole('tab',{name:/^指示/})).toBe(noteTab);
  expect(noteTab.getAttribute('aria-selected')).toBe('true');
  expect(notes.timeline).toBeDefined();
  fireEvent.click(view.getByRole('button',{name:/^保存$/}));
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setTimeout(resolve,0));});
  expect(handles.save).toHaveBeenCalledOnce();
  expect(notes.value).toMatchObject([{id:'n1',status:'requested',aiRequestId:'enr-1',frame:42}]);
});

it.skipIf(!availableEditNotesWorkspace)('能力の食い違いが届いても、指示のキーと書きかけ・書き出し設定を保持する',async()=>{
  let respond!: () => void;
  const config = new Promise<void>(resolve => { respond = resolve; });
  vi.stubGlobal('fetch',vi.fn(async (url: string)=>{
    if(url==='/api/config') await config;
    return {ok:true,json:async()=>({status:'unchanged',editNotes:false,projectExport:{xml:false,prproj:false}})};
  }));
  sessionStorage.setItem('harness-native-view:gesture',JSON.stringify({mode:'finish',frame:42}));
  const view=render(<NativeWorkspace projectId="gesture"/>);
  fireEvent.keyDown(document.body,{key:'n',code:'KeyN'});
  const draft=await view.findByPlaceholderText(/ここに指示を入力/);
  fireEvent.change(draft,{target:{value:'書きかけ'}});
  const settings=view.getByLabelText('Track 書き出し設定');
  fireEvent.change(settings,{target:{value:'入力した値'}});
  await act(async()=>respond());
  expect(view.getByPlaceholderText(/ここに指示を入力/)).toBe(draft);
  expect((draft as HTMLInputElement).value).toBe('書きかけ');
  expect(view.getByLabelText('Track 書き出し設定')).toBe(settings);
  expect((settings as HTMLInputElement).value).toBe('入力した値');
  fireEvent.keyDown(draft,{key:'Escape',code:'Escape'});
  fireEvent.keyDown(document.body,{key:'n',code:'KeyN'});
  expect(await view.findByPlaceholderText(/ここに指示を入力/)).toBeTruthy();
});

it.skipIf(!!availableEditNotesWorkspace)('指示の未同梱では通常保存が依頼中の指示を保持する',async()=>{
  notes.value=[{id:'n1',text:'保持する',frame:42,status:'requested',version:1,aiRequestId:'enr-1',createdAt:'2026-11-25T00:00:00Z',updatedAt:'2026-11-25T00:00:00Z',resolution:'frame-only'}];
  sessionStorage.setItem('harness-native-view:gesture',JSON.stringify({mode:'finish',frame:42}));
  const view=render(<NativeWorkspace projectId="gesture" carry={{current:{leftTab:'projects',rightTab:'notes',lastDockTab:'notes'}}}/>);
  expect(view.queryByRole('tab',{name:/^指示/})).toBeNull();
  expect(view.getByRole('tab',{name:'調整'}).getAttribute('aria-selected')).toBe('true');
  expect(notes.timeline).toBeUndefined();
  fireEvent.click(view.getByRole('button',{name:/^保存$/}));
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setTimeout(resolve,0));});
  expect(handles.save).toHaveBeenCalledOnce();
  expect(notes.value).toMatchObject([{id:'n1',status:'requested',aiRequestId:'enr-1',frame:42}]);
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

it('starts cancelling drags when save is pressed and commits field edits after the save indicator paints',async()=>{
  const view=render(<NativeWorkspace projectId="gesture"/>);
  fireEvent.click(view.getByRole('button',{name:/^保存$/}));
  // Synchronously, before the paint yield: a pointer release right after this cannot commit the drag.
  expect(state.order).toEqual(['timeline','manipulation']);
  expect(handles.inspector).not.toHaveBeenCalled();
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setTimeout(resolve,0));});
  expect(state.order).toEqual(['timeline','manipulation','inspector','save']);
});
