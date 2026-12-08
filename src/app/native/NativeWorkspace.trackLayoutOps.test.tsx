/** @vitest-environment jsdom */
// Canvas text measurement is unavailable in this scoped jsdom harness, including module initialization.
vi.hoisted(()=>{HTMLCanvasElement.prototype.getContext=()=>null;});
// src/app/native/NativeWorkspace.trackLayoutOps.test.tsx
import {enableProModeForTest} from './proModeForTest';
import {forwardRef,useImperativeHandle,useSyncExternalStore} from 'react';
import {act,cleanup,fireEvent,render,within} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativeWorkspace} from './NativeWorkspace';
import type {SequenceDocument} from '../../core/sequence/model';
import {buildTrialSwap} from '../../core/sequence/trialSwap';
import type { NativeTimelineMenuTarget } from './NativeTimeline';
import type { MouseEvent as ReactMouseEvent } from 'react';
import type {EditStyle} from '../layout/editStylePref';
import {MOTION_TRACK_NAME} from './library/placement';
import {labDocument,layout,withMusic} from './editing/__fixtures__/lab';

const live=vi.hoisted(()=>({listeners:new Set<()=>void>(),document:undefined as unknown,onFrame:(_frame:number)=>{},timeline:{} as Record<string,unknown>,preview:{} as {timecodeEntry?:boolean;dropFrame?:boolean;programControls?:unknown;releaseSeekFocus?:boolean;onUserSeek?:()=>void;onShuttle?:(key:'j'|'l')=>void},sessionError:null as string|null,refusalMessage:null as string|null,busy:false,executed:0,gate:null as Promise<void>|null}));
const transport=vi.hoisted(()=>({openTimecode:vi.fn(),seek:vi.fn(async(frame:number)=>{live.onFrame(frame);}),seekBy:vi.fn(),pause:vi.fn(),play:vi.fn(),toggle:vi.fn(),stop:vi.fn(),shuttle:vi.fn(),flushManipulation:vi.fn(async()=>true)}));
let sourceTrial=false;
vi.mock('./useTrialSwap',async importOriginal=>{
  const actual=await importOriginal<typeof import('./useTrialSwap')>();
  return {...actual,useTrialSwap:(options:Parameters<typeof actual.useTrialSwap>[0])=>{
    const real=actual.useTrialSwap(options);
    if(!sourceTrial)return real;
    const {projectId,sessionId,document}=options.current;
    if(!document||!sessionId)throw new Error('試し表示の検証に編集中の案件が必要');
    const request={clipId:'music',assetId:'trial-audio',endMode:'loop' as const,generation:1};
    const result=buildTrialSwap(document,request);
    if(!result.ok)throw new Error(result.reason);
    const trial={...request,base:{projectId,sessionId,document},result,adopting:false};
    return {...real,trial,readTrial:()=>trial};
  }};
});
vi.mock('./NativePreview',()=>({NativePreview:forwardRef((props:{onFrame(frame:number):void;timecodeEntry?:boolean;releaseSeekFocus?:boolean},ref)=>{
  live.onFrame=props.onFrame;useImperativeHandle(ref,()=>transport);live.preview=props;return <div aria-label="test monitor"><input aria-label="timecode"/></div>;
})}));
vi.mock('./NativeInspector',()=>({NativeInspector:forwardRef(()=>null)}));
vi.mock('./NativeTimeline',()=>({NativeTimeline:forwardRef<import('./NativeTimeline').NativeTimelineHandle,Record<string,unknown>>((props,ref)=>{live.timeline=props;useImperativeHandle(ref,()=>({flush:async()=>true,restoreCut:async()=>false,fitZoom:()=>{},revealClipRow:()=>{}}));return null;})}));
vi.mock('./NativeScriptPanel',()=>({NativeScriptPanel:forwardRef(()=>null)}));
vi.mock('./NativeExportControl',()=>({NativeExportControl:()=>null}));
vi.mock('./NativeTranscribeControl',()=>({NativeTranscribeControl:()=>null}));
// xterm がキー入力を受ける DOM は、端末内に置かれた textarea。
vi.mock('./aiTerminalDock',()=>({AiTerminalSlot:()=> <textarea aria-label="端末の入力"/>}));
vi.mock('../useAutoSave',()=>({useAutoSave:()=>{}}));
vi.mock('../layout/useTheme',()=>({useTheme:()=>({theme:'dark',toggle:()=>{}})}));
vi.mock('../useEditorAgentConnection',()=>({useEditorAgentConnection:()=>({connection:'disconnected'})}));
vi.mock('./useNativeEditorBridge',()=>({useNativeEditorBridge:()=>({bridge:{},busy:false})}));
// 送られた命令を画面と同じ受け口（editRequest）に通し、Undo 1 回で戻ることも見てから文書へ当てる（試験の合否は当てた後の並びで見る）。
vi.mock('./useNativeSession',async()=>{
  const {throughServer}=await import('./editing/__fixtures__/lab');
  type Doc=Parameters<typeof throughServer>[0];type Command=Parameters<typeof throughServer>[1];
  // 本物の useNativeSession.run と同じ約束: 失敗は quiet が真を返さなければ error に書く。サーバーの拒否は code 付きで届く。
  const execute=async(command:Command,quiet?:(error:unknown)=>boolean)=>{
    live.executed++;
    if(live.gate)await live.gate;   // 命令の応答待ち（試験が解くまで返さない）
    try{const run=throughServer(live.document as Doc,command);if(!run.restoredByOneUndo)throw new Error('Undo 1 回で戻らない');live.document=run.after;live.listeners.forEach(l=>l());return true;}
    catch(error){if(live.refusalMessage!==null&&error instanceof Error)error.message=live.refusalMessage;if(!quiet?.(error))live.sessionError=error instanceof Error?error.message:String(error);return false;}
  };
  // busy は保存・自動保存・命令の応答待ち（本物の useNativeSession.busy）を模す。
  return {useNativeSession:()=>({state:{sessionId:'test',dirty:false,document:useSyncExternalStore(l=>{live.listeners.add(l);return ()=>{live.listeners.delete(l);};},()=>live.document as Doc)},busy:live.busy,error:live.sessionError,execute,readCurrent:()=>({document:live.document as Doc})})};
});

const doc=()=>live.document as SequenceDocument;
const press=(init:KeyboardEventInit,target:EventTarget=document.body)=>act(async()=>{target.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,...init}));});
const playhead=(frame:number)=>act(async()=>{live.onFrame(frame);});
const style=(value:EditStyle)=>(localStorage.setItem('sme-edit-style-v1',JSON.stringify({v:1,style:value})),enableProModeForTest());
/** 仕上げタブで開く（Harness の並びとキー。2026-11-29 段 5 で編集タブの Harness 配置を外した）。 */
const finish=()=>sessionStorage.setItem('harness-native-view:lab',JSON.stringify({mode:'finish'}));
const select=(ids:string[])=>sessionStorage.setItem('harness-native-view:lab',JSON.stringify({mode:'edit',selected:ids}));
beforeEach(()=>{
  localStorage.clear();enableProModeForTest();sessionStorage.clear();style('track');live.document=labDocument();live.sessionError=null;live.refusalMessage=null;live.busy=false;live.executed=0;live.gate=null;sourceTrial=false;
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({status:'unchanged',autoSaveDefaultEnabled:false})})));
});
afterEach(()=>{cleanup();localStorage.clear();sessionStorage.clear();vi.unstubAllGlobals();vi.clearAllMocks();});

