/** @vitest-environment jsdom */
import { trackLayoutInstalled } from './trackPlacement';
import {forwardRef,useImperativeHandle,useSyncExternalStore,type ComponentProps,type ReactNode} from 'react';
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativeWorkspace} from './NativeWorkspace';
import type {SequenceDocument} from '../../core/sequence/model';
import type {NativeCommand} from './api';
import {markProModeIntroShown as markEditStyleIntroShown} from '../layout/proModeIntroPref';
import {F0} from '../../core/sequence/rippleScope.fixture';
const live=vi.hoisted(()=>({listeners:new Set<()=>void>(),document:undefined as unknown,timeline:{} as Record<string,unknown>,locks:{current:new Set<string>()} as {current:ReadonlySet<string>},executed:0,commands:[] as NativeCommand[],error:null as string|null,busy:false,reject:false,lockNotice:null as {message:string}|null,lockStopped:false,unverified:false,noop:false,added:[] as string[],refs:new Set<object>()}));
const transport=vi.hoisted(()=>({seek:vi.fn(async()=>{}),seekBy:vi.fn(),pause:vi.fn(),play:vi.fn(),toggle:vi.fn(),stop:vi.fn(),shuttle:vi.fn(),flushManipulation:vi.fn(async()=>true),cancelManipulation:vi.fn(),audioLevels:vi.fn(()=>null)}));
vi.mock('./NativePreview',()=>({NativePreview:forwardRef((_props,ref)=>{useImperativeHandle(ref,()=>transport);return <div aria-label="test monitor"/>;})}));
vi.mock('./NativeInspector',()=>({NativeInspector:forwardRef((props:{leadingTools?:ReactNode},_ref)=><>{props.leadingTools}</>)}));vi.mock('./NativeSilenceCutPanel',()=>({NativeSilenceCutPanel:()=>null}));vi.mock('./NativeScriptPanel',()=>({NativeScriptPanel:forwardRef(()=>null)}));
vi.mock('./NativeTimeline',async()=>{
  const actual=await vi.importActual<typeof import('./NativeTimeline')>('./NativeTimeline');
  return {...actual,NativeTimeline:forwardRef<import('./NativeTimeline').NativeTimelineHandle,ComponentProps<typeof actual.NativeTimeline>>((props,ref)=>{live.timeline=props as unknown as Record<string,unknown>;return <actual.NativeTimeline {...props} ref={ref}/>;})};
});
vi.mock('./NativeExportControl',()=>({NativeExportControl:()=>null}));vi.mock('./NativeTranscribeControl',()=>({NativeTranscribeControl:()=>null}));vi.mock('../useAutoSave',()=>({useAutoSave:()=>{}}));
vi.mock('../layout/useTheme',()=>({useTheme:()=>({theme:'dark',toggle:()=>{}})}));vi.mock('../useEditorAgentConnection',()=>({useEditorAgentConnection:()=>({connection:'disconnected'})}));vi.mock('./useNativeEditorBridge',()=>({useNativeEditorBridge:()=>({bridge:{},busy:false})}));
vi.mock('./useNotificationHistory',async()=>{
  const {emptyNotificationHistory}=await import('./notificationHistory');
  const noop=()=>{};
  return {useNotificationHistory:()=>({history:emptyNotificationHistory(),storageError:'',add:(entry:{message:string})=>{live.added.push(entry.message);},markRead:noop,clear:noop,unread:0})};
});
vi.mock('./useNativeSession',async()=>{
  const {throughServer}=await import('./editing/__fixtures__/lab');
  type Doc=Parameters<typeof throughServer>[0];type Command=Parameters<typeof throughServer>[1];
  const execute=async(command:Command)=>{live.commands.push(command);if(live.reject){live.error='新しい編集は拒否されました';live.listeners.forEach(l=>l());return false;}live.error=null;live.executed++;live.document=throughServer(live.document as Doc,command).after;live.listeners.forEach(l=>l());return !live.unverified;};
  return {useNativeSession:(_id:string,_defer:boolean,locks:{current:ReadonlySet<string>})=>{live.locks=locks;live.refs.add(locks);return {state:{sessionId:'test',dirty:false,document:useSyncExternalStore(l=>{live.listeners.add(l);return ()=>{live.listeners.delete(l);};},()=>live.document as Doc)},busy:live.busy,error:useSyncExternalStore(l=>{live.listeners.add(l);return ()=>{live.listeners.delete(l);};},()=>live.error),lockNotice:live.lockNotice,lockStopped:()=>live.lockStopped,committedUnverified:()=>live.unverified,unchanged:()=>live.noop,execute,readCurrent:()=>({sessionId:'test',dirty:false,document:live.document as Doc}),};}};
});
beforeEach(()=>{
  localStorage.clear();sessionStorage.clear();markEditStyleIntroShown();
  live.document=F0();delete (live.document as SequenceDocument).clips.find(c=>c.id==='t1')!.anchor;
  live.executed=0;live.commands=[];live.error=null;live.busy=false;live.reject=false;live.lockNotice=null;live.lockStopped=false;live.unverified=false;live.noop=false;live.added=[];live.refs.clear();live.timeline={};
  localStorage.setItem('sme-edit-style-v1',JSON.stringify({v:1,style:'track'}));
  sessionStorage.setItem('harness-native-view:lab',JSON.stringify({mode:'edit',frame:40}));
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({status:'unchanged',autoSaveDefaultEnabled:false})})));
  vi.stubGlobal('ResizeObserver',class{observe(){} disconnect(){}});
  vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId:number;constructor(type:string,init:PointerEventInit={}){super(type,init);this.pointerId=init.pointerId??1;}});
  HTMLElement.prototype.setPointerCapture=vi.fn();HTMLElement.prototype.releasePointerCapture=vi.fn();HTMLElement.prototype.hasPointerCapture=()=>true;
  Object.defineProperty(document,'elementFromPoint',{configurable:true,value:()=>null});
});
afterEach(()=>{cleanup();localStorage.clear();sessionStorage.clear();vi.unstubAllGlobals();vi.clearAllMocks();});
const success=/ロック中の.*を残して編集しました。段どうしの位置がずれることがあります/;
const doc=()=>live.document as SequenceDocument;
const key=async(value:string)=>act(async()=>{fireEvent.keyDown(document.body,{key:value});});

