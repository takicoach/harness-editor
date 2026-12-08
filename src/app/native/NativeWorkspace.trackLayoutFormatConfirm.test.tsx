/** @vitest-environment jsdom */
import {forwardRef,useImperativeHandle,useSyncExternalStore,type ReactNode} from 'react';
import {cleanup,fireEvent,render} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativeWorkspace} from './NativeWorkspace';
import {markProModeIntroShown as markEditStyleIntroShown} from '../layout/proModeIntroPref';
import {labDocument,withMusic,withV2,withoutMain} from './editing/__fixtures__/lab';
const live=vi.hoisted(()=>({formatPrompt:null as {resolve(proceed:boolean):void;copyName?:string|null}|null,listeners:new Set<()=>void>(),document:undefined as unknown,timeline:{} as Record<string,unknown>,locks:{current:new Set<string>()} as {current:ReadonlySet<string>},executed:0,busy:false,reject:false,lockNotice:null as {message:string}|null,lockStopped:false,refs:new Set<object>()}));
const transport=vi.hoisted(()=>({seek:vi.fn(async()=>{}),seekBy:vi.fn(),pause:vi.fn(),play:vi.fn(),toggle:vi.fn(),stop:vi.fn(),shuttle:vi.fn(),flushManipulation:vi.fn(async()=>true),cancelManipulation:vi.fn(),audioLevels:vi.fn(()=>null)}));
vi.mock('./NativePreview',()=>({NativePreview:forwardRef((_props,ref)=>{useImperativeHandle(ref,()=>transport);return <div aria-label="test monitor"/>;})}));
vi.mock('./NativeInspector',()=>({NativeInspector:forwardRef((props:{leadingTools?:ReactNode},_ref)=><>{props.leadingTools}</>)}));vi.mock('./NativeSilenceCutPanel',()=>({NativeSilenceCutPanel:()=>null}));vi.mock('./NativeScriptPanel',()=>({NativeScriptPanel:forwardRef(()=>null)}));
vi.mock('./NativeTimeline',()=>({NativeTimeline:forwardRef((props:Record<string,unknown>,_ref)=>{live.timeline=props;return null;})}));
vi.mock('./NativeExportControl',()=>({NativeExportControl:()=>null}));vi.mock('./NativeTranscribeControl',()=>({NativeTranscribeControl:()=>null}));vi.mock('../useAutoSave',()=>({useAutoSave:()=>{}}));
vi.mock('../layout/useTheme',()=>({useTheme:()=>({theme:'dark',toggle:()=>{}})}));vi.mock('../useEditorAgentConnection',()=>({useEditorAgentConnection:()=>({connection:'disconnected'})}));vi.mock('./useNativeEditorBridge',()=>({useNativeEditorBridge:()=>({bridge:{},busy:false})}));
vi.mock('./useNotificationHistory',async()=>{
  const {emptyNotificationHistory}=await import('./notificationHistory');
  const noop=()=>{};
  return {useNotificationHistory:()=>({history:emptyNotificationHistory(),storageError:'',add:noop,markRead:noop,clear:noop,unread:0})};
});
vi.mock('./useNativeSession',async()=>{
  const {throughServer}=await import('./editing/__fixtures__/lab');
  type Doc=Parameters<typeof throughServer>[0];type Command=Parameters<typeof throughServer>[1];
  const execute=async(command:Command)=>{if(live.reject)return false;live.executed++;live.document=throughServer(live.document as Doc,command).after;live.listeners.forEach(l=>l());return true;};
  return {useNativeSession:(_id:string,_defer:boolean,locks:{current:ReadonlySet<string>})=>{live.locks=locks;live.refs.add(locks);return {state:{sessionId:'test',dirty:false,document:useSyncExternalStore(l=>{live.listeners.add(l);return ()=>{live.listeners.delete(l);};},()=>live.document as Doc)},busy:live.busy,error:null,lockNotice:live.lockNotice,formatPrompt:live.formatPrompt,lockStopped:()=>live.lockStopped,execute,readCurrent:()=>({sessionId:'test',dirty:false,document:live.document as Doc}),};}};
  return {useNativeSession:(_id:string,_defer:boolean,locks:{current:ReadonlySet<string>})=>{live.locks=locks;return {state:{sessionId:'test',dirty:false,document:useSyncExternalStore(l=>{live.listeners.add(l);return ()=>{live.listeners.delete(l);};},()=>live.document as Doc)},busy:live.busy,error:null,lockNotice:live.lockNotice,formatPrompt:live.formatPrompt,lockStopped:()=>live.lockStopped,execute,readCurrent:()=>({sessionId:'test',dirty:false,document:live.document as Doc}),};}};
});
beforeEach(()=>{
  localStorage.clear();sessionStorage.clear();markEditStyleIntroShown();live.document=withoutMain(withV2(withMusic(labDocument())));live.executed=0;live.busy=false;live.reject=false;live.lockNotice=null;live.lockStopped=false;live.timeline={};live.formatPrompt=null;
  localStorage.setItem('sme-edit-style-v1',JSON.stringify({v:1,style:'track'}));sessionStorage.setItem('harness-native-view:lab',JSON.stringify({mode:'edit'}));
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({status:'unchanged',autoSaveDefaultEnabled:false})})));
});
afterEach(()=>{cleanup();localStorage.clear();sessionStorage.clear();vi.unstubAllGlobals();vi.clearAllMocks();});
const open=(resolve:(proceed:boolean)=>void)=>{live.formatPrompt={resolve};return render(<NativeWorkspace projectId="lab"/>);};
it('保存形式が新しくなる確認は、Track の配置で文と戻し方を出し、Enter で続ける・Esc でやめるを返す。保存の鍵は増やさない',()=>{
  const resolve=vi.fn(),before=Object.keys(localStorage).sort();
  const view=open(resolve);
  const dialog=view.getByRole('alertdialog');
  expect(dialog.textContent).toContain('この案件の保存形式が新しくなります');
  expect(dialog.textContent).toContain('古い版の Harness Editor では開けなくなります');
  // 戻し方は実際に出来る手順: 隠れた .harness を出す・今の project.v2.json を先に別の名前へ・写しのうち一番新しい物の名前を戻す。
  // 写しは決まった名前のほか日時つきの名前にも置かれ、決まった名前には中断跡の予約が残ることがあるので、決まった名前を名指ししない。
  expect(dialog.textContent).not.toContain('project.v2.before-format3.json');
  for(const step of ['Finder','⌘⇧.','.harness','別の名前','project.v2.before-format3 で始まる写しのうち、一番新しい物','harnessFormat3CopyReservation','名前を project.v2.json に変えて','名前を変えた方のファイルに残ります'])expect(dialog.textContent).toContain(step);
  expect(document.activeElement?.textContent).toBe('続ける');
  fireEvent.keyDown(document.activeElement!,{key:'Enter'});
  expect(resolve.mock.calls).toEqual([[true]]);
  fireEvent.keyDown(document.activeElement!,{key:'Escape'});
  expect(resolve.mock.calls).toEqual([[true],[false]]);
  expect([live.executed,Object.keys(localStorage).sort()]).toEqual([0,before]);
});
it('「やめる」ボタンは false、「続ける」ボタンは true を返す。確認が無い時は出ない',()=>{
  const resolve=vi.fn();const view=open(resolve);
  fireEvent.click(view.getByText('やめる'));fireEvent.click(view.getByText('続ける'));
  expect(resolve.mock.calls).toEqual([[false],[true]]);
  cleanup();live.formatPrompt=null;
  expect(render(<NativeWorkspace projectId="lab"/>).queryByRole('alertdialog')).toBeNull();
});
it('写しの名前が分かっている時は、戻し方にその名前をそのまま見せる（予約の跡だった時の逃げ道も残す）',()=>{
  live.formatPrompt={resolve:vi.fn(),copyName:'project.v2.before-format3.20261202-090000.json'};
  const dialog=render(<NativeWorkspace projectId="lab"/>).getByRole('alertdialog');
  for(const step of ['Finder','⌘⇧.','.harness','別の名前','写し「project.v2.before-format3.20261202-090000.json」の名前を project.v2.json に変えて','harnessFormat3CopyReservation','project.v2.before-format3 で始まる写しのうち、一番新しい物','名前を変えた方のファイルに残ります'])expect(dialog.textContent).toContain(step);
});