it('I・O・: でイン〜アウトが詰まり、再生位置はインへ、印は消える（次の ; は何もしない）',async()=>{
  render(<NativeWorkspace projectId="lab"/>);
  await playhead(60);await press({key:'i',code:'KeyI'});
  await playhead(150);await press({key:'o',code:'KeyO'});
  await press({key:':',code:'Quote'});
  const expected=[[0,60,0],[60,1109,151],[1109,2309,0]];
  expect(layout(doc(),'v1')).toEqual(expected);expect(layout(doc(),'a1')).toEqual(expected);
  expect(transport.seek).toHaveBeenLastCalledWith(60);
  await press({key:';',code:'Semicolon'});
  expect(layout(doc(),'v1')).toEqual(expected);
});
it('⌘K で主トラックを再生位置で切る',async()=>{
  render(<NativeWorkspace projectId="lab"/>);
  await playhead(300);await press({key:'k',code:'KeyK',metaKey:true});
  expect(layout(doc(),'v1')).toEqual([[0,300,0],[300,1200,300],[1200,2400,0]]);
});
it.each(['track','track-only'] as const)('配置 %s でも I・O・: と ⌘K が同じ編集結果になり、Track 用の動きが全部効く（設計 §13-1）',async value=>{
  style(value);render(<NativeWorkspace projectId="lab"/>);
  await playhead(60);await press({key:'i',code:'KeyI'});
  await playhead(150);await press({key:'o',code:'KeyO'});
  await press({key:':',code:'Quote'});
  expect(layout(doc(),'v1')).toEqual([[0,60,0],[60,1109,151],[1109,2309,0]]);
  await playhead(300);await press({key:'k',code:'KeyK',metaKey:true});
  expect(layout(doc(),'v1')).toEqual([[0,60,0],[60,300,151],[300,1109,391],[1109,2309,0]]);
  expect(live.preview.timecodeEntry).toBe(true);expect(live.preview.releaseSeekFocus).toBe(true);
  expect(live.timeline.selectGaps).toBe(true);expect(live.timeline.seekOnClipClick).toBe(false);
  expect(live.timeline.stopAtMediaEnd).toBe(true);expect(live.timeline.followPlayhead).toBe(true);
});
it('Q で頭から再生位置までが詰まり、再生位置はつなぎ目へ',async()=>{
  render(<NativeWorkspace projectId="lab"/>);
  await playhead(1350);await press({key:'q',code:'KeyQ'});
  expect(layout(doc(),'v1')).toEqual([[0,1200,0],[1200,2250,150]]);
  expect(transport.seek).toHaveBeenLastCalledWith(1200);
});
const hold=()=>{let release=()=>{};live.gate=new Promise<void>(resolve=>{release=resolve;});return ()=>act(async()=>{release();await Promise.resolve();});};
it('Q の応答待ちの間に ↓ で動いたら、応答後に再生位置を Q の位置へ戻さない',async()=>{
  render(<NativeWorkspace projectId="lab"/>);
  await playhead(1350);const release=hold();
  await press({key:'q',code:'KeyQ'});
  await press({key:'ArrowDown',code:'ArrowDown'});
  const moved=transport.seek.mock.calls.at(-1)?.[0];
  expect(moved).toBeTypeOf('number');expect(moved).not.toBe(1200);
  await release();
  expect(layout(doc(),'v1')).toEqual([[0,1200,0],[1200,2250,150]]);   // 編集そのものは当たる
  expect(transport.seek.mock.calls.at(-1)?.[0]).toBe(moved);
});
/** 応答待ちの間にキー以外の経路で動かし、応答後も Q の位置（1200）へ戻らないこと。 */
const heldQThenMove=async(move:()=>void|Promise<void>)=>{
  render(<NativeWorkspace projectId="lab"/>);
  await playhead(1350);const release=hold();
  await press({key:'q',code:'KeyQ'});
  await act(async()=>{await move();});
  const before=transport.seek.mock.calls.length;
  await release();
  expect(layout(doc(),'v1')).toEqual([[0,1200,0],[1200,2250,150]]);   // 編集そのものは当たる
  expect(transport.seek.mock.calls.length).toBe(before);              // 応答後に再生位置を動かさない
};
it('Q の応答待ちの間に時間表示・先頭/末尾ボタン・シークバーで動かしたら、応答後に再生位置を戻さない',async()=>{
  await heldQThenMove(()=>{live.preview.onUserSeek?.();});
});
it('Q の応答待ちの間にタイムラインをマウスで動かしたら、応答後に再生位置を戻さない',async()=>{
  await heldQThenMove(()=>{(live.timeline.onSeek as (at:number)=>void)(300);});
});
it('Q の応答待ちの間にトランスポートの J / L ボタンで動かしたら、応答後に再生位置を戻さない',async()=>{
  await heldQThenMove(()=>{live.preview.onShuttle?.('l');});
});
it('Q の応答待ちの間に何も動かさなければ、従来どおり応答後につなぎ目へ動く',async()=>{
  render(<NativeWorkspace projectId="lab"/>);
  await playhead(1350);const release=hold();
  await press({key:'q',code:'KeyQ'});
  expect(transport.seek).not.toHaveBeenCalled();
  await release();
  expect(transport.seek).toHaveBeenLastCalledWith(1200);
});
it('↓ で次のつなぎ目へ移る（文書は変えない）',async()=>{
  render(<NativeWorkspace projectId="lab"/>);
  await playhead(0);await press({key:'ArrowDown',code:'ArrowDown'});
  expect(transport.seek).toHaveBeenLastCalledWith(1200);
  expect(layout(doc(),'v1')).toEqual(layout(labDocument(),'v1'));
});
it('選んだクリップを ⌫ で消すと隙間が残る',async()=>{
  select(['b-v']);render(<NativeWorkspace projectId="lab"/>);
  await press({key:'Backspace',code:'Backspace'});
  expect(layout(doc(),'v1')).toEqual([[0,1200,0]]);expect(layout(doc(),'a1')).toEqual([[0,1200,0]]);
  expect(doc().sequenceEndFrame).toBe(2400);
});
it('選んだクリップを ⌥⌫ で消すと詰まる',async()=>{
  select(['b-v']);render(<NativeWorkspace projectId="lab"/>);
  await press({key:'Backspace',code:'Backspace',altKey:true});
  expect(layout(doc(),'v1')).toEqual([[0,1200,0]]);expect(doc().sequenceEndFrame).toBe(1200);
});
it('B で詰めて調整、N でつなぎ目を動かす の工具になる',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  const radio=(name:string)=>within(view.getByRole('radiogroup',{name:'工具'})).getByRole('radio',{name});
  await press({key:'b',code:'KeyB'});expect(radio('詰めて調整').getAttribute('aria-checked')).toBe('true');
  await press({key:'n',code:'KeyN'});expect(radio('つなぎ目を動かす').getAttribute('aria-checked')).toBe('true');
});
it('仕上げタブでは I・O・: も ; も何もせず、工具帯に Track の工具が出ない',async()=>{
  finish();const view=render(<NativeWorkspace projectId="lab"/>);
  await playhead(60);await press({key:'i',code:'KeyI'});await playhead(150);await press({key:'o',code:'KeyO'});
  await press({key:':',code:'Quote'});await press({key:';',code:'Semicolon'});
  expect(layout(doc(),'v1')).toEqual(layout(labDocument(),'v1'));
  expect(within(view.getByRole('radiogroup',{name:'工具'})).queryByRole('radio',{name:'詰めて調整'})).toBeNull();
});
/** 場面フェード（100〜160）を含む範囲を I(60)・O(150)・: で抽出する。受け口が code 付きで断る。 */
const extractOverFade=async()=>{await playhead(60);await press({key:'i',code:'KeyI'});await playhead(150);await press({key:'o',code:'KeyO'});await press({key:':',code:'Quote'});};
const withFade=()=>{
  const base=labDocument();
  live.document={...base,tracks:[...base.tracks,{id:'color',kind:'visual',name:'色',enabled:true}],
    clips:[...base.clips,{id:'fade',trackId:'color',name:'冒頭',startFrame:100,durationFrames:60,clock:{offset:{num:0,den:1},rate:{num:1,den:1},duration:{num:60,den:1}},content:{kind:'scene-fade',color:'#000000',phase:'head'}}]};
  return base;
};
it('場面フェードを含む範囲の抽出が断られたら、サーバーの文言をそのまま通知に出し、共有のエラー欄には出さない',async()=>{
  const base=withFade();
  const view=render(<NativeWorkspace projectId="lab"/>);
  await extractOverFade();
  expect(layout(doc(),'v1')).toEqual(layout(base,'v1'));expect(layout(doc(),'color')).toEqual([[100,160,-1]]);
  expect(view.getByRole('alert').textContent).toContain('場面フェードを含む範囲は先にフェードを解除してください');
  expect(view.getByRole('alert').textContent).not.toContain('転換の途中ではこの操作');
  expect(live.sessionError).toBeNull();
});
it('通知の文言を持たない拒否（message が空）のときだけ汎用の文を出す',async()=>{
  withFade();
  const view=render(<NativeWorkspace projectId="lab"/>);
  live.refusalMessage='';
  await extractOverFade();
  expect(view.getByRole('alert').textContent).toContain('転換や場面フェードの途中ではこの操作はできません');
  expect(live.sessionError).toBeNull();
});
it('リップル工具のあいだだけ NativeTimeline の ripple が真（つなぎ目を動かす・選択では偽）',async()=>{
  sessionStorage.setItem('harness-native-view:lab',JSON.stringify({mode:'edit',ripple:false}));
  render(<NativeWorkspace projectId="lab"/>);
  expect(live.timeline.ripple).toBe(false);
  await press({key:'b',code:'KeyB'});expect(live.timeline.tool).toBe('ripple');expect(live.timeline.ripple).toBe(true);
  await press({key:'n',code:'KeyN'});expect(live.timeline.tool).toBe('roll');expect(live.timeline.ripple).toBe(false);
});
it('時間表示の入力欄にフォーカスがある間は、キーをグローバルショートカットに奪われない',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  const input=view.getByLabelText('timecode');input.focus();
  await playhead(300);
  await press({key:'k',code:'KeyK',metaKey:true},input);await press({key:'b',code:'KeyB'},input);await press({key:' ',code:'Space'},input);
  expect(layout(doc(),'v1')).toEqual(layout(labDocument(),'v1'));expect(live.timeline.tool).toBe('select');expect(transport.toggle).not.toHaveBeenCalled();
  await press({key:'k',code:'KeyK',metaKey:true});
  expect(layout(doc(),'v1')).toEqual([[0,300,0],[300,1200,300],[1200,2400,0]]);
});

