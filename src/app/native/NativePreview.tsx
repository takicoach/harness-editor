import { NativeDeferredPanel } from './NativeDeferredPanel';
import { isEscape } from './keyboard';
import type { PlaybackRasterScale } from '../../preview/native/playbackRaster';
import { cloneElement, Fragment, forwardRef, isValidElement, lazy, useEffect, useMemo, useImperativeHandle, useLayoutEffect, useRef, useState,type ReactElement,type ReactNode,type PointerEvent as ReactPointerEvent } from 'react';
import { markOpByRevision, noteOpDurationByRevision } from './opTiming';
import {lowStage} from './layoutBudget';
import {TaskProgress} from '../components/TaskProgress';
import { Icon } from '../Icon';
import { EDIT_BUTTONS, type EditButtonSetting } from '../layout/editButtonLayout';
import { NativePreparingButton } from './NativePreparingButton';
import type { NativeContextMenuItem } from './NativeContextMenu';
import type { MouseEvent } from 'react';
import type { PreparingControlId } from './preparingControls';
import { downloadFrame } from './downloadFrame';
import { fetchSequenceStill } from './api';
import type { ActionId } from './keymap/actions';
import { playbackRateLabel } from '../preview/transport';
import type { ClipVisual, SequenceDocument } from '../../core/sequence/model';
import { ScenePlan, scenePlanFor } from '../../core/sequence/scenePlan';
import { timeNumber, type Rational } from '../../core/sequence/time';
import { NativePreviewBridge } from '../../preview/native/previewBridge';
import type {PreviewHitDisplaySnapshot} from '../../preview/native/hitMeasurement';
import {derivedScaleBoxes,needsDerivedScaleBox,withDerivedScaleBoxes,type DerivedScaleBoxes} from './previewScaleBox';
import { NativeAudioTransport, type StereoPeak } from '../../preview/native/audioTransport';
import type {AudioTrackPeak} from '../../preview/native/audioMixer';
import { NO_SOLO } from '../../preview/native/audioSolo';
import { audioPlaybackPlan, validatePlaybackRate } from '../../preview/native/audioPlaybackPlan';
import { audioPlanIdentity } from '../../preview/native/audioPlanIdentity';
import { pcmPreparationRate, pcmKey, type PcmSource } from '../../preview/native/audioMixer';
import { RemotePcm } from '../../preview/native/remotePcm';
import type {RenderedSceneGeometry} from '../../preview/native/renderGeometry';
import { PreviewResourceError, previewFailure, type NativePreviewFailure } from '../../preview/native/previewError';
import type { LegacyMeasurementReader } from '../../preview/native/legacyMeasurement';
import {NativePreviewManipulation,type NativeManipulationHandle,type NativeManipulationBindings} from './NativePreviewManipulation';
import {shuttleAction} from './shuttleKeys';
import { TrackTimecodeEntry } from './trackPlacement';
import type { NativeTimecodeEntryHandle } from './timecodeEntry';
import { formatTimecode } from '../../shared/timecode';
import { clampMonitorPan, MONITOR_MAGNIFICATIONS, monitorScale, type MonitorMagnification } from './editing/monitorViewport';
import type {ShapeKind} from '../../core/types';
import {shapeSvgGeometry} from '../../core/shapeStyle';
import {angleArcPath,trianglePoints} from '../../core/shapeGeometry';
import {NativeShapeToolbar} from './NativeShapeToolbar';
import {beginShapeDraft,normalizeStagePoint,releaseShapeDraft,shapeDraftChip,shapeDraftData,updateShapeDraft,DEFAULT_SHAPE_BOX,type ShapeData,type ShapeDraft} from './shapeDraft';
import {safeAreaBoxes} from './safeArea';
import {abortPress,beginPress,endPress,modifiersOf,movePress,startDrag,type PressState} from './previewPress';
import {compositionPoint,isEndpointClip,pickCandidates,resolvePick,PICK_DRAW_NOTICE,type PickAdmission} from './previewPick';
import type {TrackLocks} from './editing/trackLock';
import type {PreviewPoint} from './previewManipulation';

const NativeFrameScopePanel=lazy(()=>import('./NativeFrameScopePanel').then(module=>({default:module.NativeFrameScopePanel})));

export interface NativePreviewHandle { saveStill?():Promise<void>;openTimecode?():void;play(): Promise<void>; pause(): void; seek(frame: number): Promise<void>; seekBy(delta: number): Promise<void>; setPlaybackRate(rate:number):void; isPlaybackPending():boolean; toggle(): void; frame(): number;flushManipulation():Promise<boolean>;cancelManipulation():void;measureLegacy:LegacyMeasurementReader; readHits():PreviewHitDisplaySnapshot|null; waitForCommittedHits(expected:{documentId:string;revision:number},timeoutMs?:number):Promise<PreviewHitDisplaySnapshot|null>; shuttle(key: 'j' | 'l', shift: boolean, maxRate?: 4 | 8): void; stop(): void;
  /** 音声メーターの読み口（設計 §9）。再生中だけ左右の最大値、ほかは null（測定の節を作らない）。 */
  audioLevels(): StereoPeak | null;
  audioTrackLevels(): ReadonlyMap<string,AudioTrackPeak> | null;
}
export const NATIVE_RESTORATION_TIMEOUT_MS=10_000;
export const NATIVE_PICK_DRAW_TIMEOUT_MS=2000;
export interface NativeVisualPreview {documentId:string;revision:number;clipId:string;visual:ClipVisual}
/** 図形の描画モード。ツールバーの選択と、完成した 1 件の挿入だけをワークスペースへ返す。 */
export interface NativeShapeDrawBindings {
  kind: ShapeKind|null;
  hideTools?:boolean;
  owner?:string;
  disabled: boolean;
  color: string;
  onPick(kind: ShapeKind|null): void;
  /** 完成した図形データを 1 コマンドで insert する。失敗時は false。 */
  onComplete(data: ShapeData): Promise<boolean>;
}
/** プレビューのクリックで選ぶための口（設計書 §4.2）。選択を変える・入力を確定する・状態を読むは、すべてここを通す。 */
export interface NativePreviewPickBindings {
  /** 今の選択（呼んだ時点の最新）。 */
  selected():readonly string[];
  /** 効いている鍵（追加の編集配置の編集タブだけ中身がある）。 */
  locks():TrackLocks;
  /** 設計書 §4.2 の状態の表（pickAdmission の結果）。 */
  admission():PickAdmission;
  /** タイムラインのクリックと同じ入力の確定（flushViewInputs）。 */
  flush():Promise<boolean>;
  readDocument():SequenceDocument|null;
  /** タイムラインでクリップを押した時と同じ口（範囲・カットの選択は外れる）。 */
  select(ids:string[]):void;
  /** クリップの選択だけを空にする（範囲・カットは触らない）。 */
  clear():void;
}
type ProgramRangeAction = 'mark-in' | 'mark-out' | 'go-in' | 'go-out' | 'lift' | 'extract';
const PROGRAM_RANGE_CONTROLS = {
  'mark-in': ['開始点を設定', 'range-start'],
  'mark-out': ['終了点を設定', 'range-end'],
  'go-in': ['開始点へ移動', 'go-range-start'],
  'go-out': ['終了点へ移動', 'go-range-end'],
  lift: ['範囲を取り除き隙間を残す', 'remove-gap'],
  extract: ['範囲を取り除き後ろを詰める', 'remove-close'],
} as const;

interface ProgramControls {
  openContextMenu?(event: MouseEvent<HTMLElement>, items: readonly NativeContextMenuItem[]): void;
  panWithHand?: boolean;
  buttons?: readonly EditButtonSetting[];
  onPreparing?(): void;
  onMarkers?(): void;
  onStillError?(message: string): void;
  openButtonSettings?(): void;
  run(action: ProgramRangeAction): void;
  keyLabel(action: ActionId): string | null;
  shortcut(action: ActionId): string | undefined;
  allowIn: boolean;
  allowOut: boolean;
  canRemove: boolean;
  removeReason?: string;
  blocked: boolean;
}