it.skipIf(!trackLayoutInstalled)('同じ文書のscoped pointer trim成功→印→キー編集拒否では前のTimeline成功通知を消し、次の成功は再表示する',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'音楽をロック'}));});
  await key('b');
  const scroller=view.getByLabelText('タイムライン');
  Object.defineProperties(scroller,{clientWidth:{configurable:true,value:1000},clientHeight:{configurable:true,value:300},scrollWidth:{configurable:true,value:4000}});
  scroller.getBoundingClientRect=()=>({left:0,right:1000,top:0,bottom:300,width:1000,height:300,x:0,y:0,toJSON(){}});
  const trim=async()=>{
    const handle=view.getByRole('button',{name:'字幕の終了位置を調整'});
    fireEvent.pointerDown(handle,{button:0,buttons:1,pointerId:1,clientX:400,clientY:60});
    fireEvent.pointerMove(window,{buttons:1,pointerId:1,clientX:380,clientY:60});
    await act(async()=>{fireEvent.pointerUp(window,{button:0,pointerId:1,clientX:380,clientY:60});});
  };
  const protectedBefore=structuredClone(doc().clips.filter(c=>c.trackId==='bgm'));
  await trim();
  expect(live.executed).toBe(1);expect(doc().revision).toBe(1);
  expect(doc().clips.find(c=>c.id==='t1')!.durationFrames).toBeLessThan(60);
  expect(doc().clips.filter(c=>c.trackId==='bgm')).toEqual(protectedBefore);
  expect(view.getByRole('status').textContent).toMatch(success);
  await key('i');await key('o');
  expect(view.getByRole('status').textContent).toMatch(success);
  const before=structuredClone(doc()),marks=structuredClone(live.timeline.inOut),frame=live.timeline.frame;
  expect(marks).not.toBeNull();const range={startFrame:30,endFrame:50,trackId:'v'};
  await act(async()=>{(live.timeline.onRange as (range:unknown)=>void)(range);});
  transport.seek.mockClear();live.reject=true;
  await key(':');
  expect(doc()).toEqual(before);expect(live.executed).toBe(1);expect(live.commands).toHaveLength(2);
  expect(live.commands[1]).toMatchObject({type:'ripple-delete',preserveTrackIds:['bgm']});
  expect(live.timeline.inOut).toEqual(marks);expect(live.timeline.frame).toBe(frame);expect(live.timeline.range).toEqual(range);
  expect(transport.seek).not.toHaveBeenCalled();expect(view.getByRole('alert').textContent).toContain('新しい編集は拒否されました');
  expect(view.queryAllByText(success)).toHaveLength(0);
  live.reject=false;
  await trim();
  expect(live.executed).toBe(2);expect(doc().revision).toBe(2);
  expect(view.getByRole('status').textContent).toMatch(success);
});