it.each(['文字欄','ターミナル'] as const)('%s のフォーカス中は段 1b のキーを横取りしない',async focus=>{
  select(['a-v']);
  const view=render(<NativeWorkspace projectId="lab"/>);
  await playhead(2500);
  // フォーカスの外でコピーを成立させ、貼り付けも抜け道にできる状態で試す。
  const copy=new KeyboardEvent('keydown',{key:'c',code:'KeyC',metaKey:true,bubbles:true,cancelable:true});
  await act(async()=>{document.body.dispatchEvent(copy);});
  expect(copy.defaultPrevented).toBe(true);
  if(focus==='ターミナル'){
    await act(async()=>{fireEvent.click(view.getByRole('button',{name:'AI に頼む'}));});
  }
  const field=view.getByRole('textbox',{name:focus==='文字欄'?'timecode':'端末の入力'});
  field.focus();
  expect(document.activeElement).toBe(field);
  const before=doc(), selection=live.timeline.selected;
  const keys:KeyboardEventInit[]=[
    {key:'m',code:'KeyM'}, {key:',',code:'Comma'}, {key:'.',code:'Period'},
    ...['a','c','x','v'].map(key=>({key,code:'Key'+key.toUpperCase(),metaKey:true})),
    ...['ArrowLeft','ArrowRight'].map(key=>({key,code:key,metaKey:true})),
  ];
  for(const key of keys){
    const event=new KeyboardEvent('keydown',{...key,bubbles:true,cancelable:true});
    await act(async()=>{field.dispatchEvent(event);});
    expect(event.defaultPrevented,key.code).toBe(false);
    expect(live.timeline.selected,key.code).toEqual(selection);
    expect(doc(),key.code).toBe(before);
  }
  expect(live.executed).toBe(0);
});
it('時間表示の入力は編集タブで有効',async()=>{
  render(<NativeWorkspace projectId="lab"/>);expect(live.preview.timecodeEntry).toBe(true);
});
it('時間表示の入力は確認・仕上げタブでは Track 配置でも無効',async()=>{
  for(const mode of ['review','finish']){
    sessionStorage.setItem('harness-native-view:lab',JSON.stringify({mode}));
    render(<NativeWorkspace projectId="lab"/>);expect(live.preview.timecodeEntry).toBe(false);cleanup();
  }
});
it('編集タブで打った印は、仕上げタブへ移ると帯ごと消える',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await playhead(60);await press({key:'i',code:'KeyI'});await playhead(150);await press({key:'o',code:'KeyO'});
  expect(live.timeline.inOut).toEqual({startFrame:60,endFrame:151});
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'仕上げ'}));});
  expect(live.timeline.inOut).toBeNull();
});
it('保存・命令の応答待ち（busy）の間も、文書を変えない I・O・⇧I・↑↓・ズームは効く',async()=>{
  live.busy=true;render(<NativeWorkspace projectId="lab"/>);
  await playhead(60);await press({key:'i',code:'KeyI'});
  await playhead(150);await press({key:'o',code:'KeyO'});
  expect(live.timeline.inOut).toEqual({startFrame:60,endFrame:151});
  await press({key:'I',code:'KeyI',shiftKey:true});expect(transport.seek).toHaveBeenLastCalledWith(60);
  await press({key:'ArrowDown',code:'ArrowDown'});expect(transport.seek).toHaveBeenLastCalledWith(1200);
  await press({key:'ArrowUp',code:'ArrowUp'});expect(transport.seek).toHaveBeenLastCalledWith(0);
  const before=live.timeline.zoom as number;
  await press({key:'=',code:'Equal'});expect(live.timeline.zoom).toBe(before*2);
  await press({key:'-',code:'Minus'});expect(live.timeline.zoom).toBe(before);
  expect(live.executed).toBe(0);expect(layout(doc(),'v1')).toEqual(layout(labDocument(),'v1'));
});
it('busy の間の ; と : は送らない。busy が解けた後の : は busy の間に打ったイン〜アウトだけを詰める',async()=>{
  live.busy=true;const view=render(<NativeWorkspace projectId="lab"/>);
  await playhead(60);await press({key:'i',code:'KeyI'});await playhead(150);await press({key:'o',code:'KeyO'});
  await press({key:';',code:'Semicolon'});await press({key:':',code:'Quote'});
  expect(live.executed).toBe(0);expect(layout(doc(),'v1')).toEqual(layout(labDocument(),'v1'));
  live.busy=false;view.rerender(<NativeWorkspace projectId="lab"/>);
  await press({key:':',code:'Quote'});
  expect(layout(doc(),'v1')).toEqual([[0,60,0],[60,1109,151],[1109,2309,0]]);
});
it('編集のキーは押しっぱなしの自動連打（repeat）では実行しない（W を押し続けても後ろのクリップを次々に消さない）',async()=>{
  render(<NativeWorkspace projectId="lab"/>);
  await playhead(1050);await press({key:'w',code:'KeyW'});
  const once=layout(doc(),'v1');expect(once).not.toEqual(layout(labDocument(),'v1'));expect(live.executed).toBe(1);
  const repeated=new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'w',code:'KeyW',repeat:true});
  await act(async()=>{document.body.dispatchEvent(repeated);});
  await press({key:'w',code:'KeyW',repeat:true});
  expect(repeated.defaultPrevented).toBe(true);expect(live.executed).toBe(1);expect(layout(doc(),'v1')).toEqual(once);
});
const pickGap=()=>act(async()=>{(live.timeline.onRange as (range:unknown)=>void)({startFrame:60,endFrame:151,trackId:'v1',gap:true});});
it('隙間を選んだまま仕上げタブへ移ると隙間の選択は消え、⌫ で全トラックを詰めない',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await pickGap();expect(live.timeline.range).toMatchObject({gap:true});
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'仕上げ'}));});
  expect(live.timeline.range).toBeNull();
  await press({key:'Backspace',code:'Backspace'});
  expect(live.executed).toBe(0);expect(layout(doc(),'v1')).toEqual(layout(labDocument(),'v1'));
});
it('なぞった範囲（隙間ではない）は仕上げタブへ移っても残る',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await act(async()=>{(live.timeline.onRange as (range:unknown)=>void)({startFrame:60,endFrame:151,trackId:'v1'});});
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'仕上げ'}));});
  expect(live.timeline.range).toEqual({startFrame:60,endFrame:151,trackId:'v1'});
});
it('隙間の選択では文字起こしの「選択したことばをカット」を押せない（なぞった範囲では押せる）',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await act(async()=>{fireEvent.click(view.getByRole('tab',{name:'字幕一覧'}));});
  const button=()=>view.getByRole('button',{name:'選択したことばをカット'}) as HTMLButtonElement;
  await pickGap();expect(button().disabled).toBe(true);
  await act(async()=>{(live.timeline.onRange as (range:unknown)=>void)({startFrame:60,endFrame:151,trackId:'v1'});});
  expect(button().disabled).toBe(false);
});
it('Track 配置の編集タブでは、端のドラッグを詰めるのは詰めて調整の工具の時だけ（選択工具は「詰める」の記憶に従わない）。「詰める」の切替は出さない',async()=>{
  sessionStorage.setItem('harness-native-view:lab',JSON.stringify({mode:'edit',ripple:true}));
  const view=render(<NativeWorkspace projectId="lab"/>);
  expect(live.timeline.tool).toBe('select');expect(live.timeline.ripple).toBe(false);
  expect(view.queryByRole('button',{name:'詰める'})).toBeNull();
  await press({key:'b',code:'KeyB'});expect(live.timeline.ripple).toBe(true);
  await press({key:'v',code:'KeyV'});expect(live.timeline.ripple).toBe(false);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'仕上げ'}));});
  expect(live.timeline.ripple).toBe(true);expect(view.getByRole('button',{name:'詰める'})).toBeTruthy();
});
it('別のウィンドウでキー設定を変えると（storage イベント）、開いている画面の割り当てもすぐ読み直す',async()=>{
  render(<NativeWorkspace projectId="lab"/>);
  const prefs={overrides:{review:{},edit:{},finish:{}},trackEdit:{'mark-in':['M']}};
  await act(async()=>{localStorage.setItem('sme-keymap-v1',JSON.stringify(prefs));window.dispatchEvent(new StorageEvent('storage',{key:'sme-keymap-v1'}));});
  await playhead(60);await press({key:'m',code:'KeyM'});
  expect(live.timeline.inOut).toMatchObject({startFrame:60});
});
it('Track 配置でも仕上げタブの R は従来どおり「詰める」を切り替える',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'仕上げ'}));});
  const toggle=()=>view.getByRole('button',{name:'詰める'});
  const before=toggle().getAttribute('aria-pressed');
  await press({key:'r',code:'KeyR'});
  expect(toggle().getAttribute('aria-pressed')).not.toBe(before);
});
it('シークバーをマウスで離した時にフォーカスを外すのは編集タブだけ（確認・仕上げタブは従来どおり）',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  expect(live.preview.releaseSeekFocus).toBe(true);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'仕上げ'}));});
  expect(live.preview.releaseSeekFocus).toBe(false);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'確認'}));});
  expect(live.preview.releaseSeekFocus).toBe(false);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'編集'}));});
  expect(live.preview.releaseSeekFocus).toBe(true);
});

it('シーケンスのマーカーはメモと時刻を文書に保存し、取り消しの入口と同じ命令を使う', async () => {
  const view = render(<NativeWorkspace projectId="lab"/>);
  await playhead(60);
  const toolbar = within(view.container.querySelector<HTMLElement>('.native-timeline-toolbar')!);
  fireEvent.click(toolbar.getByRole('button', {name:'マーカーを追加'}));
  const dialog = within(view.getByRole('dialog',{name:'シーケンスのマーカー'}));
  fireEvent.change(dialog.getByRole('textbox',{name:'マーカーのメモ'}),{target:{value:'つなぎを確認'}});
  await act(async () => { fireEvent.click(dialog.getByRole('button',{name:'追加'})); });
  expect(doc().editNotes).toEqual([expect.objectContaining({text:'つなぎを確認',frame:60})]);
  expect(dialog.getByRole('button',{name:/^60 fr · つなぎを確認$/})).toBeTruthy();
});

it('編集タブのマーカーを書き直し、削除できる', async () => {
  const view = render(<NativeWorkspace projectId="lab"/>);
  await playhead(60);
  const toolbar = within(view.container.querySelector<HTMLElement>('.native-timeline-toolbar')!);
  fireEvent.click(toolbar.getByRole('button',{name:'マーカーを追加'}));
  const dialog = within(view.getByRole('dialog',{name:'シーケンスのマーカー'}));
  expect(dialog.getByText('仕上げタブの編集指示にも出ます')).toBeTruthy();
  fireEvent.change(dialog.getByRole('textbox',{name:'マーカーのメモ'}),{target:{value:'声を確認'}});
  await act(async () => { fireEvent.click(dialog.getByRole('button',{name:'追加'})); });
  fireEvent.click(dialog.getByRole('button',{name:'声を確認を書き直す'}));
  fireEvent.change(dialog.getByRole('textbox',{name:'書き直すメモ'}),{target:{value:'音量を確認'}});
  await act(async () => { fireEvent.click(dialog.getByRole('button',{name:'更新'})); });
  expect(doc().editNotes).toEqual([expect.objectContaining({text:'音量を確認',frame:60,version:2})]);
  await act(async () => { fireEvent.click(dialog.getByRole('button',{name:'音量を確認を削除'})); });
  expect(doc().editNotes ?? []).toEqual([]);
});

it.each([false,true])('上限で追加を止め、編集ロック中だけ既存のメモの変更も止める（%s）', async locked => {
  const at = '2026-11-19T00:00:00.000Z';
  live.document = {...doc(), editNotes:Array.from({length:500}, (_, index) => ({
    id:'mark-'+index,text:'メモ'+index,frame:60,createdAt:at,updatedAt:at,version:1,status:'open',resolution:'frame-only',
  }))};
  live.busy = locked;
  const view = render(<NativeWorkspace projectId="lab"/>);
  await playhead(60);
  const toolbar = within(view.container.querySelector<HTMLElement>('.native-timeline-toolbar')!);
  fireEvent.click(toolbar.getByRole('button',{name:'マーカーを追加'}));
  const dialog = within(view.getByRole('dialog',{name:'シーケンスのマーカー'}));
  fireEvent.change(dialog.getByRole('textbox',{name:'マーカーのメモ'}),{target:{value:'上限の次'}});
  expect((dialog.getByRole('button',{name:'追加'}) as HTMLButtonElement).disabled).toBe(true);
  expect(dialog.getByText(/上限の500件/)).toBeTruthy();
  expect((dialog.getByRole('button',{name:'メモ0を書き直す'}) as HTMLButtonElement).disabled).toBe(locked);
  expect((dialog.getByRole('button',{name:'メモ0を削除'}) as HTMLButtonElement).disabled).toBe(locked);
  expect(live.executed).toBe(0);
});

it('Track 配置は未実装ボタンと空の素材表示欄を出さず、実装済みの操作を残す', () => {
  const view = render(<NativeWorkspace projectId="lab"/>);
  const toolbar = within(view.container.querySelector<HTMLElement>('.native-timeline-toolbar')!);
  expect(view.container.querySelectorAll('button[data-preparing]')).toHaveLength(0);
  expect(view.container.querySelector('[aria-label="素材プレビューの表示"]')).toBeNull();
  expect(toolbar.getByText('シーケンス')).toBeTruthy();
  expect(toolbar.getByRole('button',{name:'マーカーを追加'})).toBeTruthy();
  expect(view.getByRole('radio',{name:'手のひら'})).toBeTruthy();
  expect(view.container.querySelector('[aria-label="素材プレビューの操作"]')).toBeTruthy();
  expect(view.container.querySelector('[data-native-toast-announcement]')?.getAttribute('aria-live')).toBe('polite');
});

