/** @vitest-environment jsdom */
// Canvas text measurement is unavailable in this scoped jsdom harness, including module initialization.
vi.hoisted(()=>{HTMLCanvasElement.prototype.getContext=()=>null;});
import type {ComponentProps} from 'react';
import {timelineMetrics} from './timelineLayout';
import {forwardRef,useImperativeHandle,useSyncExternalStore} from 'react';
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativeWorkspace} from './NativeWorkspace';
import type {SequenceAsset,SequenceDocument} from '../../core/sequence/model';
import {checkLockedCommands,lockedSnapshot} from './editing/trackLock';
import type {LibraryListing,LibraryTemplate} from './library/libraryApi';
import {MOTION_TRACK_NAME,type PlacementResult} from './library/placement';
import type {SequenceCommand} from '../../core/sequence/commands';
import {keptSplitNotice} from './editing/lockAdjust';
import {labDocument,layout,withBrollAudio,withMusic,withV2,withoutMain} from './editing/__fixtures__/lab';
const live=vi.hoisted(()=>({listeners:new Set<()=>void>(),document:undefined as unknown,timeline:{} as Record<string,unknown>,realTimeline:false,listing:null as LibraryListing|null,locks:{current:new Set<string>() as ReadonlySet<string>},commands:[] as SequenceCommand[],verdicts:[] as (string|null)[],undo:[] as boolean[],result:true as boolean|'reject',gate:null as Promise<void>|null,placementGate:null as Promise<void>|null,prepared:undefined as unknown as SequenceAsset,onFrame:(_frame:number)=>{}}));
const transport=vi.hoisted(()=>({seek:vi.fn(async()=>{}),seekBy:vi.fn(),pause:vi.fn(),play:vi.fn(),toggle:vi.fn(),stop:vi.fn(),shuttle:vi.fn(),flushManipulation:vi.fn(async()=>true),cancelManipulation:vi.fn(),audioLevels:vi.fn(()=>null)}));
vi.mock('./NativePreview',()=>({NativePreview:forwardRef((props:{onFrame(frame:number):void},ref)=>{useImperativeHandle(ref,()=>transport);live.onFrame=props.onFrame;return <div aria-label="test monitor"/>;})}));
vi.mock('./NativeInspector',()=>({NativeInspector:forwardRef(()=>null)}));vi.mock('./NativeScriptPanel',()=>({NativeScriptPanel:forwardRef(()=>null)}));
vi.mock('./NativeTimeline',async importOriginal=>{
  const real=await importOriginal<typeof import('./NativeTimeline')>();
  return {NativeTimeline:forwardRef((props:ComponentProps<typeof real.NativeTimeline>,_ref)=>{live.timeline={...props};return live.realTimeline?<real.NativeTimeline {...props}/>:null;})};
});
vi.mock('./NativeExportControl',()=>({NativeExportControl:()=>null}));vi.mock('./NativeTranscribeControl',()=>({NativeTranscribeControl:()=>null}));vi.mock('../useAutoSave',()=>({useAutoSave:()=>{}}));
vi.mock('../layout/useTheme',()=>({useTheme:()=>({theme:'dark',toggle:()=>{}})}));vi.mock('../useEditorAgentConnection',()=>({useEditorAgentConnection:()=>({connection:'disconnected'})}));vi.mock('./useNativeEditorBridge',()=>({useNativeEditorBridge:()=>({bridge:{},busy:false})}));
vi.mock('./library/libraryApi',async importOriginal=>({
  ...await importOriginal<typeof import('./library/libraryApi')>(),
  useLibraryListing:()=>({listing:live.listing,loading:false,reload:vi.fn()}),
}));
vi.mock('./useNativeSession',async()=>{
  const {throughServer}=await import('./editing/__fixtures__/lab');
  const apply=(command:SequenceCommand,libraryPlacement=false)=>{
    const before=live.document as SequenceDocument;
    const verdict=checkLockedCommands(before,[command],live.locks.current);live.verdicts.push(verdict);
    if(verdict)return false;
    const result=throughServer(before,command,[],{libraryPlacement});live.commands.push(command);live.undo.push(result.restoredByOneUndo);
    live.document=result.after;live.listeners.forEach(l=>l());return true;
  };
  const execute=async(command:SequenceCommand)=>{
    if(live.gate)await live.gate;
    // execute は送信失敗も捕まえて false を返す本物の契約を保つ。
    if(live.result==='reject')try{await Promise.reject(new Error('送信失敗'));}catch{return false;}
    if(!live.result)return false;
    return apply(command);
  };
  const placeFromLibrary=async(_key:string,build:(doc:SequenceDocument,asset:SequenceAsset)=>PlacementResult)=>{
    if(live.placementGate)await live.placementGate;
    const placed=build(live.document as SequenceDocument,live.prepared);
    if('error' in placed)return {ok:false,message:placed.error};
    return apply({type:'batch',commands:placed.commands},true)?{ok:true,selectId:placed.selectId}:{ok:false,message:'locked'};
  };
  return {useNativeSession:(_id:string,_defer:boolean,locks:{current:ReadonlySet<string>})=>{
    live.locks=locks;
    return {state:{sessionId:'test',dirty:false,document:useSyncExternalStore(l=>{live.listeners.add(l);return ()=>{live.listeners.delete(l);};},()=>live.document as SequenceDocument)},busy:false,error:null,lockNotice:null,lockStopped:()=>false,execute,placeFromLibrary,
      readCurrent:()=>({sessionId:'test',dirty:false,document:live.document as SequenceDocument})};
  }};
});
/** 動画から作った形（主の記録なし・BGM の a2・B ロールの v2 と音の a3 がリンク）。 */
beforeEach(()=>{
  localStorage.clear();sessionStorage.clear();live.document=withBrollAudio(withoutMain(withV2(withMusic(labDocument()))));live.timeline={};live.realTimeline=false;live.listing=null;live.commands=[];live.verdicts=[];live.undo=[];live.result=true;live.gate=null;live.placementGate=null;
  localStorage.setItem('sme-edit-style-v1',JSON.stringify({v:1,style:'track'}));sessionStorage.setItem('harness-native-view:lab',JSON.stringify({mode:'edit'}));
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({status:'unchanged',autoSaveDefaultEnabled:false})})));
});
afterEach(()=>{cleanup();localStorage.clear();sessionStorage.clear();vi.unstubAllGlobals();vi.clearAllMocks();});
/** 成功の知らせはタイムラインの帯に出す（この試験の Timeline は代役なので、渡された知らせを読む）。 */
const kept=()=>(live.timeline.keptNotice as {text:string}|null|undefined)?.text??'';
const doc=()=>live.document as SequenceDocument,call=(name:string,...args:unknown[])=>act(async()=>{await (live.timeline[name] as (...a:unknown[])=>unknown)(...args);});
const cmdK=()=>act(async()=>{document.body.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'k',code:'KeyK',metaKey:true}));});
it('鍵を閉じると、その段のクリップの選択と隙間の選択が外れる。開けても戻さない（設計 §4(b) 3c・H10-3）',async()=>{
  render(<NativeWorkspace projectId="lab"/>);await call('onSelect',['a-a','a-v']);await call('onToggleLock','a1');
  expect(live.timeline.selected).toEqual(['a-v']);await call('onToggleLock','a1');expect(live.timeline.selected).toEqual(['a-v']);
  await call('onRange',{startFrame:2400,endFrame:2500,trackId:'a2',gap:true});await call('onToggleLock','a2');expect(live.timeline.range).toBeNull();
});
it('⌘K（選択なし）: ロック中の BGM を除いて切り、上の帯に残したことを出す。鍵が無ければ BGM も切る（今と同じ）',async()=>{
  render(<NativeWorkspace projectId="lab"/>);const before=layout(doc(),'a2');await act(async()=>{live.onFrame(300);});
  await call('onToggleLock','a2');await cmdK();
  expect([layout(doc(),'a2'),layout(doc(),'a1')]).toEqual([before,[[0,300,0],[300,1200,300],[1200,2400,0]]]);expect(kept()).toBe(keptSplitNotice(['A2']));
  expect(live.verdicts).toEqual([null]);expect(live.undo).toEqual([true]);
  cleanup();live.document=withBrollAudio(withoutMain(withV2(withMusic(labDocument()))));render(<NativeWorkspace projectId="lab"/>);await act(async()=>{live.onFrame(300);});await cmdK();
  expect(layout(doc(),'a2')).toEqual([[0,300,0],[300,1200,300]]);
});
it('再生位置に置く（落とす先なし）: V2・A2・A3 がロック中なら新しい2段へ。鍵が無ければ空いている V2・A2',async()=>{
  render(<NativeWorkspace projectId="lab"/>);await call('onToggleLock','v2');await call('onToggleLock','a2');await call('onToggleLock','a3');await call('onDrop','clipB',1300,undefined);
  const placed=doc().clips.filter(c=>c.startFrame===1300);
  expect([placed.length,placed.some(c=>c.trackId==='v2'||c.trackId==='a2'),doc().tracks.length]).toEqual([2,false,7]);
  cleanup();live.document=withBrollAudio(withoutMain(withV2(withMusic(labDocument()))));render(<NativeWorkspace projectId="lab"/>);await call('onDrop','clipB',1300,undefined);
  expect(doc().clips.filter(c=>c.startFrame===1300).map(c=>c.trackId).sort()).toEqual(['a2','v2']);
});

