import NativeTrackHeader from './NativeTrackHeader';
import { hasRateRamp, isReverseMedia } from '../../core/sequence/mediaSourceTime';
import { expandEditGroups, planClipCopies, planOverwriteMove, selectedTransferClips } from './editing/clipTransfers';
import type {NumberedEditNote} from '../../core/sequence/editNotes';
import {EDIT_NOTES_LANE_HEIGHT,type DraftMarker} from './editNotesUi';
import { availableEditNotesLane as notesLanePart } from './availableEditNotesLane';
import type {SilenceRange} from '../../shared/silenceCut';
import {trackHeights,DEFAULT_TRACK_HEIGHT,MIN_TRACK_HEIGHT,MAX_INDIVIDUAL_TRACK_HEIGHT,individualTrackHeight,CAPTION_TRACK_HEIGHT,trackTrackHeight} from './trackHeight';
import {useTrackHeights} from './useTrackHeights';
import {timelineLayout,timelineMetrics,trackNumbers,type TimelineChrome} from './timelineLayout';
import type { TrackHeaderProps } from './trackPlacement';
import { DEFAULT_SNAP_DISTANCE_PX, DEFAULT_TIMELINE_DISPLAY, type TimelineDisplayOptions } from './timelineDisplay';
import { CLIP_LABEL_COLORS } from './clipLabelColors';
import {NO_SOLO} from '../../preview/native/audioSolo';
import {formatTimecode} from '../../shared/timecode';
import { toneX } from './toneX';
import { ToneScrollClip } from './toneScrollClip';
import { scrollBand, scrollBandSpan } from './scrollBand';
import { ZoomStretchView } from './zoomStretchView';
import type { PlayheadStore } from './playheadStore';
import { PlayheadDriver } from './playheadDriver';
import { LiveTimecodeText } from './LivePlayhead';
import { renderTrackInOutRow, renderTrackKindGap, renderTrackLockStripes, renderTrackRulerTimecode, renderTrackTimelineNotice } from './availableTrackTimelineDecorations';
import {usePanelResize} from './usePanelResize';
import { timelineToolZoom, ZOOM_DRAG_SLOP } from './editing/editTools';
import { forwardRef, useDeferredValue, useImperativeHandle, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type CSSProperties, type MouseEvent, type DragEvent } from 'react';
import { activeEditGroupIds, clipEnd, type SequenceClip, type SequenceDocument, type SequenceTrack, type SequenceTransition } from '../../core/sequence/model';
import {isCompoundGroupId} from './editing/editGroups';
import { timeNumber } from '../../core/sequence/time';
import type { NativeCommand } from './api';
import { countTimelineRender, markOpByRevision } from './opTiming';
import { traceFields, traceRender } from './renderTrace';
import {scenePlanFor} from '../../core/sequence/scenePlan';
import {hasSceneFade,sceneFadeJoins,sceneFadeTargetKey,type SceneFadeTarget} from '../../core/sequence/sceneFadeEdits';
import {NativeTimelineWaveform} from './NativeWaveform';
import {NativeArchivedMedia} from './NativeArchivedMedia';
import {NativeFilmstrip} from './NativeFilmstrip';
import {NativeTimelineClipRow,kindName,type ClipRowHandlers} from './NativeTimelineClipRow';
import {VOLUME_DRAG_SLOP,formatVolumeDb,volumeAfterDrag,volumeCommand,volumeLineTop,volumeTopInClip,pointVolumeDb,volumePointAtFrame,volumePointCommand} from './volumeLine';
import {volumeClockAt,volumePointFrame} from '../../core/sequence/audioVolumeCurve';
import {zoomStretchReach} from '../timeline/timelineScroll';
import {visibleRulerTicks,waveformTileViewport} from './timelineTiles';
import {waveformGain,type WaveformPref} from '../layout/waveformPref';
import {revealRowDelta} from './timelineReveal';
import {clipHandleWidth,clipHandleHitWidth} from '../timeline/clipHandles';
import {CLICK_MOVE_THRESHOLD_PX} from '../timeline/timelineGeometry';
import {followPlayheadScroll,useNativeTimelineViewport} from './useNativeTimelineViewport';
import {useNativeAssetDrop} from './useNativeAssetDrop';
import {resolveCutBoundary} from '../../core/sequence/cutArchive';
import { gapAt } from './editing/editPoints';
import {NO_TARGETS} from './editing/trackTargets';
import {NO_LOCKS,type TrackLocks} from './editing/trackLock';
import {SequenceError} from '../../core/sequence/errors';
import {checkRippleDependency,dependencyRefusalNotice,everyClipTrackLocked,rippleScopeKey,rippleSuccessNotice,scopedRippleCommand,scopedTrimPlan} from './editing/rippleLockPlan';
import {ALL_LOCKED_NOTICE,keptMoveNotice,keptSplitNotice,redirectLockedDrop,unlockedSide} from './editing/lockAdjust';
import {mediaPlacementDuration} from './library/placement';
import type { Span } from './editing/opPlan';
import { clampToMedia } from './trackEditing/mediaRoom';
import { planRateStretch } from './trackEditing/rateStretch';
import { planRoll } from './trackEditing/rollOps';
import { planSlide, planSlip, selectAlongTimeline } from './trackEditing/trackTools';
import {finishDisplayMapFor,finishArchivedToDisplay,finishDisplayPoint,finishLiveToDisplay,projectFinishLiveRange} from './finishDisplayMap';
import {finishBandNotice,finishBandTrackId,finishCutBands} from '../../core/sequence/finishCutBands';
import {NativeFinishGapLayer,type FinishCommandSender,type FinishGapNotice} from './NativeFinishGapLayer';
import {NativeFinishCutTrack,type NativeFinishCutTrackHandle,type NativeFinishCutTrackProps} from './NativeFinishCutTrack';
import { Icon } from '../Icon';
import { trackAccent, trackKindAccent, TRACK_ACCENTS } from './trackAccent';
import { useTrackColors } from './useTrackColors';
import {NativeDragTooltip} from './NativeDragTooltip';
import {snapFrame as snapToTarget,targetDisplayBias,type SnapTarget} from './snapIndex';
import {scheduleSnapTargets,snapTargetsFor} from './snapTargets';
import {scrubFrame} from './scrubTarget';
import {rulerLabelFromSeconds,rulerStep} from './rulerStep';
import {clipSeekTarget} from './clipSeek';
import {laneMode,medianClipWidth,NARROW_CLIP_BELOW} from './densityLane';
import {NativeDensityLane} from './NativeDensityLane';
import type {RippleTrimPlan} from '../../core/sequence/rippleTrim';
import './native-timeline-interaction.css';
import {mainTracks} from '../../core/sequence/mainTrack';
import {importPhaseLabel,type ImportFrame} from './importFrames';
import './native-import.css';
import type {RunEnd} from './useNativeSession';
import {isEscape} from './keyboard';
import {livePendingTrim,pendingTrimFrom,type PendingTrim} from './pendingTrim';

/**
 * rippleTrimPlan が「詰める」を最後までやらなかった理由 → 画面に出す文言。`reject` も `clamp` も持つので
 * 名前は RIPPLE_NOTICE（拒否だけの表ではない）。
 * `reject` は ripple を外した従来トリムに落ちたことを、`clamp` の `linked-overhang` は
 * 文書が 1 バイトも変わらない no-op になることを伝える（T4 レビュー Minor 7）。
 * `Record` なので、理由コードを増やしたらここも足さないと型検査が止める。
 */
export const RIPPLE_NOTICE: Record<Extract<RippleTrimPlan,{kind:'reject'}>['reason']
  |NonNullable<Extract<RippleTrimPlan,{kind:'clamp'}>['reason']>, string> = {
  transition: '転換・フェードが掛かっている範囲は「詰める」ができません。通常のトリムで端だけを動かしました（隙間が残ります）。先に転換を解除してください。',
  speed: '速度を登録したクリップと固定挿入は「詰める」ができません。通常のトリムで端だけを動かしました。',
  invalid: 'クリップには 1 フレーム以上必要です。',
  dependency: 'ロック中の段とつながっているクリップがあるため、この編集はできません。その段のロックを外してから、もう一度操作してください。',
  ownership: '過去の完成尺の所有元を特定できないため、この役割変更はできません',
  'linked-overhang': '一緒に動くクリップが押し出す位置をまたいでいるため、隣の手前で止まります。先にリンクを外すか、隣のクリップを動かしてください。',
  'fixed-insert-length': '固定挿入がある案件では末尾の長さを保てないため押し出しません。隣の手前で止まります。',
};

/**
 * ドラッグ中の clamp ゴースト（止まりの理由を出す）。`reason` ごとに文言が異なるので、
 * 理由を追加したら型検査で漏れが止まる。`reason` が undefined の場合は別途で 'ここで止まる' に。
 */
export const RIPPLE_CLAMP_GHOST: Record<
  NonNullable<Extract<RippleTrimPlan, {kind:'clamp'}>['reason']>,
  string
> = {
  'linked-overhang': '一緒に動くクリップが重なるのでここで止まる',
  'fixed-insert-length': '固定挿入があるためここで止まる',
};

/**
 * 開始端の結合は必ず左隣の先頭へ着地する（左への押し出しは提供しない・設計 §3）。要求した端が
 * それより左だった分は文書に反映されないので、無言で捨てずに伝える（最終広域レビュー M-4）。
 */
export const RIPPLE_JOIN_START_NOTICE='左隣より先へは戻せません。2 本を 1 本に戻し、左隣の先頭で止めました。';
/** トリムの確定に失敗した時。確定待ちを解いて元の長さで描き直す（設計 §2-6）。 */
export const TRIM_FAILED_NOTICE='調整を確定できませんでした。元の長さに戻しました。';
const TRIM_OUTCOME_NOTICES:readonly string[]=[...Object.values(RIPPLE_NOTICE),RIPPLE_JOIN_START_NOTICE];
/** 確定待ちのクリップを隣より前に出す。延長（結合・押し出し）は後ろに並ぶ右隣の下に隠れるため。隣の名札（1）・端のつまみ（2）より上、再生ヘッド（4）より下。 */
const SETTLING_Z=3;

import {draggedEffect} from './trackEditing/effectCatalog';
import {planEffect} from './trackEditing/effectApply';

export type NativeTool = 'select' | 'razor' | 'range' | 'ripple' | 'roll' | 'fit-duration-by-speed' | 'track-select' | 'track-select-back' | 'slip' | 'slide' | 'hand' | 'zoom' | 'rect-mask' | 'ellipse-mask';
/** 色点メニューの高さ（余白 16＋22px の点 2 段＋隙間 5＋「自動に戻す」26＋隙間 5）。下端で上開きへ切り替える判定に使う（M-7）。 */
const COLOR_MENU_HEIGHT = 104;
export interface NativeRange { startFrame: number; endFrame: number; /** なぞり始めたトラック。定規からのなぞりは null。 */ trackId: string | null; /** 隙間を押して選んだ範囲（追加の編集配置）。 */ gap?: true }
export type NativeTimelineMenuTarget =
  | { kind: 'volume-key'; id:string; at:number }
  | { kind: 'clip'; id: string; frame: number }
  | { kind: 'track'; id: string; resetHeight(): void }
  | { kind: 'ruler'; frame: number }
  | { kind: 'empty'; trackId: string | null; frame: number };
// Rec 3: NativeWorkspace の各テストは NativeTimeline を vi.mock で差し替える。モックのハンドルが
// このキー集合とずれると flush() 等が「is not a function」で Unhandled Rejection になる（I-1）。
// 型からは実行時にキーを取れないので、定数を export してテスト側（NativeTimeline.handleKeys.test.ts）
// が各モックの返り値キー集合と突合する。
export const TIMELINE_HANDLE_KEYS = ['flush', 'restoreCut', 'fitZoom', 'revealClipRow'] as const;
export interface NativeTimelineHandle {flush():Promise<boolean>;restoreCut():Promise<boolean>;fitZoom():void;
  /** プレビューで選んだクリップの行が隠れていれば、縦にだけ送る。 */
  revealClipRow(clipId:string):void}
const TrackHeader: React.ComponentType<TrackHeaderProps> | undefined = NativeTrackHeader;

interface Props {
  display?: TimelineDisplayOptions;
  effectDropBlocked?: boolean;
  dropFrame?: boolean;
  snapDistancePx?: number;
  trackTrackHeightOverride?: {height?: number};
  onEditContextMenu?(event: MouseEvent<HTMLElement>, target: NativeTimelineMenuTarget): void;
  /** Opts into trimming clips independently. The default trims linked clips together. */
  unlinkedTrim?:boolean;
  projectId:string;waveform:WaveformPref;trackHeight?:number;silenceCandidates?:SilenceRange[];
  document: SequenceDocument; frame: number; selected: string[]; range: NativeRange | null; tool: NativeTool; zoom: number; snap: boolean;
  /**
   * 再生の時刻の入れ物（タイムラインを滑らかにする 段階 1-3・playheadStore.ts）。あれば再生中は frame（確定の値）が止まったままで、
   * 再生ヘッドの位置と追従スクロールは rAF で直接書き、左上の時刻だけが 1 秒に数回描き直す。止まっている時は frame と同じ値。
   */
  playheadStore?: PlayheadStore;
  /** 「詰める」トグル。既定 true（製品の既定と一致。RT6: 呼び出し元が prop を省略しても無言で OFF にならないよう昇格）。OFF では `ripple` キー自体を送らない。 */
  ripple?: boolean;
  /** 詰めて調整の工具を使えない理由（追加の編集配置）。あれば、その工具では端をつかませずに理由を出す（ふつうのトリムに落とさない）。 */
  rippleUnavailable?: string;
  /** Workspace 側で新しい手編集を始めた世代。印・seek では変えず、前の一時通知だけを消す。 */
  noticeReset?: number;
  /** 成功の知らせ（キーの編集でも同じ帯に出す。serial が変わるたびに出す）。帯に別の文が出ていれば、そちらを残す。 */
  keptNotice?: { text: string; serial: number } | null;
  /** 追加の編集配置のイン〜アウト（画面の状態）。帯だけを描く。 */
  inOut?: Span | null;
  /** 追加の編集配置の編集タブ: 選択工具で隙間を押すと隙間を選ぶ（再生位置は動かさない）。 */
  selectGaps?: boolean;
  /** false なら、クリップを押しても選ぶだけで再生位置は動かさない（追加の編集配置の編集タブ）。既定は true。 */
  seekOnClipClick?: boolean;
  /** true なら、詰めて調整（B）は端を素材の端より先へ延ばさない（追加の編集配置の編集タブ）。既定は false（最後の絵を止めて延ばせる）。 */
  stopAtMediaEnd?: boolean;
  /** true なら、再生ヘッドが動いて見えている範囲の外へ出た時、その位置が見える範囲の中央に来るようスクロールする（追加の編集配置の編集タブ）。既定は false。 */
  followPlayhead?: boolean;
  /** タイムラインの見た目の種類（設計 §9）。'track'・'track-only' は追加の編集配置の編集タブだけ。既定は 'harness'（今の見た目）。 */
  chrome?: TimelineChrome;
  /** 編集タブの track 配置で、クリップ内に速度と重なり転換の帯を表示する。 */
  steelClips?:boolean;
  /** ソロにしている音声トラック（設計 §6・§13-5。編集タブの画面の状態）。追加の編集配置系の見出しの S を押した表示にする。既定は空。 */
  solo?: ReadonlySet<string>;
  /** 真なら S を押せない（無音カットの試聴・試し差し替えの間は、プレビューへソロを渡さないので押しても音が変わらない）。ソロの状態は残す。 */
  soloDisabled?: boolean;
  /** 追加の編集配置系の見出しの S を押した時（トラックの id）。文書の命令は送らない。 */
  onToggleSolo?(trackId: string): void;
  /** 対象の段（編集タブの画面の状態）。段番号の押した表示と、イン〜アウトの帯の塗りに使う。既定は空。 */
  targets?: ReadonlySet<string>;
  /** 番号の箱を触った後か（対象の差分がある）。触るまでは、帯の塗りは第 3 段 a の前と同じ全部の段。触った後は対象の段の行だけ。既定は触っていない。 */
  targetsTouched?: boolean;
  /** 追加の編集配置系の番号の箱を押した時（段の id）。文書の命令は送らない。 */
  onToggleTarget?(trackId: string): void;
  trackSourceControls?(track:SequenceTrack):TrackHeaderProps['sourceControls'];
  /** ロック中の段（設計 §4(b)。編集タブの画面の状態）。追加の編集配置系でだけ鍵・斜線・入口の止めに使う。既定は空。 */
  locked?: TrackLocks;
  /** 追加の編集配置系の鍵を押した時（段の id）。文書の命令は送らない。 */
  onToggleLock?(trackId: string): void;
  onPreparing?(): void;
  linkedSelection?: boolean;
  showSequenceMarkers?: boolean;
  onSelect(ids: string[]): void; onRange(range: NativeRange | null): void; onSeek(frame: number): void;
  /** Read-only cut-inclusive review: seek on the displayed axis, including archived bands. */
  onDisplaySeek?(frame:number):void;
  onCommand(command: NativeCommand): Promise<boolean>;
  /** 直近の命令が false で終わった時の終わり方（確定したが照合できなかった／確認でやめた）。この時は「確定できませんでした」を出さない。省略時は普通の失敗。 */
  runEnd?(): RunEnd;
  onDrop(assetId: string, frame: number, trackId?: string, targetKind?: 'visual'|'audio'): void;
  onLibraryDrop?(key: string, frame: number, trackId?: string, targetKind?: 'visual'|'audio'): void;
  /** 鍵がある素材置場の下見と配置で使う候補。段はロックの読み替え後。新規段なら undefined。 */
  resolveLibraryDropTrack?(key: string, frame: number, trackId?: string): string | undefined;
  /** 素材置場の項目を置く時の尺（フレーム）。ロック中の段からの逃がし先の空き判定に使う。分からなければ undefined。 */
  libraryDuration?(key: string): number | undefined;
  onSceneFade?(target:SceneFadeTarget):void;
  onOpenCut?(entryId:string):void;
  activeCutId?:string|null;
  archivedPlayhead?:{entryId:string;localFrame:number}|null;
  /** カット前を確認中か。設計 3-H の共通ガードはこれを見る（marker の有無で代用しない。M-8）。 */
  cutSourceActive?:boolean;
  sessionId?:string;
  onSelectCut?(entryId:string):void;
  /** 仕上げタブの帯の行・空きの層が送る命令（resize-cut-boundary・restore-cut の束・trim・ripple-delete）。 */
  onCutCommand?:FinishCommandSender;
  prepareCut?:NativeFinishCutTrackProps['prepare'];
  readDocument?:NativeFinishCutTrackProps['readDocument'];
  onCutWorking?:NativeFinishCutTrackProps['onWorking'];
  onRestoreSelection?:NativeFinishCutTrackProps['onRestoreSelection'];
  onZoomChange?(zoom:number):void;
  /** ジェスチャー状態の唯一の源。true の間だけ、上位がプレビューの当たり判定を止める。 */
  onDragStateChange?(dragging:boolean):void;
  onMinZoom?(value:number):void;
  playing?:boolean;busy?:boolean;mode?:string;
  /** 試し差し替え中の使用箇所。専用の枠と読み上げ名の「（試し中）」で示す。 */
  trialClipIds?:readonly string[];
  /** 試し差し替え中。クリップの移動・伸縮・分割とトラックの編集だけを止め（試みたら onEditLocked）、選択・再生位置の移動・スクラブは通す（設計 §3-8）。 */
  editLocked?:boolean;onEditLocked?():void;
  /** 読み込み中の仮の枠（文書の外）。メインの映像の段に重ねる。 */
  importFrames?:readonly ImportFrame[];onCancelImport?(batchId:string):void;
  /** 最初のプレビューの絵がまだ出ていない。その間はコマ絵を取りに行かず（設計 §2-1「取得の開始」）、吸い付き先の空き時間の作成も待つ（設計 §2-5）。 */
  beforeFirstPicture?:boolean;
  waveformsHeld?:boolean;
  /** 仕上げの指示の帯（設計 2026-10-16）。仕上げの時だけ描く。点・線の位置は displayFrame（仕上げの表示の換算）を通す。 */
  editNotes?:{notes:readonly NumberedEditNote[];draft?:DraftMarker|null;selectedId:string|null;onPick(id:string):void};
}
interface Gesture { type: 'range' | 'move' | 'start' | 'end' | 'scrub' | 'volume' | 'slip' | 'slide'; unlinkedTrim:boolean; x: number; y:number; pointerX:number;pointerY:number;scrollLeft:number;pointerId:number;capture:HTMLElement;grabDisplayFrame:number;
  frame: number; revision: number; documentId:string;projectId:string;zoom:number;mode:string|undefined;chrome:TimelineChrome;
  /** 外部の再読込は同じ文書 id・版のまま別のセッションの中身を届けることがある。掴んだ時のセッションでだけ続ける。 */
  sessionId:string|undefined;
  clip?: SequenceClip; ids?: string[]; delta: number; targetTrack?: string; moved?: boolean;altKey:boolean;duplicate?:boolean;
  /** 吸着が効いた先。効かなければ undefined（T9 が書き込む）。 */
  snapFrame?: number; snapLabel?: string;
  /** クリック確定（移動なし）のときだけ `end()` が使う送り先。ドラッグでは使わない。 */
  seekTarget?: number;
  /**
   * ジェスチャ開始時の「詰める」トグル。評価（updateDrag）も確定（end）もこの値だけを読む
   * ので、ドラッグ中に R を押しても進行中の操作は変わらない（設計 §3 の注記・Codex P2-9）。
   * live な `rippleOn` を確定側で読むと、古い計画の frame と新しいフラグが混ざって
   * TRACK_COLLISION になる（最終広域レビュー I-1）。
   */
  ripple?: boolean;
  /** ドラッグごとに再評価した計画。確定時の値で submit する（ドラッグ中の R では変えない）。 */
  ripplePlan?: RippleTrimPlan;
  /** `ripplePlan` を問い合わせたときの端位置と文書 revision。両方同じ場合だけ評価し直さない（RT6: 文書が差し替わった時に古い計画を出さない）。 */
  ripplePlanFrame?: number; ripplePlanRevision?: number; ripplePlanScope?: string;
  /** つなぎ目を動かす工具でつかんだ端。確定時に planRoll で両隣を同じだけ動かす。 */
  roll?: boolean;
  rateStretch?: boolean;
  /** 開始時に編集が止まっていたか。動かしたら確定せずに取り消して知らせる。 */
  locked?: boolean;
  /** 音量の線をつかんだ時（type 'volume'）: つかんだ段の高さ・つかむ前の音量・今の音量（dB）。 */
  volume?: { rowHeight: number; fromDb: number; db: number; point?:{removeAt:number|null;frame:number} } }