it('素材操作の別のボタンに焦点があっても Space は再生に届く', async () => {
  const view = render(<NativeWorkspace projectId="lab"/>);
  const other = view.container.querySelector<HTMLButtonElement>('.native-source-transport [aria-label="ボタンの並びを設定"]')!;
  expect(other).toBeTruthy();
  other.focus();
  await press({key:' ',code:'Space'},other);
  expect(transport.toggle).toHaveBeenCalledTimes(1);
});

it.each(['busy','trial'] as const)('素材の挿入・上書きを止める時は素材の再生を止めず、理由を出す (%s)', async lock=>{
  live.busy=lock==='busy';
  sourceTrial=lock==='trial';
  if(sourceTrial){
    const trialDocument=withMusic(doc());
    const { streams, ...asset }=trialDocument.assets.find(asset=>asset.id==='clipB')!;
    trialDocument.assets.push({...asset,id:'trial-audio',name:'候補曲',file:'trial-audio.m4a',streams:streams.filter(stream=>stream.kind==='audio')});
    live.document=trialDocument;
    select(['music']);
  }
  const pause=vi.spyOn(HTMLMediaElement.prototype,'pause').mockImplementation(()=>{});
  const view=render(<NativeWorkspace projectId="lab"/>);
  fireEvent.click(view.getByRole('tab',{name:'素材'}));
  fireEvent.click(view.container.querySelector('.native-asset-row button.native-asset')!);
  fireEvent.click(view.getByRole('button',{name:'素材を確認'}));
  const video=view.container.querySelector('.native-edit-source video')!;
  expect(video).toBeTruthy();
  Object.defineProperty(video,'duration',{value:40,configurable:true});
  fireEvent.loadedMetadata(video);
  try {
    pause.mockClear();
    for(const [command,key,code] of [['インサート',',','Comma'],['上書き','.','Period']]){
      await press({key,code});
      expect(view.container.textContent).toContain(lock==='busy'?'処理が終わってから':'試し表示中は編集できません');
      fireEvent.click(view.getByRole('button',{name:command}));
    }
    expect(pause).not.toHaveBeenCalled();
    expect(live.executed).toBe(0);
  } finally { cleanup(); pause.mockRestore(); }
});


it('編集ロック中は空きのある案件でもマーカーの追加を送らない', async () => {
  live.busy = true;
  const view = render(<NativeWorkspace projectId="lab"/>);
  await playhead(60);
  const toolbar = within(view.container.querySelector<HTMLElement>('.native-timeline-toolbar')!);
  fireEvent.click(toolbar.getByRole('button',{name:'マーカーを追加'}));
  const dialog = within(view.getByRole('dialog',{name:'シーケンスのマーカー'}));
  fireEvent.change(dialog.getByRole('textbox',{name:'マーカーのメモ'}),{target:{value:'編集待ち'}});
  const add = dialog.getByRole('button',{name:'追加'}) as HTMLButtonElement;
  expect(add.disabled).toBe(true);
  fireEvent.submit(add.form!);
  expect(live.executed).toBe(0);
});

it('M writes the existing sequence note at the playhead and Shift+M / Cmd+Shift+M visit its neighbors', async () => {
  const view = render(<NativeWorkspace projectId="lab"/>);
  await playhead(60);
  await press({key:'m',code:'KeyM'});
  await playhead(90);
  await press({key:'m',code:'KeyM'});
  expect(doc().editNotes?.map(note=>[note.frame,note.text])).toEqual([[60,'マーカー'],[90,'マーカー']]);
  await press({key:'M',code:'KeyM',metaKey:true,shiftKey:true});
  expect(transport.seek).toHaveBeenLastCalledWith(60);
  await press({key:'M',code:'KeyM',shiftKey:true});
  expect(transport.seek).toHaveBeenLastCalledWith(90);
  await press({key:'m',code:'KeyM'});
  expect(doc().editNotes).toHaveLength(2);
  expect(view.getByRole('dialog',{name:'シーケンスのマーカー'})).toBeTruthy();
});

it('Alt+M deletes a single new marker and leaves editing notes and ambiguous frames intact', async () => {
  const at = '2026-11-21T00:00:00.000Z';
  const base = { createdAt: at, updatedAt: at, version: 1, status: 'open', resolution: 'frame-only' } as const;
  live.document = { ...doc(), markerNoteIds:['marker'], editNotes: [
    { ...base, id: 'note', text: '仕上げの指示', frame: 80 },
    { ...base, id: 'marker', text: 'マーカー', frame: 100 },
    { ...base, id: 'other', text: '編集メモ', frame: 100 },
  ] };
  const view = render(<NativeWorkspace projectId="lab"/>);
  const remove = () => press({ key: 'm', code: 'KeyM', altKey: true });
  await playhead(60);
  await press({ key: 'm', code: 'KeyM' });
  expect(doc().markerNoteIds).toContain(doc().editNotes?.find(note=>note.frame===60)?.id);
  await remove();
  expect(doc().editNotes?.map(note => note.id)).toEqual(['note', 'marker', 'other']);
  await playhead(80);
  await remove();
  expect(view.getByText(/このコマではマーカーと編集メモを見分けられません/)).toBeTruthy();
  await playhead(100);
  await remove();
  expect(doc().editNotes?.map(note => note.id)).toEqual(['note', 'marker', 'other']);
  expect(view.getByText(/このコマに複数のマーカーや編集メモがあります/)).toBeTruthy();
});

it('moves selected clips by one or five frames without seeking', async () => {
  select(['b-v']);
  render(<NativeWorkspace projectId="lab"/>);
  await playhead(70);
  for (const [key, shiftKey, at] of [
    ['ArrowRight', false, 1201], ['ArrowRight', true, 1206],
    ['ArrowLeft', false, 1205], ['ArrowLeft', true, 1200],
  ] as const) {
    await press({key,code:key,metaKey:true,shiftKey});
    for (const clip of doc().clips.filter(item=>item.id==='b-v'||item.id==='b-a')) expect(clip.startFrame).toBe(at);
  }
  expect(transport.seek).not.toHaveBeenCalled();
  expect(live.executed).toBe(4);
});

it('Cmd+A selects the timeline clips without seeking or changing the document', async () => {
  select(['a-v']);render(<NativeWorkspace projectId="lab"/>);
  const before=doc();
  await press({key:'a',code:'KeyA',metaKey:true});
  expect(live.timeline.selected).toEqual(before.clips.map(clip=>clip.id));
  expect(doc()).toBe(before);
  expect(transport.seek).not.toHaveBeenCalled();
});

const timelineContext = (target: NativeTimelineMenuTarget) => act(() => {
  const event = new MouseEvent('contextmenu',{clientX:220,clientY:100,cancelable:true});
  (live.timeline.onEditContextMenu as (event: ReactMouseEvent<HTMLElement>, target: NativeTimelineMenuTarget) => void)(
    event as unknown as ReactMouseEvent<HTMLElement>,target);
  expect(event.defaultPrevented).toBe(true);
});

it('copies the clip under the menu, then pastes at the clicked empty frame', async () => {
  select(['a-v']);
  live.document={...doc(),sequenceEndFrame:5000};
  const view=render(<NativeWorkspace projectId="lab"/>);
  timelineContext({kind:'clip',id:'b-v',frame:1210});
  const menu=within(view.getByRole('menu',{name:'クリップの操作'}));
  expect(menu.getByRole('menuitem',{name:'ここに貼り付ける'})).toHaveProperty('disabled',true);
  fireEvent.click(menu.getByRole('menuitem',{name:'コピーする'}));
  expect(live.timeline.selected).toEqual(['a-v']);
  timelineContext({kind:'empty',trackId:'v1',frame:2500});
  await act(async()=>fireEvent.click(view.getByRole('menuitem',{name:'ここに貼り付ける'})));
  expect(doc().clips.find(item=>item.startFrame===2500)?.content).toEqual(doc().clips.find(item=>item.id==='b-v')?.content);
});

it('adds a ruler marker at the press position without moving the playhead', async () => {
  const view=render(<NativeWorkspace projectId="lab"/>);
  await playhead(75);
  timelineContext({kind:'ruler',frame:60});
  await act(async()=>fireEvent.click(view.getByRole('menuitem',{name:'ここにマーカーを付ける'})));
  expect(doc().editNotes?.map(note=>note.frame)).toEqual([60]);
  expect(transport.seek).not.toHaveBeenCalled();
});

it('disables both delete options when any selected track is locked and blocks changes while busy', async () => {
  const view=render(<NativeWorkspace projectId="lab"/>);
  act(()=> (live.timeline.onToggleLock as (id:string)=>void)('a1'));
  await act(async()=> (live.timeline.onSelect as (ids:string[])=>void)(['a-v','a-a']));
  timelineContext({kind:'clip',id:'a-v',frame:120});
  for (const name of ['隙間を残して削除','後ろを詰めて削除'])
    expect(view.getByRole('menuitem',{name})).toHaveProperty('disabled',true);
  expect(view.getByRole('menuitem',{name:'コピーする'})).toHaveProperty('disabled',false);
  live.busy=true;
  view.rerender(<NativeWorkspace projectId="lab"/>);
  expect(view.getByRole('menuitem',{name:'クリップ名を変更'})).toHaveProperty('disabled',true);
  expect(live.executed).toBe(0);
});

it('closes the context menu for Escape and on project switch', async () => {
  const view=render(<NativeWorkspace projectId="lab"/>);
  timelineContext({kind:'clip',id:'a-v',frame:120});
  fireEvent.keyDown(document.activeElement!,{key:'Escape'});
  expect(view.queryByRole('menu')).toBeNull();
  timelineContext({kind:'clip',id:'a-v',frame:120});
  view.rerender(<NativeWorkspace projectId="other"/>);
  expect(view.queryByRole('menu')).toBeNull();
});

it('does not expose source edit or program export menus in review mode', async () => {
  sessionStorage.setItem('harness-native-view:lab',JSON.stringify({mode:'review'}));
  const view=render(<NativeWorkspace projectId="lab"/>);
  fireEvent.click(view.getByRole('tab',{name:'素材'}));
  const row=view.container.querySelector('[data-native-asset-id]')!;
  // O11: 素材の行の右クリックは素材のメニュー（置く・外す・ゴミ箱）だけで、素材プレビューの挿入・上書きは出さない。
  fireEvent.contextMenu(row);
  expect(live.preview.programControls).toBeUndefined();
  expect(view.queryByRole('menuitem',{name:'再生位置に挿入する'})).toBeNull();
  expect(view.queryByRole('menuitem',{name:'再生位置から上書きする'})).toBeNull();
  fireEvent.keyDown(view.getByRole('menu'),{key:'Escape'});
  await press({key:',',code:'Comma'});
  expect(live.executed).toBe(0);
});