it('閉じた段だけ選択を外し、別の段の範囲を残す。開ける時は現在の選択を触らない',async()=>{
  render(<NativeWorkspace projectId="lab"/>);
  await call('onRange',{startFrame:2400,endFrame:2500,trackId:'a2',gap:true});
  await call('onToggleLock','a1');expect(live.timeline.range).toEqual({startFrame:2400,endFrame:2500,trackId:'a2',gap:true});
  await call('onSelect',['a-v']);await call('onToggleLock','a1');expect(live.timeline.selected).toEqual(['a-v']);
});

function deferred(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};}
it.each([true,false,'reject'] as const)('部分成功の通知は execute の成功後だけ（結果 %s）',async result=>{
  const gate=deferred();live.gate=gate.promise;live.result=result;
  render(<NativeWorkspace projectId="lab"/>);
  await call('onToggleLock','a2');await act(async()=>{live.onFrame(300);});
  const lockedBefore=lockedSnapshot(doc(),new Set(['a2']));await cmdK();
  expect(kept()).toBe('');expect(live.commands).toEqual([]);
  await act(async()=>{gate.resolve();});
  expect(lockedSnapshot(doc(),new Set(['a2']))).toEqual(lockedBefore);
  expect(kept()===keptSplitNotice(['A2'])).toBe(result===true);
  expect(live.commands).toHaveLength(result===true?1:0);
});

