/** @vitest-environment jsdom */
import {forwardRef,useEffect,useImperativeHandle,useRef} from 'react';
import {act,cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativeWorkspace} from './NativeWorkspace';
import {useNativeNavigation} from './useNativeNavigation';
import {AiTerminalDock} from './aiTerminalDock';
import type {WorkspaceCarry} from './workspaceCarry';

/**
 * 案件の切り替えの間の枠（2026-11-18 計画 project-switch-loading の Task 2）。jsdom で並びと引き継ぎを確かめる。
 * 実物の見た目・時間は src/app/native/nativeProjectSwitch.e2e.test.ts（scripts/native-project-switch-audit.ts）。
 */
const session=vi.hoisted(()=>({documents:{} as Record<string,unknown>,loading:{} as Record<string,boolean>,save:vi.fn(async()=>true),execute:vi.fn(async()=>true)}));
const terminal=vi.hoisted(()=>({mounts:0,unmounts:0}));
vi.mock('../panels/AiTerminal',()=>({AiTerminal:()=>{
  useEffect(()=>{terminal.mounts++;return()=>{terminal.unmounts++;};},[]);
  return <div data-testid="ai-term">端末</div>;
}}));
vi.mock('./NativePreview',()=>({NativePreview:forwardRef((_props,ref)=>{useImperativeHandle(ref,()=>({pause(){},flushManipulation:async()=>true,cancelManipulation(){}}));return <div data-testid="preview"/>;})}));
vi.mock('./NativeTimeline',()=>({NativeTimeline:forwardRef((_props,ref)=>{useImperativeHandle(ref,()=>({flush:async()=>true,restoreCut:async()=>true,fitZoom(){}}));return <div data-testid="timeline"/>;})}));
vi.mock('./NativeInspector',()=>({NativeInspector:forwardRef((_props,ref)=>{useImperativeHandle(ref,()=>({flush:async()=>true,blurDraft(){}}));return null;})}));
vi.mock('./NativeScriptPanel',()=>({NativeScriptPanel:forwardRef(()=>null)}));
vi.mock('./NativeExportControl',()=>({NativeExportControl:()=>null}));
vi.mock('./NativeTranscribeControl',()=>({NativeTranscribeControl:()=>null}));
vi.mock('./NativeProjectList',()=>({NativeProjectList:({onPick,disabled}:{onPick(id:string):void;disabled:boolean})=><button disabled={disabled} onClick={()=>onPick('b')}>B を開く</button>}));
vi.mock('../useAutoSave',()=>({useAutoSave:()=>{}}));
vi.mock('../layout/useTheme',()=>({useTheme:()=>({theme:'dark',toggle(){}})}));
vi.mock('../useEditorAgentConnection',()=>({useEditorAgentConnection:()=>({connection:'disconnected',clearError(){}})}));
vi.mock('./useNativeEditorBridge',()=>({useNativeEditorBridge:()=>({bridge:{},busy:false,resumeAutoSave(){},pauseAutoSave(){},release(){}})}));
vi.mock('./useNativeSession',()=>({useNativeSession:(projectId:string)=>{
  const document=session.documents[projectId];
  return {state:document?{sessionId:`s-${projectId}`,dirty:true,document}:null,error:null,loading:!!session.loading[projectId],busy:false,saveProgress:null,
    save:session.save,execute:session.execute,readCurrent:()=>document?{sessionId:`s-${projectId}`,document}:null,clearError(){},retry(){},migrate:async()=>true,accept(){},prepareTextStyles:async()=>true};
}}));

const doc=(id:string)=>({schemaVersion:2,id,revision:1,name:id,fps:{num:30,den:1},resolution:{width:320,height:180},sequenceEndFrame:300,
  background:'#000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}});

/** NativeApp と同じ組み方（端末は作り直しの外、編集画面は案件ごとに作り直す）。 */
function App({carry}:{carry:{current:WorkspaceCarry|null}}){
  const navigation=useNativeNavigation();
  return <AiTerminalDock>{navigation.projectId?<NativeWorkspace key={navigation.projectId} projectId={navigation.projectId} navigation={navigation} carry={carry}/>:<div>案件ホーム</div>}</AiTerminalDock>;
}
function Holder({initial}:{initial:WorkspaceCarry|null}){const carry=useRef(initial);return <App carry={carry}/>;}

beforeEach(()=>{
  history.replaceState(null,'','/?project=a');localStorage.clear();sessionStorage.clear();
  localStorage.setItem('harness-native-tutorial-done','test');
  session.documents={a:doc('a')};session.loading={b:true};session.save=vi.fn(async()=>true);session.execute=vi.fn(async()=>true);
  terminal.mounts=0;terminal.unmounts=0;
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({status:'unchanged',autoSaveDefaultEnabled:false,tutorialEnabled:false})})));
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();history.replaceState(null,'','/');});

it('ホームから最初に開いた時の読み込み中は、今までどおり全画面の「案件を読み込んでいます…」', ()=>{
  history.replaceState(null,'','/?project=b');
  const view=render(<Holder initial={null}/>);
  expect(view.container.querySelector('.native-start')).not.toBeNull();
  expect(view.container.querySelector('[data-switch-loading]')).toBeNull();
  // 透過の入の規則（native-mg.css）は、始めの画面を出している間の作業画面をこの属性で見分ける（:has() は使わない）。
  expect(view.container.querySelector('.native-workspace')?.getAttribute('data-native-start')).toBe('true');
});

