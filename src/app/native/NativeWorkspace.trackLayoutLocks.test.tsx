/** @vitest-environment jsdom */
import {forwardRef,useImperativeHandle,useSyncExternalStore,type ReactNode} from 'react';
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativeWorkspace} from './NativeWorkspace';
import type {SequenceClip,SequenceDocument} from '../../core/sequence/model';
import {markProModeIntroShown as markEditStyleIntroShown} from '../layout/proModeIntroPref';
import {LOCK_NOT_APPLIED_NOTICE,lockedChangeNotice,lockedChangedAfterNotice} from './editing/trackLock';
import {rational as r} from '../../core/sequence/time';
import {labDocument,withMusic,withV2,withoutMain} from './editing/__fixtures__/lab';
const live=vi.hoisted(()=>({listeners:new Set<()=>void>(),document:undefined as unknown,timeline:{} as Record<string,unknown>,locks:{current:new Set<string>()} as {current:ReadonlySet<string>},executed:0,busy:false,reject:false,lockNotice:null as {message:string}|null,lockStopped:false,refs:new Set<object>()}));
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
  return {useNativeSession:(_id:string,_defer:boolean,locks:{current:ReadonlySet<string>})=>{live.locks=locks;live.refs.add(locks);return {state:{sessionId:'test',dirty:false,document:useSyncExternalStore(l=>{live.listeners.add(l);return ()=>{live.listeners.delete(l);};},()=>live.document as Doc)},busy:live.busy,error:null,lockNotice:live.lockNotice,lockStopped:()=>live.lockStopped,execute,readCurrent:()=>({sessionId:'test',dirty:false,document:live.document as Doc}),};}};
});
/** 動画から作った形: v1・a1（主の記録なし）・a2（BGM）・v2（B ロール）。 */
beforeEach(()=>{
  localStorage.clear();sessionStorage.clear();markEditStyleIntroShown();live.document=withoutMain(withV2(withMusic(labDocument())));live.executed=0;live.busy=false;live.reject=false;live.lockNotice=null;live.lockStopped=false;live.refs.clear();live.timeline={};
  localStorage.setItem('sme-edit-style-v1',JSON.stringify({v:1,style:'track'}));sessionStorage.setItem('harness-native-view:lab',JSON.stringify({mode:'edit'}));
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({status:'unchanged',autoSaveDefaultEnabled:false})})));
});
afterEach(()=>{cleanup();localStorage.clear();sessionStorage.clear();vi.unstubAllGlobals();vi.clearAllMocks();});
/** 成功の知らせはタイムラインの帯に出す（この試験の Timeline は代役なので、渡された知らせを読む）。 */
const kept=()=>(live.timeline.keptNotice as {text:string}|null|undefined)?.text??'';
const doc=()=>live.document as SequenceDocument,shown=()=>[...((live.timeline.locked as ReadonlySet<string>|undefined)??[])].sort(),sent=()=>[...live.locks.current].sort();
const lock=(trackId:string)=>act(async()=>{(live.timeline.onToggleLock as (id:string)=>void)(trackId);});
const replace=(next:SequenceDocument)=>act(async()=>{live.document=next;live.listeners.forEach(l=>l());});
it('鍵を押すとタイムラインと送信の口の両方に渡り、文書は変えない。応答待ちの間も押せる',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);live.busy=true;view.rerender(<NativeWorkspace projectId="lab"/>);
  await lock('a2');expect([shown(),sent(),live.executed]).toEqual([['a2'],['a2'],0]);
  await lock('a2');expect([shown(),sent()]).toEqual([[],[]]);
});
it('送信の口へ渡す鍵は編集タブだけ。仕上げタブでは空になり、戻ると同じ鍵（U9）',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);await lock('a1');
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'仕上げ'}));});expect(sent()).toEqual([]);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'編集'}));});expect([shown(),sent()]).toEqual([['a1'],['a1']]);
});
it('消えた段の鍵は外し、文書や案件が替わると空。保存しない',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>),before=Object.keys(localStorage).sort();await lock('a2');await lock('v2');
  const removed=structuredClone(doc());removed.tracks=removed.tracks.filter(t=>t.id!=='v2');removed.clips=removed.clips.filter(c=>c.trackId!=='v2');await replace(removed);expect(sent()).toEqual(['a2']);
  await replace({...doc(),id:'lab-b'});expect([shown(),sent()]).toEqual([[],[]]);
  await lock('a2');sessionStorage.setItem('harness-native-view:lab-2',JSON.stringify({mode:'edit'}));view.rerender(<NativeWorkspace projectId="lab-2"/>);await act(async()=>{});expect([shown(),sent()]).toEqual([[],[]]);
  expect(Object.keys(localStorage).sort()).toEqual(before);
});
it('適用外の道（取り消し・無音カット・AI・全文の取り直し）でロック中の段が変わったら知らせる。ロック中でない段だけの変化では知らせない（U16）',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);await lock('a2');
  const other=structuredClone(doc());other.clips.find(c=>c.id==='overlay')!.startFrame=150;await replace(other);
  expect(view.queryByText(/ロック中の.*が変わりました/)).toBeNull();
  const changed=structuredClone(doc());changed.clips.find(c=>c.id==='music')!.startFrame=60;await replace(changed);
  expect(view.getByText(lockedChangedAfterNotice([changed.tracks.find(t=>t.id==='a2')!.name]))).toBeTruthy();
});
it('鍵がある間は、無音カットの欄に「ロックは効きません」と出す（鍵が無ければ出さない）',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);expect(view.queryByText(LOCK_NOT_APPLIED_NOTICE)).toBeNull();
  await lock('a1');expect(view.getAllByText(LOCK_NOT_APPLIED_NOTICE)).toHaveLength(1);
});