const template:LibraryTemplate={key:'pack:38',packId:'pack',template:38,name:'見本',group:'g',use:'',preview:'preview.png',sample:'本文',durationSec:7};
const component:SequenceAsset={id:'component',kind:'component',name:'部品',file:'component.mjs',fingerprint:'test-component',streams:[],textStyleCatalog:{source:'installed',entries:[{id:38,name:'見本'}]}};
function listing(durationSec=7):LibraryListing{return {ok:true,directory:'test-library',missing:[],catalog:{version:2,packs:[],templates:[{...template,durationSec}],media:[{key:'media:sound',kind:'se',name:'音',desc:'',file:'sound.wav',fingerprint:'test-sound'}]}};}
function libraryDocument(motion=true){
  const next=structuredClone(doc());next.assets.push(component);
  if(motion)next.tracks.push({id:'motion',name:MOTION_TRACK_NAME,kind:'visual',enabled:true});
  live.document=next;live.listing=listing();live.prepared=component;
}
const resolveTrack=(key:string,at:number,track?:string)=>(live.timeline.resolveLibraryDropTrack as (key:string,at:number,track?:string)=>string|undefined)(key,at,track);
const lastPlaced=()=>doc().clips.find(c=>c.id===(live.timeline.selected as string[])[0]);

it('テンプレートは実 catalog の尺で混雑した読み替え先を避け、印の候補と本配置が同じ未ロック段になる',async()=>{
  libraryDocument();render(<NativeWorkspace projectId="lab"/>);await call('onToggleLock','v1');
  const before=lockedSnapshot(doc(),new Set(['v1']));
  // v2 は Timeline が読み替えた段。300〜510 は既存クリップと重なる。
  const preview=resolveTrack(template.key,300,'v2');expect(preview).toBe('motion');
  await call('onLibraryDrop',template.key,300,preview);
  expect(lastPlaced()).toMatchObject({trackId:preview,startFrame:300,durationFrames:210});
  expect(lockedSnapshot(doc(),new Set(['v1']))).toEqual(before);expect(live.verdicts).toEqual([null]);expect(live.undo).toEqual([true]);
});