it.skipIf(!trackLayoutInstalled)('成功通知の後に対象なしでキー編集を止めても古い通知を消し、印・文書・seekを保つ',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'音楽をロック'}));});
  await key('b');
  await act(async()=>{fireEvent.keyDown(view.getByRole('button',{name:'字幕の終了位置を調整'}),{key:'ArrowLeft'});});
  expect(view.getByRole('status').textContent).toMatch(success);
  await key('i');await key('o');
  await act(async()=>{for(const id of ['v','a'])(live.timeline.onToggleTarget as (id:string)=>void)(id);});
  const before=structuredClone(doc()),marks=structuredClone(live.timeline.inOut);transport.seek.mockClear();
  await key('q');
  expect(doc()).toEqual(before);expect(live.executed).toBe(1);expect(live.commands).toHaveLength(1);expect(live.timeline.inOut).toEqual(marks);
  expect(transport.seek).not.toHaveBeenCalled();expect(view.queryAllByText(success)).toHaveLength(0);
  expect(view.getByRole('alert').textContent).toContain('対象');
});

it.skipIf(!trackLayoutInstalled)('確定したが照合できなかった時も、範囲・イン点／アウト点・再生位置を成功した時と同じに片付ける（もう一度押して二重に詰めない）',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'音楽をロック'}));});
  await key('i');await key('o');
  expect(live.timeline.inOut).not.toBeNull();
  live.unverified=true;transport.seek.mockClear();
  await key(':');
  expect(live.executed).toBe(1);
  expect([live.timeline.inOut,live.timeline.range]).toEqual([null,null]);
  expect(transport.seek).toHaveBeenCalled();
});
it.skipIf(!trackLayoutInstalled)('確定したが照合できなかった時も、範囲ボタンのカットは範囲を外して再生位置を移す',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'音楽をロック'}));});
  await act(async()=>{(live.timeline.onRange as (range:unknown)=>void)({startFrame:30,endFrame:50,trackId:'v'});});
  live.unverified=true;transport.seek.mockClear();
  await act(async()=>{(live.timeline.onCommand as (command:unknown)=>void)({type:'ripple-delete',startFrame:30,endFrame:50});});
  expect(live.timeline.range).toBeNull();
});
it.skipIf(!trackLayoutInstalled)('核が何もしなかった時は、成功の知らせを出さず、範囲・印・再生位置を保つ',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'音楽をロック'}));});
  await key('i');await key('o');
  const marks=structuredClone(live.timeline.inOut);live.noop=true;transport.seek.mockClear();
  await key(':');
  expect(live.commands).toHaveLength(1);
  expect(live.timeline.inOut).toEqual(marks);expect(transport.seek).not.toHaveBeenCalled();
  expect(view.queryAllByText(success)).toHaveLength(0);
});