/** 字幕の段（cap）を足した文書。字幕の欄の試験用。 */
function withCaption(base:SequenceDocument):SequenceDocument{
  const next=structuredClone(base);next.tracks.push({id:'cap',kind:'visual',name:'字幕',enabled:true});
  next.clips.push({id:'caption',name:'本文',trackId:'cap',startFrame:0,durationFrames:90,clock:structuredClone(next.clips[0]!.clock),content:{kind:'telop',data:{text:'本文'}} as never});
  return next;
}
it('ロックで字幕の選択を外し、字幕一覧で再び開いた下書きは読み取り専用のまま破棄できる（仕上げタブでは鍵が効かない）',async()=>{
  live.document=withCaption(doc());const view=render(<NativeWorkspace projectId="lab"/>);
  await act(async()=>{fireEvent.click(view.getByRole('tab',{name:'字幕一覧'}));});
  await act(async()=>{fireEvent.click(view.getByText('本文'));});
  const box=()=>view.getByLabelText('字幕本文 caption') as HTMLTextAreaElement;
  fireEvent.change(box(),{target:{value:'書き換え'}});await lock('cap');live.reject=true;
  expect(live.timeline.selected).toEqual([]);expect(view.queryByLabelText('字幕本文 caption')).toBeNull();
  // 鍵を閉じた瞬間は畳む。字幕一覧からの明示的な閲覧では下書きを残して開ける。
  await act(async()=>{fireEvent.click(view.getByText('書き換え'));});
  expect(box().readOnly).toBe(true);expect(view.getByText('ロック中の段です（鍵を外すと編集できます）')).toBeTruthy();
  await act(async()=>{fireEvent.click(view.getByRole('tab',{name:'調整'}));});
  expect(view.getByRole('tab',{name:'字幕一覧'}).getAttribute('aria-selected')).toBe('true');
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'仕上げ'}));});
  expect(sent()).toEqual(['cap']);// 止められて編集タブのまま
  expect(live.executed).toBe(0);expect(doc().clips.find(c=>c.id==='caption')?.content).toMatchObject({data:{text:'本文'}});
  await act(async()=>{fireEvent.click(view.getByText('入力を破棄'));});
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'仕上げ'}));});expect(sent()).toEqual([]);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'編集'}));});
  await act(async()=>{fireEvent.click(view.getByRole('tab',{name:'調整'}));});
  expect(view.getByRole('tab',{name:'調整'}).getAttribute('aria-selected')).toBe('true');
  await act(async()=>{fireEvent.click(view.getByRole('tab',{name:'字幕一覧'}));});
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'仕上げ'}));});expect(box().readOnly).toBe(false);
});

it('ロック中の段が取り消しなどで消えた時も知らせ、同時に変わったほかのロック中の段も数える。利用者が鍵を開けただけでは知らせない',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);await lock('a2');await lock('v2');
  await lock('v2');await lock('v2');// 開けて閉じ直しただけ
  expect(view.queryByText(/ロック中の.*が変わりました/)).toBeNull();
  const next=structuredClone(doc());next.tracks=next.tracks.filter(t=>t.id!=='v2');next.clips=next.clips.filter(c=>c.trackId!=='v2');next.clips.find(c=>c.id==='music')!.startFrame=60;
  await replace(next);expect(sent()).toEqual(['a2']);
  expect(view.getByText(lockedChangedAfterNotice(['A2','V2']))).toBeTruthy();
});