it('leaves the default context event alone when a dialog is open', async () => {
  select(['a-v']);
  const view=render(<NativeWorkspace projectId="lab"/>);
  await press({key:'r',code:'KeyR',metaKey:true});
  expect(view.getByRole('dialog',{name:'クリップの速度と長さ'})).toBeTruthy();
  const event=new MouseEvent('contextmenu',{cancelable:true,clientX:160,clientY:310});
  act(()=> (live.timeline.onEditContextMenu as (event:ReactMouseEvent<HTMLElement>,target:NativeTimelineMenuTarget)=>void)(
    event as unknown as ReactMouseEvent<HTMLElement>,{kind:'clip',id:'a-v',frame:120}));
  expect(event.defaultPrevented).toBe(false);
  expect(view.queryByRole('menu')).toBeNull();
});

it('inherits a label on the right fragment, duplicate and pasted copy', async () => {
  live.document={...doc(),sequenceEndFrame:7500};
  const view=render(<NativeWorkspace projectId="lab"/>);
  timelineContext({kind:'clip',id:'b-v',frame:1800});
  fireEvent.click(view.getByRole('menuitem',{name:'ラベル色を選ぶ'}));
  await act(async()=>fireEvent.click(view.getByRole('menuitemradio',{name:'青緑'})));
  timelineContext({kind:'clip',id:'b-v',frame:1800});
  await act(async()=>fireEvent.click(view.getByRole('menuitem',{name:'ここで分割する'})));
  const fragment=doc().clips.find(clip=>clip.trackId==='v1' && clip.startFrame===1800)!;
  expect(fragment.labelColor).toBe('teal');
  timelineContext({kind:'clip',id:fragment.id,frame:1850});
  await act(async()=>fireEvent.click(view.getByRole('menuitem',{name:'直後に複製する'})));
  const duplicate=doc().clips.find(clip=>clip.trackId==='v1' && clip.startFrame===2400)!;
  expect(duplicate.labelColor).toBe('teal');
  await press({key:'c',code:'KeyC',metaKey:true});
  await playhead(3650);
  await press({key:'v',code:'KeyV',metaKey:true});
  const paste=doc().clips.find(clip=>clip.trackId==='v1' && clip.startFrame===3650)!;
  expect(paste.labelColor).toBe('teal');
});

it('saves the label only on the clicked clip and can remove it', async () => {
  const view=render(<NativeWorkspace projectId="lab"/>);
  timelineContext({kind:'clip',id:'a-v',frame:60});
  fireEvent.click(view.getByRole('menuitem',{name:'ラベル色を選ぶ'}));
  const menu=within(view.getByRole('menu',{name:'クリップのラベル色'}));
  expect(menu.getAllByRole('menuitemradio')).toHaveLength(9);
  await act(async()=>fireEvent.click(menu.getByRole('menuitemradio',{name:'青緑'})));
  expect(doc().clips.filter(clip=>clip.labelColor).map(clip=>[clip.id,clip.labelColor])).toEqual([['a-v','teal']]);
  expect(live.executed).toBe(1);
  timelineContext({kind:'clip',id:'a-v',frame:60});
  fireEvent.click(view.getByRole('menuitem',{name:'ラベル色を選ぶ'}));
  await act(async()=>fireEvent.click(view.getByRole('menuitemradio',{name:'トラックの色に戻す'})));
  expect(doc().clips.some(clip=>clip.labelColor)).toBe(false);
});

it('disables from the menu and enables with Shift+E through the server command', async () => {
  select(['a-v']);
  const view=render(<NativeWorkspace projectId="lab"/>);
  timelineContext({kind:'clip',id:'a-v',frame:100});
  await act(async()=>fireEvent.click(view.getByRole('menuitem',{name:'無効にする'})));
  expect(doc().clips.find(clip=>clip.id==='a-v')?.enabled).toBe(false);
  expect(doc().clips.find(clip=>clip.id==='a-a')?.enabled).toBeUndefined();
  await press({key:'E',code:'KeyE',shiftKey:true});
  expect(doc().clips.find(clip=>clip.id==='a-v')?.enabled).toBeUndefined();
});

it('saves and removes an edit group without changing the AV links', async () => {
  select(['a-v','b-v']);
  const view=render(<NativeWorkspace projectId="lab"/>);
  timelineContext({kind:'clip',id:'a-v',frame:100});
  await act(async()=>fireEvent.click(view.getByRole('menuitem',{name:'グループにする'})));
  const a=doc().clips.find(clip=>clip.id==='a-v')!, b=doc().clips.find(clip=>clip.id==='b-v')!;
  expect(a.editGroupId).toBeTruthy(); expect(a.editGroupId).toBe(b.editGroupId);
  expect(a.linkGroupId).toBe('link-a');
  timelineContext({kind:'clip',id:'a-v',frame:100});
  await act(async()=>fireEvent.click(view.getByRole('menuitem',{name:'グループを解除する'})));
  expect(doc().clips.some(clip=>clip.editGroupId)).toBe(false);
});

it('groups and ungroups the current selection with the captured default shortcuts', async () => {
  select(['a-v','b-v']);
  render(<NativeWorkspace projectId="lab"/>);
  await press({key:'g',code:'KeyG',metaKey:true});
  const group = doc().clips.find(clip=>clip.id==='a-v')?.editGroupId;
  expect(group).toBeTruthy();
  expect(doc().clips.filter(clip=>clip.editGroupId===group).map(clip=>clip.id)).toEqual(['a-v','b-v']);
  await press({key:'G',code:'KeyG',metaKey:true,shiftKey:true});
  expect(doc().clips.some(clip=>clip.editGroupId)).toBe(false);
  expect(doc().clips.find(clip=>clip.id==='a-a')?.linkGroupId).toBe('link-a');
});

it('opens the selected clips attribute dialog with the captured paste-attributes shortcut', async () => {
  select(['a-v']);
  const view=render(<NativeWorkspace projectId="lab"/>);
  await press({key:'c',code:'KeyC',metaKey:true});
  await press({key:'v',code:'KeyV',metaKey:true,altKey:true});
  expect(view.getByRole('dialog',{name:'クリップ属性を貼り付ける'})).toBeTruthy();
  expect(live.executed).toBe(0);
});

it.each([['6','ミキサー'],['7','エフェクト']])('focuses the %s panel from the keyboard', async (digit, label) => {
  const view=render(<NativeWorkspace projectId="lab"/>);
  const tab=view.getByRole('tab',{name:label});
  await press({key:digit,code:`Digit${digit}`,shiftKey:true});
  expect(tab.getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(tab);
});

it.each([false,true])('opens a new material folder from the default shortcut (already in materials: %s)', async (materialsOpen) => {
  const view=render(<NativeWorkspace projectId="lab"/>);
  if(materialsOpen)fireEvent.click(view.getByRole('tab',{name:'素材'}));
  await press({key:'/',code:'Slash',metaKey:true});
  const field=await view.findByRole('textbox',{name:'フォルダ名'});
  expect(document.activeElement).toBe(field);
});

it('clears the marker at the playhead with the default shortcut', async () => {
  render(<NativeWorkspace projectId="lab"/>);
  await playhead(30);
  await press({key:'m',code:'KeyM'});
  expect(doc().editNotes?.map(note=>note.frame)).toContain(30);
  await press({key:'m',code:'KeyM',altKey:true});
  expect(doc().editNotes?.map(note=>note.frame)??[]).not.toContain(30);
});

it('opens audio gain with G and adds dB to the selected audio in one edit', async () => {
  select(['a-a','b-a']);
  const view=render(<NativeWorkspace projectId="lab"/>);
  await press({key:'g',code:'KeyG'});
  const dialog=within(view.getByRole('dialog',{name:'クリップのゲイン'}));
  fireEvent.change(dialog.getByRole('textbox',{name:'ゲイン（dB）'}),{target:{value:'6'}});
  await act(async()=>fireEvent.click(dialog.getByRole('button',{name:'変更する'})));
  expect(doc().clips.flatMap(clip=>clip.content.kind==='audio'?[clip.content.settings.gainDb]:[])).toEqual([6,6]);
  expect(live.executed).toBe(1);
});

it('opens the material row menu (O11) on right-click in the finish tab, without the track edit menu', () => {
  finish();
  const view=render(<NativeWorkspace projectId="lab"/>);
  fireEvent.click(view.getByRole('tab',{name:'素材'}));
  const row=view.container.querySelector('[data-native-asset-id]')!;
  expect(fireEvent.contextMenu(row)).toBe(false);
  const menu=within(view.getByRole('menu'));
  expect(menu.getByRole('menuitem',{name:'案件から外す'})).toBeTruthy();
  expect(menu.getByRole('menuitem',{name:'ゴミ箱へ移す'})).toBeTruthy();
  expect(menu.queryByRole('menuitem',{name:'再生位置に挿入する'})).toBeNull();
  expect(live.timeline.onEditContextMenu).toBeUndefined();
});

it('opens clip speed from Cmd+R, links both fields and applies the paired speed in one edit', async () => {
  select(['a-v']);
  const view=render(<NativeWorkspace projectId="lab"/>);
  await press({key:'r',code:'KeyR',metaKey:true});
  const dialog=within(view.getByRole('dialog',{name:'クリップの速度と長さ'}));
  fireEvent.change(dialog.getByRole('textbox',{name:'速度（%）'}),{target:{value:'200'}});
  expect(dialog.getByRole('textbox',{name:'長さ（時:分:秒:コマ）'})).toHaveProperty('value','00:00:20:00');
  fireEvent.change(dialog.getByRole('textbox',{name:'長さ（時:分:秒:コマ）'}),{target:{value:'00:00:10:00'}});
  expect(dialog.getByRole('textbox',{name:'速度（%）'})).toHaveProperty('value','400');
  await act(async()=>fireEvent.click(dialog.getByRole('button',{name:'変更する'})));
  expect(doc().clips.filter(clip=>clip.id.startsWith('a-')).map(clip=>clip.durationFrames)).toEqual([300,300]);
  expect(live.executed).toBe(1);
  timelineContext({kind:'clip',id:'b-v',frame:1210});
  fireEvent.click(view.getByRole('menuitem',{name:'速度と長さを変更'}));
  expect(view.getByRole('dialog',{name:'クリップの速度と長さ'}).textContent).toContain('clipB');
});

it('leaves Cmd+R alone in the finish tab and in editable text', async () => {
  select(['a-v']);
  const view=render(<NativeWorkspace projectId="lab"/>);
  await press({key:'r',code:'KeyR',metaKey:true},view.getByRole('textbox',{name:'timecode'}));
  expect(view.queryByRole('dialog',{name:'クリップの速度と長さ'})).toBeNull();
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'仕上げ'}));});
  await press({key:'r',code:'KeyR',metaKey:true});
  expect(view.queryByRole('dialog',{name:'クリップの速度と長さ'})).toBeNull();
});