it.skipIf(!trackLayoutInstalled)('成功の知らせは、キーでもマウスでも同じ 1 か所（タイムラインの帯）だけに出し、通知センターには出さない',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'音楽をロック'}));});
  await key('b');
  const scroller=view.getByLabelText('タイムライン');
  Object.defineProperties(scroller,{clientWidth:{configurable:true,value:1000},clientHeight:{configurable:true,value:300},scrollWidth:{configurable:true,value:4000}});
  scroller.getBoundingClientRect=()=>({left:0,right:1000,top:0,bottom:300,width:1000,height:300,x:0,y:0,toJSON(){}});
  const handle=view.getByRole('button',{name:'字幕の終了位置を調整'});
  fireEvent.pointerDown(handle,{button:0,buttons:1,pointerId:1,clientX:400,clientY:60});
  fireEvent.pointerMove(window,{buttons:1,pointerId:1,clientX:380,clientY:60});
  await act(async()=>{fireEvent.pointerUp(window,{button:0,pointerId:1,clientX:380,clientY:60});});
  expect(view.getAllByRole('status').filter(node=>success.test(node.textContent??''))).toHaveLength(1);
  await key('i');await key('o');
  await key(':');
  expect(live.executed).toBe(2);
  expect(view.getAllByRole('status').filter(node=>success.test(node.textContent??''))).toHaveLength(1);
  expect(live.added.filter(message=>success.test(message))).toEqual([]);
});
it.skipIf(!trackLayoutInstalled)('カット一覧の復元など、キー・タイムライン以外から編集を始めても、前の成功の知らせを片付ける',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'音楽をロック'}));});
  await key('i');await key('o');
  await key(':');
  expect(view.getAllByRole('status').filter(node=>success.test(node.textContent??''))).toHaveLength(1);
  const current=doc();
  await act(async()=>{await (live.timeline.onCutCommand as (command:unknown,expected:unknown)=>Promise<boolean>)({type:'set-track-enabled',trackId:'bgm',enabled:true},{documentId:current.id,revision:current.revision});});
  expect(view.queryAllByText(success)).toHaveLength(0);
});
// 編集の開始ごとに知らせを片付けるのは追加の編集配置の編集タブだけ。Harness 配置・仕上げタブは第 3 段 d の前と同じ時機にだけ消える
const noticeResetAfterEdit=async(style:'harness'|'track',mode:'edit'|'finish',extra:Record<string,unknown>={})=>{
  localStorage.setItem('sme-edit-style-v1',JSON.stringify({v:1,style,...extra}));
  sessionStorage.setItem('harness-native-view:lab',JSON.stringify({mode,frame:40}));
  render(<NativeWorkspace projectId="lab"/>);
  const before=live.timeline.noticeReset;
  await act(async()=>{await (live.timeline.onCommand as (command:unknown)=>Promise<boolean>)({type:'set-track-enabled',trackId:'bgm',enabled:true});});
  return [before,live.timeline.noticeReset] as const;
};
it.skipIf(!trackLayoutInstalled)('Track 配置の編集タブでは、編集の開始ごとに知らせを片付ける',async()=>{
  const [before,after]=await noticeResetAfterEdit('track','edit');
  expect(after).not.toBe(before);
});
it.skipIf(!trackLayoutInstalled)('旧い Harness 配置の人も 0.9.0 では編集タブ（トラック配置）で開き、編集の開始ごとに知らせを片付ける',async()=>{
  const [before,after]=await noticeResetAfterEdit('harness','edit');
  expect(after).not.toBe(before);
});
it('編集タブを明示で切った人は、編集で閉じた案件も仕上げで開き、知らせを片付けない',async()=>{
  const [before,after]=await noticeResetAfterEdit('harness','edit',{pro:false,editTab:{v:1,shown:false,by:'user'}});
  expect(after).toBe(before);
});
it('仕上げタブでは、編集を始めても知らせを片付けない（第 3 段 d の前と同じ）',async()=>{
  const [before,after]=await noticeResetAfterEdit('track','finish');
  expect(after).toBe(before);
});
it('鍵の範囲指定が無い普通の命令は、核が何もしなくても範囲を外す（第 3 段 d の前と同じ後片付け）',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await act(async()=>{(live.timeline.onRange as (range:unknown)=>void)({startFrame:30,endFrame:50,trackId:'v'});});
  expect(live.timeline.range).not.toBeNull();
  live.noop=true;
  await act(async()=>{await (live.timeline.onCommand as (command:unknown)=>Promise<boolean>)({type:'set-track-enabled',trackId:'bgm',enabled:false});await (live.timeline.onCommand as (command:unknown)=>Promise<boolean>)({type:'ripple-delete',startFrame:30,endFrame:50});});
  expect(live.commands.every(c=>!('preserveTrackIds' in c))).toBe(true);
  expect(live.timeline.range).toBeNull();
  expect(view.queryAllByText(success)).toHaveLength(0);
});