export interface NativePreviewProps { projectId: string; sessionId?: string; document: SequenceDocument; onFrame(frame: number): void; bypassLut: boolean; initialFrame?: number; onPlay?():void; monitor?:'プログラム'|'ソース'|'変更前'|'変更案'|'カット込み確認';manipulation?:NativeManipulationBindings; legacyContext?: string; onError?(failure: NativePreviewFailure): void;
  onRendered?(frame: number, geometry: RenderedSceneGeometry | null): void;
  onPlaybackChanged?(playing: boolean): void;
  onEnded?(): void;
  /** トランスポートの J / L ボタン。ワークスペースが設定の最高速度を添えて handle.shuttle を呼ぶ。 */
  onShuttle?(key: 'j' | 'l'): void;
  /** 利用者が時間表示・先頭/末尾ボタン・シークバーで再生位置を動かした時（命令の応答待ち中の seekTo 抑止に使う）。 */
  onUserSeek?(): void;
  programControls?: ProgramControls;
  /** 追加の編集配置の編集タブ: 時間表示を押して時間を入力できる（NativeTimecodeEntry）。 */
  timecodeEntry?: boolean;
  timecodeShortcut?: string;
  dropFrame?: boolean;
  onDropFrameChange?(value: boolean): void;
  /** シークバーをマウスで動かした後にフォーカスを外す（追加の編集配置の編集タブ。I・O などワークスペースのキーをすぐ効かせる）。既定は従来どおり残す。 */
  releaseSeekFocus?: boolean;
  /** legacy エディタ（panels/Preview.tsx → EditorLegacyPreview）向けの制御用。native ワークスペースは渡さず、handle.shuttle / stop で速度を扱う。 */
  playbackRate?: number;
  monitorControls?:ReactNode;
  cameraTools?:ReactNode;
  cameraAngles?:ReactNode;
  addBar?:ReactNode;
  notice?:ReactNode;
  onFitPanels?():void;
  visualPreview?:NativeVisualPreview|null;
  /** 渡された間だけ図形ツールバーを出し、プレビュー上のドラッグ描画を受け付ける。 */
  shapeDraw?:NativeShapeDrawBindings;
  /** プレビューへセーフエリア枠を重ねるか（設定 `EditorPrefs.safeArea`）。既定 false。 */
  safeArea?: boolean;
  /** ソロにしている音声トラック（追加の編集配置の編集タブ。設計 §6・§13-5）。再生の混ぜ方をこの段に絞る。既定は空（全部の段）。 */
  soloTrackIds?: ReadonlySet<string>;
  measureAudioTracks?: boolean;
  /** 渡された間だけ、プレビューのクリックで選ぶ（設計書 §4.2）。 */
  pick?: NativePreviewPickBindings;
}
export const NativePreview = forwardRef<NativePreviewHandle, NativePreviewProps>(function NativePreview({ timecodeEntry = false, timecodeShortcut, dropFrame = false, onDropFrameChange, releaseSeekFocus = false, projectId, sessionId, document: doc, onFrame, bypassLut, initialFrame = 0, onPlay, monitor='プログラム',manipulation,legacyContext,onError,onRendered,onPlaybackChanged,onEnded,onShuttle,onUserSeek,playbackRate,monitorControls,cameraTools,cameraAngles,addBar,notice,onFitPanels,visualPreview,shapeDraw,safeArea,soloTrackIds,measureAudioTracks,pick,programControls }, ref) {
  const timecodeEntryRef = useRef<NativeTimecodeEntryHandle>(null);
  const stage = useRef<HTMLDivElement>(null), frameBox = useRef<HTMLDivElement>(null), box = useRef<HTMLDivElement>(null), renderer = useRef<NativePreviewBridge | null>(null);
  const current = useRef(initialFrame), transport = useRef<NativeAudioTransport | null>(null), context = useRef<AudioContext | null>(null);
  const trackMeterActive=useRef(false); trackMeterActive.current=!!measureAudioTracks;
  const [frame, setFrame] = useState(initialFrame), [playing, setPlaying] = useState(false), [fitScale, setFitScale] = useState(.5), [error, setError] = useState<string | null>(null);
  const [scopesOpen,setScopesOpen]=useState(false);
  const [magnification, setMagnification] = useState<MonitorMagnification>('fit');
  const [playbackQuality, setPlaybackQuality] = useState<PlaybackRasterScale>(1);
  const playbackRaster = useRef<PlaybackRasterScale>(1);
  playbackRaster.current = programControls?.buttons ? playbackQuality : 1;
  const rasterNeedsRestore = useRef(false);
  const scale = monitorScale(fitScale, programControls?.buttons ? magnification : 'fit');
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const panDrag = useRef<{ pointerId: number; x: number; y: number; from: typeof pan } | null>(null);
  const picture = { width: doc.resolution.width * scale, height: doc.resolution.height * scale };
  const shownPan = programControls?.buttons && magnification !== 'fit' ? clampMonitorPan(pan, picture, viewportSize) : { x: 0, y: 0 };
  const hand = !!programControls?.panWithHand;
  const [surface, setSurface] = useState<{ x: number; y: number } | null>(null);
  const [ready, setReadyState] = useState(false), playingRef = useRef(false), rendered = useRef(-1), onFrameRef = useRef(onFrame);
  const [recoveryAvailable,setRecoveryAvailableState]=useState(false);
  const [preparing,setPreparing]=useState<string|null>(null);
  const [showFrameLoading,setShowFrameLoading]=useState(true);
  useEffect(()=>{
    if(ready){setShowFrameLoading(false);return;}
    if(rendered.current<0){setShowFrameLoading(true);return;}
    // Keep the last completed picture during short plan updates, but show genuine waits.
    const timer=setTimeout(()=>setShowFrameLoading(true),180);
    return()=>clearTimeout(timer);
  },[ready]);
  const readyRef=useRef(false),recoveryAvailableRef=useRef(false);
  // A completed draw may synchronously ask its host to resume. The imperative
  // gate must change before callbacks, independently of React's next commit.
  const setReady=(value:boolean)=>{readyRef.current=value;setReadyState(value);};
  const setRecoveryAvailable=(value:boolean)=>{recoveryAvailableRef.current=value;setRecoveryAvailableState(value);};
  onFrameRef.current = onFrame;
  const onErrorRef = useRef(onError); onErrorRef.current = onError;
  const notifications = useRef({onRendered,onPlaybackChanged,onEnded}); notifications.current = {onRendered,onPlaybackChanged,onEnded};
  // M-1: legacy（panels/Preview.tsx）は playbackRate を prop で制御する。自然終了で内部だけ 1 に戻すと
  //       App 側の値と食い違い、以後「再生」ボタンが表示 4×・実際 1× になる。native 経路（prop 無し）だけ戻す。
  const controlledRate = useRef(playbackRate); controlledRate.current = playbackRate;
  const version = useRef(0), planRef = useRef<ScenePlan | null>(null), pcm = useRef(new Map<string, PcmSource>());
  /** 進行中の裏準備（音声の次の段）。同じ案件・同じ段なら中断せず続ける。 */
  const prewarming = useRef<{ controller: AbortController; key: string } | null>(null);
  const planSession = useRef(sessionId);
  const bypass = useRef(bypassLut); bypass.current = bypassLut;
  const solo = useRef<ReadonlySet<string>>(NO_SOLO); solo.current = soloTrackIds ?? NO_SOLO;
  const drawing = useRef(0),failureVersion=useRef(0);
  const latestDrawing=useRef<Promise<RenderedSceneGeometry|undefined>|null>(null);
  const playbackDrawing=useRef<Promise<RenderedSceneGeometry|undefined>|null>(null);
  const manipulationHandle=useRef<NativeManipulationHandle>(null),temporary=useRef<ScenePlan|null>(null);
  const inspectorPreview=useRef<ScenePlan|null>(null);
  /** 最後に描き終えた描画（設計書 §4.1）。仮の描画（枠操作の途中・欄の試し表示）も記録し、読み口で断る。 */
  const committed=useRef<{documentId:string;revision:number;frame:number;drawSerial:number|null;provisional:boolean}|null>(null);
  const [geometry,setGeometry]=useState<RenderedSceneGeometry|null>(null);
  const [draft,setDraft]=useState<ShapeDraft|null>(null);
  const draftRef=useRef<ShapeDraft|null>(null);draftRef.current=draft;
  const shapeDrawRef=useRef(shapeDraw);shapeDrawRef.current=shapeDraw;
  const drawKind=shapeDraw?.kind??null;
  const pickRef=useRef(pick);pickRef.current=pick;
  const geometryRef=useRef(geometry);geometryRef.current=geometry;
  /** 外枠で追っている押下。pickToken は選ぶ処理の世代で、取消・次の押下・外れた時に上げて古い続きを捨てる。 */
  const press=useRef<PressState|null>(null),pickToken=useRef(0);
  /** 選択中の枠の中を押した時に、押した時点で始めた入力の確定。start は movePress・endPress を通っても同じ参照のままなので、どの押下の確定かをそれで見分ける。 */
  const earlyFlush=useRef<{start:PreviewPoint;done:Promise<boolean>}|null>(null);
  const [pickNotice,setPickNotice]=useState('');
  /** 選ぶ処理が渡した選択（並びを改行でつないだ物）。その選択が反映されただけでは案内を消さず、別の所で選択が変わったら消す。 */
  const pickedSelection=useRef<string|null>(null),selectionKey=manipulation?.selected?.join('\n')??'',picking=!!pick;
  useEffect(()=>{if(selectionKey!==pickedSelection.current)setPickNotice('');pickedSelection.current=null;},[selectionKey]);
  useEffect(()=>{if(!picking)setPickNotice('');},[picking]);
  useEffect(()=>{setDraft(null);},[drawKind,shapeDraw?.owner,projectId]);
  const stageRect=()=>{
    const value=frameBox.current?.getBoundingClientRect();
    return value&&value.width>0&&value.height>0?{left:value.left,top:value.top,width:value.width,height:value.height}:null;
  };
  const drawDown=(event:ReactPointerEvent<HTMLDivElement>)=>{
    if(!shapeDraw||!drawKind||shapeDraw.disabled||event.button!==0)return;
    const rect=stageRect();if(!rect)return;
    event.preventDefault();event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    const at=normalizeStagePoint({x:event.clientX,y:event.clientY},rect);
    // レビュー Minor 6: 描き始めた瞬間の frame を startFrame にするため、下書き開始（新規のみ・
    // 分度器の端点 B 確定クリックは除く）で既存ジェスチャーと同じく一時停止する。
    // 再生中または準備中だけ一時停止し、停止中には何もしない。
    if(!(draftRef.current&&draftRef.current.stage==='vertexB')&&(playingRef.current||preparation.current))pauseAndRestore();
    setDraft(current=>current&&current.stage==='vertexB'?updateShapeDraft(current,at):beginShapeDraft(drawKind,at));
  };
  const drawMove=(event:ReactPointerEvent<HTMLDivElement>)=>{
    const current=draftRef.current,rect=stageRect();if(!current||!rect)return;
    // レビュー Important 1: ボタンをすべて離した状態で pointermove が来るのは、取りこぼした
    // pointerup/pointercancel の後始末。既存ジェスチャーの pointercancel 購読に倣い下書きを捨てる。
    if(current.stage==='drag'&&event.buttons===0){setDraft(null);return;}
    setDraft(updateShapeDraft(current,normalizeStagePoint({x:event.clientX,y:event.clientY},rect)));
  };
  const drawUp=(event:ReactPointerEvent<HTMLDivElement>)=>{
    if(event.button!==0)return; // レビュー Minor 7: 主ボタン以外の pointerup では完成させない
    const current=draftRef.current,rect=stageRect(),bindings=shapeDrawRef.current;
    if(!current||!rect||!bindings)return;
    const released=releaseShapeDraft(current,normalizeStagePoint({x:event.clientX,y:event.clientY},rect),{width:doc.resolution.width,height:doc.resolution.height});
    if(!released.done){setDraft(released.draft);return;}
    setDraft(null);
    void bindings.onComplete(shapeDraftData(released.draft,bindings.color)).catch(()=>undefined);
  };
  const drawCancel=()=>setDraft(null); // レビュー Important 1: pointercancel で下書きを破棄（ツール選択は維持）
  // モニター自身のドラッグと図形の下書きにだけ Esc を使う。
  useEffect(()=>{
    const key = (event: KeyboardEvent) => {
      const drag = panDrag.current, viewport = box.current;
      if (isEscape(event) && drag && viewport) {
        event.preventDefault();
        event.stopImmediatePropagation();
        panDrag.current = null;
        setPan(drag.from);
        if (viewport.hasPointerCapture(drag.pointerId)) viewport.releasePointerCapture(drag.pointerId);
        return;
      }
      if(event.key!=='Escape'||!draftRef.current)return;
      event.preventDefault();event.stopImmediatePropagation();
      setDraft(null);shapeDrawRef.current?.onPick(null);
    };
    window.addEventListener('keydown',key,true);
    return ()=>window.removeEventListener('keydown',key,true);
  },[]);
  // レビュー Important 1: 既存ジェスチャー（NativePreviewManipulation）と同じく、画面から
  // フォーカスが離れたら下書きを破棄する（ツール選択は維持）。
  useEffect(()=>{
    const onBlur=()=>{if(draftRef.current)setDraft(null);};
    window.addEventListener('blur',onBlur);
    return ()=>window.removeEventListener('blur',onBlur);
  },[]);
  const preparation = useRef<AbortController | null>(null);
  const playbackRateRef=useRef(playbackRate ?? 1);
  const [rate,setRate]=useState(playbackRate ?? 1);
  const activity = useRef(0);
  // Relative input follows the latest requested position; frame()/geometry stay
  // tied to completed pixels. Object identity prevents old completion cleanup
  // from discarding a newer request, including synchronous pause reentry.
  const seekIntent=useRef<{frame:number}|null>(null);
  const audioVersion=useRef(0);
  const drawFrame = async (target: number, raster: PlaybackRasterScale) => {
    const plan = inspectorPreview.current??temporary.current??planRef.current, painter = renderer.current; if (!plan || !painter || plan.document.sequenceEndFrame === 0) return;
    const generation = version.current, request = ++drawing.current,errorAtStart=failureVersion.current, notify = notifications.current;
    target = Math.max(0, Math.min(plan.document.sequenceEndFrame - 1, target));
    const isCurrent = () => generation === version.current && request === drawing.current;
    let geometry:RenderedSceneGeometry|undefined;
    if (raster !== 1) rasterNeedsRestore.current = true;
    try {
      geometry = raster === 1 ? await painter.render(plan, target, bypass.current, isCurrent)
        : await painter.render(plan, target, bypass.current, isCurrent, raster);
    }
    catch (error) { if (isCurrent()) throw error; return; }
    if (!isCurrent()) return;
    rasterNeedsRestore.current = raster !== 1;
    // 既存の試験の差し替えの橋は drawSerial を持たない。その時は null（読み口は断る）にして、描画そのものは今のまま進める。
    committed.current={documentId:plan.document.id,revision:plan.document.revision,frame:target,drawSerial:painter.drawSerial?.()??null,provisional:plan!==planRef.current};
    seekIntent.current=null;
    rendered.current = target; current.current = target; setFrame(target); setReady(true);
    if(errorAtStart===failureVersion.current)setError(null);
    setRecoveryAvailable(false);setGeometry(geometry??null);
    notify.onRendered?.(target, geometry??null);
    if (isCurrent()) onFrameRef.current(target);
    return geometry;
  };
  const show=(target:number,raster:PlaybackRasterScale=1)=>{const result=drawFrame(target,raster);latestDrawing.current=result;return result;};
  /** 止める。quiet の時は「止まった」を通知せず、再生中の表示（setPlaying）も落とさない（鳴らし直し専用。restartPlayback が続けて play する）。 */
  const halt = (quiet: boolean) => { activity.current++; audioVersion.current++; preparation.current?.abort(); preparation.current = null; setPreparing(null); playingRef.current = false; transport.current?.pause(); if (!quiet) { setPlaying(false); notifications.current.onPlaybackChanged?.(false); } };
  const pause = () => halt(false);
  const pauseAndRestore = () => {
    const operation = activity.current + 1, generation = version.current;
    pause();
    if (rasterNeedsRestore.current && activity.current === operation && generation === version.current) {
      void show(rendered.current).catch(fail);
    }
  };
  const fail = (error: unknown) => {
    const failure = previewFailure(error), generation = version.current, notify = onErrorRef.current;
    failureVersion.current++; seekIntent.current=null; pause();
    // Pausing can synchronously replace the document/lease and its error host.
    if (generation !== version.current) return;
    setError(failure.message); notify?.(failure);
  };
  const seek = async (target: number): Promise<void> => {
    manipulationHandle.current?.cancel('再生位置を変えたため、操作を取り消しました。');
    const operation = activity.current + 1;
    pause();
    // A pause subscriber may issue a newer seek/play synchronously.
    if (activity.current !== operation) return;
    const plan = planRef.current; if (!plan || plan.document.sequenceEndFrame === 0) return;
    target = Math.max(0, Math.min(plan.document.sequenceEndFrame - 1, Math.round(target)));
    const intent={frame:target};seekIntent.current=intent;
    try {
      transport.current?.seek(Math.round(target / timeNumber(plan.document.fps) * transport.current.context.sampleRate));
      await show(target).catch(fail);
    } finally { if(seekIntent.current===intent)seekIntent.current=null; }
  };
  const seekBy=(delta:number)=>seek((seekIntent.current?.frame??current.current)+delta);
  const abandonPainter=(painter:NativePreviewBridge|null,message:string)=>{
    if(renderer.current!==painter)return;
    // Discard the FIFO as well as its generation so stalled fonts/decode cannot
    // keep a later retry behind an abandoned drawing request.
    drawing.current++;painter?.dispose();latestDrawing.current=null;playbackDrawing.current=null;temporary.current=null;
    renderer.current=stage.current?new NativePreviewBridge(stage.current,projectId,legacyContext):null;
    committed.current=null;setGeometry(null);setRecoveryAvailable(true);fail(new Error(message));
  };
  const [fullscreen,setFullscreen]=useState(false);
  const [reloading,setReloading]=useState(false);
  useEffect(()=>{
    const change=()=>setFullscreen(document.fullscreenElement===box.current);
    document.addEventListener('fullscreenchange',change);return ()=>document.removeEventListener('fullscreenchange',change);
  },[]);
  const toggleFullscreen=()=>{
    const element=box.current;if(!element)return;
    // レビュー I3: requestFullscreen は Safari の一部や埋め込み環境で未実装なことがあり、
    // 呼び出すと同期 TypeError で catch() に落ちない。事前に存在確認し、念のため try/catch でも囲む。
    if(document.fullscreenElement===element){void document.exitFullscreen().catch(()=>undefined);return;}
    if(typeof element.requestFullscreen!=='function'){setError('全画面にできませんでした。ブラウザの設定を確認してください。');return;}
    try{void element.requestFullscreen().catch(()=>setError('全画面にできませんでした。ブラウザの設定を確認してください。'));}
    catch{setError('全画面にできませんでした。ブラウザの設定を確認してください。');}
  };
  const reloadPreview=async()=>{
    const painter=renderer.current;if(!painter||reloading)return;
    const at=current.current,wasPlaying=playingRef.current||preparation.current!==null;
    setReloading(true);pause();manipulationHandle.current?.cancel('再読み込みのため、操作を取り消しました。');
    try{
      drawing.current++;latestDrawing.current=null;playbackDrawing.current=null;temporary.current=null;inspectorPreview.current=null;
      await painter.reload();
      if(renderer.current!==painter)return;
      setReady(false);committed.current=null;setGeometry(null);
      await show(at);
      setError(null);setRecoveryAvailable(false);
      if(wasPlaying)await play();
    }catch(error){
      // 復元に失敗しても保存はできる。次の一手をそのまま出す。
      setRecoveryAvailable(true);
      fail(new Error(`プレビューを再読み込みできませんでした（表示のみ・編集内容は保たれています）。位置を指定し直すか、再生で再試行してください。 ${error instanceof Error?error.message:''}`.trim()));
    // レビュー I4: renderer が別ペインターへ差し替わっていても、この reloadPreview を
    // 起動した側の reloading フラグ（＝このボタンの disabled）は必ず解除する。
    // painter 一致条件を付けると、途中で projectId が変わった時にボタンが押せないまま残る。
    }finally{setReloading(false);}
  };
  interface AudioSourceKey { assetId: string; streamIndex: number; rate: Rational }
  /** 素材（速度つき）の再生用 PCM をサーバに準備させ、その情報から窓読みの PcmSource を作る。PCM 本体はまだ取らない。 */
  const describeAudio = async (source: AudioSourceKey, signal: AbortSignal): Promise<RemotePcm> => {
    const params = new URLSearchParams({ id: projectId, asset: source.assetId, stream: String(source.streamIndex), rateNum: String(source.rate.num), rateDen: String(source.rate.den), ...(legacyContext ? { context: legacyContext } : {}) });
    const response = await fetch(`${legacyContext ? '/api/legacy-preview/audio/info' : '/api/sequence/audio'}?${params}`, { signal });
    if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw new PreviewResourceError('音声を準備できません', response.status, 'pcm', !!legacyContext); }
    const prepared = await response.json() as { url: string; sampleCount: number; sampleRate: number };
    return new RemotePcm({ url: prepared.url, sampleCount: prepared.sampleCount, sampleRate: prepared.sampleRate, assetId: source.assetId, streamIndex: source.streamIndex, rate: source.rate, legacy: !!legacyContext });
  };
  /** 再生計画の中で、まだ PcmSource を持っていない素材（速度つき）。 */
  const missingAudio = (plan: ScenePlan, rate: number): Map<string, AudioSourceKey> => {
    const missing = new Map<string, AudioSourceKey>();
    for (const clip of audioPlaybackPlan(plan, rate).audibleClips) {
      const content = clip.content; if (content.kind !== 'audio') continue;
      const rateForPcm=pcmPreparationRate(content),key=pcmKey(content.assetId,content.streamIndex,rateForPcm);
      if (!pcm.current.has(key) && !missing.has(key)) missing.set(key, { assetId: content.assetId, streamIndex: content.streamIndex, rate: rateForPcm });
    }
    return missing;
  };
  /** 鳴り始めたら、次の段（等速なら 2 倍、2 倍なら 4 倍、4 倍なら 8 倍）の音声をサーバに裏で作らせておく（L を押した時の待ちを消す）。1 本ずつ・待たない・失敗は表に出さない。
   *  同じ案件・同じ段の裏準備が進行中なら中断しない（以前は等速の再生のたびに中断して作り直し、長い素材の分がいつまでも終わらないことがあった。2026-10-17）。 */
  const prewarm = (plan: ScenePlan, rate: number) => {
    const key = `${plan.document.id}:${rate}`, running = prewarming.current;
    if (running && !running.controller.signal.aborted && running.key === key) return;
    running?.controller.abort();
    const controller = new AbortController(); prewarming.current = { controller, key };
    void (async () => {
      try {
        for (const [key, source] of missingAudio(plan, rate)) {
          if (controller.signal.aborted) return;
          try { const prepared = await describeAudio(source, controller.signal); if (!controller.signal.aborted && !pcm.current.has(key)) pcm.current.set(key, prepared); else prepared.dispose(); }
          catch { return; }
        }
      } finally {
        // 失敗や中断で抜けた時も「進行中」を解除する（残すと同じ段の裏準備が次の再生で再試行されない。Codex 指摘 2026-10-17）
        if (prewarming.current?.controller === controller) prewarming.current = null;
      }
    })();
  };
  const play = async (quiet = false, resumeSample?: number) => {
    if (playingRef.current || preparation.current || !planRef.current || (!readyRef.current&&!recoveryAvailableRef.current)) return;
    const pendingSeek=seekIntent.current?latestDrawing.current:null;
    const painter=renderer.current;
    const request = new AbortController(); preparation.current = request; setPreparing('再生を準備しています…'); activity.current++;
    const audioOwner=++audioVersion.current;
    const isCurrent=()=>audioOwner===audioVersion.current&&!request.signal.aborted&&renderer.current===painter;
    try {
    // A subtitle/timeline seek can still be decoding when Play is pressed.
    // Keep pixels and the audio start on that requested position; a newer seek
    // or pause retires this playback request through the existing owner check.
    if(pendingSeek){
      await new Promise<void>((resolve,reject)=>{
        let timeout:ReturnType<typeof setTimeout>|undefined;
        const cleanup=()=>{if(timeout!==undefined)clearTimeout(timeout);request.signal.removeEventListener('abort',cancel);};
        const cancel=()=>{cleanup();resolve();};
        request.signal.addEventListener('abort',cancel,{once:true});
        pendingSeek.then(()=>{cleanup();resolve();},error=>{cleanup();reject(error);});
        timeout=setTimeout(()=>{
          cleanup();const message='再生位置の表示がタイムアウトしました。位置を指定し直すか、再生で再試行してください。';
          if(isCurrent())abandonPainter(painter,message);
          reject(new Error(message));
        },NATIVE_RESTORATION_TIMEOUT_MS);
      });
      if(!isCurrent())return;
    }
    if(recoveryAvailableRef.current){await renderManipulation(null,true);if(!isCurrent())return;}
    if(manipulationHandle.current&&!(await manipulationHandle.current.restore()))return;
    if(!isCurrent()||!planRef.current)return;
    onPlay?.();
    if(!isCurrent())return;
    const plan = planRef.current, playbackRate=playbackRateRef.current;
    const audio = context.current ?? new AudioContext({ sampleRate: 48000 }); context.current = audio;
    await audio.resume();
    if (!isCurrent()) return;
    // 足りない素材（速度つき）の情報だけを並列に取る（サーバ側はここで PCM を用意する）。
    // PCM 本体は丸ごと持たず、RemotePcm が再生位置の窓だけを Range で取り寄せる。
    const missing = missingAudio(plan, playbackRate);
    if (missing.size) {
      setPreparing('音声を準備しています…');
      await Promise.all([...missing].map(async ([key, source]) => {
        const prepared = await describeAudio(source, request.signal);
        if (isCurrent() && !pcm.current.has(key)) pcm.current.set(key, prepared); else prepared.dispose();
      }));
      if (!isCurrent()) return;
    }
    setPreparing('音声を読み込んでいます…');
    const startFrame=playbackRate>0&&current.current>=plan.document.sequenceEndFrame-1?0:
      playbackRate<0&&current.current<=0?plan.document.sequenceEndFrame-1:current.current;
    if(startFrame!==current.current){await show(startFrame);if(!isCurrent())return;}
    transport.current?.dispose(); transport.current = new NativeAudioTransport(audio, plan, pcm.current, error => { if (isCurrent()) fail(error); },playbackRate,solo.current,
      ()=>trackMeterActive.current);
    transport.current.seek(resumeSample ?? Math.round(current.current / timeNumber(plan.document.fps) * audio.sampleRate));
    const active = transport.current;
    // 再生位置の初期窓だけ待つ。残りは transport が先読みで追いかける。
    await active.prime(request.signal);
    if (!isCurrent()) return;
    setPreparing('再生を準備しています…');
    await active.play();
    if (!isCurrent()) { active.pause(); return; }
    playingRef.current = true; setPlaying(true); if (!quiet) notifications.current.onPlaybackChanged?.(true);
    if (playbackRate >= 1 && playbackRate * 2 <= 8) prewarm(plan, playbackRate * 2);
    } catch (error) { if (isCurrent()) { fail(error); throw error; } }
    finally { if (preparation.current === request) {preparation.current = null;setPreparing(null);} }
  };
  /** 再生中・準備中なら、今の位置から鳴らし直す（ソロの変更。速度の変更は「止まった」の通知を契機に位置を動かす購読者がいる前提の既存の試験があるので、従来どおり pause→play のまま）。「止まった→再生」の通知は出さない（出すと、その隙に保留していた読み直しが走って再生が止まり、メーター・再生ボタンも乱れる）。
   *  今は鳴らし直せない（描き直し中など）なら false を返し、何もしない。 */
  const restartPlayback = () => {
    if (!planRef.current || !readyRef.current) return false;
    const wasPlaying = playingRef.current, operation = activity.current + 1;
    // 音の再開位置は止める前の部品が実際に鳴らしていた位置（映像の描画 current.current は遅れていることがある）。鳴っていない時は従来の位置
    const old = transport.current, resumeSample = wasPlaying && old?.isPlaying ? old.currentSample() : undefined;
    halt(true);
    if (operation !== activity.current) return true;
    void play(wasPlaying, resumeSample).catch(() => undefined).finally(() => {
      // 鳴らし直せずに終わった（途中で別の操作が止めた時はその操作が通知済み）なら、止まったことを知らせる
      if (wasPlaying && !playingRef.current && preparation.current === null) { setPlaying(false); notifications.current.onPlaybackChanged?.(false); }
    });
    return true;
  };
  const setPlaybackRate=(next:number)=>{
    validatePlaybackRate(next);
    if(next===playbackRateRef.current)return;
    const restart=playingRef.current||preparation.current!==null,operation=activity.current+1;
    playbackRateRef.current=next;setRate(next);pause();
    if(restart&&operation===activity.current)void play().catch(()=>undefined);
  };
  // legacy エディタ（panels/Preview.tsx）向け。値が与えられた時だけ追随する（native ワークスペースは渡さない）。
  useEffect(()=>{ if(playbackRate!==undefined) setPlaybackRate(playbackRate); },[playbackRate]);
  /** ソロの段（中身）が変わったら、再生中・準備中なら今の位置から鳴らし直す（混ぜ方を作り直す。設計 §13-5）。速度を変えた時（setPlaybackRate）と同じ道。
   *  止まっている間は何もしない（次の再生が新しいソロで作る）。再生中は止めずに続ける。 */
  const soloKey = soloTrackIds?.size ? [...soloTrackIds].sort().join('\n') : '';
  const appliedSolo = useRef(soloKey);
  useEffect(() => {
    if (appliedSolo.current === soloKey) return;
    if (playingRef.current || preparation.current !== null) {
      // 版の描き直し中などで鳴らし直せない間は、今の音を鳴らし続け、準備ができた時（ready の変化）に 1 回だけ反映する
      if (!restartPlayback()) return;
    }
    appliedSolo.current = soloKey;
  }, [soloKey, ready]);
  /** ユーザーの停止（K・Space・再生ボタン・自然終了）。内部の pause と違い、速度を 1 に戻す。 */
  const stop=()=>{ if(controlledRate.current===undefined){playbackRateRef.current=1;setRate(1);} pauseAndRestore(); };
  /** J / L。準備中も「再生中」として段を上げる（準備中に連打しても 1 倍に落ちない）。 */
  const shuttle=(key:'j'|'l',shift:boolean,maxRate:4|8=8)=>{
    const action=shuttleAction({rate:playbackRateRef.current,playing:playingRef.current||preparation.current!==null,kHeld:false},key,shift,maxRate);
    if(action.kind!=='play')return;
    const wasIdle=!playingRef.current&&preparation.current===null;
    setPlaybackRate(action.rate);
    if(wasIdle)void play().catch(()=>undefined);
  };
  const readHits=():PreviewHitDisplaySnapshot|null=>{
    const record=committed.current,plan=planRef.current,painter=renderer.current;
    // ready でない間は描き直しを待っている（同じ id・同じ版のまま別のセッションに読み直した直後など）。前の描画の記録を通さない。
    if(!readyRef.current||!record||!plan||!painter||record.provisional||record.drawSerial===null||temporary.current||inspectorPreview.current||seekIntent.current)return null;
    if(record.documentId!==plan.document.id||record.revision!==plan.document.revision||record.frame!==current.current)return null;
    return painter.measureHits({documentId:record.documentId,revision:record.revision,frame:record.frame,drawSerial:record.drawSerial});
  };
  // 部品の字幕・持ち込み部品の画像は毎コマの実測を持たない。選ばれた時だけ、確定の描画の当たり判定の箱から中身の箱を逆算して枠に使う（設計書 §4.3 ②・2026-11-29 案 1）。
  // 箱は同じ版の配置で逆算するので配置に依らず、ドラッグ中（版を上げずに描く間は読み口が断る）は前の箱を今の配置で置き直す。
  const [derivedBoxes,setDerivedBoxes]=useState<DerivedScaleBoxes|null>(null),derivedRef=useRef<DerivedScaleBoxes|null>(null);
  const boxSelection=manipulation?.selected;
  /** 確定の描画の読み口から箱を読み直す（読めない間＝仮の描画・描き直し待ちは前の箱のまま）。 */
  const refreshScaleBoxes=(document:SequenceDocument,drawn:RenderedSceneGeometry,selected:readonly string[])=>{
    if(!selected.some(id=>{const clip=document.clips.find(item=>item.id===id);return !!clip&&needsDerivedScaleBox(document,clip);}))return derivedRef.current;
    const hits=readHits(),boxes=hits?derivedScaleBoxes({document,frame:drawn.frame,geometry:drawn,hits,selected}):null;
    if(boxes)derivedRef.current=boxes;
    return derivedRef.current;
  };
  useEffect(()=>{
    // 再生中は 1 コマごとに描画を歩かない（読み口は重い）。古い箱は版・コマが合わないので枠に出ない。止めた時（playing が変わる）に読み直す。
    if(!geometry||!ready||!boxSelection||playing||playingRef.current)return;
    const boxes=refreshScaleBoxes(doc,geometry,boxSelection);
    if(boxes!==derivedBoxes)setDerivedBoxes(boxes);
  // readHits は描画の記録（ref）を読む。描き終えて geometry が変わった時と選択が変わった時に読む。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[geometry,ready,selectionKey,doc,playing]);
  const manipulationGeometry=useMemo(()=>ready&&!error&&geometry?withDerivedScaleBoxes({document:doc,frame,geometry,derived:derivedBoxes,selected:boxSelection??[]}):null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ready,error,geometry,doc,frame,derivedBoxes,selectionKey]);
  /** 入力の確定で版が変わった後など、その版の確定の描画を描き終えるまで待ってから読む（設計書 §4.2 の順序）。 */
  const waitForCommittedHits=async(expected:{documentId:string;revision:number},timeoutMs=NATIVE_PICK_DRAW_TIMEOUT_MS)=>{
    const deadline=performance.now()+timeoutMs;
    for(;;){
      const plan=planRef.current;
      if(plan&&plan.document.id===expected.documentId&&plan.document.revision===expected.revision&&readyRef.current){
        const hits=readHits();if(hits)return hits;
      }
      if(performance.now()>=deadline)return null;
      await new Promise(resolve=>setTimeout(resolve,16));
    }
  };
  const candidatesAt=(client:PreviewPoint,hits:PreviewHitDisplaySnapshot,document:SequenceDocument,locks:TrackLocks)=>{
    const at=compositionPoint(client,hits);
    return at?pickCandidates({snapshot:hits,document,geometry:geometryRef.current,frame:current.current,point:at,locks}):[];
  };
  const pressDown=(event:ReactPointerEvent<HTMLDivElement>)=>{
    const bindings=pickRef.current;
    if(!bindings||drawKind||event.button!==0)return;
    // 角・端点・移動つまみ（枠の層の rect）の押下がここへ来るのは、枠の層が断った時（保存中・欄の試し表示中・操作中）だけ。
    // 選ぶ押下にしない（角のうち物の当たり領域の外側を押して、空のクリックとして選択を外さない）。
    if(event.target instanceof Element&&event.target.closest('[data-native-manipulation] rect'))return;
    if(press.current){
      // 別のポインター（2 本目の指など）は受けない。同じポインターがもう一度押せたなら、前の離しを取りこぼしている。前の押下を取り消してから受ける。
      if(press.current.pointerId!==event.pointerId)return;
      abortRef.current(event.pointerId);
    }
    // 角・端点・移動つまみと、選択中の枠の中の素の押下は、NativePreviewManipulation が押した時点で始めて伝播を止めるので、ここへは来ない。
    // 選択中の枠の中でここへ来るのは、⌥・Shift・⌘ を押していた時と、枠の層が断った時（保存中・操作中など）。
    event.preventDefault();
    try{event.currentTarget.setPointerCapture(event.pointerId);}catch{/* 捕捉できない環境でも、窓の購読で追う */}
    if(playingRef.current||preparation.current)pauseAndRestore();
    setPickNotice('');
    pickToken.current++; // 前の押下の選ぶ処理がまだ途中なら、その続きは選択も移動も起こさない
    const client={x:event.clientX,y:event.clientY},hits=readHits(),document=planRef.current?.document;
    const pressedClipId=hits&&document?candidatesAt(client,hits,document,bindings.locks()).find(item=>!item.locked)?.clipId??null:null;
    const insideSelectedFrame=event.target instanceof Element&&event.target.closest('[data-native-manipulation] polygon')!==null;
    const state=beginPress({pointerId:event.pointerId,point:client,modifiers:modifiersOf(event),insideSelectedFrame,pressedClipId});
    press.current=state;earlyFlush.current=null;
    // 選択中の枠の中を押した時は、今と同じく押した時点で入力の確定を始める（既存の監査 input-pending-pointerup の前提）。
    // 3px を待つのは移動を始める事だけ。1 回目の受け付けの可否はここで見る。
    if(insideSelectedFrame&&bindings.admission().select)earlyFlush.current={start:state.start,done:bindings.flush().catch(()=>false)};
  };
  const settle=async(state:PressState,gesture:'click'|'drag')=>{
    const token=++pickToken.current,alive=()=>token===pickToken.current;
    const early=earlyFlush.current?.start===state.start?earlyFlush.current.done:null;earlyFlush.current=null;
    if(!pickRef.current)return;
    // 選択中の線・矢印・分度器の上の 3px は何もしない（端点だけで操作する図形）。入力の確定も一時停止後の作業もここでは起こさない。
    if(gesture==='drag'&&!early&&!state.insideSelectedFrame&&!state.modifiers.shift&&!state.modifiers.meta&&state.pressedClipId
      &&pickRef.current.selected().includes(state.pressedClipId)&&isEndpointClip(planRef.current?.document.clips.find(item=>item.id===state.pressedClipId)))return;
    if(!early){
      const first=pickRef.current.admission();
      if(!first.select){setPickNotice(first.notice??'');return;}
    }
    // 押した時点で始めた確定があれば、それを待つだけ（もう一度は確定しない。自分の確定の保存中で自分を断らない）。
    if(!await (early??pickRef.current.flush())||!alive())return;
    const document=pickRef.current?.readDocument();if(!document)return;
    const hits=await waitForCommittedHits({documentId:document.id,revision:document.revision});
    if(!alive())return;
    if(!hits){setPickNotice(PICK_DRAW_NOTICE);return;}
    const bindings=pickRef.current;if(!bindings)return;
    const second=bindings.admission();
    if(!second.select){setPickNotice(second.notice??'');return;}
    const decision=resolvePick({candidates:candidatesAt(state.start,hits,document,bindings.locks()),selected:bindings.selected(),gesture,
      modifiers:state.modifiers,pressedClipId:state.pressedClipId,insideSelectedFrame:state.insideSelectedFrame});
    setPickNotice(decision.notice??'');
    if(decision.selection.kind==='replace'){pickedSelection.current=decision.selection.ids.join('\n');bindings.select(decision.selection.ids);}
    else if(decision.selection.kind==='clear'){pickedSelection.current='';bindings.clear();}
    if(!decision.drag)return;
    const third=pickRef.current?.admission();
    if(!third?.select||!third.drag){setPickNotice(third?.notice??'');return;}
    const handle=manipulationHandle.current;if(!handle)return;
    const ids=decision.selection.kind==='replace'?decision.selection.ids:[...bindings.selected()];
    if(!await handle.whenSelected(ids)||!alive())return;
    // 選ぶ前に離していたら、選ぶだけで動かさない。start の参照で、この押下のままか（次の押下に替わっていないか）も見る。
    const live=press.current;if(!live||live.start!==state.start)return;
    press.current=startDrag(live);
    await handle.beginMove({pointerId:live.pointerId,start:live.start,last:live.last,snap:decision.drag.snap});
  };
  const settleRef=useRef(settle);settleRef.current=settle;
  /** 枠の層が始めた素の押下が 3px に届かずに離された（クリック）。その点の一番手前の候補を選ぶ（選択中の物なら何もしない）。 */
  const frameClick=(at:PreviewPoint)=>{
    if(press.current)return; // 次の押下がもう始まっている
    void settleRef.current(beginPress({pointerId:-1,point:at,modifiers:{alt:false,shift:false,meta:false},insideSelectedFrame:true,pressedClipId:null}),'click').catch(()=>undefined);
  };
  const abortRef=useRef((pointerId?:number)=>{
    const state=press.current;if(!state||(pointerId!==undefined&&pointerId!==state.pointerId))return;
    press.current=null;earlyFlush.current=null;pickToken.current++; // 始めた確定はそのまま終わらせる（今の角の押下と同じ）
    if(abortPress(state)==='cancel-drag')manipulationHandle.current?.cancel();
  });
  useEffect(()=>{
    const onMove=(event:PointerEvent)=>{
      const state=press.current;if(!state)return;
      const next=movePress(state,event.pointerId,{x:event.clientX,y:event.clientY});if(!next)return;
      press.current=next.state;if(next.crossed)void settleRef.current(next.state,'drag').catch(()=>undefined);
    };
    const onUp=(event:PointerEvent)=>{
      const state=press.current;if(!state)return;
      const ended=endPress(state,event.pointerId,{x:event.clientX,y:event.clientY},modifiersOf(event));if(!ended)return;
      press.current=null;
      // 3px を越えたのが離した時（途中の pointermove が無かった）なら、ここで初めて動いた扱いで選ぶ。移動は始めない（press が空なので）。
      // 途中で越えていれば、その時に始めた処理が続いているので何もしない。
      if(ended.gesture==='click'||!state.moved)void settleRef.current(ended.state,ended.gesture).catch(()=>undefined);
    };
    const onCancel=(event:PointerEvent)=>abortRef.current(event.pointerId),onBlur=()=>abortRef.current();
    window.addEventListener('pointermove',onMove);window.addEventListener('pointerup',onUp);window.addEventListener('pointercancel',onCancel);window.addEventListener('blur',onBlur);
    return ()=>{
      window.removeEventListener('pointermove',onMove);window.removeEventListener('pointerup',onUp);window.removeEventListener('pointercancel',onCancel);window.removeEventListener('blur',onBlur);
      // 外れた後に、途中の確定・描画待ちの続きが選択や移動を起こさない。
      press.current=null;earlyFlush.current=null;pickToken.current++;
    };
  },[]);
  useImperativeHandle(ref, () => ({ saveStill,openTimecode:()=>timecodeEntryRef.current?.open(),play, pause: pauseAndRestore, seek, seekBy, setPlaybackRate, isPlaybackPending:()=>preparation.current!==null, toggle: () => { if (playingRef.current || preparation.current) stop(); else void play().catch(()=>undefined); }, frame: () => current.current, audioLevels: () => { const active = transport.current; return active?.isPlaying ? active.meterLevels() : null; },
    audioTrackLevels:()=>transport.current?.trackLevels()??null,
    measureLegacy:(kind,id)=>{const plan=planRef.current;return plan?renderer.current?.measureLegacy({documentId:plan.document.id,revision:plan.document.revision,frame:rendered.current,kind,id})??null:null;},
    readHits,waitForCommittedHits,
    flushManipulation:()=>manipulationHandle.current?.flush()??Promise.resolve(true),cancelManipulation:()=>manipulationHandle.current?.cancel(), shuttle, stop }));
  useEffect(() => {
    temporary.current=null;inspectorPreview.current=null;committed.current=null;setRecoveryAvailable(false);setPreparing(null);
    if (!stage.current) return;
    const painter = new NativePreviewBridge(stage.current, projectId, legacyContext); renderer.current = painter;
    return () => { if(playingRef.current)notifications.current.onPlaybackChanged?.(false); seekIntent.current=null; version.current++; preparation.current?.abort(); preparation.current = null; playingRef.current = false; renderer.current?.dispose(); renderer.current = null;planRef.current=null;committed.current=null;latestDrawing.current=null;playbackDrawing.current=null;
      readyRef.current=false;recoveryAvailableRef.current=false;
      transport.current?.dispose(); void context.current?.close(); context.current = null;
      prewarming.current?.controller.abort(); prewarming.current = null;
      for (const source of pcm.current.values()) if (source instanceof RemotePcm) source.dispose();
      pcm.current.clear(); };
  }, [projectId, legacyContext]);
  useEffect(() => {
    // Revisions are immutable within a session. A disk reload starts a new session
    // and may replace the graph at the same revision (or restore an older one).
    if(planSession.current===sessionId&&planRef.current?.document.id===doc.id&&planRef.current.document.revision>=doc.revision)return;
    planSession.current=sessionId;
    temporary.current=null;inspectorPreview.current=null;
    const nextPlan=scenePlanFor(doc),previous=planRef.current;
    // 共有キャッシュに当たっても、最初に作った側の構築時間を記す（場面計画の生成そのものの重さ）。
    noteOpDurationByRevision(doc.revision,'scenePlanBuild',nextPlan.buildMs);
    const keepAudio=previous?.document.id===doc.id&&(playingRef.current||preparation.current!==null)
      &&audioPlanIdentity(previous.document)===audioPlanIdentity(nextPlan.document);
    // 描き終えていない再生位置の指定（命令の応答直後の seekTo・利用者のシーク）。応答の後始末は新しい版の描画より先に走り、
    // 未復号のコマだとその描画は下の version++ で打ち切られる。最後に描けたコマへ戻さず、指定された位置で描き直す。
    const sameDocument=!previous||previous.document.id===doc.id,requested=sameDocument?seekIntent.current?.frame:undefined;
    seekIntent.current=null; version.current++; setReady(false); setRecoveryAvailable(false);
    if(!keepAudio)pause();
    setError(null); planRef.current=nextPlan; markOpByRevision(doc.revision,'scenePlan');
    if (doc.sequenceEndFrame > 0) {
      const target=Math.max(0,Math.min(sameDocument?requested??current.current:initialFrame, doc.sequenceEndFrame - 1));
      // 描き終えるまでは、コマ送りなどの相対移動もこの位置から数える（drawFrame が描き終えた時に外す）。
      if(requested!==undefined)seekIntent.current={frame:target};
      void show(target).then(()=>markOpByRevision(doc.revision,'frame')).catch(fail);
    }
    else { committed.current=null; renderer.current?.clear(); current.current = 0; setFrame(0); }
  }, [doc, projectId, legacyContext, sessionId]);
  useEffect(()=>{
    const previous=inspectorPreview.current;
    inspectorPreview.current=null;
    if(visualPreview&&visualPreview.documentId===doc.id&&visualPreview.revision===doc.revision&&doc.clips.some(c=>c.id===visualPreview.clipId&&c.content.kind==='video')){
      const preview={...doc,clips:doc.clips.map(c=>c.id===visualPreview.clipId?{...c,visual:visualPreview.visual}:c)};
      inspectorPreview.current=new ScenePlan(preview);
      pause();manipulationHandle.current?.cancel();
    }
    if(previous||inspectorPreview.current)void show(current.current).catch(fail);
  },[visualPreview,doc,projectId,legacyContext]);
  const renderManipulation=async(document:SequenceDocument|null,isTemporary:boolean)=>{
    const painter=renderer.current;
    if(isTemporary)temporary.current=document?new ScenePlan(document):null;
    else if(document){temporary.current=null;planRef.current=scenePlanFor(document);}
    if(!document){const current=manipulation?.readDocument();if(current&&(current.id!==planRef.current?.document.id||current.revision!==planRef.current?.document.revision))planRef.current=scenePlanFor(current);}
    const draw=async()=>{
      let request=show(current.current),result=await request;
      // 枠の層は操作の始めにこの描画の形を読み直す。部品の字幕などの逆算した箱もここで足す（足さないと「操作範囲を取得できません」で断られる）。
      if(document){
        const selected=manipulation?.selected??[];
        if(!result||!selected.length)return result;
        return withDerivedScaleBoxes({document,frame:result.frame,geometry:result,derived:isTemporary?derivedRef.current:refreshScaleBoxes(document,result,selected),selected});
      }
      // A seek/LUT/revision render may supersede restoration. Its old undefined
      // result is not proof of restored pixels: follow the latest actual draw.
      while(renderer.current===painter&&latestDrawing.current&&request!==latestDrawing.current){
        request=latestDrawing.current;result=await request;
      }
      if(renderer.current!==painter)throw new Error('表示するプロジェクトが変わりました。');
      if(!result&&planRef.current?.document.sequenceEndFrame)throw new Error('確定済みの配置を復元できませんでした。');
      setRecoveryAvailable(false);return result;
    };
    let timeout:ReturnType<typeof setTimeout>|undefined;
    try{
      if(document)return await draw();
      return await Promise.race([draw(),new Promise<never>((_resolve,reject)=>{
        timeout=setTimeout(()=>{
          abandonPainter(painter,'配置の復元がタイムアウトしました。保存はできます。再生で再試行してください。');
          reject(new Error('配置の復元がタイムアウトしました。保存はできます。再生で再試行してください。'));
        },NATIVE_RESTORATION_TIMEOUT_MS);
      })]);
    }catch(error){if(renderer.current===painter){if(!document)setRecoveryAvailable(true);fail(error);}throw error;}
    finally{if(timeout!==undefined)clearTimeout(timeout);}
  };
  useEffect(() => { if (planRef.current) void show(current.current).catch(fail); }, [bypassLut]);
  const content = useRef<HTMLDivElement>(null);
  const [low, setLow] = useState(false);
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      const bounds = box.current?.getBoundingClientRect();
      if (bounds) {
        const { width, height } = bounds;
        setFitScale(Math.min(width / doc.resolution.width, height / doc.resolution.height));
        if (programControls?.buttons) setViewportSize(previous => previous.width === width && previous.height === height ? previous : { width, height });
      }
      if (content.current) setLow(lowStage(content.current.clientHeight));
    });
    if (box.current) observer.observe(box.current);
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, [doc.resolution.width, doc.resolution.height, !!programControls?.buttons]);
  // 外枠は px 指定のため、使用値がブラウザの 1/64px グリッドへ丸められる。合成面の
  // 倍率を丸め後の実測矩形から縦横別に求め、両者の bounding box を一致させる
  // （差は 1/64px 未満で見た目は不変。直接操作の換算基準をどちらにしても同じ値になる）。
  useLayoutEffect(() => {
    const bounds = frameBox.current?.getBoundingClientRect();
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return;
    const next = { x: bounds.width / doc.resolution.width, y: bounds.height / doc.resolution.height };
    setSurface(previous => previous && previous.x === next.x && previous.y === next.y ? previous : next);
  }, [scale, doc.resolution.width, doc.resolution.height]);
  useEffect(() => {
    let cancelled = false, animation = 0;
    const tick = (timestamp: number) => {
      if (cancelled) return;
      const audio = transport.current, plan = planRef.current;
      if (playingRef.current && audio && plan) {
        const target = Math.min(plan.document.sequenceEndFrame - 1, Math.floor(audio.presentationSample(timestamp) / audio.context.sampleRate * timeNumber(plan.document.fps)));
        if (!playbackDrawing.current && target !== rendered.current) {
          const request=show(target, playbackRaster.current);playbackDrawing.current=request;
          void request.catch(fail).finally(()=>{if(playbackDrawing.current===request)playbackDrawing.current=null;});
        }
        if (!audio.isPlaying) {
          playingRef.current = false; setPlaying(false);
          const generation = version.current, notify = notifications.current, lastDraw = latestDrawing.current, operation = activity.current;
          const isCurrent = () => generation === version.current && operation === activity.current && transport.current === audio && !playingRef.current && !preparation.current;
          void Promise.resolve(lastDraw).then(async () => {
            if (!isCurrent()) return;
            // A preceding frame may still have been in flight when audio ended.
            // Publish ended only after the final frame actually reaches pixels.
            const finalFrame=audio.playbackRate<0?0:plan.document.sequenceEndFrame-1;
            if (rendered.current !== finalFrame || rasterNeedsRestore.current) await show(finalFrame);
            if (!isCurrent()) return;
            if (controlledRate.current === undefined) { playbackRateRef.current=1; setRate(1); }
            notify.onEnded?.(); notify.onPlaybackChanged?.(false);
          }).catch(error => { if (isCurrent()) fail(error); });
        }
      }
      animation = requestAnimationFrame(tick);
    };
    animation = requestAnimationFrame(tick); return () => { cancelled = true; cancelAnimationFrame(animation); };
  }, []);
  const fps = timeNumber(doc.fps);
  const boxes = safeAreaBoxes(doc.resolution);
  const [safeMargins,setSafeMargins] = useState<boolean>();
  const [thirds,setThirds] = useState(false), [crosshair,setCrosshair] = useState(false);
  const showSafeMargins = programControls ? safeMargins ?? safeArea : safeArea;
  useEffect(()=>{setSafeMargins(undefined);setThirds(false);setCrosshair(false);},[projectId,doc.id,!!programControls]);
  const timecode = (at: number) => {
    if (timecodeEntry) {
      const code = formatTimecode(at,fps,dropFrame);
      return code.startsWith('00:') ? code.slice(3) : code;
    }
    const seconds = at / fps;
    return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(Math.floor(seconds % 60)).padStart(2, '0')}:${String(Math.round(at) % Math.round(fps)).padStart(2, '0')}`;
  };
  // バッジは再生中だけ。0.5 は片矢印（transport.ts のラベルは 1 以上の段が前提）。
  const badge = playing && rate !== 1 ? (Math.abs(rate) < 1 ? `${rate < 0 ? '◀' : '▶'} ${Math.abs(rate)}x` : playbackRateLabel(rate)) : '';
  const playLabel = preparing ? '再生準備を中止' : playing ? '一時停止' : '再生';
  const transportHint = (label: string, action: ActionId, title?: string) => programControls ? {
    'aria-label': label, 'aria-keyshortcuts': programControls.shortcut(action),
    'data-tip': [label, programControls.keyLabel(action)].filter(Boolean).join(' '), 'data-tip-side': 'above',
  } : { title };
  const rangeButton = (action: ProgramRangeAction, disabled = false) => {
    const [label, icon] = PROGRAM_RANGE_CONTROLS[action];
    const hint=transportHint(label,action);
    const reason=!doc.sequenceEndFrame?'タイムラインに素材を置いてください。'
      :programControls?.blocked?'編集中のプログラムモニターで操作してください。'
      :disabled ? action==='go-in'?'開始点を設定してください。'
        :action==='go-out'?'終了点を設定してください。'
        :programControls?.removeReason??'開始点か終了点を設定してください。'
      :undefined;
    return <button type="button" className="btn-ghost native-transport-icon" {...hint}
      disabled={!!reason} title={reason} aria-description={reason}
      data-tip={reason ? `${label} · ${reason}` : hint['data-tip']}
      onClick={() => programControls?.run(action)}><Icon name={icon}/></button>;
  };
  const direction = badge ? (rate < 0 ? 'reverse' : 'forward') : undefined;
  const begin = <button className="btn-ghost native-transport-icon" aria-label="先頭へ" title="先頭へ（Home）" disabled={!doc.sequenceEndFrame} onClick={() => { onUserSeek?.(); void seek(0); }}><Icon name="skip-back" /></button>;
  const rewind = <button className="btn-ghost native-transport-icon" aria-label="逆再生" title="逆再生（J）" disabled={!ready || !!error || !onShuttle} onClick={() => onShuttle?.('j')}><Icon name="rewind" /></button>;
  const nextShuttle = <button className="btn-ghost native-transport-icon" aria-label="順再生" title="順再生（L）" disabled={!ready || !!error || !onShuttle} onClick={() => onShuttle?.('l')}><Icon name="fast-forward" /></button>;
  const end = <button className="btn-ghost native-transport-icon" aria-label="末尾へ" title="末尾へ（End）" disabled={!doc.sequenceEndFrame} onClick={() => { onUserSeek?.(); void seek(Math.max(0, doc.sequenceEndFrame - 1)); }}><Icon name="skip-forward" /></button>;
  const stepBack = <button className="btn-ghost native-transport-icon" {...transportHint('1フレーム戻る','frame-back','1フレーム戻る（←）')} onClick={() => seekBy(-1)}><Icon name="step-back" /></button>;
  const playButton = <button className="native-play" data-playing={playing || !!preparing} aria-label={playLabel}
          data-tip={programControls ? [playLabel, programControls.keyLabel('play-toggle')].filter(Boolean).join(' ') : undefined}
          data-tip-side={programControls ? 'above' : undefined} aria-keyshortcuts={programControls?.shortcut('play-toggle')}
          disabled={!preparing&&!playing&&(!ready || !!error)&&!recoveryAvailable} onClick={() => { if (playingRef.current||preparation.current) stop(); else void play().catch(()=>undefined); }}>
          <span className="native-play-icon native-play-icon-play"><Icon name="play" filled size={18} /></span><span className="native-play-icon native-play-icon-pause"><Icon name="pause" filled size={18} /></span>
        </button>;
  const stepForward = <button className="btn-ghost native-transport-icon" {...transportHint('1フレーム進む','frame-forward','1フレーム進む（→）')} onClick={() => seekBy(1)}><Icon name="step-forward" /></button>;
  const stillRequest = useRef<AbortController | null>(null);
  const [savingStill, setSavingStill] = useState(false);
  useEffect(() => () => stillRequest.current?.abort(), [projectId, sessionId]);
  const saveStill = async () => {
    if (programControls?.blocked || stillRequest.current || !sessionId) return;
    stop();
    const shot = committed.current;
    if (!shot || shot.provisional || shot.revision !== doc.revision) {
      programControls?.onStillError?.('プレビューが更新されてからフレームを書き出してください');
      return;
    }
    const request = new AbortController();
    stillRequest.current = request;
    setSavingStill(true);
    try {
      const blob = await fetchSequenceStill(projectId, { sessionId, revision:shot.revision, frame:shot.frame, bypass:bypassLut }, request.signal);
      if (!request.signal.aborted) downloadFrame(blob, 'program-' + shot.frame + '.png');
    } catch (error) {
      if (!request.signal.aborted) programControls?.onStillError?.(error instanceof Error ? error.message : 'フレームを書き出せませんでした');
    } finally {
      stillRequest.current = null;
      setSavingStill(false);
    }
  };
  const programButtons = programControls?.buttons;
  const chooseMagnification = (value: MonitorMagnification) => {
    setMagnification(value); setPan({x:0,y:0});
  };
  const magnificationLabel = (value: MonitorMagnification) => value === 'fit' ? '画面に合わせる' : `${value}%`;
  const qualityOptions = [[1,'フル'],[0.5,'1/2'],[0.25,'1/4']] as const;
  const openProgramContext = (event: MouseEvent<HTMLElement>) => {
    programControls?.openContextMenu?.(event, [
      ...MONITOR_MAGNIFICATIONS.map(value => ({
        label:'倍率 · ' + magnificationLabel(value), checked:magnification === value, run:() => chooseMagnification(value),
      })),
      ...qualityOptions.map(([value,label], index) => ({
        label:'再生画質 · ' + label, checked:playbackQuality === value, divider:index === 0,run:() => setPlaybackQuality(value),
      })),
      {label:'セーフマージンを表示',checked:!!showSafeMargins,divider:true,run:()=>setSafeMargins(!showSafeMargins)},
      {label:'三分割ガイドを表示',checked:thirds,run:()=>setThirds(!thirds)},
      {label:'中央の十字を表示',checked:crosshair,run:()=>setCrosshair(!crosshair)},
      {label:'色のスコープを表示',checked:scopesOpen,disabled:!sessionId||!doc.sequenceEndFrame||programControls.blocked,
        run:()=>setScopesOpen(open=>!open)},
      {label:'表示中のコマを書き出す',divider:true,disabled:savingStill || !sessionId || !ready || !!error || programControls.blocked,
        run:() => { void saveStill(); }},
    ]);
  };
  const configuredProgramButtons = programControls && programButtons ? (() => {
    const label = (id: string) => EDIT_BUTTONS.program.find(([name]) => name === id)![1];
    const preparing = (id: PreparingControlId<'program'>, icon: Parameters<typeof Icon>[0]['name']) =>
      <NativePreparingButton control={`program:${id}`} label={label(id)} icon={icon} className="native-transport-icon" tipSide="above" onNotice={() => programControls.onPreparing?.()} />;
    const controls: Record<string, ReactNode> = {
      'find-similar': preparing('find-similar', 'search'),
      marker: programControls.onMarkers ? <button type="button" className="btn-ghost native-transport-icon"
        aria-label={label('marker')} data-tip={label('marker')} data-tip-side="above" onClick={programControls.onMarkers}><Icon name="message" /></button>
        : null,
      'mark-in': rangeButton('mark-in'),
      'mark-out': rangeButton('mark-out'),
      'go-in': rangeButton('go-in', !programControls.allowIn),
      'frame-back': stepBack,
      play: playButton,
      'frame-forward': stepForward,
      'go-out': rangeButton('go-out', !programControls.allowOut),
      lift: rangeButton('lift', !programControls.canRemove),
      extract: rangeButton('extract', !programControls.canRemove),
      'export-frame': <button type="button" className="btn-ghost native-transport-icon"
        aria-label={label('export-frame')} data-tip={label('export-frame')} data-tip-side="above"
        aria-busy={savingStill} disabled={savingStill || !sessionId || !ready || !!error || programControls.blocked}
        onClick={() => void saveStill()}><Icon name="export" /></button>,
      compare: preparing('compare', 'layout-wide'),
      proxy: preparing('proxy', 'film'),
      mute: preparing('mute', 'mute'),
      'edit-buttons': <button type="button" className="btn-ghost native-transport-icon"
        aria-label={label('edit-buttons')} data-tip={label('edit-buttons')} data-tip-side="above" onClick={programControls.openButtonSettings}><Icon name="plus" /></button>,
    };
    return programButtons.filter(item => item.visible).map(({ id }) => <Fragment key={id}>{controls[id]}</Fragment>);
  })() : undefined;
  const clock = timecode(frame), lastSeparator = Math.max(clock.lastIndexOf(':'),clock.lastIndexOf(';'));
  const position = <output aria-label="再生位置" className="native-timecode">{clock.slice(0,lastSeparator+1)}<span className="native-timecode-frames">{clock.slice(lastSeparator+1)}</span></output>;
  const openClockMenu = onDropFrameChange && programControls?.openContextMenu ? (event: MouseEvent<HTMLElement>) => {
    if ((event.target as Element).closest('input')) return;
    event.stopPropagation();
    programControls.openContextMenu?.(event, [
      {label:'ノンドロップフレーム表示',radio:true,checked:!dropFrame,run:() => onDropFrameChange(false)},
      {label:'ドロップフレーム表示',radio:true,checked:dropFrame,run:() => onDropFrameChange(true)},
    ]);
  } : undefined;
  return <section className="native-preview" data-tutorial="preview" aria-label={`${monitor}モニター`}
    onContextMenu={programControls?.openContextMenu ? openProgramContext : undefined}>
    {/* T31 回帰: 再読み込み・全画面はプレビュー枠の内側に絶対配置していたため、映像の上へ重なり
        書き出しフレームとの画素比較（native-image-manipulation-audit.ts）を落としていた。
        見出し行の右端＝プレビュー枠の外へ出す。全画面中は見出しごと隠れるので Esc で戻る。
        R2-M2: その案内は全画面に入る前しか読めないので、非全画面側の title にも書く。 */}
    <div className="native-panel-heading"><span data-monitor-title={monitor==='プログラム'?'program':undefined}>{monitor}</span>{notice}<span>{doc.resolution.width} × {doc.resolution.height} · {fps.toFixed(2).replace(/\.00$/, '')} fps</span>
      <div className="native-preview-tools">{cameraTools}
        {onFitPanels&&<button className="btn-ghost native-header-icon" aria-label="映像に合わせてパネル幅を整える" title="映像の左右の余白を使ってパネルを広げる" onClick={onFitPanels}><Icon name="layout-wide"/></button>}
        {/* レビュー M6: legacy の Preview.tsx にも同名ボタン「プレビューを再読み込み」がある。
            native と legacy は同時に描画されないため名前は意図して揃えたまま維持する。 */}
        <button className="btn-ghost native-header-icon" aria-label="プレビューを再読み込み" title="プレビューを再読み込み" disabled={reloading} onClick={()=>void reloadPreview()}><Icon name="refresh"/></button>
        <button className="btn-ghost native-header-icon" aria-label={fullscreen?'全画面を終了':'全画面で表示'} aria-pressed={fullscreen} title={fullscreen?'全画面を終了（Esc）':'全画面で表示（全画面中は Esc で戻る）'} onClick={toggleFullscreen}><Icon name={fullscreen?'minimize':'maximize'}/></button>
      </div>
    </div>
    {geometry?.trackMatteSkipped&&geometry.revision===doc.revision&&geometry.frame===frame&&
      <p className="native-subtle" role="status">マットに使えない映像・画像を切り抜きの元から外しました。</p>}
    {geometry?.stillLutUnavailable&&geometry.revision===doc.revision&&geometry.frame===frame&&
      <p className="native-subtle" role="status">LUT を読み込めないため、画像を LUT なしで表示しています。</p>}
    {monitorControls}
    <div className="native-preview-content" ref={content} data-low={low ? 'true' : undefined}>{isValidElement(addBar) ? cloneElement(addBar as ReactElement<{ vertical?: boolean }>, { vertical: !low }) : addBar}
    <div className="native-preview-box" ref={box} data-hand={hand || undefined}
      onPointerDownCapture={event => {
        if (!hand || event.button !== 0 || (event.target as Element).closest('button,input,select')) return;
        event.preventDefault();
        event.stopPropagation();
        panDrag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, from: shownPan };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const drag = panDrag.current;
        if (!hand || !drag || drag.pointerId !== event.pointerId) return;
        setPan(clampMonitorPan({ x: drag.from.x + event.clientX - drag.x, y: drag.from.y + event.clientY - drag.y }, picture, viewportSize));
      }}
      onLostPointerCapture={event => { if (panDrag.current?.pointerId === event.pointerId) panDrag.current = null; }}>
      {/* 枠は scale を掛けた px を指定するため、使用値がブラウザの 1/64px グリッドへ丸められる。
          合成面は丸め後の枠の実測値から縦横別の倍率を受け取り、枠と同じ矩形に揃える。
          直接操作の換算には、その合成面（下の transform 済み要素）を渡す。 */}
      {shapeDraw&&!shapeDraw.hideTools&&<NativeShapeToolbar active={drawKind} disabled={shapeDraw.disabled} onPick={shapeDraw.onPick}
        onPlaceDefault={()=>{
          if(!drawKind)return;
          const base:ShapeDraft={kind:drawKind,...DEFAULT_SHAPE_BOX,stage:'drag'};
          const placed=drawKind==='angle'?{...base,x3:DEFAULT_SHAPE_BOX.x2,y3:DEFAULT_SHAPE_BOX.y1}:base;
          void shapeDraw.onComplete(shapeDraftData(placed,shapeDraw.color)).catch(()=>undefined);
        }}/>}
      <div className="native-preview-stage" ref={frameBox} style={{ width: picture.width, height: picture.height, left: shownPan.x, top: shownPan.y }}
        data-native-drawing={drawKind??undefined}
        onPointerDown={event=>{drawDown(event);if(!drawKind)pressDown(event);}} onPointerMove={drawMove} onPointerUp={drawUp} onPointerCancel={drawCancel}
        // 離した時の lostpointercapture は pointerup の後に来るので、その時には press が空で何もしない。ドラッグ中に捕捉が外れた時だけ取消になる。
        onLostPointerCapture={event=>abortRef.current(event.pointerId)}>
        <div ref={stage} style={{ position: 'relative', width: doc.resolution.width, height: doc.resolution.height, transform: `scale(${surface?.x ?? scale}, ${surface?.y ?? scale})`, transformOrigin: 'top left' }} />
        {manipulation&&!drawKind&&<NativePreviewManipulation ref={manipulationHandle} {...manipulation} document={doc} frame={frame} geometry={manipulationGeometry} stage={stage} pause={pauseAndRestore} render={renderManipulation}
          deferFramePress={!!pick} onFrameClick={pick?frameClick:undefined} externalNotice={pickNotice||undefined}/>}
        {draft&&<svg className="native-shape-draft" aria-label="図形の下書き" viewBox={`0 0 ${doc.resolution.width} ${doc.resolution.height}`} preserveAspectRatio="none">
          <NativeShapeDraftBody draft={draft} width={doc.resolution.width} height={doc.resolution.height}/>
          <text x={draft.x2*doc.resolution.width+8} y={draft.y2*doc.resolution.height-8} className="native-shape-draft-chip">{shapeDraftChip(draft,doc.resolution)}</text>
        </svg>}
      </div>
      {/* 実測: フレーム枠の内側に置くと、生 DOM 合成面と書き出しフレームを 1px 以下の誤差で
          突き合わせる監査（native-graphics-position-audit.ts の maxDelta<=1）が常に赤になる
          （破線が実際に描画されてしまうため）。ガイドは書き出しに焼き込まれない編集専用の
          UI 装飾なので、合成面と同じ矩形をフレーム枠の外側（box 基準の絶対配置）に重ねる。 */}
      {showSafeMargins&&<div className="native-safe-area" aria-hidden="true" style={{width:picture.width,height:picture.height,left:`calc(50% + ${shownPan.x}px)`,top:`calc(50% + ${shownPan.y}px)`}}>
        <div className="native-safe-area-frame" style={{left:`${boxes.safe.left*100}%`,top:`${boxes.safe.top*100}%`,width:`${boxes.safe.width*100}%`,height:`${boxes.safe.height*100}%`}}/>
        {programControls && <div className="native-safe-area-frame" style={{left:'10%',top:'10%',width:'80%',height:'80%'}}/>}
        {!programControls&&boxes.band&&<div className="native-safe-area-band" style={{left:`${boxes.band.left*100}%`,top:`${boxes.band.top*100}%`,width:`${boxes.band.width*100}%`,height:`${boxes.band.height*100}%`}}/>}
      </div>}
      {programControls&&(thirds||crosshair)&&<div className="native-safe-area" aria-hidden="true"
        style={{width:picture.width,height:picture.height,left:`calc(50% + ${shownPan.x}px)`,top:`calc(50% + ${shownPan.y}px)`}}>
        {([...(thirds?[100/3,200/3]:[]),...(crosshair?[50]:[])]).flatMap(at=>[
          <div key={`x-${at}`} className="native-monitor-guide" data-native-guide="x" style={{left:`${at}%`}}/>,
          <div key={`y-${at}`} className="native-monitor-guide" data-native-guide="y" style={{top:`${at}%`}}/>,
        ])}
      </div>}
      {preparing && !error && <div className="native-preview-status"><TaskProgress label={preparing} compact/></div>}
      {!preparing && !ready && showFrameLoading && !error && <div className="native-preview-status">{doc.sequenceEndFrame ? <TaskProgress label={rendered.current<0?"プレビューを準備中…":"表示を更新中…"} compact/> : '素材をタイムラインへ配置してください'}</div>}
      {error && <div className="native-preview-status" role="alert">{error}</div>}
      {badge && <span className="native-rate-overlay" aria-hidden="true">{badge}</span>}
    </div>
    {cameraAngles}
    </div>
    {programButtons && <div className="native-monitor-options" role="group" aria-label="プログラムモニターの表示">
      <select className="native-monitor-select" aria-label="プログラムの表示倍率" value={magnification}
        onChange={event => chooseMagnification(event.target.value as MonitorMagnification)}>
        {MONITOR_MAGNIFICATIONS.map(value => <option key={value} value={value}>{magnificationLabel(value)}</option>)}
      </select>
      <select className="native-monitor-select" aria-label="プログラムの再生画質" value={playbackQuality}
        onChange={event => setPlaybackQuality(Number(event.target.value) as PlaybackRasterScale)}>
        {qualityOptions.map(([value,label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <button type="button" className="native-transport-icon" aria-label="プログラムモニターの設定"
        aria-haspopup="menu" data-tip="プログラムモニターの設定" data-tip-side="above" onClick={openProgramContext}><Icon name="sliders"/></button>
    </div>}
    <div className="native-transport" data-program-controls={programControls ? 'true' : undefined} data-button-layout={programButtons ? 'customizable' : undefined}
      onKeyDown={programControls ? event => { if (event.key === 'Enter') event.stopPropagation(); } : undefined}>
      <div className="native-timecode-group" onContextMenu={openClockMenu}>{timecodeEntry && TrackTimecodeEntry ? <TrackTimecodeEntry ref={timecodeEntryRef} ariaShortcut={timecodeShortcut} frame={frame} fps={fps} endFrame={doc.sequenceEndFrame} dropFrame={dropFrame} onSeek={at => { onUserSeek?.(); void seek(at); }}>{position}</TrackTimecodeEntry> : position}<span className="native-timecode-total">/ {timecode(doc.sequenceEndFrame)}</span></div>
      <div className="native-transport-keys" role={programControls ? 'group' : undefined}
        aria-label={programControls ? 'プレビューの操作' : undefined}>
        {configuredProgramButtons ?? <>
        {programControls ? <>{rangeButton('mark-in')}{rangeButton('mark-out')}{rangeButton('go-in', !programControls.allowIn)}</> : <>{begin}{rewind}</>}
        {stepBack}{playButton}{stepForward}
        {programControls ? <>{rangeButton('go-out', !programControls.allowOut)}{rangeButton('lift', !programControls.canRemove)}{rangeButton('extract', !programControls.canRemove)}</> : <>{nextShuttle}{end}</>}
        </>}
      </div>
      <span className="native-rate-badge" data-direction={direction} aria-live="polite">{badge}</span>
    </div>
    <div className="native-seek"><input aria-label="シークバー" type="range" min={0} max={Math.max(0,doc.sequenceEndFrame-1)} step={1} value={frame} disabled={!doc.sequenceEndFrame} onChange={event=>{onUserSeek?.();void seek(Number(event.target.value));}}
      // 追加の編集配置の編集タブだけ、マウスで動かした後はフォーカスを外す。残すと入力欄の扱いになり、I・O などワークスペースのキーが全部効かない。離す位置はつまみの外でもよい
      onMouseDown={releaseSeekFocus?event=>{const slider=event.currentTarget;window.addEventListener('mouseup',()=>slider.blur(),{once:true});}:undefined}
      onKeyDown={event=>{
        // The thumb reports the displayed frame, which can lag decoding. Base
        // repeated keyboard steps on the pending request, just like frame buttons.
        const delta=event.key==='ArrowRight'||event.key==='ArrowUp'?1:event.key==='ArrowLeft'||event.key==='ArrowDown'?-1:0;
        if(delta){event.preventDefault();void seekBy(delta);}
      }}/></div>
    {scopesOpen&&sessionId&&programControls&&!programControls.blocked&&!!doc.sequenceEndFrame&&
      <NativeDeferredPanel><NativeFrameScopePanel projectId={projectId} sessionId={sessionId} revision={doc.revision} frame={frame} bypass={bypassLut}
        paused={ready&&!playing&&!preparing&&!visualPreview&&!error} onClose={()=>setScopesOpen(false)}/></NativeDeferredPanel>}
  </section>;
});

/**
 * 下書きを完成品と同じ幾何で破線描画する（文書には触れない）。
 * レビュー Minor 4: 矢印は線のみ描く。矢尻（sceneRenderer.tsx の SVG marker）は
 * shapeGeometry.ts に幾何として存在しないため、下書きでは再現しない。
 */
function NativeShapeDraftBody({draft,width,height}:{draft:ShapeDraft;width:number;height:number}){
  const g=shapeSvgGeometry(draft,width,height);
  const dash={fill:'none',stroke:'currentColor',strokeWidth:2,strokeDasharray:'6 4'} as const;
  if(draft.kind==='rect')return <rect x={g.rectX} y={g.rectY} width={g.rectW} height={g.rectH} {...dash}/>;
  if(draft.kind==='ellipse')return <ellipse cx={g.cx} cy={g.cy} rx={g.rx} ry={g.ry} {...dash}/>;
  if(draft.kind==='triangle')return <polygon points={trianglePoints(g.x1,g.y1,g.x2,g.y2).map(p=>`${p.x},${p.y}`).join(' ')} {...dash}/>;
  if(draft.kind==='angle'){
    const vertex={x:g.x1,y:g.y1},a={x:g.x2,y:g.y2},b={x:(draft.x3??draft.x1)*width,y:(draft.y3??draft.y1)*height};
    return <g {...dash}>
      <line x1={vertex.x} y1={vertex.y} x2={a.x} y2={a.y}/>
      <line x1={vertex.x} y1={vertex.y} x2={b.x} y2={b.y}/>
      <path d={angleArcPath(vertex,a,b,Math.min(width,height)*.08)}/>
    </g>;
  }
  return <line x1={g.x1} y1={g.y1} x2={g.x2} y2={g.y2} {...dash}/>;
}