it('prevents Cmd+R from reloading before the Track document is ready',async()=>{
  live.document=null;
  const view=render(<NativeWorkspace projectId="lab"/>);
  const reload=new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'r',code:'KeyR',metaKey:true});
  await act(async()=>{document.body.dispatchEvent(reload);});
  expect(reload.defaultPrevented).toBe(true);
  expect(view.queryByRole('dialog',{name:'クリップの速度と長さ'})).toBeNull();
  expect(live.executed).toBe(0);
});

it('keeps the document and dialog when the requested length overlaps the following clip',async()=>{
  select(['a-v']);
  const view=render(<NativeWorkspace projectId="lab"/>);
  await press({key:'r',code:'KeyR',metaKey:true});
  const dialog=within(view.getByRole('dialog',{name:'クリップの速度と長さ'}));
  const before=doc();
  fireEvent.change(dialog.getByRole('textbox',{name:'長さ（時:分:秒:コマ）'}),{target:{value:'00:00:41:00'}});
  await act(async()=>{fireEvent.click(dialog.getByRole('button',{name:'変更する'}));});
  expect(doc()).toBe(before);
  expect(live.sessionError).toContain('クリップが重なっています');
  expect(dialog.getByRole('button',{name:'変更する'})).toHaveProperty('disabled',false);
});

it('reopens a speed-edited clip and accepts only rates within the limits',async()=>{
  select(['a-v']);
  const view=render(<NativeWorkspace projectId="lab"/>);
  const open=async()=>{
    await press({key:'r',code:'KeyR',metaKey:true});
    return within(view.getByRole('dialog',{name:'クリップの速度と長さ'}));
  };
  const dialog=await open();
  const speed=dialog.getByRole('textbox',{name:'速度（%）'});
  const save=dialog.getByRole('button',{name:'変更する'});
  for(const [value,allowed] of [['9.9',false],['10',true],['1600.1',false],['1600',true]] as const){
    fireEvent.change(speed,{target:{value}});
    expect(save).toHaveProperty('disabled',!allowed);
  }
  await act(async()=>{fireEvent.click(save);});
  expect(doc().clips.find(clip=>clip.id==='a-v')).toHaveProperty('durationFrames',75);
  const reopened=await open();
  expect(reopened.getByRole('textbox',{name:'速度（%）'})).toHaveProperty('value','1600');
  fireEvent.change(reopened.getByRole('textbox',{name:'速度（%）'}),{target:{value:'200'}});
  await act(async()=>{fireEvent.click(reopened.getByRole('button',{name:'変更する'}));});
  expect(doc().clips.filter(clip=>clip.linkGroupId==='link-a').map(clip=>clip.durationFrames)).toEqual([600,600]);
  expect(live.executed).toBe(2);
});

it('Cmd+Shift+A clears timeline selection and range in Track without editing', async () => {
  select(['a-v']);
  render(<NativeWorkspace projectId="lab"/>);
  expect(live.timeline.selected).toEqual(['a-v']);
  await press({key:'A',code:'KeyA',metaKey:true,shiftKey:true});
  expect(live.timeline.selected).toEqual([]);
  await act(async()=> (live.timeline.onRange as (value:unknown)=>void)({startFrame:2,endFrame:5}));
  expect(live.timeline.range).not.toBeNull();
  await press({key:'A',code:'KeyA',metaKey:true,shiftKey:true});
  expect(live.timeline.range).toBeNull();
  expect(live.executed).toBe(0);
});

it('moves selected clips to neighboring tracks with Option arrows and leaves occupied destinations intact', async () => {
  const base=doc();
  live.document={...base,tracks:[...base.tracks,{id:'v2',name:'V2',kind:'visual',enabled:true},{id:'a2',name:'A2',kind:'audio',enabled:true}]};
  select(['a-v','a-a']);
  const view=render(<NativeWorkspace projectId="lab"/>);
  await press({key:'ArrowUp',code:'ArrowUp',altKey:true});
  expect(doc().clips.filter(clip=>clip.id.startsWith('a-')).map(clip=>[clip.trackId,clip.startFrame,clip.linkGroupId]))
    .toEqual([['v2',0,'link-a'],['a2',0,'link-a']]);
  await press({key:'ArrowDown',code:'ArrowDown',altKey:true});
  expect(doc().clips.filter(clip=>clip.id.startsWith('a-')).map(clip=>clip.trackId)).toEqual(['v1','a1']);
  live.document={...doc(),clips:[...doc().clips,{...doc().clips.find(clip=>clip.id==='a-v')!,id:'blocker',trackId:'v2',linkGroupId:undefined}]};
  await act(async()=>live.listeners.forEach(listener=>listener()));
  const before=doc();
  await press({key:'ArrowUp',code:'ArrowUp',altKey:true});
  expect(doc()).toBe(before);
  expect(view.getByText('「V2」の移動先に別のクリップがあります。')).toBeTruthy();
});

it('Cmd+Shift+V inserts linked copies at the playhead and pushes the split tail in one edit', async () => {
  select(['b-v','b-a']);
  render(<NativeWorkspace projectId="lab"/>);
  await press({key:'c',code:'KeyC',metaKey:true});
  await playhead(300);
  await press({key:'V',code:'KeyV',metaKey:true,shiftKey:true});
  const after=[[0,300,0],[300,1500,0],[1500,2400,300],[2400,3600,0]];
  expect(layout(doc(),'v1')).toEqual(after);
  expect(layout(doc(),'a1')).toEqual(after);
  expect(doc().sequenceEndFrame).toBe(3600);
  expect(live.executed).toBe(1);
  expect(live.timeline.selected).toHaveLength(2);
});

it('maps shifted plus and minus on US and JIS layouts without changing plain zoom keys', async () => {
  render(<NativeWorkspace projectId="lab"/>);
  await press({key:'+',code:'Equal',shiftKey:true});
  expect(live.timeline.trackTrackHeightOverride).toEqual({height:64});
  await press({key:'_',code:'Minus',shiftKey:true});
  expect(live.timeline.trackTrackHeightOverride).toEqual({height:28});
  await press({key:'+',code:'Semicolon',shiftKey:true});
  expect(live.timeline.trackTrackHeightOverride).toEqual({height:64});
  await press({key:'=',code:'Minus',shiftKey:true});
  expect(live.timeline.trackTrackHeightOverride).toEqual({height:28});
  const initialZoom=Number(live.timeline.zoom);
  await press({key:'=',code:'Equal'});
  expect(Number(live.timeline.zoom)).toBeGreaterThan(initialZoom);
  expect(live.executed).toBe(0);
});

it('shows three Track snap distances and applies the chosen one without editing the document', () => {
  const view=render(<NativeWorkspace projectId="lab"/>);
  fireEvent.click(view.getByRole('button',{name:'タイムライン表示設定'}));
  const choices=view.getByRole('combobox',{name:'吸着の距離'});
  expect(within(choices).getAllByRole('option').map(option=>option.textContent)).toEqual(['近い','標準','遠い']);
  expect(live.timeline.snapDistancePx).toBe(6);
  fireEvent.change(choices,{target:{value:'10'}});
  expect(live.timeline.snapDistancePx).toBe(10);
  expect(live.executed).toBe(0);
});

it.each([[30,1,false],[30000,1001,true],[60000,1001,true]] as const)('shows a drop-frame display switch only at supported frame rates (%s/%s)', (num,den,supported) => {
  live.document={...doc(),fps:{num,den}};
  const initial=doc();
  const view=render(<NativeWorkspace projectId="lab"/>);
  fireEvent.click(view.getByRole('button',{name:'タイムライン表示設定'}));
  const control=view.queryByRole('checkbox',{name:'ドロップフレーム表示'});
  expect(!!control).toBe(supported);
  if (control) {
    fireEvent.click(control);
    expect(live.timeline.dropFrame).toBe(true);
    expect(live.preview.dropFrame).toBe(true);
  }
  expect(doc()).toBe(initial);
  expect(transport.seek).not.toHaveBeenCalled();
});

it('duplicates immediately after the selection and cuts, pastes and copies at the playhead', async () => {
  live.document={...doc(),sequenceEndFrame:5000};
  select(['b-v']);render(<NativeWorkspace projectId="lab"/>);
  const key=(value:string, code:string, shiftKey=false)=>press({key:value,code,metaKey:true,shiftKey});
  await key('?','Slash',true);
  const first=doc().clips.find(clip=>clip.trackId==='v1'&&clip.startFrame===2400)!;
  expect(first).toBeDefined();
  expect(first.id).not.toBe('b-v');
  expect(doc().clips.find(clip=>clip.id==='b-v')?.startFrame).toBe(1200);

  await key('x','KeyX');
  expect(doc().clips.some(clip=>clip.id===first.id)).toBe(false);
  expect(doc().clips.some(clip=>clip.id==='b-v')).toBe(true);
  await playhead(2450);
  await key('v','KeyV');
  const second=doc().clips.find(clip=>clip.trackId==='v1'&&clip.startFrame===2450)!;
  expect(second).toBeDefined();
  expect(second.content).toEqual(first.content);

  await key('c','KeyC');
  await playhead(2500);
  await key('v','KeyV');
  expect(doc().clips.some(clip=>clip.trackId==='v1'&&clip.startFrame===2500)).toBe(true);
  await playhead(3650);
  await key('v','KeyV');
  expect(doc().clips.some(clip=>clip.trackId==='v1'&&clip.startFrame===3650)).toBe(true);
});


it('Shift+T opens the program timecode from the workspace and leaves text entry and the finish tab alone',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  const shortcut={key:'T',code:'KeyT',shiftKey:true};
  await press(shortcut);
  expect(transport.openTimecode).toHaveBeenCalledTimes(1);
  await press({...shortcut,repeat:true});
  await press(shortcut,view.getByRole('textbox',{name:'timecode'}));
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'仕上げ'}));});
  await press(shortcut);
  expect(transport.openTimecode).toHaveBeenCalledTimes(1);
  expect(live.executed).toBe(0);
});

it('sets and clears the same all-track height overrides from the timeline display menu without saving a preference',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  const before=JSON.stringify(localStorage);
  fireEvent.click(view.getByRole('button',{name:/^タイムライン表示設定$/}));
  const heights=within(view.getByRole('group',{name:/^全トラックの高さ$/}));
  fireEvent.click(heights.getByRole('button',{name:'すべてのトラックを狭める'}));
  expect(live.timeline.trackTrackHeightOverride).toEqual({height:28});
  fireEvent.click(heights.getByRole('button',{name:'すべてのトラックを広げる'}));
  expect(live.timeline.trackTrackHeightOverride).toEqual({height:64});
  fireEvent.click(heights.getByRole('button',{name:'個別の高さに戻す'}));
  expect(live.timeline.trackTrackHeightOverride).toEqual({});
  expect(JSON.stringify(localStorage)).toBe(before);
  expect(live.executed).toBe(0);
  await act(async()=>{fireEvent.click(view.getByRole('button',{name:'仕上げ'}));});
  expect(view.queryByRole('group',{name:/^全トラックの高さ$/})).toBeNull();
});