it('共通の検査で止めた知らせは上の帯に出し、次の操作で消える（保存のエラーにしないことは useNativeSession.locks の試験で見る）',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  live.lockNotice={message:'ロック中のA2が変わるため、この編集は止めました。'};view.rerender(<NativeWorkspace projectId="lab"/>);await act(async()=>{});
  expect(view.getByText('ロック中のA2が変わるため、この編集は止めました。')).toBeTruthy();
  live.lockNotice=null;view.rerender(<NativeWorkspace projectId="lab"/>);await act(async()=>{});
  expect(view.queryByText('ロック中のA2が変わるため、この編集は止めました。')).toBeNull();
});

it('選択なしの ⌘K が共通の検査で止まった時は、止めた理由の文だけを出す。左の番号を押す案内は添えない（従っても同じ命令で止まる）',async()=>{
  const following=structuredClone(doc());following.tracks.push({id:'t1',kind:'visual',name:'字幕',enabled:true});
  following.clips.push({id:'cap',name:'字幕',trackId:'t1',startFrame:30,durationFrames:30,clock:{offset:r(0),rate:r(1),duration:r(30)},content:{kind:'telop',data:{text:'x'}},
    anchor:{kind:'source',role:'speech',sourceAssetId:'clipA',clipOccurrenceId:'a-a',sourceStart:r(1),sourceEnd:r(2)}} as SequenceClip);
  live.document=following;
  sessionStorage.setItem('harness-native-view:lab',JSON.stringify({mode:'edit',frame:300}));
  const view=render(<NativeWorkspace projectId="lab"/>);await lock('a2');await lock('t1');
  const message=lockedChangeNotice(['字幕']);
  live.reject=true;live.lockStopped=true;await act(async()=>{fireEvent.keyDown(document.body,{key:'k',metaKey:true});});
  live.lockNotice={message};view.rerender(<NativeWorkspace projectId="lab"/>);await act(async()=>{});
  expect(document.querySelector('.native-notice')?.textContent).toContain(message);
  expect(document.querySelector('.native-notice')?.textContent).not.toContain('左の番号');
});

it('useNativeSession へ渡す鍵の入れ物は、描画をまたいで同じ ref（呼び手の約束。毎回作ると最初の鍵のまま固まる）',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);await lock('a2');view.rerender(<NativeWorkspace projectId="lab"/>);
  await replace({...doc(),revision:doc().revision+1});await lock('v2');view.rerender(<NativeWorkspace projectId="lab"/>);
  expect(live.refs.size).toBe(1);expect(sent()).toEqual(['a2','v2']);
});

it.each([false,true])('なぞり範囲のcommandは自動scopeを付け、拒否時は範囲・再生位置・成功noticeを変えない（reject=%s）',async(reject)=>{
  render(<NativeWorkspace projectId="lab"/>);await lock('a2');
  const before=structuredClone(doc()),range={startFrame:400,endFrame:800,trackId:'v1'};
  await act(async()=>{(live.timeline.onRange as (range:unknown)=>void)(range);});
  live.reject=reject;let ok;
  await act(async()=>{ok=await (live.timeline.onCommand as (c:unknown)=>Promise<boolean>)({type:'ripple-delete',startFrame:400,endFrame:800});});
  expect(ok).toBe(!reject);
  expect(doc().clips.filter(c=>c.trackId==='a2')).toEqual(before.clips.filter(c=>c.trackId==='a2'));
  expect(live.timeline.range).toEqual(reject?range:null);
  expect(transport.seek).not.toHaveBeenCalled();
  expect(/段どうしの位置がずれる/.test(kept())).toBe(!reject);
});

it('全段ロックのなぞりcommandは送信せず、成功通知・seek・range解除を行わない',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  for(const track of doc().tracks)await lock(track.id);
  const range={startFrame:400,endFrame:800,trackId:null};
  await act(async()=>{(live.timeline.onRange as (range:unknown)=>void)(range);});
  let ok;await act(async()=>{ok=await (live.timeline.onCommand as (c:unknown)=>Promise<boolean>)({type:'ripple-delete',startFrame:400,endFrame:800});});
  expect(ok).toBe(false);expect(live.executed).toBe(0);expect(live.timeline.range).toEqual(range);
  expect(view.getByText(/何も変えていません/)).toBeTruthy();expect(kept()).not.toMatch(/段どうしの位置がずれる/);
});
