/** @vitest-environment jsdom */
// src/app/native/NativeWorkspace.trackLayoutSolo.test.tsx
import {forwardRef,useImperativeHandle,useSyncExternalStore} from 'react';
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativeWorkspace} from './NativeWorkspace';
import {saveEditStyle} from '../layout/editStylePref';
import {markProModeIntroShown as markEditStyleIntroShown} from '../layout/proModeIntroPref';
import {labDocument,withMusic} from './editing/__fixtures__/lab';

// NativeWorkspace.trackLayoutOps.test.tsx と同じ最小モック。タイムラインとプレビューに渡った props を覚え、命令は画面と同じ受け口（editRequest）で文書に当てる。
const live=vi.hoisted(()=>({listeners:new Set<()=>void>(),document:undefined as unknown,timeline:{} as Record<string,unknown>,preview:{} as Record<string,unknown>,executed:0,previewSolo:[] as string[][],timelineSolo:[] as string[][],trial:false,silence:{} as Record<string,unknown>}));
const transport=vi.hoisted(()=>({seek:vi.fn(async()=>{}),seekBy:vi.fn(),pause:vi.fn(),play:vi.fn(),toggle:vi.fn(),stop:vi.fn(),shuttle:vi.fn(),flushManipulation:vi.fn(async()=>true),cancelManipulation:vi.fn(),audioLevels:vi.fn(()=>null)}));
vi.mock('./NativePreview',()=>({NativePreview:forwardRef((props:Record<string,unknown>,ref)=>{useImperativeHandle(ref,()=>transport);live.preview=props;live.previewSolo.push([...((props.soloTrackIds as ReadonlySet<string>|undefined)??[])].sort());return <div aria-label="test monitor"/>;})}));
vi.mock('./NativeInspector',()=>({NativeInspector:forwardRef((props:{leadingTools?:unknown},_ref)=>(<>{props.leadingTools as never}</>))}));
vi.mock('./NativeTimeline',()=>({NativeTimeline:forwardRef((props:Record<string,unknown>,_ref)=>{live.timeline=props;live.timelineSolo.push([...((props.solo as ReadonlySet<string>|undefined)??[])].sort());return null;})}));
vi.mock('./NativeScriptPanel',()=>({NativeScriptPanel:forwardRef(()=>null)}));
vi.mock('./useTrialSwap',async()=>{const actual=await vi.importActual<typeof import('./useTrialSwap')>('./useTrialSwap');
  return {...actual,useTrialSwap:(options:Parameters<typeof actual.useTrialSwap>[0])=>{const real=actual.useTrialSwap(options);return live.trial?{...real,trial:{assetId:'x',result:{clipIds:[],preview:{assets:[],tracks:[],clips:[]},notes:[]},adopting:false},revert:()=>{}} as unknown as typeof real:real;}};});
vi.mock('./NativeSilenceCutPanel',()=>({NativeSilenceCutPanel:(props:Record<string,unknown>)=>{live.silence=props;return null;}}));
vi.mock('./NativeExportControl',()=>({NativeExportControl:()=>null}));
vi.mock('./NativeTranscribeControl',()=>({NativeTranscribeControl:()=>null}));
vi.mock('../useAutoSave',()=>({useAutoSave:()=>{}}));
vi.mock('../layout/useTheme',()=>({useTheme:()=>({theme:'dark',toggle:()=>{}})}));
vi.mock('../useEditorAgentConnection',()=>({useEditorAgentConnection:()=>({connection:'disconnected'})}));
vi.mock('./useNativeEditorBridge',()=>({useNativeEditorBridge:()=>({bridge:{},busy:false})}));
vi.mock('./useNativeSession',async()=>{
  const {throughServer}=await import('./editing/__fixtures__/lab');
  type Doc=Parameters<typeof throughServer>[0];type Command=Parameters<typeof throughServer>[1];
  const execute=async(command:Command)=>{live.executed++;live.document=throughServer(live.document as Doc,command).after;live.listeners.forEach(l=>l());return true;};
  return {useNativeSession:()=>({state:{sessionId:'test',dirty:false,document:useSyncExternalStore(l=>{live.listeners.add(l);return ()=>{live.listeners.delete(l);};},()=>live.document as Doc)},busy:false,error:null,execute})};
});