it('opens a Track source by double-click or Enter without inserting it',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  fireEvent.click(view.getByRole('tab',{name:'素材'}));
  const rows=view.container.querySelectorAll<HTMLButtonElement>('.native-asset-row button.native-asset');
  const pause=vi.spyOn(HTMLMediaElement.prototype,'pause').mockImplementation(()=>{});
  try{
    fireEvent.doubleClick(rows[0]!);
    expect(view.container.querySelector('.native-edit-source video')?.getAttribute('aria-label')).toBe('clipA');
    await press({key:'Enter',code:'Enter'},rows[1]!);
    expect(view.container.querySelector('.native-edit-source video')?.getAttribute('aria-label')).toBe('clipB');
    expect(live.executed).toBe(0);
  }finally{cleanup();pause.mockRestore();}
});

it('uses source shortcuts only while a loaded source has focus',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  fireEvent.click(view.getByRole('tab',{name:'素材'}));
  const pause=vi.spyOn(HTMLMediaElement.prototype,'pause').mockImplementation(()=>{});
  const play=vi.spyOn(HTMLMediaElement.prototype,'play').mockResolvedValue(undefined);
  try{
    fireEvent.doubleClick(view.container.querySelector('.native-asset-row button.native-asset')!);
    const video=view.container.querySelector<HTMLVideoElement>('.native-edit-source video')!;
    Object.defineProperty(video,'duration',{value:40});
    fireEvent.loadedMetadata(video);
    const monitor=view.container.querySelector<HTMLElement>('.native-edit-source')!;
    monitor.focus();
    expect(document.activeElement).toBe(monitor);
    await press({key:'i',code:'KeyI'},monitor);
    await press({key:'ArrowRight',code:'ArrowRight'},monitor);
    await press({key:'o',code:'KeyO'},monitor);
    expect(view.getByLabelText('素材の範囲').textContent).toBe('イン 0 · アウト 1');
    expect((live.preview.programControls as {allowIn:boolean}).allowIn).toBe(false);
    expect(transport.seekBy).not.toHaveBeenCalled();
    await press({key:' ',code:'Space'},monitor);
    expect(play).toHaveBeenCalledTimes(1);
    expect(transport.toggle).not.toHaveBeenCalled();
    await press({key:'o',code:'KeyO'});
    expect((live.preview.programControls as {allowOut:boolean}).allowOut).toBe(true);
    expect(view.getByLabelText('素材の範囲').textContent).toBe('イン 0 · アウト 1');
  }finally{cleanup();pause.mockRestore();play.mockRestore();}
});

it('offers the next media action while the Track timeline is empty',()=>{
  live.document={...doc(),assets:[],clips:[],sequenceEndFrame:0};
  const blank=render(<NativeWorkspace projectId="lab"/>);
  const timeline=within(blank.container.querySelector<HTMLElement>('.native-timeline-panel')!);
  expect(timeline.getByRole('button',{name:'素材を読み込む'})).toBeTruthy();
  blank.unmount();
  live.document={...labDocument(),clips:[],sequenceEndFrame:0};
  const stocked=render(<NativeWorkspace projectId="lab"/>);
  const stockedTimeline=within(stocked.container.querySelector<HTMLElement>('.native-timeline-panel')!);
  fireEvent.click(stockedTimeline.getByRole('button',{name:'素材一覧を表示'}));
  expect(stocked.getByRole('tabpanel',{name:'素材'})).toBeTruthy();
  expect(live.executed).toBe(0);
});

it('offers source preview in the asset menu and explains why in-use media cannot be removed',()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  fireEvent.click(view.getByRole('tab',{name:'素材'}));
  fireEvent.contextMenu(view.container.querySelector('.native-asset-row button.native-asset')!);
  const menu=within(view.getByRole('menu',{name:'素材の操作'}));
  const remove=menu.getByRole('menuitem',{name:'案件から素材を外す'}) as HTMLButtonElement;
  expect(remove.disabled).toBe(true);
  expect(remove.getAttribute('aria-description')).toContain('使用中');
  fireEvent.click(menu.getByRole('menuitem',{name:'素材プレビューで開く'}));
  expect(view.container.querySelector('.native-edit-source video')?.getAttribute('aria-label')).toBe('clipA');
  expect(live.executed).toBe(0);
});

it('explains when tracks cannot be removed and switches visual tracks from the track menu',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  const target={kind:'track' as const,id:'v1',resetHeight:vi.fn()};
  timelineContext(target);
  const getMenu=()=>within(view.getByRole('menu',{name:'トラックの操作'}));
  const remove=getMenu().getByRole('menuitem',{name:'空のトラックを削除'}) as HTMLButtonElement;
  expect(remove.disabled).toBe(true);
  expect(remove.getAttribute('aria-description')).toContain('クリップ');
  await act(async()=>{fireEvent.click(getMenu().getByRole('menuitem',{name:'映像を隠す'}));});
  expect(doc().tracks.find(track=>track.id==='v1')?.enabled).toBe(false);
  expect(doc().tracks.find(track=>track.id==='a1')?.enabled).toBe(true);
  timelineContext(target);
  expect(getMenu().getByRole('menuitem',{name:'映像を表示する'})).toBeTruthy();
});

it('explains empty clip paste from the context menu and the shortcut',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  timelineContext({kind:'empty',trackId:'v1',frame:0});
  const item=view.getByRole('menuitem',{name:'ここに貼り付ける'}) as HTMLButtonElement;
  expect(item.disabled).toBe(true);
  const reason='この案件でクリップをコピーするか切り取ってください。';
  expect(item.getAttribute('aria-description')).toBe(reason);
  fireEvent.keyDown(item.closest('[role=menu]')!,{key:'Escape'});
  await press({key:'v',code:'KeyV',ctrlKey:true});
  expect(view.getByText(reason)).toBeTruthy();
  expect(live.executed).toBe(0);
});

it('reveals the program monitor before opening its timecode from the compact source view',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  const monitorTabs=within(view.getByRole('tablist',{name:'プレビューの切り替え'}));
  const program=monitorTabs.getByRole('tab',{name:'プログラム'});
  const source=monitorTabs.getByRole('tab',{name:'素材プレビュー'});
  fireEvent.click(source);
  expect(source.getAttribute('aria-selected')).toBe('true');
  await press({key:'T',code:'KeyT',shiftKey:true},source);
  expect(program.getAttribute('aria-selected')).toBe('true');
  expect(transport.openTimecode).toHaveBeenCalledTimes(1);
});

it('renames an unlocked track through the regular edit command and leaves its clips in place',async()=>{
  const initial=structuredClone(doc());
  const view=render(<NativeWorkspace projectId="lab"/>);
  timelineContext({kind:'track',id:'v1',resetHeight:vi.fn()});
  fireEvent.click(view.getByRole('menuitem',{name:'トラック名を変更'}));
  const dialog=within(view.getByRole('dialog',{name:'トラック名を変更'}));
  const input=dialog.getByRole('textbox',{name:'トラック名'});
  expect(document.activeElement).toBe(input);
  fireEvent.change(input,{target:{value:'  本編  '}});
  await act(async()=>{fireEvent.click(dialog.getByRole('button',{name:'変更する'}));});
  expect(live.executed).toBe(1);
  expect(doc().tracks.find(track=>track.id==='v1')?.name).toBe('本編');
  expect(doc().clips).toEqual(initial.clips);
});

it('explains why the motion track cannot be renamed and rejects its reserved name in another track dialog',()=>{
  doc().tracks.push({id:'motion',name:MOTION_TRACK_NAME,kind:'visual',enabled:true});
  const view=render(<NativeWorkspace projectId="lab"/>);
  timelineContext({kind:'track',id:'motion',resetHeight:vi.fn()});
  const locked=view.getByRole('menuitem',{name:'トラック名を変更'});
  expect((locked as HTMLButtonElement).disabled).toBe(true);
  expect(locked.getAttribute('aria-description')).toMatch(/自動配置/);
  fireEvent.keyDown(locked.closest('[role=menu]')!,{key:'Escape'});
  timelineContext({kind:'track',id:'v1',resetHeight:vi.fn()});
  fireEvent.click(view.getByRole('menuitem',{name:'トラック名を変更'}));
  const dialog=within(view.getByRole('dialog',{name:'トラック名を変更'}));
  fireEvent.change(dialog.getByRole('textbox',{name:'トラック名'}),{target:{value:MOTION_TRACK_NAME}});
  expect(dialog.getByText(/予約/)).toBeTruthy();
  expect((dialog.getByRole('button',{name:'変更する'}) as HTMLButtonElement).disabled).toBe(true);
  expect(live.executed).toBe(0);
});


it('does not drive the program transport when J, K and L are pressed in the source monitor',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  fireEvent.click(view.getByRole('tab',{name:'素材プレビュー'}));
  const monitor=view.container.querySelector<HTMLElement>('.native-edit-source')!;
  const source=within(monitor).getByRole('button',{name:'ボタンの並びを設定'});
  source.focus();
  expect(document.activeElement).toBe(source);
  await press({key:'j',code:'KeyJ'},source);
  await press({key:'k',code:'KeyK'},source);
  await press({key:'l',code:'KeyL'},source);
  expect(transport.shuttle).not.toHaveBeenCalled();
  expect(transport.stop).not.toHaveBeenCalled();
  expect(transport.seekBy).not.toHaveBeenCalled();
});

it.each(['forward','reverse','hold'] as const)('opens the original source at the displayed %s frame without editing',async kind=>{
  const clip=doc().clips.find(item=>item.id==='a-v')!;
  if (clip.content.kind!=='video') throw new Error('fixture video required');
  if (kind==='reverse') clip.content.direction='reverse';
  if (kind==='hold') clip.content.heldSourceTime={num:3,den:1};
  const before=structuredClone(doc());
  const view=render(<NativeWorkspace projectId="lab"/>);
  timelineContext({kind:'clip',id:'a-v',frame:60});
  fireEvent.click(view.getByRole('menuitem',{name:'このコマを元の素材で開く'}));
  const video=view.container.querySelector<HTMLVideoElement>('.native-edit-source video')!;
  expect(video.getAttribute('aria-label')).toBe('clipA');
  fireEvent.loadedMetadata(video);
  expect(video.currentTime).toBeCloseTo(kind==='reverse'?1139/30:kind==='hold'?3:2,8);
  expect(doc()).toEqual(before);
  expect(live.executed).toBe(0);
});

