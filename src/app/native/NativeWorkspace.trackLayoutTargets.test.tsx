/** @vitest-environment jsdom */
import {forwardRef,useImperativeHandle,useSyncExternalStore} from 'react';
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativeWorkspace} from './NativeWorkspace';
import type {SequenceDocument} from '../../core/sequence/model';
import {markProModeIntroShown as markEditStyleIntroShown} from '../layout/proModeIntroPref';
import {labDocument,layout,withMusic,withV2,withoutMain} from './editing/__fixtures__/lab';
const live=vi.hoisted(()=>({listeners:new Set<()=>void>(),document:undefined as unknown,timeline:{} as Record<string,unknown>,onFrame:(_frame:number)=>{},executed:0,busy:false}));
const transport=vi.hoisted(()=>({seek:vi.fn(async()=>{}),seekBy:vi.fn(),pause:vi.fn(),play:vi.fn(),toggle:vi.fn(),stop:vi.fn(),shuttle:vi.fn(),flushManipulation:vi.fn(async()=>true),cancelManipulation:vi.fn(),audioLevels:vi.fn(()=>null)}));
vi.mock('./NativePreview',()=>({NativePreview:forwardRef((props:{onFrame(frame:number):void},ref)=>{useImperativeHandle(ref,()=>transport);live.onFrame=props.onFrame;return <div aria-label="test monitor"/>;})}));
vi.mock('./NativeInspector',()=>({NativeInspector:forwardRef(()=>null)}));vi.mock('./NativeScriptPanel',()=>({NativeScriptPanel:forwardRef(()=>null)}));
vi.mock('./NativeTimeline',()=>({NativeTimeline:forwardRef((props:Record<string,unknown>,_ref)=>{live.timeline=props;return null;})}));
vi.mock('./NativeExportControl',()=>({NativeExportControl:()=>null}));vi.mock('./NativeTranscribeControl',()=>({NativeTranscribeControl:()=>null}));vi.mock('../useAutoSave',()=>({useAutoSave:()=>{}}));
vi.mock('../layout/useTheme',()=>({useTheme:()=>({theme:'dark',toggle:()=>{}})}));vi.mock('../useEditorAgentConnection',()=>({useEditorAgentConnection:()=>({connection:'disconnected'})}));vi.mock('./useNativeEditorBridge',()=>({useNativeEditorBridge:()=>({bridge:{},busy:false})}));
vi.mock('./useNativeSession',async()=>{
  const {throughServer}=await import('./editing/__fixtures__/lab');
  type Doc=Parameters<typeof throughServer>[0];type Command=Parameters<typeof throughServer>[1];
  const execute=async(command:Command)=>{live.executed++;live.document=throughServer(live.document as Doc,command).after;live.listeners.forEach(l=>l());return true;};
  return {useNativeSession:()=>({state:{sessionId:'test',dirty:false,document:useSyncExternalStore(l=>{live.listeners.add(l);return ()=>{live.listeners.delete(l);};},()=>live.document as Doc)},busy:live.busy,error:null,execute,readCurrent:()=>({document:live.document as Doc})})};
});
/** 段: v1・a1（主）・a2（音楽）。 */
beforeEach(()=>{
  localStorage.clear();sessionStorage.clear();markEditStyleIntroShown();live.document=withMusic(labDocument());live.executed=0;live.busy=false;live.timeline={};
  localStorage.setItem('sme-edit-style-v1',JSON.stringify({v:1,style:'track'}));sessionStorage.setItem('harness-native-view:lab',JSON.stringify({mode:'edit'}));
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({status:'unchanged',autoSaveDefaultEnabled:false})})));
});
afterEach(()=>{cleanup();localStorage.clear();sessionStorage.clear();vi.unstubAllGlobals();vi.clearAllMocks();});
const doc=()=>live.document as SequenceDocument,targets=()=>[...((live.timeline.targets as ReadonlySet<string>|undefined)??[])].sort();
const toggle=(trackId:string)=>act(async()=>{(live.timeline.onToggleTarget as (id:string)=>void)(trackId);});
const command=(operation:unknown)=>act(async()=>{await (live.timeline.onCommand as (value:unknown)=>Promise<boolean>)(operation);});
const press=(init:KeyboardEventInit)=>act(async()=>{document.body.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,...init}));});
const cmd9={key:'9',code:'Digit9',metaKey:true};
it('既定の対象は主の映像と原音。番号の箱を押すと対象が替わってタイムラインへ渡り、文書は変えない',async()=>{
  render(<NativeWorkspace projectId="lab"/>);expect(targets()).toEqual(['a1','v1']);
  await toggle('a2');expect(targets()).toEqual(['a1','a2','v1']);
  await toggle('a1');expect(targets()).toEqual(['a2','v1']);expect(live.executed).toBe(0);
});
it('⌘K は対象の段だけを切る（V1 だけ対象・選択なしなら原音は切れない: H10-8）',async()=>{
  render(<NativeWorkspace projectId="lab"/>);await toggle('a1');await act(async()=>{live.onFrame(300);});await press({key:'k',code:'KeyK',metaKey:true});
  expect([layout(doc(),'v1'),layout(doc(),'a1')]).toEqual([[[0,300,0],[300,1200,300],[1200,2400,0]],[[0,1200,0],[1200,2400,0]]]);
});
it('⌘9 で音声の段を全部対象にし、もう一度で全部外す。応答待ちの間も効き、文書は変えない',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await press(cmd9);expect(targets()).toEqual(['a1','a2','v1']);live.busy=true;view.rerender(<NativeWorkspace projectId="lab"/>);
  await press(cmd9);expect(targets()).toEqual(['v1']);expect(live.executed).toBe(0);
});
it('仕上げタブへ替えて戻っても残る（未決 U9）。文書や案件が替わると既定に戻る',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);await toggle('a2');
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'仕上げ'}));});await act(async()=>{fireEvent.click(view.getByRole('button',{name:'編集'}));});expect(targets()).toEqual(['a1','a2','v1']);
  live.document={...doc(),id:'lab-b'};view.rerender(<NativeWorkspace projectId="lab"/>);expect(targets()).toEqual(['a1','v1']);
  await toggle('a2');view.rerender(<NativeWorkspace projectId="lab-2"/>);await act(async()=>{});expect(targets()).toEqual(['a1','v1']);
});
it('消えた段の差分は外す（段を消して同じ id で足し直すと切＝既定から）',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>),a3={type:'add-track',track:{id:'a3',kind:'audio',name:'A3',enabled:true}},again=()=>view.rerender(<NativeWorkspace projectId="lab"/>);
  await command(a3);again();await toggle('a3');expect(targets()).toEqual(['a1','a3','v1']);
  await command({type:'remove-track',trackId:'a3'});again();expect(targets()).toEqual(['a1','v1']);
  await command(a3);again();expect(targets()).toEqual(['a1','v1']);
});
it('対象は保存しない（localStorage にも、片付けの時に書く画面の記録にも残らない）',async()=>{
  render(<NativeWorkspace projectId="lab"/>);
  const stored=()=>Object.keys(localStorage).sort().map(key=>`${key}=${localStorage.getItem(key)}`),before=stored();
  await toggle('a2');expect(targets()).toEqual(['a1','a2','v1']);expect(stored()).toEqual(before);
  cleanup();expect(sessionStorage.getItem('harness-native-view:lab')??'').not.toContain('"a2"');
});
it('案件を替えて元へ戻しても、差分は復活しない（戻っても既定から）',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);await toggle('a1');expect(targets()).toEqual(['v1']);
  view.rerender(<NativeWorkspace projectId="lab-2"/>);await act(async()=>{});
  view.rerender(<NativeWorkspace projectId="lab"/>);await act(async()=>{});expect(targets()).toEqual(['a1','v1']);
});
it('仕上げタブでは、対象の差分があっても Track のキー（⌘K・⌘9）は何もしない（対象を見ない・文書も変えない）',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);await toggle('a2');expect(targets()).toEqual(['a1','a2','v1']);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'仕上げ'}));});await act(async()=>{live.onFrame(300);});
  await press({key:'k',code:'KeyK',metaKey:true});await press(cmd9);
  expect(live.executed).toBe(0);expect(targets()).toEqual(['a1','a2','v1']);expect([layout(doc(),'v1'),layout(doc(),'a1')]).toEqual([[[0,1200,0],[1200,2400,0]],[[0,1200,0],[1200,2400,0]]]);
});
it('⌘9 を押し続けた時の自動の連打（repeat）では対象を切り替えない',async()=>{
  render(<NativeWorkspace projectId="lab"/>);
  await press(cmd9);expect(targets()).toEqual(['a1','a2','v1']);
  await press({...cmd9,repeat:true});expect(targets()).toEqual(['a1','a2','v1']); // 1 回ごとに確かめる（2 回送ると毎回反転でも元に戻る）
  await press({...cmd9,repeat:true});expect(targets()).toEqual(['a1','a2','v1']);
});
it('主の記録が無い文書（動画から作った形）では、触らなくても媒体の載った全部の段が対象で、⌘K は BGM・V2 の映像も含めて 4 本とも切る。番号の箱に触るまで帯は全段（targetsTouched が偽）',async()=>{
  live.document=withoutMain(withV2(withMusic(labDocument())));
  render(<NativeWorkspace projectId="lab"/>);expect(targets()).toEqual(['a1','a2','v1','v2']);expect(live.timeline.targetsTouched).toBe(false);
  await act(async()=>{live.onFrame(300);});await press({key:'k',code:'KeyK',metaKey:true});
  expect([layout(doc(),'v1'),layout(doc(),'a1'),layout(doc(),'a2'),layout(doc(),'v2')].map(rows=>rows.length)).toEqual([3,3,2,2]);
  await toggle('a2');expect(live.timeline.targetsTouched).toBe(true);
});