/** 文書の音声トラックは a1（主）・a2（音楽）。 */
beforeEach(()=>{
  localStorage.clear();sessionStorage.clear();markEditStyleIntroShown();
  localStorage.setItem('sme-edit-style-v1',JSON.stringify({v:1,style:'track'}));
  sessionStorage.setItem('harness-native-view:lab',JSON.stringify({mode:'edit'}));
  live.document=withMusic(labDocument());live.executed=0;live.timeline={};live.preview={};live.previewSolo=[];live.trial=false;live.silence={};
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({status:'unchanged',autoSaveDefaultEnabled:false})})));
});
afterEach(()=>{cleanup();localStorage.clear();sessionStorage.clear();vi.unstubAllGlobals();vi.clearAllMocks();});
const ids=(value:unknown)=>[...((value as ReadonlySet<string>|undefined)??[])].sort();
const toggle=(trackId:string)=>act(async()=>{(live.timeline.onToggleSolo as (id:string)=>void)(trackId);});
const command=(operation:unknown)=>act(async()=>{await (live.timeline.onCommand as (value:unknown)=>Promise<boolean>)(operation);});

it('S を押すとソロの段がタイムラインとプレビューに渡る。複数可・もう一度押すと外す。文書は変えない（命令を送らない）',async()=>{
  render(<NativeWorkspace projectId="lab"/>);
  const before=live.document;
  expect(ids(live.timeline.solo)).toEqual([]);expect(ids(live.preview.soloTrackIds)).toEqual([]);
  await toggle('a1');await toggle('a2');
  expect(ids(live.timeline.solo)).toEqual(['a1','a2']);expect(ids(live.preview.soloTrackIds)).toEqual(['a1','a2']);
  await toggle('a1');
  expect(ids(live.timeline.solo)).toEqual(['a2']);expect(ids(live.preview.soloTrackIds)).toEqual(['a2']);
  expect(live.executed).toBe(0);expect(live.document).toBe(before);
});
it('仕上げタブへ移るとプレビューへ渡さず、編集タブへ戻った時には外れている（設計 §10・§13-5）',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await toggle('a2');
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'仕上げ'}));});
  expect(ids(live.preview.soloTrackIds)).toEqual([]);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'編集'}));});
  expect(ids(live.timeline.solo)).toEqual([]);expect(ids(live.preview.soloTrackIds)).toEqual([]);
});
it('track と track-only の間では行き来しても残る（どちらも編集タブのトラック配置。2026-11-29 段 5）',async()=>{
  render(<NativeWorkspace projectId="lab"/>);
  await toggle('a2');
  await act(async()=>{saveEditStyle('track-only');});
  expect(ids(live.preview.soloTrackIds)).toEqual(['a2']);
  await act(async()=>{saveEditStyle('track');});
  expect(ids(live.timeline.solo)).toEqual(['a2']);expect(ids(live.preview.soloTrackIds)).toEqual(['a2']);
});
it('消えたトラックはソロから外す（描画ごとの履歴で見る。描画の時点で絞る処理を消しても、効果で外す処理が残れば最後の値は同じになるため）',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await command({type:'add-track',track:{id:'a3',kind:'audio',name:'A3',enabled:true}});
  view.rerender(<NativeWorkspace projectId="lab"/>);
  await toggle('a3');await toggle('a2');
  expect(ids(live.preview.soloTrackIds)).toEqual(['a2','a3']);
  live.previewSolo=[];live.timelineSolo=[];
  await command({type:'remove-track',trackId:'a3'});
  view.rerender(<NativeWorkspace projectId="lab"/>);
  expect(ids(live.timeline.solo)).toEqual(['a2']);expect(ids(live.preview.soloTrackIds)).toEqual(['a2']);
  // 消えた後の全ての描画で、プレビューにもタイムラインにも a3 が渡っていない（途中の描画にも残らない）
  expect(live.previewSolo.length).toBeGreaterThan(0);expect(live.timelineSolo.length).toBeGreaterThan(0);
  expect(live.previewSolo.every(value=>!value.includes('a3'))).toBe(true);expect(live.timelineSolo.every(value=>!value.includes('a3'))).toBe(true);
});
it('ソロの段を消して同じ id の段を足し直すと、その段はソロではない（消えたトラックは集合から外す）',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>),a3={type:'add-track',track:{id:'a3',kind:'audio',name:'A3',enabled:true}},again=()=>view.rerender(<NativeWorkspace projectId="lab"/>);
  await command(a3);again();await toggle('a3');expect(ids(live.timeline.solo)).toEqual(['a3']);
  await command({type:'remove-track',trackId:'a3'});again();expect(ids(live.timeline.solo)).toEqual([]);
  await command(a3);again();expect(ids(live.timeline.solo)).toEqual([]);expect(ids(live.preview.soloTrackIds)).toEqual([]);
});
it('案件を替えたら空にする',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await toggle('a2');
  view.rerender(<NativeWorkspace projectId="lab-2"/>);await act(async()=>{});
  expect(ids(live.timeline.solo)).toEqual([]);expect(ids(live.preview.soloTrackIds)).toEqual([]);
});
it('ソロは保存しない（localStorage にも、片付けの時に書く画面の記録にも残らない）',async()=>{
  render(<NativeWorkspace projectId="lab"/>);
  const stored=()=>Object.keys(localStorage).sort().map(key=>`${key}=${localStorage.getItem(key)}`);
  const before=stored();
  await toggle('a2');
  expect(ids(live.preview.soloTrackIds)).toEqual(['a2']);
  expect(stored()).toEqual(before);
  cleanup();
  expect(sessionStorage.getItem('harness-native-view:lab')??'').not.toContain('"a2"');
});