it('テンプレートの候補が無いと印に undefined を返し、配置は新規段へ委譲する',async()=>{
  libraryDocument(false);render(<NativeWorkspace projectId="lab"/>);await call('onToggleLock','v1');
  const preview=resolveTrack(template.key,300,'v2');expect(preview).toBeUndefined();
  await call('onLibraryDrop',template.key,300,preview);
  expect(lastPlaced()?.trackId).not.toBe('v2');expect(lastPlaced()?.trackId).not.toBe('v1');
  expect(doc().tracks.find(t=>t.id===lastPlaced()?.trackId)?.name).toBe(MOTION_TRACK_NAME);
  expect(live.verdicts).toEqual([null]);expect(live.undo).toEqual([true]);
});

it('listing 未取得・読込失敗・未知 key は候補なし。media の読み替え済み段は二重に読み替えない',async()=>{
  libraryDocument();live.listing=null;const view=render(<NativeWorkspace projectId="lab"/>);await call('onToggleLock','v1');
  expect(resolveTrack(template.key,1300,'v2')).toBeUndefined();
  live.listing={ok:false,directory:'',reason:'unavailable'};view.rerender(<NativeWorkspace projectId="lab"/>);
  expect(resolveTrack(template.key,1300,'v2')).toBeUndefined();
  live.listing=listing();view.rerender(<NativeWorkspace projectId="lab"/>);
  expect(resolveTrack('unknown',1300,'v2')).toBeUndefined();
  expect(resolveTrack('media:sound',1300,'v2')).toBe('v2');
});

it('候補の下見は最新 catalog・文書・有効な鍵を読む',async()=>{
  libraryDocument();live.listing=listing(1);
  const next=structuredClone(doc());next.clips.push({id:'block',name:'混雑',trackId:'v2',startFrame:800,durationFrames:30,clock:{offset:{num:0,den:1},rate:{num:1,den:1},duration:{num:30,den:1}},content:{kind:'telop',data:{text:'混雑'}}});live.document=next;
  const view=render(<NativeWorkspace projectId="lab"/>);await call('onToggleLock','v1');
  expect(resolveTrack(template.key,700,'v2')).toBe('v2');
  live.listing=listing(7);view.rerender(<NativeWorkspace projectId="lab"/>);expect(resolveTrack(template.key,700,'v2')).toBe('motion');
  await call('onToggleLock','motion');expect(resolveTrack(template.key,700,'v2')).toBeUndefined();
  await act(async()=>{live.document={...doc(),clips:doc().clips.filter(c=>c.id!=='block')};live.listeners.forEach(l=>l());});
  expect(resolveTrack(template.key,700,'v2')).toBe('v2');
});