export const NativeTimeline=forwardRef<NativeTimelineHandle,Props>(function NativeTimeline(props: Props,ref) {
  const { silenceCandidates=[],projectId,waveform,trackHeight=DEFAULT_TRACK_HEIGHT,document: doc, frame, playheadStore, selected, range, tool, zoom, snap, ripple: rippleOn = true, onSelect, onRange, onSeek, onDisplaySeek, onCommand, runEnd, onDrop,onLibraryDrop,resolveLibraryDropTrack,libraryDuration,onSceneFade,onOpenCut,activeCutId,archivedPlayhead,cutSourceActive=false,onZoomChange,onDragStateChange,onMinZoom,playing=false,busy=false,mode,trialClipIds=[],editLocked=false,importFrames=[],onCancelImport,beforeFirstPicture=false,waveformsHeld=beforeFirstPicture,onEditLocked,sessionId,onSelectCut,onCutCommand,prepareCut,readDocument,onCutWorking,onRestoreSelection,editNotes, inOut = null, selectGaps = false, seekOnClipClick = true, stopAtMediaEnd = false, followPlayhead = false, chrome: requestedChrome = 'harness', solo = NO_SOLO, soloDisabled = false, onToggleSolo, targets = NO_TARGETS, targetsTouched = false, onToggleTarget, locked = NO_LOCKS, onToggleLock } = props;
  // 描画の理由の記録（計測用。window.__harnessRenderTrace が真の時だけ残す）。
  const previousProps = useRef<Record<string, unknown> | null>(null); traceRender('NativeTimeline', props as unknown as Record<string, unknown>, previousProps);
  const heights=trackHeights(trackHeight,waveform);
  // 見出しの幅と縦の並びは見た目の種類で決まる（timelineLayout.ts が唯一の計算。設計 §13-2）。
  const chrome = requestedChrome;
  const metrics=timelineMetrics(chrome),usesTrackChrome=chrome!=='harness',labelWidth=metrics.labelWidth,trackBase=trackTrackHeight(trackHeight);
  const steelClips=usesTrackChrome&&mode==='edit'&&(props.steelClips??true);
  const overlapsByTrack=useMemo(()=>{
    const tracks=new Map<string,SequenceTransition[]>();
    if(steelClips)for(const transition of doc.transitions){
      if(transition.inClipId===undefined)continue;
      const overlaps=tracks.get(transition.trackId);
      if(overlaps)overlaps.push(transition);
      else tracks.set(transition.trackId,[transition]);
    }
    return tracks;
  },[steelClips,doc.transitions]);
  const display = usesTrackChrome && mode === 'edit' ? props.display ?? DEFAULT_TIMELINE_DISPLAY : DEFAULT_TIMELINE_DISPLAY;
  const compoundGroups=useMemo(()=>usesTrackChrome&&mode==='edit'
    ?new Set([...activeEditGroupIds(doc.clips)].filter(isCompoundGroupId))
    :new Set<string>(),[doc.clips,usesTrackChrome,mode]);
  const dropFrame = usesTrackChrome && mode === 'edit' && props.dropFrame;
  const unlinkedTrim=props.unlinkedTrim===true&&mode==='edit'&&usesTrackChrome&&!editLocked&&!cutSourceActive&&tool!=='roll';
  const activeLocks=usesTrackChrome?locked:NO_LOCKS,scopeKey=rippleScopeKey(doc,activeLocks);
  const {scales,setScale}=useTrackHeights(projectId,doc.id);
  const heightPreset = usesTrackChrome && mode === 'edit' ? props.trackTrackHeightOverride : undefined;
  const heightOwner = JSON.stringify([projectId, doc.id, usesTrackChrome && mode === 'edit']);
  const [rowOverrides,setRowOverrides] = useState<{owner: string; preset: typeof heightPreset; rows: ReadonlyMap<string,number>}>(() =>
    ({owner:heightOwner,preset:heightPreset,rows:new Map()}));
  const liveRowOverrides = rowOverrides.owner === heightOwner && rowOverrides.preset === heightPreset ? rowOverrides.rows : null;
  const {colors:trackColors,setColor:setTrackColor}=useTrackColors(projectId,doc.id);
  // 操作→描画の計測: 新しい版の描画が画面に出た後（次の描画フレーム）を timeline の完了として記す。製品の動作は変えない。
  useEffect(()=>{const handle=requestAnimationFrame(()=>markOpByRevision(doc.revision,'timeline'));return()=>cancelAnimationFrame(handle);},[doc.revision]);
  const [colorMenu,setColorMenu]=useState<string|null>(null),[colorMenuUp,setColorMenuUp]=useState(false);
  // T6: 外側判定はクラス名ではなく実体で見る（同名クラスの別要素や、後からクラスを変えた時に破れないため）。
  const colorMenuHost=useRef<HTMLDivElement|null>(null),colorMenuDot=useRef<HTMLButtonElement|null>(null);
  useEffect(()=>{
    if(!colorMenu)return;
    document.querySelector<HTMLButtonElement>('.native-track-color-menu [role=menuitemradio]')?.focus();
  },[colorMenu]);
  useEffect(()=>{
    if(!colorMenu)return;
    function onPointerDown(event:globalThis.PointerEvent):void{
      if(!(event.target instanceof Node))return;
      // 起点の色点も除外する（ここで閉じると、続く click がもう一度開いてトグルが効かない）。
      if(colorMenuHost.current?.contains(event.target)||colorMenuDot.current?.contains(event.target))return;
      setColorMenu(null);
    }
    document.addEventListener('pointerdown',onPointerDown);
    return()=>document.removeEventListener('pointerdown',onPointerDown);
  },[colorMenu]);
  const trackResize=usePanelResize();
  const cutTrack=useRef<NativeFinishCutTrackHandle>(null),viewportRef=useRef<{fitZoom():void}|null>(null);
  const cutDrag=useRef<{dragging:boolean;pointer:()=>{x:number;y:number;moved:boolean}|null}>({dragging:false,pointer:()=>null});
  const [cutDragging,setCutDragging]=useState(false);
  // 左の「指示 ▶」で、トラックの行を隠して指示を文ごと並べる表示に切り替える（仕上げだけ）。
  const [notesOpen,setNotesOpen]=useState(false);
  useImperativeHandle(ref,()=>({flush:async()=>{cancel();return !cutTrack.current||await cutTrack.current.flush();},
    restoreCut:()=>cutTrack.current?.restore()??Promise.resolve(false),
    fitZoom:()=>viewportRef.current?.fitZoom(),
    revealClipRow:(clipId:string)=>{
      // 縦に送るのは .native-timeline（scroller）。scrollLeft と再生位置には触らない。
      const element=scroller.current,clip=doc.clips.find(item=>item.id===clipId);if(!element||!clip)return;
      // CSS.escape は jsdom に無いので、属性の値で探す。指示の一覧を開いて行が隠れている時は行が無く、何もしない。
      const row=[...element.querySelectorAll<HTMLElement>('[data-native-track]')].find(node=>node.dataset.nativeTrack===clip.trackId);if(!row)return;
      const box=element.getBoundingClientRect(),top=box.top+element.clientTop;
      const delta=revealRowDelta({top,bottom:top+element.clientHeight},row.getBoundingClientRect());
      if(delta)element.scrollTop+=delta;
    }}));
  const finishMap=useMemo(()=>mode==='finish'?finishDisplayMapFor(doc):null,[doc,mode]);
  const displayFrame=(at:number,bias:'before'|'after'='after')=>finishMap?(finishLiveToDisplay(finishMap,at,bias)??finishMap.displayEnd+Math.max(0,at-finishMap.completionEnd)):at;
  const playhead=archivedPlayhead===undefined?displayFrame(frame):archivedPlayhead&&finishMap?finishArchivedToDisplay(finishMap,archivedPlayhead.entryId,archivedPlayhead.localFrame):null;
  /** 今の再生位置（文書のコマ）。再生中は確定の値 frame が止まっているので入れ物から読む（止まっている時は同じ値）。操作の時に読む。 */
  const liveFrame=()=>playheadStore?playheadStore.get():frame;
  const completionFrame=(at:number,bias:'before'|'after'='after')=>{
    if(at<=0)return 0;
    if(!finishMap)return at;
    const point=finishDisplayPoint(finishMap,at,bias);
    if(!point)return finishMap.completionEnd+Math.max(0,at-finishMap.displayEnd);
    if(point.kind==='live')return point.frame;
    const cut=finishMap.cuts.find(cut=>cut.entryIds.includes(point.entryId));
    if(!cut)throw new Error('カット帯の表示位置を確認できませんでした');
    return cut.atFrame;
  };
  const displayPieces=(start:number,end:number)=>{
    if(!finishMap)return [{startFrame:start,endFrame:end,displayStart:start,displayEnd:end}];
    const pieces=projectFinishLiveRange(finishMap,Math.max(0,start),Math.min(end,finishMap.completionEnd));
    if(end>finishMap.completionEnd){const from=Math.max(start,finishMap.completionEnd);pieces.push({startFrame:from,endFrame:end,displayStart:displayFrame(from),displayEnd:displayFrame(end)});}
    return pieces;
  };
  const fps = timeNumber(doc.fps), pixels = zoom;
  // dense は映像クリップの幅の中央値で決まる（トラック単位ではない）。隠す対象は各トラックの印なので、
  // 太いクリップのトラックでも印が消えることがある — 画面全体の密度で切り替える意図（M-3）。
  const dense = useMemo(()=>medianClipWidth(doc.clips.filter(c=>c.content.kind==='video'),pixels)<NARROW_CLIP_BELOW,[doc.clips,pixels]);
  const contentFrames = Math.max(finishMap?.displayEnd??doc.sequenceEndFrame, ...doc.clips.map(c=>displayFrame(clipEnd(c),'before')), ...importFrames.map(f=>displayFrame(f.startFrame+f.durationFrames,'before')));
  // 時間の領域の幅（最小 800px）。ズームの伸び縮みも確定の後の送れる幅をこれで数える（contentWidthAt）。
  const timeWidthAt = (atZoom: number) => Math.max(800, (contentFrames + fps * 5) * atZoom);
  const width = timeWidthAt(pixels);
  const scroller = useRef<HTMLDivElement>(null), gesture = useRef<Gesture | null>(null), [ghost, setGhost] = useState<Gesture | null>(null);
  useLayoutEffect(()=>{
    const element=scroller.current,cut=finishMap?.cuts.find(item=>item.entryIds.includes(activeCutId??''));
    if(!element||!cut)return;
    const start=labelWidth+cut.start*pixels,end=labelWidth+cut.end*pixels,available=element.clientWidth-labelWidth;
    let target=element.scrollLeft;
    if(start<target+labelWidth||end-start>available&&start>target+element.clientWidth)target=start-labelWidth;
    else if(end-start<=available&&end>target+element.clientWidth)target=end-element.clientWidth;
    element.scrollLeft=Math.max(0,Math.min(Math.max(0,element.scrollWidth-element.clientWidth),target));
    // Reveal on entering the tab, not on pointer selection during a drag.
  },[mode,projectId,doc.id]);
  const viewTool = tool === 'hand' || tool === 'zoom' ? tool : null;
  const viewDrag = useRef<{ tool: 'hand' | 'zoom'; pointerId: number; x: number; y: number; left: number; top: number } | null>(null);
  const [zoomBand, setZoomBand] = useState<{ left: number; width: number } | null>(null);
  // スクロールでは React を描き直さない（タイムラインを滑らかにする 段階 1-2・scrollBand.ts）。state は見える範囲の区画（画面の半分ごと）と
  // 画面の大きさだけで、区画をまたいだ時・大きさが変わった時だけ変わる。描く範囲 draw は区画のどこでも見える範囲を含む（前後に余白）。
  // 区画の値でよいのは「何を描くか」の判定（波形・コマ絵・名前・転換・無音候補・縦に見える段）。正確な送り量が要る所（操作の座標・
  // 端のスクロール・名前欄の切り幅・再生位置の追従）は scroller.current.scrollLeft をその時に読む。view.width/height は正確な大きさ。
  const [view,setView]=useState({bandX:0,bandY:0,width:0,height:0});
  const spanX=scrollBandSpan(view.bandX,view.width,view.width-labelWidth),spanY=scrollBandSpan(view.bandY,view.height,view.height);
  // まだ測れていない（大きさ 0）・名前欄より狭い時は前と同じく何も広げない（波形・コマ絵を描かない判定をそのまま通す）。
  const draw={left:view.width>labelWidth?spanX.start:0,width:view.width>labelWidth?spanX.end-spanX.start+labelWidth:view.width,
    top:view.height>0?spanY.start:0,height:view.height>0?spanY.end-spanY.start:0};
  const visibleEnd=draw.left+draw.width-labelWidth;
  // 第4弾: 場面計画（実案件で約 30 ms）は文書が変わった直後の描画では作らず、直前の文書の計画で先に描いて、急ぎでない描画で差し替える
  // （波形だけがひとコマ前の計画で描かれ、見えている音声の行だけが描き直される）。別の案件に切り替わった時は古い計画を使わない。
  const deferredDoc=useDeferredValue(doc),planSource=deferredDoc.id===doc.id?deferredDoc:doc;
  const audioPlan=useMemo(()=>planSource.clips.some(clip=>clip.content.kind==='audio')?scenePlanFor(planSource):null,[planSource]);
  // スクロールの位置は、同じ rAF で描き直しを待たずに名前欄の下の切り幅へも渡す（下の useLayoutEffect・toneScrollClip.ts）。
  const timelineContent=useRef<HTMLDivElement>(null),toneClip=useRef<ToneScrollClip|null>(null);
  // ズームの伸び縮み（段階 1-6・zoomStretchView.ts）。指を動かしている間は中身を transform で伸び縮みさせ、名前欄の下を切る位置も伸び縮みの中の座標で書く。
  const stretchGutter=useRef(labelWidth);stretchGutter.current=labelWidth;
  const [zoomStretch]=useState(()=>new ZoomStretchView(()=>({content:timelineContent.current,gutter:stretchGutter.current,edge:left=>toneClip.current?.sync(left),
    lineScale:(element,scale)=>toneClip.current?.scaleLeaf(element,scale)})));
  useEffect(()=>{
    const element=scroller.current;if(!element)return;
    let animation=0;
    let last:{bandX:number;bandY:number;width:number;height:number}|null=null;
    const measure=()=>{animation=0;
      const left=element.scrollLeft,top=element.scrollTop,width=element.clientWidth,height=element.clientHeight;toneClip.current?.sync(zoomStretch.edgeScroll(left));
      const next={bandX:scrollBand(left,width),bandY:scrollBand(top,height),width,height};
      // 区画の中のスクロールでは setView を呼ばない（同じ値でも呼ぶと描き直しの予約が残ることがある）。
      if(last&&last.bandX===next.bandX&&last.bandY===next.bandY&&last.width===next.width&&last.height===next.height)return;
      last=next;setView(next);};
    const schedule=()=>{if(!animation)animation=requestAnimationFrame(measure);};
    const observer=new ResizeObserver(schedule);observer.observe(element);element.addEventListener('scroll',schedule,{passive:true});measure();
    return()=>{observer.disconnect();element.removeEventListener('scroll',schedule);cancelAnimationFrame(animation);};
  },[]);
  // 背景を透かすの入で名前欄（83%）の下へ回り込んだ描画を切る値を、読む要素（段・時間軸の描画）にだけ書く（toneScrollClip.ts）。
  // 中身に送り量を書くと全要素の見た目の計算がやり直しになる（タイムラインを滑らかにする 段階 1-1）。描き直しの後に拾い直す。
  useLayoutEffect(()=>{
    const node=timelineContent.current;
    if(usesTrackChrome||!node){toneClip.current?.clear();toneClip.current=null;return;}
    if(toneClip.current)toneClip.current.refresh(node,labelWidth);
    else (toneClip.current=new ToneScrollClip()).refresh(node,labelWidth,scroller.current?.scrollLeft??0);
  });
  const [draftRange, setDraftRange] = useState<NativeRange | null>(null), shownRange = draftRange ?? range;
  const [moveNotice,setMoveNotice]=useState('');
  // Harness 配置が離した直後に出す理由は、その編集が確定するまでの片付け（noticeReset。1 回の編集で複数回起きる）では消さない。確定した後の片付けでは消える。
  const [effectDrop,setEffectDrop]=useState<{clipId:string|null;effectId:string;reason?:string}|null>(null);
  useEffect(()=>{setEffectDrop(null);},[projectId,sessionId,mode]);
  const releaseNotice=useRef('');
  // 空きの層の断り・失敗も、この画面に固定された知らせに出す（層の中の箱はクリップと端を覆い、横に送ると見えなくなる。最終レビュー Important 1）
  const gapNotice=useMemo<FinishGapNotice>(()=>({show:setMoveNotice,drop:text=>setMoveNotice(current=>current===text?'':current)}),[]);
  useLayoutEffect(()=>{setMoveNotice(releaseNotice.current);},[props.noticeReset]);
  const keptSerial=props.keptNotice?.serial;
  useLayoutEffect(()=>{const text=props.keptNotice?.text;if(text)setMoveNotice(current=>current||text);},[keptSerial]);
  const [dragging,setDragging]=useState(false),[pending,setPending]=useState(false);
  // 確定待ちは作った時の文書・版・セッションにだけ効く。新しい文書が届いた描画では自動的に外れる（採用と解除が同じ更新）。
  const [pendingTrimState,setPendingTrim]=useState<PendingTrim|null>(null),pendingTrim=livePendingTrim(pendingTrimState,doc,sessionId,scopeKey);
  // 音量の線を離してから確定の文書が届くまでは、離した高さで描く（元の高さへ 1 コマも戻さない）。作った時の文書・版・セッションの描画だけで効き、
  // 新しい文書が届いた描画では外れる（確定待ちのトリムと同じ決まり。効果で後から直さず、描く直前に絞る）。
  const [volumeHeldState,setVolumeHeld]=useState<{clipId:string;db:number;documentId:string;revision:number;sessionId:string|undefined}|null>(null);
  const volumeHeld=volumeHeldState&&volumeHeldState.documentId===doc.id&&volumeHeldState.revision===doc.revision&&volumeHeldState.sessionId===sessionId?volumeHeldState:null;
  const previousState = useRef<Record<string, unknown> | null>(null); traceRender('NativeTimeline.state', { ghost, view, draftRange, moveNotice, dragging, pending, pendingTrimState, cutDragging, notesOpen, colorMenu }, previousState);
  const dragNotify=useRef(onDragStateChange);dragNotify.current=onDragStateChange;
  // 上位が止めるのはプレビューの当たり判定。仕上げのカット行のドラッグも同じ扱いにする。
  useEffect(()=>{dragNotify.current?.(dragging||cutDragging);},[dragging,cutDragging]);
  // アンマウント時は state 更新が走らないので、最後に必ず false を送る。
  useEffect(()=>()=>dragNotify.current?.(false),[]);
  const committing=useRef(false),mounted=useRef(false);
  const readOnly=!!onDisplaySeek,seekBlocked=busy||pending;
  countTimelineRender();
  const blocked=seekBlocked||readOnly;
  /** 追加の編集配置系でロック中の段か（Harness の配置・仕上げタブでは常に偽: 設計 §4(d)）。 */
  const lockedTrack=(trackId:string)=>usesTrackChrome&&locked.has(trackId);
  const currentOwner=useRef({projectId,documentId:doc.id});
  // Replace the token on every context transition, including A -> B -> A.
  const trimContextKey=unlinkedTrim?JSON.stringify([projectId,sessionId,doc.id,mode,chrome]):undefined;
  useLayoutEffect(()=>{currentOwner.current={projectId,documentId:doc.id};},[projectId,doc.id,mode,trimContextKey]);
  const tracks = [...doc.tracks.filter(t => t.kind === 'visual').reverse(), ...doc.tracks.filter(t => t.kind === 'audio')];
  const importTrackId=mainTracks(doc).videoTrackId;
  // メインの映像の段が無い時だけ出す仮の段。下の行の縦位置（trackTops）にこの段の高さを含める。
  const importLane=importFrames.length>0&&!tracks.some(t=>t.id===importTrackId);
  const importFrameNodes=importFrames.map(item=><div key={`${item.batchId}:${item.itemId}`} className="native-import-frame" data-import-frame={item.itemId} data-phase={item.phase} data-estimated={item.estimated?'true':undefined}
    style={{left:labelWidth+displayFrame(item.startFrame)*pixels,width:Math.max(8,item.durationFrames*pixels)}} title={item.error??`${item.name}（${importPhaseLabel(item.phase)}${item.phase==='awaiting-decision'?'。素材の欄で選んでください':''}）`}>
    <span className="native-import-name">{item.name}</span><span className="native-import-phase">{item.error?`失敗: ${item.error}`:importPhaseLabel(item.phase)}</span>
    {item.first&&onCancelImport&&<button type="button" className="native-import-cancel" aria-label={item.phase==='failed'?`失敗した${item.batchSize}本を取り消す`:`読み込み中の${item.batchSize}本を取り消す`} onPointerDown={event=>event.stopPropagation()} onClick={()=>onCancelImport(item.batchId)}>取り消す</button>}
  </div>);
  // 設計 §3.4: 帯は主トラック優先（無ければ映像の合計が最長の段、同じならいちばん下）。
  const cutTrackId=finishMap?finishBandTrackId(doc)??undefined:undefined;
  // 設計 §4.1: 帯の段の空きを 1 回で読む（同じ文書なら finishCutBands が同じ結果を返す。ドラッグ・スクロールでは計算しない）。
  const bands=useMemo(()=>cutTrackId?finishCutBands(doc,cutTrackId):null,[doc,cutTrackId]);
  const cuts=useMemo(()=>{
    const groups=new Map<number,{ids:string[];ambiguous:boolean}>();
    for(const entry of doc.cutArchive?.entries??[]){const boundary=resolveCutBoundary(doc,entry),at=boundary.frame??Math.min(doc.sequenceEndFrame,entry.boundary.hintFrame),group=groups.get(at)??{ids:[],ambiguous:false};group.ids.push(entry.id);group.ambiguous||=boundary.frame===null;groups.set(at,group);}
    return [...groups].sort(([a],[b])=>a-b);
  },[doc]);
  const showCuts=!!onOpenCut&&cuts.length>0&&!finishMap;
  const notesLane=!!finishMap&&!!editNotes&&!!notesLanePart,notesBoard=notesLane&&notesOpen;
  const visibleTracks=new Set<string>();const trackTops=new Map<string,number>();
  const rowHeights=new Map<string,number>();
  // I-6: 再生中は frame ごとに再描画される。種別色・トラック色・密度帯の判定は文書とトラック色だけで
  // 決まるので、描画ごとに O(トラック数² × クリップ数) を走らせず 1 回だけ辞書を作って引く。
  const kindAccents=useMemo(()=>new Map(doc.tracks.map(t=>[t.id,trackKindAccent(t,doc.clips)])),[doc.tracks,doc.clips]);
  // 原音だけ、場面フェードだけの段は、表示中の範囲にかかわらず色を区別する。
  const trackRoles = useMemo(() => {
    const roles = new Map<string, 'speech' | 'scene-fade' | null>();
    if (!usesTrackChrome || mode !== 'edit') return roles;
    for (const { trackId, content } of doc.clips) {
      const role = content.kind === 'scene-fade' ? content.kind : content.kind === 'audio' && content.role === 'speech' ? content.role : null;
      roles.set(trackId, roles.has(trackId) && roles.get(trackId) !== role ? null : role);
    }
    return roles;
  }, [doc.clips, mode, usesTrackChrome]);
  /** 追加の編集配置系の見出しの番号（表示だけ）。 */
  const numbers=useMemo(()=>trackNumbers(doc.tracks),[doc.tracks]);
  // M-4': `tracks` と `kindAccents` を deps に書かない理由 — `tracks` は doc.tracks からの純粋導出（毎描画で
  // 新しい配列になるが値として同値）、`kindAccents` は同じ [doc.tracks,doc.clips] のメモなので、この 3 つが
  // 同じなら結果も同じ。deps にそのまま書くと毎描画でメモが壊れる（再生中に O(トラック数²×クリップ数)）。
  const accents=useMemo(()=>new Map(tracks.map(t=>[t.id,trackAccent(t,doc.clips,tracks,trackColors,kindAccents)])),[doc.tracks,doc.clips,trackColors]);   // eslint-disable-line react-hooks/exhaustive-deps
  // M-4': doc.tracks を deps に含める（写している以上、偶然の無害さに頼らない。追加コストはトラック数ぶんの filter 1 回）。
  const laneModes=useMemo(()=>new Map(doc.tracks.map(t=>[t.id,laneMode(doc.clips.filter(c=>c.trackId===t.id),pixels)])),[doc.tracks,doc.clips,pixels]);
  const captionTrack=(track:SequenceDocument['tracks'][number])=>track.kind==='visual'&&['--track-telop','--track-jimaku','--track-title'].includes(kindAccents.get(track.id)??trackKindAccent(track,doc.clips));
  // 追加の編集配置系は全部の段を同じ基準にする（字幕を低くする扱い・波形の設定で音声の段が変わる扱いをしない。設計 §13-4）。段ごとの倍率はそのまま掛ける。
  const baseHeight=(track:SequenceDocument['tracks'][number])=>usesTrackChrome?trackBase:track.id===cutTrackId?heights.cut:track.kind==='audio'?heights.audio:captionTrack(track)?Math.min(heights.visual,CAPTION_TRACK_HEIGHT):heights.visual;
  for(const track of tracks)rowHeights.set(track.id,liveRowOverrides?.get(track.id) ?? heightPreset?.height ?? individualTrackHeight(baseHeight(track),scales[track.id]));
  const resizeRowInView = (trackId: string, height: (current: number) => number) => {
    setRowOverrides(previous => {
      const rows = new Map(previous.owner === heightOwner && previous.preset === heightPreset ? previous.rows : undefined);
      rows.set(trackId,individualTrackHeight(height(rows.get(trackId) ?? rowHeights.get(trackId)!)));
      return {owner:heightOwner,preset:heightPreset,rows};
    });
  };
  const setTrackRowHeight = (track: SequenceDocument['tracks'][number], height: number | null) => {
    if (heightPreset || liveRowOverrides?.has(track.id)) resizeRowInView(track.id, () => height ?? baseHeight(track));
    else setScale(track.id,height === null ? null : individualTrackHeight(height)/baseHeight(track));
  };
  const trackWheel = useRef<(event: WheelEvent) => void>();
  trackWheel.current = event => {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !event.deltaY || !(event.target instanceof Element)) return;
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    const trackId = event.target.closest('.native-track-label')?.closest<HTMLElement>('[data-native-track]')?.dataset.nativeTrack;
    if (!trackId || !rowHeights.has(trackId)) return;
    event.preventDefault();
    resizeRowInView(trackId, current => current - Math.sign(event.deltaY)*10);
  };
  useEffect(() => {
    const element = scroller.current;
    if (!element || !usesTrackChrome || mode !== 'edit') return;
    const wheel = (event: WheelEvent) => trackWheel.current?.(event);
    element.addEventListener('wheel',wheel,{passive:false});
    return () => element.removeEventListener('wheel',wheel);
  }, [usesTrackChrome, mode]);
  const importHeight=usesTrackChrome?trackBase:heights.visual;
  // 縦の並び（目盛り・補助の行・各段の上端と外寸・映像と音声の間の帯）は timelineLayout だけが決める（設計 §13-2）。描画・縦の表示範囲・ドラッグの見出しの位置が同じ値を読む。
  const layout=timelineLayout({chrome,cutsLane:showCuts,
    extraTop:(notesLane?EDIT_NOTES_LANE_HEIGHT:0)+(finishMap&&!cutTrackId?heights.cut:0)+(finishMap?.unresolved.length?34:0)+(bands?.unresolved.length?34:0),
    rows:[...(importLane?[{kind:'visual' as const,height:importHeight}]:[]),...tracks.map(track=>({kind:track.kind,height:rowHeights.get(track.id)!}))]});
  const cutsLane=layout.cutsLane,trackBoxes=layout.rows.slice(importLane?1:0),rowOuters=new Map<string,number>();
  tracks.forEach((track,index)=>{
    const box=trackBoxes[index]!;
    trackTops.set(track.id,box.top);rowOuters.set(track.id,box.outer);
    if(box.top+box.outer>draw.top-96&&box.top<draw.top+draw.height+96)visibleTracks.add(track.id);
  });
  /** 映像と音声の間の帯を、この段の直前に置く（帯が無ければ undefined）。 */
  const kindGapBefore=layout.kindGapTop===null?undefined:tracks.find(track=>track.kind==='audio')?.id;
  const displayPosition=(clientX:number)=>(clientX-scroller.current!.getBoundingClientRect().left+scroller.current!.scrollLeft-labelWidth)/pixels;
  const scrubPosition=(x:number)=>scrubFrame(onDisplaySeek?Math.round(displayPosition(x)):position(x),onDisplaySeek&&finishMap?finishMap.displayEnd:doc.sequenceEndFrame);
  const seekScrub=(x:number)=>(onDisplaySeek??onSeek)(scrubPosition(x));
  const position = (clientX: number) => {
    const bounds = scroller.current!.getBoundingClientRect();
    return Math.max(0,Math.round(completionFrame((clientX - bounds.left + scroller.current!.scrollLeft - labelWidth) / pixels)));
  };
  const openContext = (event: MouseEvent<HTMLElement>) => {
    const element = event.target as Element;
    if (event.defaultPrevented || element.closest('input,textarea,select,[contenteditable="true"],[role=menu],.native-view-menu')) return;
    const trackId = element.closest<HTMLElement>('[data-native-track]')?.dataset.nativeTrack ?? null;
    const clipId = element.closest<HTMLElement>('[data-native-clip-id]')?.dataset.nativeClipId;
    const frame = Math.min(position(event.clientX), doc.sequenceEndFrame);
    const volume=(element.closest<HTMLElement>('[data-native-volume-point]')?.dataset.nativeVolumePoint);
    const target: NativeTimelineMenuTarget =
      clipId&&volume!==undefined ? {kind:'volume-key',id:clipId,at:Number(volume)} :
      clipId ? { kind: 'clip', id: clipId, frame } :
      trackId && element.closest('.native-track-label') ? { kind: 'track', id: trackId, resetHeight: () => {
        const track = doc.tracks.find(item => item.id === trackId);
        if (track) setTrackRowHeight(track,null);
      } } :
      element.closest('.native-ruler') ? { kind: 'ruler', frame } : { kind: 'empty', trackId, frame };
    props.onEditContextMenu?.(event, target);
  };
  /** 隙間を押した時だけ隙間を選ぶ（onRange が選択を外す）。隙間でなければ false を返して従来の処理へ。 */
  const pickGap = (event: PointerEvent<HTMLElement>, trackId: string): boolean => {
    if (event.button !== 0 || blocked) return false;
    const gap = gapAt(doc, trackId, position(event.clientX));
    if (!gap) return false;
    // ロック中の段の隙間は選べない（ロック中のクリップを選べないのと同じ。選べると ⌫ でほかの段だけが詰まる）。押した事は受けて、再生位置は動かさない
    if (lockedTrack(trackId)) return true;
    onRange({ ...gap, trackId, gap: true });
    return true;
  };
  const owns=(action:Gesture)=>!(action.type==='scrub'?seekBlocked:blocked)&&!committing.current&&action.revision===doc.revision&&action.documentId===doc.id&&action.projectId===projectId&&action.sessionId===sessionId&&action.zoom===zoom&&action.mode===mode&&action.chrome===chrome&&action.unlinkedTrim===unlinkedTrim;
  const emptyAssetDrop=usesTrackChrome&&mode==='edit'&&!doc.clips.length;
  const assetDrop=useNativeAssetDrop({scroller,ownerKey:JSON.stringify([projectId,sessionId,doc.id,doc.revision,zoom,mode,tool]),disabled:blocked||dragging||mode==='review',
    position:(clientX,trackId)=>trackId===null?0:position(clientX),
    valid:(assetId,trackId)=>!committing.current&&doc.assets.some(asset=>asset.id===assetId&&asset.kind!=='lut'&&asset.kind!=='component')&&
      (trackId===null?emptyAssetDrop:doc.tracks.some(track=>track.id===trackId)),
    drop:(assetId,at,trackId)=>{
      if(trackId===null){onDrop(assetId,at);return;}
      const target=dropTrack(trackId,at,assetDuration(assetId,trackId));
      if(usesTrackChrome&&locked.has(trackId)&&target===undefined&&doc.tracks.find(t=>t.id===trackId)?.kind==='audio')onDrop(assetId,at,target,'audio');
      else onDrop(assetId,at,target);
    },dropLibrary:onLibraryDrop&&((key,at,trackId)=>{
      if(trackId===null){onLibraryDrop(key,at);return;}
      const target=libraryDropTrack(key,at,trackId);
      if(usesTrackChrome&&locked.has(trackId)&&target===undefined&&doc.tracks.find(t=>t.id===trackId)?.kind==='audio')onLibraryDrop(key,at,target,'audio');
      else onLibraryDrop(key,at,target);
    })});
  const cancel=()=>{
    assetDrop.cancel();
    const action=gesture.current;gesture.current=null;
    if(mounted.current){setDragging(false);setGhost(null);setDraftRange(null);}
    // Clear ownership before release: lostpointercapture must never commit.
    if(action){try{if(action.capture.hasPointerCapture(action.pointerId))action.capture.releasePointerCapture(action.pointerId);}catch{/* The captured node may already be detached. */}}
  };
  const submit=async(command:NativeCommand,afterNotice?:string):Promise<boolean>=>{
    if(blocked||committing.current)return false;
    // 編集の開始ごとに前の知らせを片付けるのは追加の編集配置だけ（Harness 配置は第 3 段 d の前と同じ時機にだけ消える）
    if(usesTrackChrome)setMoveNotice('');
    releaseNotice.current='';
    if(editLocked){onEditLocked?.();return false;}
    const owner=currentOwner.current;
    committing.current=true;setPending(true);
    try{
      const planned=command.type==='undo'||command.type==='redo'?command:scopedRippleCommand(doc,command,activeLocks);
      const notice=planned.type==='undo'||planned.type==='redo'?undefined:rippleSuccessNotice(doc,planned,activeLocks);
      if(planned.type!=='undo'&&planned.type!=='redo'&&everyClipTrackLocked(doc,planned,activeLocks)){setMoveNotice(ALL_LOCKED_NOTICE);return false;}
      if(planned.type!=='undo'&&planned.type!=='redo')checkRippleDependency(doc,planned);
      const ok=await onCommand(planned),accepted=ok&&mounted.current&&owner===currentOwner.current;
      if(accepted&&(notice||afterNotice))setMoveNotice([notice,afterNotice].filter(Boolean).join(' '));
      return accepted;
    }
    catch(error){if(mounted.current&&owner===currentOwner.current)setMoveNotice(error instanceof SequenceError&&error.code==='PROTECTED_DEPENDENCY'?dependencyRefusalNotice(doc,activeLocks,error.targets):error instanceof Error?error.message:'編集を確定できませんでした');return false;}
    finally{committing.current=false;if(mounted.current)setPending(false);}
  };
  const dropEffect=(event:DragEvent<HTMLDivElement>,commit:boolean)=>{
    if(!usesTrackChrome||mode!=='edit')return;
    const effect=draggedEffect(event.dataTransfer.types??[]);
    if(!effect)return;
    event.preventDefault();event.stopPropagation();
    const clipId=(event.target as Element).closest<HTMLElement>('[data-native-clip-id]')?.dataset.nativeClipId??null;
    const plan=planEffect(doc,clipId?[clipId]:[],effect,activeLocks);
    const reason=blocked||editLocked||committing.current||props.effectDropBlocked?'処理が終わってからエフェクトを適用してください。'
      :!plan.ok?plan.reason:undefined;
    event.dataTransfer.dropEffect=reason?'none':'copy';
    if(commit){
      setEffectDrop(null);
      if(reason)setMoveNotice(reason);
      else if(plan.ok)void submit(plan.command);
    }else setEffectDrop(current=>current?.clipId===clipId&&current.effectId===effect.id&&current.reason===reason?current:{clipId,effectId:effect.id,reason});
  };
  /** リンクの相手がロック中なら開いた側だけを送り、共通の検査を含む確定が成功してから残した段を知らせる。鍵なし・Harness は元の命令のまま。 */
  const submitUnlocked=(command:Parameters<typeof unlockedSide>[1],notice:(kept:readonly string[])=>string)=>{
    const adjusted=usesTrackChrome?unlockedSide(doc,command,locked):{command,kept:[]};
    if(!adjusted.command){setMoveNotice(ALL_LOCKED_NOTICE);return;}
    void submit(adjusted.command).then(ok=>{if(ok&&adjusted.kept.length&&mounted.current)setMoveNotice(notice(adjusted.kept));});
  };
  /** 同じ種類の後ろの開いた段へ読み替える。印と配置の受け渡しは同じ読み替えを使う（U23）。 */
  const dropTrack=(trackId:string,at:number,duration:number)=>usesTrackChrome?redirectLockedDrop(doc,trackId,locked,at,duration):trackId;
  /** 置く範囲の尺。素材が分からない（外部からのドラッグ）時は 1 コマとして、置く側の段選びに残りを任せる。 */
  const assetDuration=(assetId:string|null|undefined,trackId:string)=>{
    const asset=assetId?doc.assets.find(a=>a.id===assetId):undefined;
    return asset?mediaPlacementDuration(doc,asset,doc.tracks.find(t=>t.id===trackId)?.kind):1;
  };
  const libraryDropTrack=(key:string,at:number,trackId:string)=>{
    const redirected=dropTrack(trackId,at,libraryDuration?.(key)??1);
    return usesTrackChrome&&locked.size&&resolveLibraryDropTrack?resolveLibraryDropTrack(key,at,redirected):redirected;
  };
  const previewDropTrack=assetDrop.preview?.trackId!=null
    ?usesTrackChrome&&locked.size&&resolveLibraryDropTrack&&assetDrop.previewLibraryKey!==undefined
      ?assetDrop.previewLibraryKey?libraryDropTrack(assetDrop.previewLibraryKey,assetDrop.preview.frame,assetDrop.preview.trackId):undefined
      :dropTrack(assetDrop.preview.trackId,assetDrop.preview.frame,assetDuration(assetDrop.previewAssetId,assetDrop.preview.trackId))
    :undefined;
  const begin=(event:PointerEvent<HTMLElement>,type:Gesture['type'],at:number,clip?:SequenceClip,ids?:string[],duplicate=false)=>{
    if((type==='scrub'?seekBlocked:blocked)||committing.current||gesture.current)return;
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current={type,x:event.clientX,y:event.clientY,pointerX:event.clientX,pointerY:event.clientY,scrollLeft:scroller.current!.scrollLeft,
      pointerId:event.pointerId,capture:event.currentTarget,grabDisplayFrame:(event.clientX-scroller.current!.getBoundingClientRect().left+scroller.current!.scrollLeft-labelWidth)/pixels,
      frame:at,revision:doc.revision,documentId:doc.id,projectId,sessionId,zoom,mode,chrome,clip,ids,delta:0,altKey:event.altKey,duplicate,ripple:rippleOn,roll:tool==='roll',rateStretch:tool==='fit-duration-by-speed',locked:editLocked,unlinkedTrim};
    // 空き時間に間に合っていなければここで作る。以後の updateDrag は同じ文書オブジェクトの同じ索引を引く。
    if(snap&&(type==='move'||type==='start'||type==='end'))snapTargetsFor(doc);
    setDragging(true);
  };
  /** 1・2 番目の門（ボタン判定と操作可能性）。操作できないときは選択解除もシークもしない。 */
  const canGesture=(event:PointerEvent<HTMLElement>,scrub=false)=>event.button===0&&!(scrub?seekBlocked:blocked)&&!committing.current&&!gesture.current;
  const startRange = (event: PointerEvent<HTMLElement>) => {
    if (!canGesture(event)) return;
    const at = Math.min(doc.sequenceEndFrame, position(event.clientX));
    begin(event,'range',at);
    const row=(event.target as HTMLElement).closest<HTMLElement>('[data-native-track]');
    gesture.current!.targetTrack=row?.dataset.nativeTrack;
    setDraftRange(null); onRange(null); onSeek(scrubFrame(at, doc.sequenceEndFrame));
  };
  /**
   * なぞらずに再生位置だけを動かす。順番が意味を持つ（P1-7）:
   * ボタン判定 → 操作可能性 → クランプ → pointerdown で seek → begin。
   * `updateDrag` は `!action.moved` で早期 return するため、ここで呼ばないと単クリックがシークしない。
   */
  const startScrub = (event: PointerEvent<HTMLElement>) => {
    if (!canGesture(event,true)) return;
    const at = scrubPosition(event.clientX);
    seekScrub(event.clientX);
    begin(event,'scrub',at);
  };
  const selectionGroup = (clip: SequenceClip, single: boolean) => {
    const ids = props.linkedSelection && !single && clip.linkGroupId
      ? doc.clips.filter(candidate => candidate.linkGroupId === clip.linkGroupId && !lockedTrack(candidate.trackId)).map(candidate => candidate.id)
      : [clip.id];
    return usesTrackChrome && mode === 'edit' && !single ? expandEditGroups(doc,ids) : ids;
  };
  const selectFrom = (event: PointerEvent<HTMLElement>, trackId: string) => {
    if (tool !== 'track-select' && tool !== 'track-select-back') return false;
    if (canGesture(event)) {
      onSelect(selectAlongTimeline(doc, position(event.clientX), tool === 'track-select' ? 'forward' : 'backward',
        event.shiftKey ? trackId : null, activeLocks));
      onRange(null);
    }
    return true;
  };
  const startClip = (event: PointerEvent<HTMLElement>, clip: SequenceClip, edge?: 'start' | 'end') => {
    event.stopPropagation(); if (event.button !== 0||blocked||committing.current||gesture.current||lockedTrack(clip.trackId)) return;
    setMoveNotice('');
    if (selectFrom(event, clip.trackId)) return;
    if(tool==='rect-mask'||tool==='ellipse-mask'){onSelect([clip.id]);onRange(null);return;}
    if (tool === 'slip' || tool === 'slide') {
      if (editLocked) { onEditLocked?.(); return; }
      const ids = clip.linkGroupId ? doc.clips.filter(item => item.linkGroupId === clip.linkGroupId).map(item => item.id) : [clip.id];
      onSelect(ids);
      onRange(null);
      begin(event,tool,clip.startFrame,clip,ids);
      return;
    }
    if (editLocked && (edge || tool === 'razor')) { onEditLocked?.(); return; }
    if (edge && tool === 'ripple' && props.rippleUnavailable) { setMoveNotice(props.rippleUnavailable); return; }
    if (tool === 'range' && !edge) { startRange(event); return; }
    if (tool === 'razor' && !edge) {
      const at = position(event.clientX);
      if (at > clip.startFrame && at < clipEnd(clip)) submitUnlocked({ type: 'split', clipIds: [clip.id], frame: at }, keptSplitNotice);
      return;
    }
    // 端を操作する工具は、クリップの中を押すと選択だけを行う。
    if ((tool === 'ripple' || tool === 'roll' || tool === 'fit-duration-by-speed') && !edge) { onSelect([clip.id]); onRange(null); return; }
    const duplicate = usesTrackChrome && mode === 'edit' && tool === 'select' && !edge && event.altKey && clip.content.kind !== 'scene-fade';
    const separateLinked = event.altKey && !duplicate;
    const group = selectionGroup(clip, !!edge || separateLinked);
    let ids = selected.includes(clip.id) && !(props.linkedSelection && separateLinked && !edge) ? [...new Set([...selected, ...group])] : group;
    if (duplicate) ids = selectedTransferClips(doc, ids).map(item => item.id);
    if (event.shiftKey && !duplicate) ids = group.every(id => selected.includes(id))
      ? selected.filter(id => !group.includes(id)) : [...new Set([...selected, ...group])];
    if(!duplicate && !(edge&&unlinkedTrim)){onSelect(ids);onRange(null);}
    if (event.shiftKey && !ids.includes(clip.id)) return;
    // クリックとドラッグの共通入口なので pointerdown では送らない。送り先だけ持たせて end() が使う。
    const seekBlocked = !seekOnClipClick || playing || activeCutId != null || cutSourceActive || tool !== 'select'
      || !!edge || event.shiftKey || (!duplicate && ids.length !== 1);
    const target = seekBlocked ? null : clipSeekTarget(clip, liveFrame(), mode === 'finish' ? displayPieces(clip.startFrame, clipEnd(clip)) : null);
    begin(event,edge??'move',edge==='end'?clipEnd(clip):clip.startFrame,clip,ids,duplicate);
    // TS narrows `gesture.current` to null from the early-return guard above and doesn't see
    // `begin()` populate it; read it back through a cast to avoid a stale `never` narrowing.
    const active = gesture.current as Gesture | null, targetFrame = target?.frame;
    if (active && targetFrame != null) active.seekTarget = targetFrame;
  };
  /**
   * 音量の線をつかむ（追加の編集配置系の音声クリップ。設計 §7・§13-10）。そのクリップだけを選び、再生位置は動かさない。
   * 試し差し替え中は端のつまみと同じく知らせて掴まない。
   */
  const pointFrame=(clip:SequenceClip,x:number)=>Math.min(clipEnd(clip)-1,Math.max(clip.startFrame,position(x)));
  const removeVolumePoint=(clip:SequenceClip,at:number)=>{
    if(blocked||lockedTrack(clip.trackId))return;
    const latest=(readDocument?.()??doc).clips.find(item=>item.id===clip.id);
    const command=latest&&volumePointCommand(latest,at);
    if(command)void submit(command);
  };
  const startVolume = (event: PointerEvent<HTMLElement>, clip: SequenceClip, at?:number) => {
    if (event.button !== 0 || blocked || committing.current || gesture.current || lockedTrack(clip.trackId)) return;
    const content = clip.content, rowHeight = rowHeights.get(clip.trackId);
    // 段の高さが取れない時は始めない（NaN の dy・位置を計算に入れない）
    if (content.kind !== 'audio' || rowHeight === undefined || !Number.isFinite(rowHeight) || !Number.isFinite(event.clientY)) return;
    setMoveNotice('');
    if (editLocked) { onEditLocked?.(); return; }
    const point=usesTrackChrome&&mode==='edit'&&(at!==undefined||event.metaKey||event.ctrlKey)
      ?{removeAt:at??null,frame:at===undefined?pointFrame(clip,event.clientX):volumePointFrame(clip,at)}:undefined;
    if(at!==undefined&&event.altKey){removeVolumePoint(clip,at);return;}
    onSelect([clip.id]); onRange(null);
    begin(event, 'volume', clip.startFrame, clip, [clip.id]);
    const active = gesture.current as Gesture | null;
    const db=point?pointVolumeDb(clip,at??volumeClockAt(clip,point.frame)):content.settings.gainDb;
    if (active) active.volume = {rowHeight,fromDb:db,db,point};
  };
  const updateDrag = () => {
    const action = gesture.current; if (!action) return;
    if(!owns(action)){cancel();return;}
    if(!action.moved)return;
    // 音量の線: 掴んだ時の線から縦の差だけ線を動かし（1:1）、その位置の dB にする（横は見ない）。線と札は今の値で描く
    if (action.type === 'volume') {
      const dy = action.pointerY - action.y;
      if (!Number.isFinite(dy)) return;
      const db = volumeAfterDrag(action.volume!.fromDb, dy, action.volume!.rowHeight);
      action.volume = { ...action.volume!, db };
      // 引いている途中で値が変わらない動き（横だけ・同じ値のまま）は描き直さない
      if(action.volume.point)action.volume.point={...action.volume.point,frame:pointFrame(action.clip!,action.pointerX)};
      if (!action.volume.point&&ghost?.type === 'volume' && ghost.moved && ghost.clip?.id === action.clip?.id && Object.is(ghost.volume?.db, db)) return;
      setGhost({ ...action });
      return;
    }
    if (action.locked && (action.type === 'move' || action.type === 'start' || action.type === 'end')) { cancel(); onEditLocked?.(); return; }
    if (action.type === 'scrub') { seekScrub(action.pointerX); return; }
    if (action.type === 'range') {
      const at = Math.min(doc.sequenceEndFrame, position(action.pointerX));
      action.delta = at - action.frame;
      const row = window.document.elementFromPoint(action.pointerX, action.pointerY)?.closest<HTMLElement>('[data-native-track]');
      if(row?.dataset.nativeTrack)action.targetTrack=row.dataset.nativeTrack;
      setDraftRange({ startFrame: Math.min(at, action.frame), endFrame: Math.max(at, action.frame), trackId: action.targetTrack ?? null });
      return;
    }
    const displayDelta=(action.pointerX-action.x+scroller.current!.scrollLeft-action.scrollLeft)/pixels;
    if (action.type === 'slip' || action.type === 'slide') {
      action.delta = Math.round(displayDelta);
      action.targetTrack = action.clip!.trackId;
      setGhost({...action});
      return;
    }
    let delta = action.type==='move'
      ?Math.round(completionFrame(action.grabDisplayFrame+displayDelta)-completionFrame(action.grabDisplayFrame))
      :Math.round(completionFrame(displayFrame(action.frame,action.type==='end'?'before':'after')+displayDelta,action.type==='end'?'before':'after')-action.frame);
    action.snapFrame=undefined;action.snapLabel=undefined;
    if (snap&&!action.altKey) {
      // index は document 由来（語境界・語間・他クリップ端・0）。再生ヘッドと自分自身の除外はここで足す・引く。
      // 文書オブジェクトごとに1つなので、操作中は掴んだ時と同じ索引が返り、途中で候補は増えない（設計 §2-5）。
      // 版が変われば操作ごと取り消される。同じ版のまま別のオブジェクトが届くのはセッションが替わった時だけで、
      // その時は掴んだ時の索引ではなく今の文書に吸い付く（今までと同じ。古い計算を残さない・設計 §3）。
      // 自分自身の除外は id（clipId）で判定する — 値一致（startFrame/clipEnd）だと、同じフレームに
      // 隣接する別クリップの端まで誤って除外してしまう。
      const excluded=new Set(action.ids??[]);
      const targets:SnapTarget[]=[{frame:liveFrame(),kind:'playhead',label:'再生ヘッド'},
        ...snapTargetsFor(doc).filter(target=>target.kind!=='clip'||!target.clipId||!excluded.has(target.clipId))];
      const ends = action.type === 'move' ? [{frame:action.clip!.startFrame,side:'after' as const},{frame:clipEnd(action.clip!),side:'before' as const}]
        : [{frame:action.frame,side:action.type==='end'?'before' as const:'after' as const}];
      // クリップ端は自分の side（'start'/'end'）に応じた向きで displayFrame を評価する（カット境界
      // 前後で表示位置が不連続なため、逆側で評価すると数十フレームずれる）。foldDuplicates で生き残った
      // ターゲット自身の side を見るので、隣接クリップの順序に依存しない。それ以外（word・gap・0・
      // 再生ヘッド）は常に 'after'（targetDisplayBias, snapIndex.ts）。
      const snapDistance = usesTrackChrome && mode === 'edit' ? props.snapDistancePx ?? DEFAULT_SNAP_DISTANCE_PX : DEFAULT_SNAP_DISTANCE_PX;
      let smallest=snapDistance/pixels,adjustment=0,hit:SnapTarget|null=null;
      for(const end of ends){
        const result=snapToTarget(targets,end.frame+delta,smallest);
        if(!result.target)continue;
        const distance=Math.abs(displayFrame(result.target.frame,targetDisplayBias(result.target))-displayFrame(end.frame+delta,end.side));
        if(distance<smallest){smallest=distance;adjustment=result.target.frame-(end.frame+delta);hit=result.target;}
      }
      delta+=adjustment;
      if(hit){action.snapFrame=hit.frame;action.snapLabel=hit.label;}
    }
    if (action.type === 'move') delta = Math.max(-Math.min(...doc.clips.filter(c => action.ids?.includes(c.id)).map(c => c.startFrame)), delta);
    else if (action.type === 'start') delta = Math.max(-action.frame, Math.min(action.clip!.durationFrames - 1, delta));
    else delta = Math.max(1 - action.clip!.durationFrames, delta);
    if (stopAtMediaEnd && (action.type === 'start' || action.type === 'end') && !action.roll && !action.rateStretch) {
      const limited = clampToMedia(doc, action.clip!, action.type, action.frame + delta) - action.frame;
      if (limited !== delta) { delta = limited; action.snapFrame = undefined; action.snapLabel = undefined; }
    }
    if ((action.type === 'start' || action.type === 'end') && !action.roll && !action.rateStretch) {
      const edge = action.type, asked = action.frame + delta;
      // 同じ端位置・同じ文書での問い合わせはポインタ移動のたびに繰り返される。直前の答えを使い回す。
      // revision も見るのは、ドラッグ中に文書が差し替わっても古い計画を出さないため（RT5 レビュー Minor 送り）。
      const plan = action.ripplePlanFrame === asked && action.ripplePlanRevision === doc.revision && action.ripplePlanScope === scopeKey && action.ripplePlan
        ? action.ripplePlan
        : scopedTrimPlan(doc, {type:'trim', clipId: action.clip!.id, edge, frame: asked, ...(action.ripple ? {ripple: true} : {}),...(action.unlinkedTrim?{linked:false}:{})},activeLocks);
      action.ripplePlanFrame = asked; action.ripplePlanRevision = doc.revision; action.ripplePlanScope = scopeKey;
      // clamp は端そのものを止める。reject は計画を破棄せずゴースト側で理由を出し、確定時に ripple を外す。
      // 止めた先で計画を取り直さない — 取り直すと「止まる位置」も `linked-overhang` の理由も
      // `plain` に潰れ、ゴーストも通知も消える（T4 レビュー Minor 7 の no-op が無言になる）。
      if (plan.kind === 'clamp') {
        delta = plan.frame - action.frame;
        // 止めた位置と吸着先は別の場所になりうる。線を 2 本出さないため吸着表示は捨てる。
        action.snapFrame = undefined; action.snapLabel = undefined;
      }
      action.ripplePlan = plan;
    }
    action.delta = delta;
    const row = window.document.elementFromPoint(action.pointerX, action.pointerY)?.closest<HTMLElement>('[data-native-track]');
    const track = doc.tracks.find(t => t.id === row?.dataset.nativeTrack);
    action.targetTrack=(!action.duplicate || action.ids?.length === 1) &&
      track && (track.kind==='audio')===(action.clip!.content.kind==='audio') ? track.id : undefined;
    setGhost({ ...action });
  };
  // updateAlt=false（pointerup 経由の最終呼び出し）では altKey を上書きしない。離す瞬間の
  // イベントは修飾キー状態を保証しないため、直前に捉えた Alt 状態を確定に使う。
  const move=(event:globalThis.PointerEvent,updateAlt=true)=>{
    const action=gesture.current;if(!action||action.pointerId!==event.pointerId)return;
    action.pointerX=event.clientX;action.pointerY=event.clientY;if(updateAlt)action.altKey=event.altKey;
    // 音量の線は縦に 3px 動いた時から音量の操作（実測の遊び。横の動きは数えない。計画の未決 U2 の仮の値）
    action.moved ||= action.type === 'volume'&&!action.volume?.point ? Math.abs(event.clientY-action.y)>=VOLUME_DRAG_SLOP : Math.hypot(event.clientX-action.x,event.clientY-action.y)>=CLICK_MOVE_THRESHOLD_PX;
    updateDrag();
  };
  const end = () => {
    const action = gesture.current,valid=action&&owns(action);cancel();
    if (!action || !valid) return;
    const point=action.volume?.point;
    if(point){
      if(!action.moved&&point.removeAt!==null)return;
      const latest=(readDocument?.()??doc).clips.find(item=>item.id===action.clip!.id);
      const command=latest&&volumePointCommand(latest,point.removeAt,volumePointAtFrame(latest,point.frame,action.volume!.db,point.removeAt));
      if(command)void submit(command);
      return;
    }
    // 「移動なし＝クリック確定」でのみ送る。`!action.moved` の早期 return より前に置く。
    if (!action.moved) {
      if (action.duplicate) { onSelect([action.clip!.id]); onRange(null); }
      if (action.type === 'move' && action.seekTarget !== undefined) onSeek(action.seekTarget);
      return;
    }
    // 音量の線: 離した時に音量の命令を 1 回だけ出す（同じ値なら出さない。設計 §13-10）。結果が返るまでは離した高さで描く
    if (action.type === 'volume') {
      // つかんだ時のクリップの写しではなく、送る直前の最新の文書のクリップから組み立てる（インスペクターと同じ。別の項目の保存を古い写しで戻さない）
      const latest = (readDocument?.() ?? doc).clips.find(item => item.id === action.clip!.id);
      const command = latest ? volumeCommand(latest, action.volume!.db) : null;
      if (!command) return;
      const held = { clipId: action.clip!.id, db: action.volume!.db, documentId: doc.id, revision: doc.revision, sessionId };
      setVolumeHeld(held);
      void submit(command).then(() => { if (mounted.current) setVolumeHeld(current => current === held ? null : current); });
      return;
    }
    if (action.type === 'slip' || action.type === 'slide') {
      if (editLocked || action.locked) { onEditLocked?.(); return; }
      const plan = (action.type === 'slip' ? planSlip : planSlide)(doc, action.clip!.id, action.delta, activeLocks);
      if (plan && 'notice' in plan) setMoveNotice(plan.notice);
      else if (plan) void submit(plan.command);
      return;
    }
    if (action.type === 'range') {
      if (action.moved && action.delta) onRange({ startFrame: Math.min(action.frame, action.frame + action.delta),
        endFrame: Math.max(action.frame, action.frame + action.delta), trackId: action.targetTrack ?? null });
      return;
    }
    if (action.type === 'move') {
      const activeGroups=usesTrackChrome&&mode==='edit'?activeEditGroupIds(doc.clips):undefined;
      const groupedClips = activeGroups?.size
        ? doc.clips.filter(clip => clip.editGroupId && activeGroups.has(clip.editGroupId) && action.ids?.includes(clip.id))
        : [];
      if (groupedClips.some(clip => lockedTrack(clip.trackId))) {
        setMoveNotice('グループを動かす前にトラックのロックを外してください。'); return;
      }
      if (action.duplicate) {
        const sources = selectedTransferClips(doc, action.ids!);
        const at = Math.min(...sources.map(clip => clip.startFrame)) + action.delta;
        const plan = planClipCopies(doc, sources, at, activeLocks, () => crypto.randomUUID(), action.targetTrack);
        if ('notice' in plan) setMoveNotice(plan.notice);
        else void submit(plan.command).then(ok => {
          if (!ok) return;
          onSelect(plan.ids);
        });
        return;
      }
      // 音声と映像のリンクや単なる複数選択では元の段のまま横へ動かす。
      // グループを別の段へ落としたときは、元の段で上書きせずに止める。
      if (groupedClips.length && action.targetTrack && action.targetTrack !== action.clip!.trackId) {
        setMoveNotice('複数のクリップは別のトラックに移動できません。');
        return;
      }
      if(action.ids!.length===1&&action.targetTrack&&action.targetTrack!==action.clip!.trackId
        &&action.clip!.content.kind!=='scene-fade'&&hasSceneFade(doc,action.targetTrack)){
        setMoveNotice('場面フェードのトラックです。別の映像トラックを選んでください。');return;
      }
      if (action.delta || (action.targetTrack && action.targetTrack !== action.clip!.trackId)) {
        const move = {type:'move',clipIds:action.ids!,deltaFrames:action.delta,
          ...(action.ids!.length === 1 ? {trackId:action.targetTrack} : {})} as const;
        const overwrite = usesTrackChrome && mode === 'edit' ? planOverwriteMove(doc,move,activeLocks) : null;
        if (!overwrite) submitUnlocked(move,keptMoveNotice);
        else if ('notice' in overwrite) setMoveNotice(overwrite.notice);
        else void submit(overwrite.command);
      }
    } else if (action.type !== 'scrub') {
      // 隣の手前で止めた結果、文書が変わらない no-op になることがある（T4 レビュー Minor 7）。
      // 理由つきの clamp は delta が 0 でも黙って終わらせず、止まった訳を出す。
      const clamped = action.ripplePlan?.kind === 'clamp' ? action.ripplePlan.reason : undefined;
      if (clamped) setMoveNotice(RIPPLE_NOTICE[clamped]);
      if (!action.delta) return;
      if (action.rateStretch) { stretchClip(action.clip!, action.type, action.frame + action.delta); return; }
      // つなぎ目を動かす: 隣のクリップも同じだけ動かす（尺は変えない）。知らせは移動の知らせ欄に出す。
      if (action.roll) {
        const plan = planRoll(doc, action.clip!.id, action.type === 'start' ? 'start' : 'end', action.frame + action.delta);
        if (plan && 'notice' in plan) setMoveNotice(plan.notice);
        else if (plan) void submit(plan.command);
        return;
      }
      // 保護依存は停止する。既存の速度・転換のrejectは従来trimへ落とし、成功してから理由を出す。
      const rejected = action.ripplePlan?.kind === 'reject' ? action.ripplePlan.reason : null;
      if (rejected==='dependency'||rejected==='ownership') {setMoveNotice(rejected==='dependency'?dependencyRefusalNotice(doc,activeLocks,action.ripplePlan?.kind==='reject'?action.ripplePlan.targets??[]:[]):RIPPLE_NOTICE[rejected]);return;}
      let outcomeNotice=rejected?RIPPLE_NOTICE[rejected]:clamped?RIPPLE_NOTICE[clamped]:undefined;
      // 開始端の結合は左隣の先頭で止まる。要求がそれより左なら行き過ぎ分は捨てられる（M-4）。
      const joined = action.ripplePlan?.kind === 'join' ? action.ripplePlan : null;
      if (action.type === 'start' && joined) {
        const landing = doc.clips.find(c => c.id === joined.leftId)?.startFrame;
        if (landing !== undefined && action.frame + action.delta < landing) outcomeNotice=RIPPLE_JOIN_START_NOTICE;
      }
      // 離した直後に元の幅へ戻さない: 確定文書が届くまで確定後の位置を描く。影を消す更新と同じイベントの中で立てるので、間に元の幅が出ない。
      const settling = pendingTrimFrom({ sessionId, document: doc, clip: action.clip!, edge: action.type, frame: action.frame + action.delta, ripple: !!action.ripple && !rejected, plan: action.ripplePlan, scopeKey }), owner = currentOwner.current;
      setPendingTrim(settling);
      void submit({ type: 'trim', clipId: action.clip!.id, edge: action.type,
        frame: action.frame + action.delta, ...(action.ripple && !rejected ? { ripple: true } : {}),...(action.unlinkedTrim?{linked:false}:{}) },usesTrackChrome?outcomeNotice:undefined).then(ok => {
        releaseNotice.current = '';
        if (!mounted.current) return;
        // 失敗・変更なし・リップルの結合・外部の再読込のどれでも、ここで確定待ちを解く。
        setPendingTrim(current => current === settling ? null : current);
        // 確定したが照合できなかった時は成功と同じに片付け（確定の知らせは通知センターが出す）、確認でやめた時は何も出さず元の長さへ戻す。
        const end=ok?null:runEnd?.()??null;
        if((ok||end==='committed')&&action.unlinkedTrim){onSelect(action.ids!);onRange(null);}
        // 「端だけを動かしました」等は確定した前提の説明なので失敗の知らせで置き換える。送信が投げた理由（別の文言）は残す。
        if (!ok && !end && owner === currentOwner.current) setMoveNotice(notice => notice && !TRIM_OUTCOME_NOTICES.includes(notice) ? notice : TRIM_FAILED_NOTICE);
      });
      // Harness 配置は第 3 段 d の前と同じく、離した直後に理由を出す（submit が消した後の同じ更新で出し直す）。
      if (!usesTrackChrome && outcomeNotice) { releaseNotice.current = outcomeNotice; setMoveNotice(outcomeNotice); }
    }
  };
  const updateSnapModifier = (event: KeyboardEvent) => {
    const action = gesture.current;
    if (event.key !== 'Alt' || !action || action.altKey === event.altKey) return;
    if (action.type !== 'move' && action.type !== 'start' && action.type !== 'end') return;
    action.altKey = event.altKey;
    if (snap && action.moved) updateDrag();
  };
  const handlers=useRef({move,end,cancel,updateSnapModifier});useLayoutEffect(()=>{handlers.current={move,end,cancel,updateSnapModifier};});
  useLayoutEffect(()=>{
    mounted.current=true;
    const pointerMove=(event:globalThis.PointerEvent)=>handlers.current.move(event);
    const pointerUp=(event:globalThis.PointerEvent)=>{if(gesture.current?.pointerId===event.pointerId){handlers.current.move(event,false);handlers.current.end();}};
    const pointerCancel=(event:globalThis.PointerEvent)=>{if(gesture.current?.pointerId===event.pointerId)handlers.current.cancel();};
    const abort=()=>handlers.current.cancel();
    const snapModifier = (event: KeyboardEvent) => handlers.current.updateSnapModifier(event);
    const escape = (event: KeyboardEvent) => {
      const drag = viewDrag.current, element = scroller.current;
      if (isEscape(event) && drag && element) {
        event.preventDefault();
        event.stopImmediatePropagation();
        viewDrag.current = null;
        if (drag.tool === 'hand') {
          element.scrollLeft = drag.left;
          element.scrollTop = drag.top;
        }
        setZoomBand(null);
        if (element.hasPointerCapture(drag.pointerId)) element.releasePointerCapture(drag.pointerId);
        return;
      }
      if (event.key === 'Escape' && gesture.current) {
        event.preventDefault();
        event.stopPropagation();
        abort();
      }
    };
    window.addEventListener('pointermove',pointerMove);window.addEventListener('pointerup',pointerUp);window.addEventListener('pointercancel',pointerCancel);
    window.addEventListener('blur',abort);window.addEventListener('keydown',escape,true);
    window.addEventListener('keydown',snapModifier,true);window.addEventListener('keyup',snapModifier,true);
    return()=>{mounted.current=false;abort();window.removeEventListener('pointermove',pointerMove);window.removeEventListener('pointerup',pointerUp);window.removeEventListener('pointercancel',pointerCancel);window.removeEventListener('blur',abort);window.removeEventListener('keydown',escape,true);window.removeEventListener('keydown',snapModifier,true);window.removeEventListener('keyup',snapModifier,true);};
  },[]);
  // 同じ位置で鍵だけが変わっても、保護範囲を含む下見は作り直す。
  useLayoutEffect(()=>{setPendingTrim(current=>current?.scopeKey!==scopeKey?null:current);if(gesture.current)updateDrag();},[scopeKey]);
  useLayoutEffect(()=>{
    const action = gesture.current;
    if (action?.type === 'move' || action?.type === 'start' || action?.type === 'end') updateDrag();
  },[snap]);
  // 見た目の種類が替わったら掴んでいる操作を取り消す（座標の基準が変わるため。設計 §13-2）。
  useLayoutEffect(()=>{cancel();},[projectId,sessionId,doc.id,doc.revision,zoom,mode,tool,busy,readOnly,chrome]);
  useLayoutEffect(()=>{cancel();setPendingTrim(null);},[unlinkedTrim]);
  // 再生ヘッドの位置が変わった時だけ見る（利用者のスクロール・拡大縮小には反応しない）。つまみ操作中は再生ヘッドがポインタの下にあるので動かさない。
  const followedFrame=useRef(playhead);
  useLayoutEffect(()=>{
    const moved=followedFrame.current!==playhead;followedFrame.current=playhead;
    const element=scroller.current;
    if(!followPlayhead||!moved||playhead===null||playing||!element||gesture.current)return;
    const x=labelWidth+playhead*pixels,left=element.scrollLeft;
    if(x>=left+labelWidth&&x<=left+element.clientWidth)return;
    element.scrollLeft=Math.max(0,Math.min(Math.max(0,element.scrollWidth-element.clientWidth),x-(labelWidth+element.clientWidth)/2));
  },[playhead,followPlayhead,playing,pixels,labelWidth]);
  const viewport=useNativeTimelineViewport({scroller,zoom,frame:playhead??displayFrame(frame),
    liveFrame:playheadStore&&archivedPlayhead===undefined?()=>displayFrame(playheadStore.get()):undefined,projectId,documentId:doc.id,mode,totalFrames:contentFrames,gutter:labelWidth,followTimeArea:usesTrackChrome,contentWidthAt:atZoom=>labelWidth+timeWidthAt(atZoom),
    playing:playing&&playhead!==null,busy:seekBlocked,onZoomChange,
    pointer:()=>{
      const action=gesture.current;
      // 音量の線は縦にだけ引くので、端のスクロールを起こさない
      if(action&&owns(action))return action.type==='volume'?null:{x:action.pointerX,y:action.pointerY,moved:!!action.moved};
      if(cutDrag.current.dragging){const cut=cutDrag.current.pointer();if(cut)return cut;}
      return assetDrop.pointer();
    },
    onDragScroll:()=>{updateDrag();assetDrop.refresh();},cancel,dragging:dragging||cutDragging||!!assetDrop.preview,
    hoverEdgeScroll:!viewTool&&!dragging&&!cutDragging&&!assetDrop.preview&&!(playing&&playhead!==null)&&!blocked,stretch:zoomStretch});
  // 再生ヘッドを React の外で動かす（タイムラインを滑らかにする 段階 1-3・playheadDriver.ts）。再生中は確定の値 frame が止まっていて、
  // 入れ物が変わるたびに次の rAF で、描いた位置（base）からの差を translate に、追従の送り量を scrollLeft に書く。名前欄の切り幅は
  // 動いた先の位置で書く（toneScrollClip.ts の moveLeaf）。描き直しの後（止まった時の確定・区画をまたいだ時）は下の効果で書き直す。
  // カット前の確認・カット込みの確認（archivedPlayhead）は今までどおり描き直しで動かす。
  const playheadElement=useRef<HTMLDivElement>(null);
  const playheadLive=useRef<{base:number|null;toX(at:number):number|null;follow(at:number):void}>({base:null,toX:()=>null,follow:()=>{}});
  playheadLive.current={
    base:playhead===null?null:labelWidth+playhead*pixels,
    toX:at=>archivedPlayhead===undefined?labelWidth+displayFrame(at)*pixels:null,
    // 追従の決まりは useNativeTimelineViewport の再生中の追従と同じ（再生ヘッドがある・操作の応答待ちでない）。
    follow:at=>{const element=scroller.current;if(!element||playhead===null||archivedPlayhead!==undefined||seekBlocked)return;
      followPlayheadScroll(element,displayFrame(at),pixels,labelWidth,usesTrackChrome);toneClip.current?.sync(element.scrollLeft);},
  };
  const playheadDriver=useRef<PlayheadDriver|null>(null);
  useEffect(()=>{
    if(!playheadStore)return;
    const driver=new PlayheadDriver(playheadStore,{
      element:()=>playheadElement.current,baseX:()=>playheadLive.current.base,toX:at=>playheadLive.current.toX(at),
      follow:at=>playheadLive.current.follow(at),moved:(element,x)=>toneClip.current?.moveLeaf(element,x),
    });
    playheadDriver.current=driver;const stop=driver.start();
    return()=>{stop();if(playheadDriver.current===driver)playheadDriver.current=null;};
  },[playheadStore]);
  useLayoutEffect(()=>{playheadDriver.current?.apply();});
  const previousHooks = useRef<Record<string, unknown> | null>(null); traceRender('NativeTimeline.hooks', { scales, trackColors, ...traceFields('trackResize', trackResize), ...traceFields('assetDrop', assetDrop), ...traceFields('viewport', viewport) }, previousHooks);
  useLayoutEffect(()=>{viewportRef.current=viewport;});
  useEffect(()=>{onMinZoom?.(viewport.minZoom);},[viewport.minZoom,onMinZoom]);
  const stretchClip=(clip:SequenceClip,edge:'start'|'end',at:number)=>{
    try{void submit(planRateStretch(doc,clip.id,edge,at,activeLocks));}
    catch(error){setMoveNotice(error instanceof Error ? error.message : '速度を変えて長さを合わせられませんでした。');}
  };
  const trimKey=(event:React.KeyboardEvent<HTMLButtonElement>,clip:SequenceClip,edge:'start'|'end')=>{
    // ロック中は何もしない。タイムライン全体の矢印キー・Enter・Space の操作へは通さない（選択中のロック外クリップを動かさない）
    if(lockedTrack(clip.trackId)){if(event.key===' '||event.key==='Enter'||event.key==='ArrowLeft'||event.key==='ArrowRight')event.stopPropagation();return;}
    if(event.key===' '||event.key==='Enter'){event.stopPropagation();return;}
    if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return;
    event.preventDefault();event.stopPropagation();
    if(blocked||committing.current||gesture.current||event.nativeEvent.isComposing||event.metaKey||event.ctrlKey||event.altKey)return;
    if(editLocked){onEditLocked?.();return;}
    if(tool==='ripple'&&props.rippleUnavailable){setMoveNotice(props.rippleUnavailable);return;}
    // ドラッグは startClip で毎回クリアするが、キー経路には無かった。前回の理由が残り続ける（M-2）。
    setMoveNotice('');
    const at=(edge==='start'?clip.startFrame:clipEnd(clip))+(event.key==='ArrowLeft'?-1:1);
    if(at<0||(edge==='start'?at>=clipEnd(clip):at<=clip.startFrame))return;
    if(tool==='fit-duration-by-speed'){stretchClip(clip,edge,at);return;}
    if(stopAtMediaEnd&&clampToMedia(doc,clip,edge,at)!==at)return;
    const plan=scopedTrimPlan(doc,{type:'trim',clipId:clip.id,edge,frame:at,...(rippleOn?{ripple:true}:{}),...(unlinkedTrim?{linked:false}:{})},activeLocks);
    const frame=plan.kind==='clamp'?plan.frame:at;
    if(plan.kind==='clamp'&&plan.reason)setMoveNotice(RIPPLE_NOTICE[plan.reason]);
    if(frame===(edge==='start'?clip.startFrame:clipEnd(clip)))return;
    if(plan.kind==='reject'&&(plan.reason==='dependency'||plan.reason==='ownership')){setMoveNotice(plan.reason==='dependency'?dependencyRefusalNotice(doc,activeLocks,plan.targets??[]):RIPPLE_NOTICE[plan.reason]);return;}
    const outcomeNotice=plan.kind==='reject'?RIPPLE_NOTICE[plan.reason]:plan.kind==='clamp'&&plan.reason?RIPPLE_NOTICE[plan.reason]:undefined;
    void submit({type:'trim',clipId:clip.id,edge,frame,...(rippleOn&&plan.kind!=='reject'?{ripple:true}:{}),...(unlinkedTrim?{linked:false}:{})},usesTrackChrome?outcomeNotice:undefined).then(()=>{releaseNotice.current='';});
    // Harness 配置は押した直後に理由を出す（第 3 段 d の前と同じ時機）。
    if(!usesTrackChrome&&outcomeNotice){releaseNotice.current=outcomeNotice;setMoveNotice(outcomeNotice);}
  };
  // 目盛りは表示座標（left = labelWidth + tick*pixels）に置く。displayFrame の写像は掛けない
  // ので、ルーラーが示すのは表示時間（仕上げモードではカット後の尺）。
  // 確定待ちの間も同じ帯を出す（離した瞬間に「1 本に戻す」等の説明が消え、詰める短縮の隙間が説明なしで見えないように）。
  // 第3弾: クリップ行（NativeTimelineClipRow）へは同じオブジェクトを渡し続け、中身は最新の関数を ref で呼ぶ（行の React.memo を壊さない）。
  const selectClip=(clip:SequenceClip)=>{if(!lockedTrack(clip.trackId))onSelect(selectionGroup(clip, false));};
  const latestHandlers=useRef({startClip,trimKey,selectClip,startVolume,removeVolumePoint});latestHandlers.current={startClip,trimKey,selectClip,startVolume,removeVolumePoint};
  const rowHandlers=useMemo<ClipRowHandlers>(()=>({pointerDown:(event,clip,edge)=>latestHandlers.current.startClip(event,clip,edge),
    trimKey:(event,clip,edge)=>latestHandlers.current.trimKey(event,clip,edge),select:clip=>latestHandlers.current.selectClip(clip),
    volumeDown:(event,clip,point)=>latestHandlers.current.startVolume(event,clip,point),
    removeVolumePoint:(clip,point)=>latestHandlers.current.removeVolumePoint(clip,point)}),[]);
  const ripplePlan = ghost?.moved ? ghost.ripplePlan ?? null : pendingTrim?.plan ?? null;
  const rippleRight = ripplePlan?.kind === 'join' ? doc.clips.find(c => c.id === ripplePlan.rightId) : undefined;
  // 結合しても足りない分は右へ押し出す（設計 §3・§6 の `join.push`）。単独の押し出しと同じ影で予告する
  // —「1 本に戻す」だけだと全トラックがずれることが伝わらない（レビュー Important 1）。
  const ripplePush = ripplePlan?.kind === 'push' ? ripplePlan : ripplePlan?.kind === 'join' ? ripplePlan.push ?? null : null;
  const rippleJoinLabel = ripplePlan?.kind === 'join' ? '1 本に戻す' : '';
  const rippleStatus = ripplePlan?.kind==='reject'&&(ripplePlan.reason==='dependency'||ripplePlan.reason==='ownership')?(ripplePlan.reason==='dependency'?dependencyRefusalNotice(doc,activeLocks,ripplePlan.targets??[]):RIPPLE_NOTICE[ripplePlan.reason]):rippleJoinLabel;
  const step = contentFrames > 0 ? rulerStep(pixels, fps) : null;
  const longForm = contentFrames >= fps * 3600;
  // stepFrames／minorFrames は小数のまま（23.976／29.97fps では整数ではない）。ここで index 倍した値も
  // 小数のまま保持し、丸めるのは①画面上の位置（pixels 倍する直前）と②ラベルの秒数を出す瞬間だけに限る。
  // 先に丸めてから index 倍すると、丸め誤差が index に比例して積み上がる（Codex P2）。
  // 位置は index * stepFrames（従来どおり）。ラベルは index * stepSeconds という「秒」から直接
  // 整形する — stepSeconds は常に整数なので、フレームを経由して割り戻すより端数 fps で正確（R3-1）。
  // 目盛りは描く範囲（区画の値 draw・前後の余白つき）に入る番号だけを描く（タイムラインを滑らかにする 段階 1-4）。番号は全幅の時と同じで、
  // 区画をまたいだ時は端の数本が足し引きされるだけ。画面がまだ測れていない時は全幅。
  // ズームを縮める伸び縮みの間は、区画の余白より外まで見えてくる（ポインターと反対の側）。目盛りは安いので、確定する 0.5 倍まで縮めても
  // 欠けないよう見える幅の分（zoomStretchReach）を左右に足して描く。波形・コマ絵・名前は区画の範囲のまま（確定で描き直す）。
  const rulerReach = view.width > labelWidth ? zoomStretchReach(view.width - labelWidth) : 0;
  const rulerLeft = view.width > labelWidth ? Math.max(0, draw.left - rulerReach) : 0, rulerRight = view.width > labelWidth ? draw.left + draw.width - labelWidth + rulerReach : 0;
  const rulerIndices = (frames: number) => { const {first, last} = visibleRulerTicks(frames, pixels, rulerLeft, rulerRight, Math.ceil(width / pixels / frames));
    return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i); };
  const ticks = step ? rulerIndices(step.stepFrames) : [];
  // 補助線の除外はインデックスで判定する（丸めたフレーム値どうしの剰余だと端数 fps でずれる。R3-2）。
  const minorTicks = step?.minorFrames ? rulerIndices(step.minorFrames).filter(i => i % step.minorDivisions !== 0) : [];
  const fadeJoins=useMemo(()=>sceneFadeJoins(doc),[doc]);
  const fadeClipLengths=useMemo(()=>usesTrackChrome&&mode==='edit'&&fadeJoins.length
    ?new Map(doc.clips.map(clip=>[clip.id,clip.durationFrames]))
    :null,[doc.clips,fadeJoins,usesTrackChrome,mode]);
  // 吸い付き先は描画の中では作らない（設計 §2-5）。空き時間の予約も、操作の最中と最初のプレビューの絵の前は
  // 入れない（入っていれば取り消す）。requestIdleCallback の無い環境の代わりの setTimeout は空き時間を待たないため。
  // 間に合わなくても吸い付く操作は begin で作るので、吸着は欠けない。
  const operating=dragging||cutDragging||!!assetDrop.preview;
  useEffect(()=>snap&&!operating&&!beforeFirstPicture?scheduleSnapTargets(doc):undefined,[doc,snap,operating,beforeFirstPicture]);
  // 見出しの道具（上下移動・色・削除）と高さのつまみ。Harness の見出しと追加の編集配置系の見出し（NativeTrackHeader）が同じ物を使う。
  /** 段の役割の色の名前（--track- を除いた部分。例 video）。追加の編集配置系の CSS が段ごとの色を決める（設計 §13-9）。 */
  const accentKey=(track:SequenceDocument['tracks'][number])=>(accents.get(track.id)??trackAccent(track,doc.clips,tracks,trackColors,kindAccents)).slice(8);
  const trackTools=(track:SequenceDocument['tracks'][number])=><div className="native-track-tools">
    {([-1, 1] as const).map(direction => {
      const sameKind = tracks.filter(t => t.kind === track.kind), neighbor = sameKind[sameKind.findIndex(t => t.id === track.id) + direction];
      return <button key={direction} className="native-track-tool" disabled={blocked||editLocked||!neighbor} aria-label={`${track.name}を${direction === -1 ? '上' : '下'}へ移動`} title={direction === -1 ? '上へ移動' : '下へ移動'} onClick={() => {
        if (neighbor) void submit({ type: 'move-track', trackId: track.id, index: doc.tracks.findIndex(t => t.id === neighbor.id) });
      }}><Icon name={direction === -1 ? 'arrow-up' : 'arrow-down'} size={13} /></button>;
    })}
    <button ref={colorMenu===track.id?colorMenuDot:undefined} className="native-track-tool native-track-color" aria-label={`${track.name}の色`} aria-haspopup="menu" aria-expanded={colorMenu===track.id} title="トラックの色"
      onClick={event=>{event.stopPropagation();
        // 最下トラックでは .native-timeline（overflow:auto）に切られるので、入らないときは上へ開く（M-7）。
        const rect=event.currentTarget.getBoundingClientRect(),box=scroller.current?.getBoundingClientRect();
        setColorMenuUp(!!box&&rect.bottom+COLOR_MENU_HEIGHT>box.bottom&&rect.top-COLOR_MENU_HEIGHT>=box.top);
        setColorMenu(open=>open===track.id?null:track.id);}}><i className="native-track-color-dot" aria-hidden="true"/></button>
    {colorMenu===track.id&&<div ref={colorMenuHost} className="native-track-color-menu" data-drop={colorMenuUp?'up':undefined} role="menu" aria-label={`${track.name}の色`} onPointerDown={event=>event.stopPropagation()}
      onKeyDown={event=>{
        // 矢印・Space・Enter はワークスペースのコマ送り／再生へ流さない（NativeAddBar.tsx:31 と同じ作法）
        event.stopPropagation();
        // 変換中の Esc は変換の取り消しに譲る（I-8 と同じガード）。
        if(isEscape(event.nativeEvent)){setColorMenu(null);(event.currentTarget.previousElementSibling as HTMLElement|null)?.focus();return;}
        const items=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role^=menuitem]')];const index=items.indexOf(document.activeElement as HTMLButtonElement);
        const step=event.key==='ArrowRight'||event.key==='ArrowDown'?1:event.key==='ArrowLeft'||event.key==='ArrowUp'?-1:0;
        if(step){event.preventDefault();items[(index+step+items.length)%items.length]?.focus();}
      }}>
      {TRACK_ACCENTS.map(accent=><button key={accent.token} type="button" role="menuitemradio" aria-checked={trackColors[track.id]===accent.token} aria-label={usesTrackChrome?accent.trackName:accent.label} title={usesTrackChrome?accent.trackName:accent.label}
        style={{'--c':`var(${accent.token})`} as CSSProperties} onClick={()=>{setTrackColor(track.id,accent.token);setColorMenu(null);}}/>)}
      <button type="button" role="menuitem" className="btn-ghost" onClick={()=>{setTrackColor(track.id,null);setColorMenu(null);}}>自動に戻す</button>
    </div>}
    <button className="native-track-delete btn-danger native-track-tool" aria-label={`${track.name}を削除`} title={doc.clips.some(c=>c.trackId===track.id)?'クリップを移動または削除して空にしてください':'空のトラックを削除（元に戻せます）'} disabled={blocked||editLocked||lockedTrack(track.id)||doc.clips.some(c=>c.trackId===track.id)} onClick={()=>void submit({type:'remove-track',trackId:track.id})}><Icon name="x" size={13} /></button>
  </div>;
  const trackResizer=(track:SequenceDocument['tracks'][number])=><div className="native-track-resizer" role="separator" tabIndex={0} aria-orientation="horizontal"
    aria-label={`${track.name}のトラック高さ`} aria-valuemin={MIN_TRACK_HEIGHT} aria-valuemax={MAX_INDIVIDUAL_TRACK_HEIGHT}
    aria-valuenow={rowHeights.get(track.id)} aria-valuetext={`${rowHeights.get(track.id)}ピクセル`}
    title="上下にドラッグでこのトラックの高さを調整。ダブルクリックで標準に戻す"
    onPointerDown={event=>{
      event.stopPropagation();
      const start=event.clientY,height=rowHeights.get(track.id)!;
      trackResize.start(event,move=>setTrackRowHeight(track,height+move.clientY-start));
    }}
    onPointerMove={trackResize.onPointerMove} onLostPointerCapture={trackResize.onLostPointerCapture}
    onDoubleClick={event=>{event.stopPropagation();setTrackRowHeight(track,null);}}
    onKeyDown={event=>{
      if(!['ArrowUp','ArrowDown','Home','Enter'].includes(event.key))return;
      event.preventDefault();event.stopPropagation();
      if(event.key==='Home'||event.key==='Enter')setTrackRowHeight(track,null);
      else setTrackRowHeight(track,rowHeights.get(track.id)!+(event.key==='ArrowDown'?1:-1)*(event.shiftKey?20:4));
    }}/>;
  const finishCutRow=finishMap&&<NativeFinishCutTrack ref={cutTrack} projectId={projectId} sessionId={sessionId} document={doc} map={finishMap} zoom={zoom} mode={mode} scroller={scroller} busy={seekBlocked} activeCutId={activeCutId??null}
    onSelectCut={id=>onSelectCut?.(id)} onCommand={onCutCommand??((operation)=>onCommand(operation))} runEnd={runEnd} prepare={prepareCut} readDocument={readDocument} onWorking={onCutWorking} onRestoreSelection={onRestoreSelection}
    onDragStateChange={state=>{cutDrag.current=state;setCutDragging(state.dragging);}}/>;
  const editNotice = effectDrop ? effectDrop.reason??'' : moveNotice||rippleStatus;
  const copyPreview = ghost?.duplicate && ghost.moved
    ? { clips: selectedTransferClips(doc, ghost.ids!), delta: ghost.delta, trackId: ghost.targetTrack }
    : null;
  return <div className={`native-timeline native-tool-${tool}`} data-dense={dense?'true':undefined} data-timeline-chrome={usesTrackChrome ? (chrome === 'track-only' ? 'track-only' : 'track') : undefined} style={{'--native-visual-track-height':`${heights.visual}px`,'--native-audio-track-height':`${heights.audio}px`,'--native-cut-track-height':`${heights.cut}px`,'--tl-track-cut-h':`${heights.cut}px`,...(usesTrackChrome?{'--native-track-label-w':`${labelWidth}px`}:{'--tone-content-w':`${width+labelWidth}px`} as Record<string,string>)} as CSSProperties} ref={scroller}
    data-native-empty-drop={assetDrop.preview?.trackId===null ? 'true' : undefined}
    onDragOver={emptyAssetDrop?event=>{
      if (!(event.target as Element).closest('[data-native-track]'))assetDrop.over(event,null);
    }:undefined}
    onDragLeave={emptyAssetDrop?assetDrop.leave:undefined}
    onDrop={emptyAssetDrop?event=>{
      if (!(event.target as Element).closest('[data-native-track]'))assetDrop.drop(event,null);
    }:undefined}
    onContextMenu={usesTrackChrome && mode==='edit' && props.onEditContextMenu ? openContext : undefined}
    onDragOverCapture={event=>dropEffect(event,false)} onDropCapture={event=>dropEffect(event,true)}
    onDragLeaveCapture={event=>{
      if(effectDrop&&(!(event.relatedTarget instanceof Node)||!event.currentTarget.contains(event.relatedTarget)))setEffectDrop(null);
    }}
    onPointerDownCapture={event=>{
      if (viewTool && event.button === 0 && (event.target as Element).closest('.native-timeline-content') && !(event.target as Element).closest('.native-track-label')) {
        const element = event.currentTarget;
        viewDrag.current = { tool: viewTool, pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: element.scrollLeft, top: element.scrollTop };
        element.setPointerCapture(event.pointerId);
        // preventDefault suppresses the usual pointer focus. Keep any active input draft.
        if (usesTrackChrome && mode === 'edit' &&
          !element.ownerDocument.activeElement?.closest('input,textarea,select,[contenteditable]:not([contenteditable=false])')) {
          element.focus({preventScroll:true});
        }
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if(!readOnly||(event.target as HTMLElement).closest('button,input,select,.native-track-label,.native-finish-cut-track .tl-cut')||!(event.target as HTMLElement).closest('.native-timeline-content'))return;
      event.stopPropagation();startScrub(event);
    }}
    onPointerMove={event => {
      const drag = viewDrag.current, element = event.currentTarget;
      if (!drag || drag.pointerId !== event.pointerId || drag.tool !== viewTool) return;
      if (drag.tool === 'hand') {
        element.scrollLeft = drag.left + drag.x - event.clientX;
        element.scrollTop = drag.top + drag.y - event.clientY;
        return;
      }
      const origin = element.getBoundingClientRect().left;
      const limit = (x: number) => Math.min(element.clientWidth, Math.max(labelWidth, x - origin));
      const start = limit(drag.x), end = limit(event.clientX), width = Math.abs(end - start);
      setZoomBand(width >= ZOOM_DRAG_SLOP ? { left: element.scrollLeft + Math.min(start, end), width } : null);
    }}
    onPointerUp={event => {
      const drag = viewDrag.current, element = event.currentTarget;
      if (!drag || drag.pointerId !== event.pointerId) return;
      viewDrag.current = null;
      setZoomBand(null);
      if (viewTool !== 'zoom' || drag.tool !== 'zoom') return;
      const origin = element.getBoundingClientRect().left;
      const request = timelineToolZoom({ zoom, minZoom: viewport.minZoom, gutter: labelWidth, width: element.clientWidth },
        drag.x - origin, event.clientX - origin, event.altKey);
      viewport.zoomAt(request.zoom, request.start, request.destination);
    }}
    onClickCapture={event=>{
      if (viewTool && (event.target as Element).closest('.native-timeline-content') && !(event.target as Element).closest('.native-track-label')) {
        event.stopPropagation();
        return;
      }
      if(readOnly&&!(event.target as HTMLElement).closest('button,input,select,.native-track-label,.native-finish-cut-track .tl-cut'))event.stopPropagation();}}
    onLostPointerCapture={event=>{if(viewDrag.current?.pointerId===event.pointerId){viewDrag.current=null;setZoomBand(null);}if(gesture.current?.pointerId===event.pointerId)cancel();}} aria-label="タイムライン" tabIndex={usesTrackChrome&&mode==='edit'?-1:undefined} aria-busy={seekBlocked}>
    {/* ライブ領域は常設する。読み上げは「後から現れた要素」では起きないため（レビュー Minor 7）。
        通知が無いときはドラッグ中の結合予告を流し、どちらも無ければ空のまま置いておく。 */}
    <div role={usesTrackChrome?undefined:'status'} style={{position:'sticky',top:0,left:0,height:0,zIndex:usesTrackChrome?8:5,pointerEvents:'none'}}>
      {usesTrackChrome && renderTrackTimelineNotice
        // 通知の実体をライブ領域にする。高さ0の留め具は目盛りを動かさず、見出しの右から全文を表示する。
        ?renderTrackTimelineNotice({labelWidth,editNotice})
        :(moveNotice||rippleStatus)&&<span style={{background:'var(--bg-1)',color:'var(--fg-1)',padding:'4px 12px',
          // 仕上げタブでは段の名前の右から出す（段の名前の列の下に文の頭が隠れない。空きの層の断りもここに出る）。編集タブの見え方は変えない
          ...(mode==='finish'?{display:'inline-block',marginLeft:labelWidth,maxWidth:`calc(100% - ${labelWidth}px)`,boxSizing:'border-box'}:{})}}>{moveNotice||rippleStatus}</span>}</div>
    <div className="native-timeline-content" ref={timelineContent} style={{ width: width + labelWidth, ...(usesTrackChrome?{}:{'--tone-rows-bottom':`${layout.bottom}px`}) } as CSSProperties}>
      {zoomBand && <div className="native-timeline-zoom-band" aria-hidden="true" style={zoomBand} />}
      <div className="native-ruler" style={usesTrackChrome?{height:metrics.rulerHeight}:undefined} onPointerDown={startScrub}>{usesTrackChrome && renderTrackRulerTimecode
          // 左上は再生位置の時刻。押しても再生位置を動かさない。中身は div。監査がキーを送る前にフォーカスを外す的（`.native-ptl-corner, .native-track-label > .native-track-name` の先頭。設計 §6）。
          ?renderTrackRulerTimecode({text:<LiveTimecodeText store={playheadStore} frame={frame} fps={fps} dropFrame={!!dropFrame}/>})
          :<div className="native-track-label native-ruler-label">トラック</div>}
        {onSceneFade&&(['head','tail'] as const).map(kind=><button key={kind} className="native-scene-fade-edge" aria-label={`${kind==='head'?'動画の最初':'動画の最後'}のフェードを設定`} style={{left:labelWidth+displayFrame(kind==='head'?0:doc.sequenceEndFrame)*pixels,...toneX(labelWidth+displayFrame(kind==='head'?0:doc.sequenceEndFrame)*pixels)}} onPointerDown={event=>event.stopPropagation()} onKeyDown={event=>event.stopPropagation()} onClick={()=>onSceneFade({kind})}><Icon name="fade-handle" size={12} filled/></button>)}
        {props.showSequenceMarkers && display.markers && doc.editNotes?.filter(note => note.frame < doc.sequenceEndFrame).map(note => {
          const marker=doc.editNoteMarkerDetails?.[note.id], length=Math.min(marker?.durationFrames ?? 0,doc.sequenceEndFrame-note.frame);
          return <button key={note.id} type="button" className="native-sequence-marker" data-span={length>0?'':undefined}
            aria-label={note.frame+' fr · '+note.text} title={[note.text,marker?.comment].filter(Boolean).join('\n')}
            style={{left:labelWidth+displayFrame(note.frame)*pixels,...toneX(labelWidth+displayFrame(note.frame)*pixels),
              ...(length>0 ? {width:Math.max(16,length*pixels)} : {}),color:marker?.color ? CLIP_LABEL_COLORS[marker.color].swatch : undefined}}
            onPointerDown={event=>event.stopPropagation()} onClick={()=>onSeek(note.frame)}/>;
        })}
        {minorTicks.map(i => <i key={`m${i}`} className="native-ruler-minor" aria-hidden="true" style={{ left: labelWidth + Math.round(i * step!.minorFrames!) * pixels, ...toneX(labelWidth + Math.round(i * step!.minorFrames!) * pixels) }} />)}
        {ticks.map(i => {
          const at = Math.round(i * step!.stepFrames);
          return <span key={i} style={{left:labelWidth+at*pixels,...toneX(labelWidth+at*pixels)}}>{dropFrame ? formatTimecode(at,fps,true) : rulerLabelFromSeconds(i*step!.stepSeconds,longForm)}</span>;
        })}
      </div>
      {notesBoard&&notesLanePart?<notesLanePart.Board notes={editNotes!.notes} draft={editNotes!.draft} selectedId={editNotes!.selectedId} displayFrame={at=>displayFrame(at)} pixels={pixels}
        offset={labelWidth} disabled={seekBlocked} onPick={editNotes!.onPick} onToggle={()=>setNotesOpen(false)} minHeight={Math.max(120,view.height-metrics.rulerHeight)}/>:<>
      {notesLane&&notesLanePart&&<notesLanePart.Lane notes={editNotes!.notes} draft={editNotes!.draft} selectedId={editNotes!.selectedId} displayFrame={at=>displayFrame(at)} pixels={pixels}
        offset={labelWidth} disabled={seekBlocked} onPick={editNotes!.onPick} onToggle={()=>setNotesOpen(true)}/>}
      {!cutTrackId&&finishCutRow}
      {!!finishMap?.unresolved.length&&<div className="native-cut-lane native-unresolved-cuts"><div className="native-track-label">位置の確認</div>{finishMap.unresolved.map(cut=><button key={cut.cut.id} disabled={blocked} title={cut.reason} onClick={()=>onOpenCut?.(cut.entryIds[0]!)}>保存カットを確認</button>)}</div>}
      {!!bands?.unresolved.length&&(()=>{const text=finishBandNotice(bands.unresolved);
        // 1 行（あふれは省略・全文は title）。横に送っても段の名前の右に留める（段の名前と同じ sticky）
        return <div className="native-cut-lane native-finish-band-notice" role="note"><div className="native-track-label">案内</div>
          <span title={text} style={{left:labelWidth+6,...(view.width?{maxWidth:Math.max(0,view.width-labelWidth-12)}:{})}}>{text}</span></div>;})()}
      {cutsLane&&<div className="native-cut-lane"><div className="native-track-label">カットした部分</div>{cuts.map(([at,group])=><button key={at} data-native-cut-id={group.ids[0]} aria-pressed={!!activeCutId&&group.ids.includes(activeCutId)} className={group.ambiguous?'is-ambiguous':''} style={{left:labelWidth+displayFrame(at,'before')*pixels,...toneX(labelWidth+displayFrame(at,'before')*pixels)}} disabled={blocked}
        aria-label={`${(at/fps).toFixed(2)}秒付近のカット${group.ids.length}件を確認`} title={group.ambiguous?'復元位置の確認が必要です':'カットした部分を確認・復元'} onPointerDown={event=>event.stopPropagation()} onKeyDown={event=>event.stopPropagation()} onClick={()=>onOpenCut?.(group.ids[0]!)}>↶ {group.ids.length>1?group.ids.length:''}{group.ambiguous?' ?':''}</button>)}</div>}
      {importLane&&<div className="native-track native-track-visual native-import-lane" data-import-lane style={{'--native-visual-track-height':`${importHeight}px`,...(usesTrackChrome?{'--ptl-row-h':`${layout.rows[0]!.outer}px`}:{})} as CSSProperties}><div className="native-track-label"><span className="native-track-name">メイン（読み込み中）</span></div>{importFrameNodes}</div>}
      {tracks.flatMap(track => [...(track.id===kindGapBefore && renderTrackKindGap?[renderTrackKindGap({height:metrics.kindGap})]:[]),<div className={`native-track native-track-${track.kind}${track.id===cutTrackId?' native-track-with-cuts':''}`} data-native-track={track.id} data-locked={lockedTrack(track.id)?'':undefined} data-accent={usesTrackChrome?accentKey(track):undefined} data-track-role={trackRoles.get(track.id)??undefined}
        data-track-color-override={usesTrackChrome&&mode==='edit'&&trackColors[track.id]?'':undefined} key={track.id}
        style={{'--track-accent':`var(${accents.get(track.id)??trackAccent(track,doc.clips,tracks,trackColors,kindAccents)})`,'--native-visual-track-height':`${rowHeights.get(track.id)}px`,'--native-audio-track-height':`${rowHeights.get(track.id)}px`,'--native-cut-track-height':`${rowHeights.get(track.id)}px`,...(usesTrackChrome?{'--ptl-row-h':`${rowOuters.get(track.id)}px`}:{'--tone-face':`var(--tone-${accentKey(track)}-face)`,'--tone-edge':`var(--tone-${accentKey(track)}-edge)`} as Record<string,string>)} as CSSProperties}
        onPointerDown={event => { if (event.target !== event.currentTarget || selectFrom(event, track.id)) return;
          if (tool === 'range') { onSelect([]); startRange(event); }
          else if (selectGaps && tool === 'select' && pickGap(event, track.id)) return;
          else { if (!canGesture(event)) return; onSelect([]); startScrub(event); } }}
        onDragOver={event=>assetDrop.over(event,track.id)} onDragLeave={assetDrop.leave}
        onDrop={event=>assetDrop.drop(event,track.id)}>
        {silenceCandidates.flatMap((r,i)=>displayPieces(r.startFrame,r.endFrame).filter(p=>labelWidth+p.displayStart*pixels<draw.left+draw.width&&labelWidth+p.displayEnd*pixels>draw.left).map((p,j)=><div key={`silence-${i}-${j}`} className="native-silence-candidate" aria-hidden="true" title="無音カット候補（未適用）" style={{left:labelWidth+p.displayStart*pixels,...toneX(labelWidth+p.displayStart*pixels),width:Math.max(1,(p.displayEnd-p.displayStart)*pixels)}}>{(p.displayEnd-p.displayStart)*pixels>48?'候補':null}</div>))}
        {assetDrop.preview&&previewDropTrack===track.id&&<div className="native-asset-drop-marker" data-drop-frame={assetDrop.preview.frame} style={{left:labelWidth+displayFrame(assetDrop.preview.frame)*pixels}}><span>{assetDrop.preview.frame} fr</span></div>}
        {track.id===importTrackId&&importFrameNodes}
        {lockedTrack(track.id)&&renderTrackLockStripes&&renderTrackLockStripes({labelWidth})}
        {usesTrackChrome&&TrackHeader?<TrackHeader onPreparing={props.onPreparing} track={track} number={numbers.get(track.id)??''} showName={rowHeights.get(track.id)!>=metrics.nameMinHeight} disabled={blocked||editLocked}
          soloed={solo.has(track.id)} soloDisabled={soloDisabled} onToggleSolo={()=>onToggleSolo?.(track.id)}
          targeted={targets.has(track.id)} onToggleTarget={()=>onToggleTarget?.(track.id)}
          sourceControls={props.trackSourceControls?.(track)}
          locked={lockedTrack(track.id)} onToggleLock={()=>onToggleLock?.(track.id)}
          onToggleEnabled={()=>void submit({type:'set-track-enabled',trackId:track.id,enabled:!track.enabled})} tools={trackTools(track)} resizer={trackResizer(track)}/>
        :<div className="native-track-label">
          <div className="native-track-actions">
            <button className="native-track-toggle" data-kind={track.kind === 'audio' ? 'mute' : 'eye'} aria-label={`${track.name}を${track.enabled ? '無効' : '有効'}にする`}
              title={track.kind === 'audio' ? (track.enabled ? 'ミュート' : 'ミュート解除') : (track.enabled ? '非表示にする' : '表示する')}
              aria-pressed={track.kind === 'audio' ? !track.enabled : track.enabled} disabled={blocked||editLocked}
              onClick={() => void submit({ type: 'set-track-enabled', trackId: track.id, enabled: !track.enabled })}>{track.kind === 'audio' ? 'M' : <Icon name={track.enabled ? 'eye' : 'eye-off'} size={14} />}</button>
          </div>
          <span className="native-track-name" title={track.name}>{track.name}</span>
          {track.id===cutTrackId&&<span className="native-finish-band-track" title="仕上げの赤い帯を出している段">帯: {numbers.get(track.id)}</span>}
          {trackTools(track)}
          {trackResizer(track)}
        </div>}
        {finishMap&&visibleTracks.has(track.id)&&<NativeArchivedMedia document={doc} projectId={projectId} map={finishMap} trackId={track.id} pixels={pixels} scrollLeft={draw.left} viewportWidth={draw.width} height={rowHeights.get(track.id)!} gain={waveformGain(waveform)} held={beforeFirstPicture} waveformsHeld={waveformsHeld}/>}
        {track.id===cutTrackId&&finishCutRow}
        {track.id===cutTrackId&&bands&&<NativeFinishGapLayer document={doc} bands={bands} zoom={zoom} busy={blocked}
          toDisplay={(at,bias)=>displayFrame(at,bias)} onCommand={onCutCommand??(operation=>onCommand(operation))}
          runEnd={runEnd} prepare={prepareCut} readDocument={readDocument} onWorking={onCutWorking} notice={gapNotice}/>}
        {(()=>{
          const trackClips=doc.clips.filter(c=>c.trackId===track.id);
          // 字幕（telop だけ）のトラックに限る。映像（フィルムストリップ）・音声（波形）・混在は常にクリップ描画(Codex 指摘 5)。
          const captionOnly=trackClips.length>0&&trackClips.every(c=>c.content.kind==='telop');
          if(captionOnly&&!finishMap&&(!ghost||ghost.type==='volume')&&!selected.some(id=>trackClips.some(c=>c.id===id))&&laneModes.get(track.id)==='density')
            return <NativeDensityLane clips={trackClips} pixels={pixels} offset={labelWidth} height={rowHeights.get(track.id)!}/>;
          return trackClips.map(clip => {
          // 音量の線を引いている間は、クリップの位置を変えず半透明にもしない
          const dragging = !ghost?.duplicate && ghost?.type !== 'volume' && ghost?.ids?.includes(clip.id), delta = dragging ? ghost!.delta : 0, settling = pendingTrim?.clipId === clip.id ? pendingTrim : null;
          // 確定待ちは元の文書の上に確定後の位置を描く（差分は足さない）。
          const timing = isReverseMedia(clip) ? '逆再生' : hasRateRamp(clip) ? '途中の速度変更' : undefined;
          const start = settling ? settling.startFrame : clip.startFrame + (dragging && ghost!.type !== 'end' && ghost!.type !== 'slip' ? delta : 0);
          const duration = settling ? settling.durationFrames : clip.durationFrames + (dragging && ghost!.type === 'end' ? delta : dragging && ghost!.type === 'start' ? -delta : 0);
          const sourceShift = settling ? settling.sourceOffsetFrames : dragging && (ghost!.type === 'start' || ghost!.type === 'slip') ? delta : 0;
          if(finishMap){
            const pieces=displayPieces(start,start+duration),first=pieces[0],last=pieces.at(-1);
            if(!first||!last)return null;
            const left=first.displayStart,span=last.displayEnd-left;
            const originalPieces=displayPieces(clip.startFrame,clipEnd(clip)),originalFirst=originalPieces[0]??first,originalLast=originalPieces.at(-1)??last;
            const startPx=Math.max(3,(originalFirst.displayEnd-originalFirst.displayStart)*pixels),endPx=Math.max(3,(originalLast.displayEnd-originalLast.displayStart)*pixels);
            const startWidth=clipHandleWidth(startPx,7),endWidth=clipHandleWidth(endPx,7),startHit=clipHandleHitWidth(startPx),endHit=clipHandleHitWidth(endPx);
            return <div key={clip.id} className={`native-clip-pieces${trialClipIds.includes(clip.id)?' native-clip-trial':''}`} role="button" tabIndex={0} data-native-settling={settling?'true':undefined} aria-label={`${clip.name} ${clip.startFrame}〜${clipEnd(clip)}フレーム${trialClipIds.includes(clip.id)?'（試し中）':''}`} aria-pressed={selected.includes(clip.id)} data-native-clip-id={clip.id} title={timing ? `${timing}の波形・コマ絵は表示できません` : undefined}
              style={{left:labelWidth+left*pixels,...toneX(labelWidth+left*pixels),width:Math.max(3,span*pixels),opacity:dragging?0.7:undefined,zIndex:settling?SETTLING_Z:undefined}} onPointerDown={event=>startClip(event,clip)} onKeyDown={event=>{if(event.key==='Enter')selectClip(clip);}}>
              {pieces.map((piece,index)=>{
                const length=piece.endFrame-piece.startFrame,wave=!waveformsHeld&&clip.content.kind==='audio'&&visibleTracks.has(track.id)?waveformTileViewport(piece.displayStart,length,pixels,draw.left,draw.width,labelWidth):null;
                return <div key={index} className={`native-clip native-clip-${kindName(clip)} ${selected.includes(clip.id)?'is-selected':''} ${!track.enabled?'is-muted':''}`} data-native-display-start={piece.displayStart} data-native-completion-start={piece.startFrame}
                  {...(Math.max(3,length*pixels)<NARROW_CLIP_BELOW?{'data-narrow':'true'}:{})}
                  style={{left:(piece.displayStart-left)*pixels,width:Math.max(3,length*pixels)}}>
                  {!timing&&display.thumbnails&&clip.content.kind==='video'&&visibleTracks.has(track.id)&&<NativeFilmstrip document={doc} projectId={projectId} clip={clip} sourceOffsetFrames={piece.startFrame-start+sourceShift} displayStartFrame={piece.displayStart} displayDuration={length} pixelsPerFrame={pixels} scrollLeft={draw.left} viewportWidth={draw.width} labelWidth={labelWidth} tiled frozen={!!dragging} held={beforeFirstPicture}/>}
                  {(display.names||clip.linkGroupId||timing)&&<span className="native-clip-name">{clip.linkGroupId&&<span className="native-clip-link"><Icon name="link" size={12}/></span>}{display.names&&clip.name}{timing&&`（${timing}）`}</span>}
                  {!waveformsHeld&&!timing&&display.waveforms&&clip.content.kind==='audio'&&(wave||dragging)&&audioPlan&&<NativeTimelineWaveform projectId={projectId} clip={clip} plan={audioPlan} viewport={wave} dragging={!!dragging} height={Math.max(8,Math.min(rowHeights.get(track.id)!-18,Math.round(heights.waveform*rowHeights.get(track.id)!/heights.audio)))} displayGain={waveformGain(waveform)} sourceOffsetFrames={piece.startFrame-start+sourceShift} displayStartFrame={piece.startFrame} displayDuration={length}/>}
                </div>;
              })}
              <button type="button" className="native-trim native-trim-start" style={{width:startWidth??undefined,display:startWidth===null?'none':undefined,'--native-trim-hit':startHit===null?undefined:`${startHit}px`} as CSSProperties} disabled={blocked} aria-label={`${clip.name}の開始位置を調整`} onPointerDown={event=>startClip(event,clip,'start')} onKeyDown={event=>trimKey(event,clip,'start')}/>
              <button type="button" className="native-trim native-trim-end" style={{width:endWidth??undefined,display:endWidth===null?'none':undefined,'--native-trim-hit':endHit===null?undefined:`${endHit}px`} as CSSProperties} disabled={blocked} aria-label={`${clip.name}の終了位置を調整`} onPointerDown={event=>startClip(event,clip,'end')} onKeyDown={event=>trimKey(event,clip,'end')}/>
            </div>;
          }
          const trackVisible=visibleTracks.has(track.id),rowHeight=rowHeights.get(track.id)!;
          // The sticky track header covers the first labelWidth pixels.
          const visibleMedia=trackVisible&&view.width>labelWidth&&start*pixels<visibleEnd
            &&(start+duration)*pixels>draw.left;
          const labelOverscan=256;
          const labelInView=view.width===0||(trackVisible&&start*pixels<visibleEnd+labelOverscan
            &&(start+duration)*pixels>draw.left-labelOverscan);
          const showStrip=!timing&&display.thumbnails&&clip.content.kind==='video'&&trackVisible&&(visibleMedia||dragging);
          // Give the first program picture priority over waveform requests.
          const showWave=!waveformsHeld&&!timing&&display.waveforms&&clip.content.kind==='audio'&&(visibleMedia||!!dragging);
          const labelColor = usesTrackChrome && mode === 'edit' ? clip.labelColor : undefined;
          const volumeGhost=ghost?.type==='volume'&&ghost.moved&&ghost.clip?.id===clip.id?ghost.volume:undefined;
          // Keep all rows focusable. Only visible media decorations need the moving viewport and scene plan.
          // blocked に busy・pending を含めない: 含めると応答のたびに全行が 2 回描き直される（第4弾の計測で 1 操作 3 回）。操作中の拒否は submit・startClip・trimKey の判定が担い、aria-busy は外側の箱に出す。
          return <NativeTimelineClipRow key={clip.id} clip={clip} projectId={projectId}
            document={showStrip?doc:undefined} plan={showWave?audioPlan:undefined}
            showName={display.names} labelInView={labelInView} steel={steelClips}
            compound={!!clip.editGroupId&&compoundGroups.has(clip.editGroupId)}
            labelSwatch={labelColor ? CLIP_LABEL_COLORS[labelColor].swatch : undefined}
            pixels={pixels} start={start} duration={duration} sourceShift={sourceShift} dragging={!!dragging} settling={!!settling}
            selected={selected.includes(clip.id)} trial={trialClipIds.includes(clip.id)} muted={!track.enabled} blocked={readOnly} trackVisible={showStrip||showWave}
            viewLeft={showStrip||showWave?draw.left:0} viewWidth={showStrip||showWave?draw.width:0}
            waveHeight={usesTrackChrome?Math.max(8,rowHeight-18):Math.max(8,Math.min(rowHeight-18,Math.round(heights.waveform*rowHeight/heights.audio)))} displayGain={waveformGain(waveform)} held={beforeFirstPicture}
            labelWidth={labelWidth} palette={usesTrackChrome?accentKey(track):undefined} settlingZ={SETTLING_Z} handlers={rowHandlers}
            volumeTop={usesTrackChrome&&clip.content.kind==='audio'?volumeTopInClip(volumeGhost&&!volumeGhost.point?volumeGhost.db:volumeHeld?.clipId===clip.id?volumeHeld.db:clip.content.settings.gainDb,rowHeight):undefined}
            volumeRowHeight={usesTrackChrome&&mode==='edit'?rowHeight:undefined}
            effectDrop={effectDrop?.clipId===clip.id&&!effectDrop.reason}
            volumePoint={volumeGhost?.point?{removeAt:volumeGhost.point.removeAt,value:volumePointAtFrame(clip,volumeGhost.point.frame,volumeGhost.db,volumeGhost.point.removeAt)}:undefined}
            volumeGrab={usesTrackChrome&&tool==='select'&&!readOnly}/>;
        });})()}
        {copyPreview?.clips.filter(clip => (copyPreview.trackId ?? clip.trackId) === track.id).map(clip =>
          <div key={clip.id} className="native-clip" data-native-duplicate-preview="" aria-hidden="true"
            style={{ left: labelWidth + displayFrame(clip.startFrame + copyPreview.delta) * pixels,
              width: clip.durationFrames * pixels, pointerEvents: 'none', opacity: .55 }}>{display.names && clip.name}</div>)}
        {track.kind==='visual'&&visibleTracks.has(track.id)&&view.width>labelWidth&&overlapsByTrack.get(track.id)?.map(transition=>{
          const left=transition.startFrame*pixels,width=transition.durationFrames*pixels;
          if(left>=visibleEnd||left+width<=draw.left)return null;
          return <div key={transition.id} data-native-overlap-transition="" aria-hidden="true" style={{left:labelWidth+left,width}}/>;
        })}
        {onSceneFade&&fadeJoins.filter(j=>j.target.trackId===track.id&&(!fadeClipLengths||
          Math.min(fadeClipLengths.get(j.target.outClipId)??0,fadeClipLengths.get(j.target.inClipId)??0)*pixels>=NARROW_CLIP_BELOW)).map(join=><button key={sceneFadeTargetKey(join.target)} className="native-scene-fade-join" aria-label={`${join.label} のフェードを設定`} style={{left:labelWidth+displayFrame(join.frame)*pixels,...toneX(labelWidth+displayFrame(join.frame)*pixels)}} onPointerDown={event=>event.stopPropagation()} onKeyDown={event=>event.stopPropagation()} onClick={()=>onSceneFade(join.target)}><Icon name="fade-handle" size={12} filled/></button>)}
      </div>])}
      {!tracks.length && <div className="native-timeline-empty">素材を追加すると、ここで編集できます。</div>}
      {notesLane&&notesLanePart&&<notesLanePart.Lines notes={editNotes!.notes} draft={editNotes!.draft} displayFrame={at=>displayFrame(at)} pixels={pixels} offset={labelWidth} top={metrics.rulerHeight+EDIT_NOTES_LANE_HEIGHT}/>}
      </>}
      {playhead!==null&&<div ref={playheadElement} className="native-playhead" style={{ left: labelWidth + playhead * pixels, ...toneX(labelWidth + playhead * pixels) }}><span /></div>}
      {ghost&&ghost.moved&&ghost.type!=='range'&&ghost.type!=='volume'&&<NativeDragTooltip
        frame={ghost.type==='move'?ghost.clip!.startFrame+ghost.delta:ghost.frame+ghost.delta}
        originFrame={ghost.type==='move'?ghost.clip!.startFrame:ghost.frame} fps={fps} dropFrame={dropFrame}
        left={labelWidth+displayFrame((ghost.type==='move'?ghost.clip!.startFrame:ghost.frame)+ghost.delta)*pixels}
        top={(ghost.targetTrack?trackTops.get(ghost.targetTrack):undefined)??metrics.rulerHeight}/>}
      {/* 音量の線を引いている間の札（設計 §13-10「引いている間は dB を表示」）。つかんだ横位置・線の高さの真上に小数 1 桁（実測）。位置は未決 U2 の仮の値 */}
      {ghost&&ghost.moved&&ghost.type==='volume'&&ghost.volume&&<div className="native-drag-tooltip" data-native-volume-tip aria-hidden="true"
        style={{left:labelWidth+ghost.grabDisplayFrame*pixels,top:(trackTops.get(ghost.clip!.trackId)??metrics.rulerHeight)+(volumeLineTop(ghost.volume.db,ghost.volume.rowHeight)??0)}}>{formatVolumeDb(ghost.volume.db)}</div>}
      {ghost&&ghost.moved&&ghost.snapFrame!==undefined&&<div className="native-snapline" style={{left:labelWidth+displayFrame(ghost.snapFrame)*pixels}}>
        <span>{ghost.snapLabel}</span></div>}
      {ripplePlan?.kind==='close'&&(()=>{
        const width=Math.max(1,(displayFrame(ripplePlan.endFrame,'before')-displayFrame(ripplePlan.startFrame))*pixels);
        // 細い帯では見出しが右へはみ出し、右隣クリップの名前に見えてしまう。右端に揃えて左へ逃がす。
        return <div className={`native-ripple-ghost-close${width<180?' is-narrow':''}`}
          style={{left:labelWidth+displayFrame(ripplePlan.startFrame)*pixels,width}}>
          <span>{activeLocks.size?'この範囲をロックしていない段から取り除く':'この範囲を全トラックから取り除く'}</span></div>;
      })()}
      {ripplePush&&<div className="native-ripple-ghost-push"
        style={{left:labelWidth+displayFrame(ripplePush.atFrame)*pixels,
          width:Math.max(1,(displayFrame(ripplePush.atFrame+ripplePush.delta,'before')-displayFrame(ripplePush.atFrame))*pixels)}}>
        <span>ここから右へ押し出す</span></div>}
      {ripplePlan?.kind==='clamp'&&<div className="native-snapline" style={{left:labelWidth+displayFrame(ripplePlan.frame)*pixels}}>
        <span>{ripplePlan.reason ? RIPPLE_CLAMP_GHOST[ripplePlan.reason] : 'ここで止まる'}</span></div>}
      {ripplePlan?.kind==='join'&&rippleRight&&<div className="native-ripple-ghost-join"
        style={{left:labelWidth+displayFrame(rippleRight.startFrame)*pixels}}>{rippleJoinLabel}</div>}
      {inOut&&inOut.endFrame>inOut.startFrame&&<div className="native-inout" data-native-inout-rows={usesTrackChrome&&targetsTouched?'':undefined} aria-hidden="true" data-native-inout-start={inOut.startFrame} data-native-inout-end={inOut.endFrame}
        style={{left:labelWidth+displayFrame(inOut.startFrame)*pixels,width:Math.max(2,(displayFrame(inOut.endFrame)-displayFrame(inOut.startFrame))*pixels)}}>
        {/* Track 系: 番号の箱に触った後（差分あり）は塗りが対象の段の行だけ。触るまでは全段の塗りのまま（設計 §4(a)・U14）。要素・data 属性・縁（左右 2・全段）は今のまま、目盛りの上には足さない（U18） */}
        {usesTrackChrome&&targetsTouched&&tracks.filter(track=>targets.has(track.id)).map(track=>renderTrackInOutRow?.({trackId:track.id,top:trackTops.get(track.id),height:rowHeights.get(track.id)}))}
      </div>}
      {!notesBoard && shownRange && shownRange.endFrame > shownRange.startFrame && (()=>{
        const pieces=displayPieces(shownRange.startFrame,shownRange.endFrame);
        const middle=(shownRange.startFrame+shownRange.endFrame)/2;
        // ホストは1つのピースの子として置く必要があるため、境界を含むピースへマウントする。
        // 見つからない場合（境界が隙間に落ちる等）は先頭ピースへフォールバックする — 水平位置自体は
        // 下の bandMidDisplay が帯全体の中点を計算するので、フォールバックの選択はズレを生まない。
        const hostIndex=Math.max(0,pieces.findIndex(piece=>piece.startFrame<=middle&&middle<=piece.endFrame));
        const hostPiece=pieces[hostIndex];
        // ボタンの水平位置は帯全体（複数ピースに割れていても連続している表示座標）の中点。
        // ピース単体の 50% ではなく、先頭ピースの開始〜末尾ピースの終了の中間を使う。
        const bandMidDisplay=pieces.length?(pieces[0]!.displayStart+pieces.at(-1)!.displayEnd)/2:middle;
        const hostLeft=hostPiece?(bandMidDisplay-hostPiece.displayStart)*pixels:undefined;
        const rowTop=shownRange.trackId?trackTops.get(shownRange.trackId):undefined;
        return pieces.map((piece,index)=><div key={index} className="native-range" style={{ left: labelWidth + piece.displayStart * pixels, width: (piece.displayEnd-piece.displayStart) * pixels }}>
          {index===hostIndex&&!draftRange&&range&&!range.gap&&<div className="native-range-cut-host" style={{top:rowTop===undefined?undefined:`${rowTop-metrics.rulerHeight-30}px`,left:hostLeft===undefined?undefined:`${hostLeft}px`}}>
            <button className="native-range-cut" disabled={blocked}
              onPointerDown={event => event.stopPropagation()} onClick={() => {
              void submit({ type: 'ripple-delete', startFrame: range.startFrame, endFrame: range.endFrame }).then(ok => { if (ok) { onSeek(range.startFrame); onRange(null); } });
            }}>✂ カット <span>{((range.endFrame - range.startFrame) / fps).toFixed(2)}秒</span></button>
            <span className="native-range-hint">Delete でカット・Esc で解除</span>
          </div>}
        </div>);
      })()}
    </div>
  </div>;
});