it('reveals the selected clip media even when its project folder was closed',async()=>{
  doc().materialFolders=[{id:'shoot',name:'取材'}];
  doc().assets.find(item=>item.id==='clipA')!.materialFolderId='shoot';
  const before=structuredClone(doc());
  const view=render(<NativeWorkspace projectId="lab"/>);
  fireEvent.click(view.getByRole('tab',{name:'素材'}));
  const folder=view.container.querySelector<HTMLDetailsElement>('.native-material-folder')!;
  folder.open=false;
  timelineContext({kind:'clip',id:'a-v',frame:60});
  fireEvent.click(view.getByRole('menuitem',{name:'素材一覧で表示する'}));
  await act(async()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve())));
  expect(folder.open).toBe(true);
  const selected=folder.querySelector('.native-asset-row.is-selected button.native-asset');
  expect(selected?.getAttribute('aria-label')).toBe('clipA');
  expect(doc()).toEqual(before);
  expect(live.executed).toBe(0);
});

it('gives a reason for a boundary split and for editing a locked clip from the menu',()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  timelineContext({kind:'clip',id:'a-v',frame:0});
  const split=view.getByRole('menuitem',{name:'ここで分割する'}) as HTMLButtonElement;
  expect(split.disabled).toBe(true);
  expect(split.getAttribute('aria-description')).toMatch(/境界|クリップの内側/);
  fireEvent.keyDown(split.closest('[role=menu]')!,{key:'Escape'});

  timelineContext({kind:'track',id:'v1',resetHeight:vi.fn()});
  fireEvent.click(view.getByRole('menuitem',{name:'トラックをロックする'}));
  timelineContext({kind:'clip',id:'a-v',frame:60});
  for (const name of ['切り取る','ここで分割する','直後に複製する','隙間を残して削除','後ろを詰めて削除']) {
    const item=view.getByRole('menuitem',{name}) as HTMLButtonElement;
    expect(item.disabled).toBe(true);
    expect(item.getAttribute('aria-description')).toMatch(/ロック/);
  }
  expect((view.getByRole('menuitem',{name:'コピーする'}) as HTMLButtonElement).disabled).toBe(false);
  expect(live.executed).toBe(0);
});

it('explains what to select before replacing footage from the source or the project bin',()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  const reason=(name:string)=>{
    const item=view.getByRole('menuitem',{name}) as HTMLButtonElement;
    expect(item.disabled).toBe(true);
    return item.getAttribute('aria-description');
  };
  const dismiss=()=>fireEvent.keyDown(view.getByRole('menu'),{key:'Escape'});
  timelineContext({kind:'clip',id:'a-v',frame:60});
  expect(reason('選択中の素材で置き換える')).toMatch(/素材一覧/);
  expect(reason('素材プレビューの開始点で置き換える')).toMatch(/素材プレビューで.*開/);
  dismiss();
  fireEvent.click(view.getByRole('tab',{name:'素材'}));
  const asset=view.container.querySelector<HTMLElement>('[data-native-asset-id="clipA"]')!;
  fireEvent.contextMenu(asset);
  expect(reason('選択クリップをこの素材で置き換える')).toMatch(/タイムライン/);
  dismiss();
  fireEvent.doubleClick(within(asset).getByRole('button',{name:'clipA'}));
  timelineContext({kind:'clip',id:'a-v',frame:60});
  expect(reason('素材プレビューの開始点で置き換える')).toMatch(/開始点を設定/);
  expect(live.executed).toBe(0);
});

it('selects the media at the playhead on D, following linking and track locks without editing',async()=>{
  select(['b-v']);
  const view=render(<NativeWorkspace projectId="lab"/>);
  await playhead(60);
  const linked=view.getByRole('button',{name:'映像と音声をまとめて選ぶ'});
  fireEvent.click(linked);
  await press({key:'d',code:'KeyD'});
  expect(live.timeline.selected).toEqual(['a-v','a-a']);

  timelineContext({kind:'track',id:'v1',resetHeight:vi.fn()});
  fireEvent.click(view.getByRole('menuitem',{name:'トラックをロックする'}));
  await press({key:'d',code:'KeyD'});
  expect(live.timeline.selected).toEqual(['a-a']);
  expect(live.executed).toBe(0);
});

it('marks the complete clip under the playhead with X without editing it',async()=>{
  render(<NativeWorkspace projectId="lab"/>);
  await playhead(1230);
  await press({key:'x',code:'KeyX'});
  expect(live.timeline.inOut).toEqual({startFrame:1200,endFrame:2400});
  expect(live.executed).toBe(0);
});

it('focuses the material list and switches the compact monitor with the panel shortcuts',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  const tabs=within(view.getByRole('tablist',{name:'プレビューの切り替え'}));
  const focus=async(digit:number)=>{
    await press({key:String(digit),code:'Digit'+digit,shiftKey:true},document.activeElement??document.body);
    await act(async()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve())));
  };
  await focus(1);
  expect(document.activeElement?.id).toBe('native-panel-materials');
  await focus(2);
  expect(tabs.getByRole('tab',{name:'素材プレビュー'}).getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement?.id).toBe('native-edit-source');
  await focus(4);
  expect(tabs.getByRole('tab',{name:'プログラム'}).getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement?.id).toBe('native-edit-program');
  expect(live.executed).toBe(0);
});

it('seeks to the previous or next common gap without changing the sequence',async()=>{
  for (const clip of doc().clips.filter(item=>item.id.startsWith('b-'))) clip.startFrame=1400;
  doc().sequenceEndFrame=2600;
  const before=structuredClone(doc());
  const view=render(<NativeWorkspace projectId="lab"/>);
  const rulerMenu=()=>timelineContext({kind:'ruler',frame:10});
  const go=(name:string)=>fireEvent.click(view.getByRole('menuitem',{name}));
  await playhead(60);
  rulerMenu();
  expect(view.getByRole('menuitem',{name:'前の共通の隙間へ移動'}).getAttribute('aria-description')).toMatch(/ありません/);
  await act(async()=>{go('次の共通の隙間へ移動');});
  expect(transport.seek).toHaveBeenLastCalledWith(1200);
  await playhead(1450);
  rulerMenu();
  await act(async()=>{go('前の共通の隙間へ移動');});
  expect(transport.seek).toHaveBeenLastCalledWith(1200);
  expect(doc()).toEqual(before);
  expect(live.executed).toBe(0);
});

it.each([false,true])('only clears the volume curve, respecting the track lock (%s)',async locked=>{
  const clip=doc().clips.find(item=>item.id==='a-a')!;
  if(clip.content.kind!=='audio')throw new Error('audio fixture required');
  clip.content.settings={...clip.content.settings,gainDb:-6,fadeInFrames:12};
  clip.content.volumeCurve=[{at:12,level:.25},{at:80,level:1.25}];
  const before=structuredClone(clip.content);
  const view=render(<NativeWorkspace projectId="lab"/>);
  if(locked){
    timelineContext({kind:'track',id:'a1',resetHeight:vi.fn()});
    fireEvent.click(view.getByRole('menuitem',{name:'トラックをロックする'}));
  }
  timelineContext({kind:'volume-key',id:clip.id,at:12});
  const clear=view.getByRole('menuitem',{name:'音量の点をすべて消す'});
  expect(clear).toHaveProperty('disabled',locked);
  await act(async()=>{fireEvent.click(clear);});
  const after=doc().clips.find(item=>item.id===clip.id)!.content;
  if(locked){expect(live.executed).toBe(0);expect(after).toEqual(before);}
  else {
    expect(live.executed).toBe(1);
    const {volumeCurve:_,...unchanged}=before;
    expect(after).toEqual(unchanged);
  }
});

// 再生中は画面全体を描き直さない（タイムラインを滑らかにする 段階 1-3）。開いている右クリックメニューの再生位置で決まる項目は、
// 押せる判定が今の位置に追いつき、押した時は今の位置で動く。
const playing=()=>act(()=>{(live.preview as unknown as {onPlaybackChanged(value:boolean):void}).onPlaybackChanged(true);});
it('再生中に開いたクリップのメニューの「再生位置のコマで静止する」は、押せる判定も静止する位置も今の再生位置',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  playing();await playhead(100);
  timelineContext({kind:'clip',id:'b-v',frame:1500});
  const item=()=>view.getByRole('menuitem',{name:'再生位置のコマで静止する'});
  expect(item()).toHaveProperty('disabled',true);
  await playhead(1300);
  expect(item()).toHaveProperty('disabled',false);
  await playhead(1350);
  await act(async()=>fireEvent.click(item()));
  const held=doc().clips.find(clip=>clip.id==='b-v')!.content as {heldSourceTime?:{num:number;den:number}};
  expect(held.heldSourceTime!.num/held.heldSourceTime!.den).toBeCloseTo(150/30,9);
});
it('再生中に開いたクリップのメニューで、押す前に再生位置がクリップの外へ出たら静止しない（知らせを出す）',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  playing();await playhead(1300);
  timelineContext({kind:'clip',id:'b-v',frame:1500});
  const item=view.getByRole('menuitem',{name:'再生位置で分けて後ろを静止する'});
  expect(item).toHaveProperty('disabled',false);
  const before=doc();
  live.onFrame(2400);
  await act(async()=>fireEvent.click(item));
  expect(doc()).toBe(before);
});
it('再生中に開いた目盛のメニューの「前・次の共通の隙間へ移動」は、今の再生位置から見た隙間',async()=>{
  const moved=structuredClone(labDocument());
  for(const clip of moved.clips)if(clip.id.startsWith('b-'))clip.startFrame=1500;
  live.document={...moved,sequenceEndFrame:2700};
  const view=render(<NativeWorkspace projectId="lab"/>);
  playing();await playhead(100);
  timelineContext({kind:'ruler',frame:60});
  const previous=()=>view.getByRole('menuitem',{name:'前の共通の隙間へ移動'}),next=()=>view.getByRole('menuitem',{name:'次の共通の隙間へ移動'});
  expect(previous()).toHaveProperty('disabled',true);expect(next()).toHaveProperty('disabled',false);
  await playhead(1300);
  expect(previous()).toHaveProperty('disabled',false);expect(next()).toHaveProperty('disabled',true);
  await act(async()=>fireEvent.click(previous()));
  expect(transport.seek).toHaveBeenLastCalledWith(1200);
  // 開いた後、描き直しが届く前に再生位置が進んでいても、移る先は押した時の今の位置から選ぶ（後ろの隙間へ戻らない）。
  transport.seek.mockClear();await playhead(100);
  timelineContext({kind:'ruler',frame:60});
  const stale=next();expect(stale).toHaveProperty('disabled',false);
  live.onFrame(1300);
  await act(async()=>fireEvent.click(stale));
  expect(transport.seek).not.toHaveBeenCalled();
});