it('素材置場のキュー待機後に閉じた段を避ける（最新の文書と鍵で組み立てる）',async()=>{
  libraryDocument();const gate=deferred();live.placementGate=gate.promise;
  render(<NativeWorkspace projectId="lab"/>);
  await call('onLibraryDrop',template.key,1300,'v2');expect(live.commands).toEqual([]);
  await call('onToggleLock','v2');await call('onToggleLock','motion');
  await act(async()=>{live.document={...doc(),tracks:[...doc().tracks,{id:'late-motion',name:MOTION_TRACK_NAME,kind:'visual',enabled:true}]};live.listeners.forEach(l=>l());});
  const before=lockedSnapshot(doc(),new Set(['v2','motion']));
  await act(async()=>{gate.resolve();});
  expect(lastPlaced()?.trackId).toBe('late-motion');
  expect(lockedSnapshot(doc(),new Set(['v2','motion']))).toEqual(before);expect(live.verdicts).toEqual([null]);expect(live.undo).toEqual([true]);
});

it.each(['edit','finish'] as const)('鍵が効かない %s（鍵なしの編集タブ・鍵が効かない仕上げタブ）では素材配置の従来の段選びを保つ',async mode=>{
  libraryDocument();const view=render(<NativeWorkspace projectId="lab"/>);
  if(mode==='finish'){await call('onToggleLock','v2');await act(async()=>{fireEvent.click(view.getByRole('button',{name:'仕上げ'}));});}
  await call('onLibraryDrop',template.key,1300,'v2');expect(lastPlaced()).toMatchObject({trackId:'v2'});
  await call('onDrop','clipB',1300,undefined);
  expect(doc().clips.filter(c=>c.startFrame===1300&&c.content.kind==='audio').map(c=>c.trackId)).toEqual(['a2']);
});

it('V2・A2 だけロック中なら、音付き素材は新規映像段と空いた A3 を使う',async()=>{
  render(<NativeWorkspace projectId="lab"/>);await call('onToggleLock','v2');await call('onToggleLock','a2');
  const before=lockedSnapshot(doc(),new Set(['v2','a2']));await call('onDrop','clipB',1300,undefined);
  const placed=doc().clips.filter(c=>c.startFrame===1300);
  expect(placed).toHaveLength(2);expect(doc().tracks).toHaveLength(6);
  expect(placed.find(c=>c.content.kind==='audio')?.trackId).toBe('a3');
  expect(placed.find(c=>c.content.kind==='video')?.trackId).not.toBe('v2');
  expect(lockedSnapshot(doc(),new Set(['v2','a2']))).toEqual(before);expect(live.verdicts).toEqual([null]);expect(live.undo).toEqual([true]);
});

it('キーの計画後に別の段をロックすると共通の検査が送信を止め、部分成功の通知は出ない',async()=>{
  const gate=deferred();live.gate=gate.promise;render(<NativeWorkspace projectId="lab"/>);
  await call('onToggleLock','a2');await act(async()=>{live.onFrame(300);});await cmdK();
  await call('onToggleLock','a1');const before=lockedSnapshot(doc(),new Set(['a1','a2']));
  await act(async()=>{gate.resolve();});expect(live.commands).toEqual([]);
  expect(live.verdicts[0]).toContain('ロック中のA1');
  expect(lockedSnapshot(doc(),new Set(['a1','a2']))).toEqual(before);
  expect(kept()).toBe('');
});