it('無音カットの試聴中と試し差し替え中は、ソロを立てていてもプレビューへ渡さない（聞く対象の音が欠けない）',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await toggle('a2');
  expect(ids(live.preview.soloTrackIds)).toEqual(['a2']);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'無音カット'}));});
  await act(async()=>{(live.silence.onPreview as (document:unknown,start:number,end:number)=>void)(live.document,0,30);});
  expect(ids(live.preview.soloTrackIds)).toEqual([]);
  await act(async()=>{(live.silence.onPreview as (document:unknown)=>void)(null);});
  expect(ids(live.preview.soloTrackIds)).toEqual(['a2']);
  live.trial=true;view.rerender(<NativeWorkspace projectId="lab"/>);
  expect(ids(live.preview.soloTrackIds)).toEqual([]);
  live.trial=false;view.rerender(<NativeWorkspace projectId="lab"/>);
  expect(ids(live.preview.soloTrackIds)).toEqual(['a2']);
});
it('仕上げタブでは、途中の描画も含めて、ソロが残っていてもプレビューへ渡る値は空',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await toggle('a2');
  live.previewSolo=[];
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'仕上げ'}));});
  expect(live.previewSolo.length).toBeGreaterThan(0);expect(live.previewSolo.every(value=>!value.length)).toBe(true);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'編集'}));});
  await toggle('a2');
  expect(ids(live.preview.soloTrackIds)).toEqual(['a2']);
});
it('案件を替えた最初の描画から、同じ id の段へソロを渡さない',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await toggle('a2');
  live.previewSolo=[];
  view.rerender(<NativeWorkspace projectId="lab-2"/>);await act(async()=>{});
  expect(live.previewSolo.length).toBeGreaterThan(0);expect(live.previewSolo.every(value=>!value.length)).toBe(true);
});

it('無音カットの試聴中と試し差し替え中は、タイムラインへ「ソロを押せない」印を渡す（ソロの状態は残る）。終われば偽に戻る',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await toggle('a2');
  expect(live.timeline.soloDisabled).toBe(false);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'無音カット'}));});
  await act(async()=>{(live.silence.onPreview as (document:unknown,start:number,end:number)=>void)(live.document,0,30);});
  expect(live.timeline.soloDisabled).toBe(true);expect(ids(live.timeline.solo)).toEqual(['a2']);
  await act(async()=>{(live.silence.onPreview as (document:unknown)=>void)(null);});
  expect(live.timeline.soloDisabled).toBe(false);
  live.trial=true;view.rerender(<NativeWorkspace projectId="lab"/>);
  expect(live.timeline.soloDisabled).toBe(true);expect(ids(live.timeline.solo)).toEqual(['a2']);
  live.trial=false;view.rerender(<NativeWorkspace projectId="lab"/>);
  expect(live.timeline.soloDisabled).toBe(false);
});