it('切り替えでは枠・開いていたタブ・AI タブの端末が残り、端末は作り直されない。プレビューとタイムラインは読み込み中', async ()=>{
  const carry={current:null as WorkspaceCarry|null};
  const view=render(<App carry={carry}/>);
  fireEvent.click(view.getByRole('button',{name:'AI に頼む'}));
  await waitFor(()=>expect(view.getByTestId('ai-term')).toBeTruthy());
  expect(terminal.mounts).toBe(1);
  fireEvent.click(view.getByRole('tab',{name:'プロジェクト'}));
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'B を開く'}));});
  await waitFor(()=>expect(location.search).toBe('?project=b'));
  expect(session.save).toHaveBeenCalledOnce();
  const frame=view.container.querySelector('[data-switch-loading]');
  expect(frame).not.toBeNull();
  expect(view.container.querySelector('.native-start')).toBeNull();
  expect(view.container.querySelector('.native-workspace')?.hasAttribute('data-native-start')).toBe(false);
  // 枠: 左の欄は開いていたタブ、右の欄は AI タブのまま。端末は同じもの（作り直していない）。
  expect(view.getByRole('tab',{name:'プロジェクト'}).getAttribute('aria-selected')).toBe('true');
  expect(view.getByRole('button',{name:'AI に頼む'}).getAttribute('aria-expanded')).toBe('true');
  expect(view.getByTestId('ai-term')).toBeTruthy();
  expect([terminal.mounts,terminal.unmounts]).toEqual([1,0]);
  // プレビューとタイムラインは読み込み中で、前の案件の中身（プレビュー・タイムラインの部品）は出ていない。
  expect(view.getByRole('progressbar',{name:'案件を読み込んでいます…'})).toBeTruthy();
  expect(view.getByRole('progressbar',{name:'タイムラインを読み込んでいます…'})).toBeTruthy();
  expect(view.queryByTestId('preview')).toBeNull();expect(view.queryByTestId('timeline')).toBeNull();
  // 引き継ぎは読んだら消える（同じ案件の読み直しで古い値を使わない）。
  expect(carry.current).toBeNull();
  // 読み込み中のキーは編集にしない。
  await act(async()=>{fireEvent.keyDown(document.body,{key:'z',code:'KeyZ',metaKey:true});fireEvent.keyDown(document.body,{key:'Delete',code:'Delete'});await new Promise(resolve=>setTimeout(resolve,20));});
  expect(session.execute).not.toHaveBeenCalled();
  // 文書が届いたら編集画面に替わる。端末はそのまま（受け口が移るだけ）。
  session.documents.b=doc('b');session.loading.b=false;
  fireEvent.click(view.getByRole('tab',{name:'素材'}));
  await waitFor(()=>expect(view.getByTestId('preview')).toBeTruthy());
  expect(view.container.querySelector('[data-switch-loading]')).toBeNull();
  expect(view.getByTestId('ai-term')).toBeTruthy();
  expect([terminal.mounts,terminal.unmounts]).toEqual([1,0]);
  // 対照: 文書が届いた後は同じキーで取り消しが送られる（上の「送られない」が、キーが届いていないせいではない事）。
  await act(async()=>{fireEvent.keyDown(document.body,{key:'z',code:'KeyZ',metaKey:true});await new Promise(resolve=>setTimeout(resolve,20));});
  expect(session.execute).toHaveBeenCalledWith({type:'undo'});
});

it('保存に失敗したら切り替えず、引き継ぎも書かない', async ()=>{
  session.save=vi.fn(async()=>false);
  const carry={current:null as WorkspaceCarry|null};
  const view=render(<App carry={carry}/>);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'B を開く'}));});
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,5));});
  expect(session.save).toHaveBeenCalledOnce();
  expect(location.search).toBe('?project=a');expect(carry.current).toBeNull();
  expect(view.getByTestId('preview')).toBeTruthy();
});

it('ホームへ戻る時は引き継ぎを消し、AI タブを閉じれば端末を外す（接続を閉じる今までの動き）', async ()=>{
  const carry={current:null as WorkspaceCarry|null};
  const view=render(<App carry={carry}/>);
  fireEvent.click(view.getByRole('button',{name:'AI に頼む'}));
  await waitFor(()=>expect(view.getByTestId('ai-term')).toBeTruthy());
  // 右端の縦タブ（O7）: 開いている AI をもう一度押すと右欄を畳み、端末を外す。
  fireEvent.click(view.getByRole('button',{name:'AI に頼む'}));
  await waitFor(()=>expect(view.queryByTestId('ai-term')).toBeNull());
  expect([terminal.mounts,terminal.unmounts]).toEqual([1,1]);
  carry.current={leftTab:'materials',rightTab:'ai',lastDockTab:'script'};
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'ホームに戻る'}));});
  await waitFor(()=>expect(view.getByText('案件ホーム')).toBeTruthy());
  expect(carry.current).toBeNull();
});