it('素材置場の media も最新の鍵を段選びに渡し、ロック中の A2 を避けて A3 に置く',async()=>{
  libraryDocument();const sound:SequenceAsset={id:'sound',kind:'media',name:'効果音',file:'sound.wav',fingerprint:'test-sound',streams:doc().assets[0]!.streams.filter(s=>s.kind==='audio')};
  live.document={...doc(),assets:[...doc().assets,sound]};live.prepared=sound;
  render(<NativeWorkspace projectId="lab"/>);await call('onToggleLock','a2');
  const before=lockedSnapshot(doc(),new Set(['a2']));await call('onLibraryDrop','media:sound',1300,'a2');
  expect(lastPlaced()).toMatchObject({trackId:'a3',content:{kind:'audio',role:'effect',loop:false,settings:{gainDb:-10}}});
  expect(lockedSnapshot(doc(),new Set(['a2']))).toEqual(before);expect(live.verdicts).toEqual([null]);expect(live.undo).toEqual([true]);
});

it.each([['asset',false],['asset',true],['library',false],['library',true]] as const)('最終ロック音声段への %s の実ドロップは音声だけを置く（再利用 %s）',async(source,reuse)=>{
  live.document=withoutMain(labDocument());live.realTimeline=true;
  if(reuse)doc().tracks.splice(1,0,{id:'a0',kind:'audio',name:'空き音声',enabled:true});
  live.listing=listing();live.prepared=doc().assets[0]!;
  vi.stubGlobal('ResizeObserver',class{observe(){} disconnect(){}});
  const view=render(<NativeWorkspace projectId="lab"/>);await call('onToggleLock','a1');
  const before=structuredClone(doc()),locks=new Set(['a1']);
  const scroller=view.getByLabelText('タイムライン');
  scroller.getBoundingClientRect=()=>({left:0,right:1000,top:0,bottom:300,width:1000,height:300,x:0,y:0,toJSON(){}});
  const row=view.container.querySelector('[data-native-track="a1"]')!;
  const dispatch=(type:string)=>{
    const event=new MouseEvent(type,{bubbles:true,clientX:timelineMetrics('track').labelWidth+400*(live.timeline.zoom as number),clientY:60});
    Object.defineProperty(event,'dataTransfer',{value:{types:[source==='asset'?'application/x-harness-asset':'application/x-harness-library-item'],getData:()=>source==='asset'?'clipA':'media:sound'}});fireEvent(row,event);
  };
  await act(async()=>{dispatch('dragstart');dispatch('dragover');});
  expect(view.container.querySelector('.native-asset-drop-marker')).toBeNull();
  await act(async()=>{dispatch('drop');});
  const placed=doc().clips.filter(c=>!before.clips.some(old=>old.id===c.id));
  expect(placed).toHaveLength(1);expect(placed[0]!.content.kind).toBe('audio');
  expect(doc().tracks.find(t=>t.id===placed[0]!.trackId)?.kind).toBe('audio');
  if(reuse){expect(placed[0]!.trackId).toBe('a0');expect(doc().tracks).toEqual(before.tracks);}
  else expect(doc().tracks).toHaveLength(before.tracks.length+1);
  expect(doc().tracks.filter(t=>t.kind==='visual')).toEqual(before.tracks.filter(t=>t.kind==='visual'));
  expect(lockedSnapshot(doc(),locks)).toEqual(lockedSnapshot(before,locks));
  expect(live.verdicts).toEqual([null]);expect(live.undo).toEqual([true]);
});

it('音声だけの配置意図は素材置場の待機を越えて残り、最新の文書と鍵で音声段を選ぶ',async()=>{
  live.document=withoutMain(labDocument());doc().tracks.splice(1,0,{id:'a0',kind:'audio',name:'初めの空き',enabled:true});
  live.listing=listing();live.prepared=doc().assets[0]!;
  const gate=deferred();live.placementGate=gate.promise;
  render(<NativeWorkspace projectId="lab"/>);await call('onToggleLock','a1');
  await call('onLibraryDrop','media:sound',400,undefined,'audio');expect(live.commands).toEqual([]);
  await call('onToggleLock','a0');
  await act(async()=>{live.document={...doc(),tracks:[...doc().tracks,{id:'late-audio',kind:'audio',name:'待機中に追加',enabled:true}]};live.listeners.forEach(l=>l());});
  const before=structuredClone(doc()),locks=new Set(['a0','a1']);
  await act(async()=>{gate.resolve();});
  const placed=doc().clips.filter(c=>!before.clips.some(old=>old.id===c.id));
  expect(placed).toHaveLength(1);expect(placed[0]).toMatchObject({trackId:'late-audio',content:{kind:'audio'}});
  expect(doc().tracks).toEqual(before.tracks);
  expect(lockedSnapshot(doc(),locks)).toEqual(lockedSnapshot(before,locks));
  expect(live.verdicts).toEqual([null]);expect(live.undo).toEqual([true]);
});

const key=(key:string,extra:KeyboardEventInit={})=>act(async()=>{fireEvent.keyDown(document.body,{key,...extra});});
const at=(frame:number)=>act(async()=>{live.onFrame(frame);});
it.each([true,false,'reject'] as const)('抽出のmarks/range/seek/ずれ通知は成功時だけ更新する（%s）',async(result)=>{
  render(<NativeWorkspace projectId="lab"/>);await call('onToggleLock','a2');
  await at(400);await key('i');await at(799);await key('o');
  const marks=live.timeline.inOut,range={startFrame:450,endFrame:500,trackId:'v1'},before=structuredClone(doc());
  await call('onRange',range);live.result=result;
  await key(':',{code:'Quote'});
  expect(lockedSnapshot(doc(),new Set(['a2']))).toEqual(lockedSnapshot(before,new Set(['a2'])));
  expect(live.timeline.inOut).toEqual(result===true?null:marks);
  expect(live.timeline.range).toEqual(result===true?null:range);
  expect(transport.seek).toHaveBeenCalledTimes(result===true?1:0);
  expect(/段どうしの位置がずれる/.test(kept())).toBe(result===true);
  expect(live.commands).toHaveLength(result===true?1:0);
});
it('送信を待つ抽出の鍵が増えてもscopeを広げず、最新鍵の共通検査で副作用なしに停止する',async()=>{
  render(<NativeWorkspace projectId="lab"/>);await call('onToggleLock','a2');
  await at(400);await key('i');await at(799);await key('o');
  const marks=live.timeline.inOut,before=structuredClone(doc()),gate=deferred();live.gate=gate.promise;
  await key(':',{code:'Quote'});await call('onToggleLock','a1');
  await act(async()=>{gate.resolve();});
  expect(live.verdicts).toHaveLength(1);expect(live.verdicts[0]).toContain('A1');
  expect(live.commands).toEqual([]);expect(doc()).toEqual(before);expect(live.timeline.inOut).toEqual(marks);
  expect(transport.seek).not.toHaveBeenCalled();expect(kept()).not.toMatch(/段どうしの位置がずれる/);
});

it.each([true,false,'reject'] as const)('Workspaceのなぞりcut入口もscopeを付け、成功時だけ範囲解除・seek・通知を行う（%s）',async(result)=>{
  localStorage.setItem('sme-keymap-v1',JSON.stringify({overrides:{review:{},edit:{},finish:{}},trackEdit:{delete:['X']}}));
  render(<NativeWorkspace projectId="lab"/>);await call('onToggleLock','a2');
  const range={startFrame:400,endFrame:800,trackId:'v1'},before=structuredClone(doc());
  await call('onRange',range);live.result=result;
  await key('x',{code:'KeyX'});
  expect(lockedSnapshot(doc(),new Set(['a2']))).toEqual(lockedSnapshot(before,new Set(['a2'])));
  expect(live.commands).toHaveLength(result===true?1:0);
  if(result===true)expect(live.commands[0]).toEqual({type:'ripple-delete',startFrame:400,endFrame:800,preserveTrackIds:['a2']});
  expect(live.timeline.range).toEqual(result===true?null:range);
  expect(transport.seek).toHaveBeenCalledTimes(result===true?1:0);
  expect(/段どうしの位置がずれる/.test(kept())).toBe(result===true);
});
