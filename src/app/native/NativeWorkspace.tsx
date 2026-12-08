import NativeSequenceMarkers from './NativeSequenceMarkers';
import {NativePlacementNotice,NativePlacementProgress} from './NativePlacementProgress';
import {alignedCameras,cameraMembersAt,isCameraAngleNumber} from '../../core/sequence/cameraAngles';
import { NativeSpeedRampDialog } from './NativeSpeedRampDialog';
import { isReverseMedia, mediaSourceSampleAt } from '../../core/sequence/mediaSourceTime';
import type { EditNoteMarkerDetails } from '../../core/sequence/model';
import { NativeAudioGainDialog } from './NativeAudioGainDialog';
import { TrackNumberFields } from './NativeInspectorFields';
import { NativeContextMenu, contextMenuOwnsKey, type MenuPoint, type NativeContextMenuItem } from './NativeContextMenu';
import { NativeClipNameDialog } from './NativeClipNameDialog';
import { NativeBatchDurationDialog } from './NativeBatchDurationDialog';
import { MOTION_TRACK_NAME, MOTION_TRACK_RENAME_REASON } from '../../core/sequence/commandTypes';
import { planBatchDuration } from './trackEditing/batchDuration';
import { NativeClipSpeedDialog, clipSpeedEdit } from './NativeClipSpeedDialog';
import { planFrameHold,type FrameHoldPoint } from './trackEditing/frameHold';
import { NativeAttributePasteDialog } from './NativeAttributePasteDialog';
import { availableAttributes, availableAttributeRemoval, NO_ATTRIBUTES_TO_RESET, planAttributePaste, planAttributeRemoval, type ClipAttribute } from './trackEditing/attributePaste';
import { planReplaceClipMedia } from './trackEditing/replaceClipMedia';
import { planAdjustmentLayer } from './trackEditing/adjustmentLayer';
import { commonGaps, planCloseEdgeGap, planCloseGaps, sequenceEdgeGaps, type GapEdge } from './trackEditing/closeGaps';
import { gapAt, playheadSelection } from './editing/editPoints';
import { DEFAULT_SNAP_DISTANCE_PX, DEFAULT_TIMELINE_DISPLAY, TIMELINE_DISPLAY_ITEMS, TIMELINE_SNAP_DISTANCES } from './timelineDisplay';
import { dropFrameCount } from '../../shared/timecode';
import { CLIP_LABEL_COLORS, CLIP_LABEL_COLOR_IDS } from './clipLabelColors';
import { MAX_EDIT_NOTES, markerForShortcutRemoval } from '../../core/sequence/editNotes';
import { useFeedbackBox } from '../feedback/FeedbackCard';
import { shouldShowExportOffer } from '../../shared/paidOffer';
import {ripplePreservedIds,rippleSuccessNotice,scopedRipplePlan} from './editing/rippleLockPlan';
import {ALL_LOCKED_NOTICE} from './editing/lockAdjust';
import {loadTrackHeight,saveTrackHeight,MIN_TRACK_HEIGHT,MAX_TRACK_HEIGHT,TRACK_TRACK_HEIGHT_MAX} from './trackHeight';
import {NativeLibraryDrop} from './NativeLibraryDrop';
import {NativeSilenceCutPanel} from './NativeSilenceCutPanel';
import {splitVideoFiles} from './videoFiles';
import {createMediaKind} from '../../shared/createMedia';
import type {SilenceRange} from '../../shared/silenceCut';
import {desktopFilePath} from './fileReference';
import {createWithDurations} from './importSeconds';
import {referenceUnavailable,useNativeReferenceStatus} from './useNativeReferenceStatus';
import {usePanelResize} from './usePanelResize';
import {NativeSwitch} from './NativeSwitch';
import type {SequenceDocument} from '../../core/sequence/model';
import {cutInclusivePreview} from './cutInclusivePreview';
import {finishDisplayPoint,finishLiveToDisplay} from './finishDisplayMap';
import {NativeProxyBanner} from './NativeProxyBanner';
import {useNotificationHistory} from './useNotificationHistory';
import {NativeNotifications} from './NativeNotifications';
import {NativeLearningReview} from './NativeLearningReview';
import {useLearningDiff} from '../useLearningDiff';
import {nativeCutRateWarning} from './notificationHistory';
import { lazy, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type MouseEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type {NativeNavigation} from './useNativeNavigation';
import { Icon, type IconName } from '../Icon';
import { configureUiSound, uiSound } from './uiSound';
import { NativeHeader, type NativeMode } from './NativeHeader';
import { NativeStatusBar } from './NativeStatusBar';
import { NativeFpsMeterSlot } from './NativeFpsMeter';
import { TEXT_CLIP_KINDS, markMilestone, milestoneForCommand } from './milestones';
import {MediaPicker} from '../panels/MediaPicker';
import {useNativeFileReference} from './useNativeFileReference';
import type {ClipVisual,SequenceAsset} from '../../core/sequence/model';
import {loadPanelLayout,savePanelLayout} from '../layout/layoutPreset';
import { loadProMode, useEditButtons, useEditStyle, useProMode } from '../layout/editStylePref';
import { editTabVisible, openingMode, useEndWhenInactive, useTutorialProMode } from './proModeView';
import { resolveWorkspaceLayout } from '../layout/editLayout';
import { markProModeIntroShown, proModeIntroShown } from '../layout/proModeIntroPref';
import { NativeProModeIntro } from './NativeProModeIntro';
import { NativeToolColumn } from './NativeToolColumn';
import { isTrackMarkerAction, trackLayoutInstalled, type TrackSequenceMarkersProps } from './trackPlacement';
import { NativePreparingButton, PREPARING_NOTICE } from './NativePreparingButton';
import { NativeEditMonitors, type EditMonitor } from './NativeEditMonitors';
import { NativeTimelineHints } from './NativeTimelineHints';
import { useTheme } from '../layout/useTheme';
import { useAutoSave } from '../useAutoSave';
import { autoSaveGateOpen } from './autoSaveGate';
import { hasExplicitAutoSavePref, loadAutoSaveEnabled, saveAutoSaveEnabled } from '../layout/autoSavePref';
import {loadWaveformPref,saveWaveformPref} from '../layout/waveformPref';
import { parseAutoSaveDelayOverride } from '../edit/autoSave';
import { isModalOpen,isAgentEditBlocked } from '../isModalOpen';
import { sequenceEditorRevision } from '../../core/sequence/editorCommands';
import { useNativeSession, type RunEnd } from './useNativeSession';
import { useNativeEditorBridge } from './useNativeEditorBridge';
import { useEditorAgentConnection } from '../useEditorAgentConnection';
import { AgentActivityDialog } from '../panels/AgentActivityDialog';
import { ACTIONS, FRAME_STEPS, SHUTTLE_ACTIONS, TOOL_ACTIONS, isTrackContextAction, type ActionId, type TrackContextAction } from './keymap/actions';
import { matchAction, releases } from './keymap/resolve';
import { resolveFor } from './keymap/style';
import { toolsFor } from './editing/editTools';
import { audioMeterShown, chromeFor } from './timelineLayout';
import { NO_SOLO, liveSoloTracks, toggleSolo } from '../../preview/native/audioSolo';
import { LOCK_NOT_APPLIED_NOTICE, NO_LOCKS, changedLockedTracks, liveLocks, lockedChangedAfterNotice, toggleLock, type TrackLocks } from './editing/trackLock';
import { NO_TARGETS, NO_TARGET_OVERRIDES, liveTargetOverrides, resolveTargets, toggleTarget, type TargetOverrides } from './editing/trackTargets';
import { NO_MARKS, markedRange, type InOutMarks } from './editing/inOut';
import { TRACK_EDIT_ACTIONS, trackKeyEffect } from './trackEditing/keyEffect';
import { ariaFor, contextMenuShortcut, footerHints, keyLabel, shortcutRows } from './keymap/rows';
import { saveKeymapPrefs, useKeymapPrefs, type KeymapPrefs } from './keymap/storage';
import { NativeToast } from './NativeToast';
import { NativeShortcutsDialog } from './NativeShortcutsDialog';
import { loadEditorPrefs, saveEditorPrefs, type EditorPrefs } from '../layout/editorPrefs';
import { NativeSettingsPage } from './NativeSettings';
import { useSettingsPage } from './settings/useSettingsPage';
import { openCommandPalette, openOnboarding } from './appCommands';
import { OnboardingHost } from '../onboarding/OnboardingFlow';
import { takeThumbnailIntent } from './workspaceIntent';
import { CommandPalette } from './palette/CommandPalette';
import { type PaletteItem } from './palette/paletteModel';
import { workspacePaletteItems } from './palette/workspacePalette';
import { fetchLibrary } from './library/libraryApi';
import { fetchJson } from '../fetchJson';
import type { ProjectSummary } from '../../shared/types';
import { NativeKeymapEditor } from './keymap/NativeKeymapEditor';
import { HelpModal } from '../help/HelpModal';
import { TutorialOverlay } from '../tutorial/TutorialOverlay';
import { useNativeTutorial } from '../tutorial/useNativeTutorial';
import { telopRemovalCommand, type NativeTelopRecord } from '../tutorial/nativeTutorialFlow';
import type { NativeStepPrep } from '../tutorial/nativeTutorialSteps';
import {AiTerminalSlot} from './aiTerminalDock';
import {NO_AI_CARRY,type AiCarryRef} from './aiCarry';
import {dockTabFor,isTrackOnlyLeftTab,type DockTab,type LeftTab,type WorkspaceCarryRef} from './workspaceCarry';
import {NativeSwitchFrame} from './NativeSwitchFrame';
import {LEFT_RAIL_ITEMS} from './nativePanelTabs';
import {NativeLeftPanelTabs} from './NativeLeftPanelTabs';
import {planShapeMask} from './trackEditing/shapeMask';
import {keyframeInterpolationMenu} from './trackEditing/keyframeInterpolationMenu';
import {planClipGain,volumePointCommand} from './volumeLine';
import {jumpHistory,nextUndoLabel} from './trackEditing/historyLabels';
import { NativeCameraAngles, NativeCameraDialog, NativeReframeDialog, NativeTrackMixDialog, NativeWorkspacePresetsDialog,
  NativeHistoryPanel, NativeInfoPanel, NativeEffectsPanel, NativeMarkersPanel } from './availableTrackPanels';
import {NativeProjectList} from './NativeProjectList';
import {mountSteelRims} from './steelRims';
import {NativeAddBar, type TimelineAddMenuHandle} from './NativeAddBar';
import {NativeColumnRail} from './NativeColumnRail';
import {NativeActivityBar,type ActivityTab} from './NativeActivityBar';
import {NativeVersionHistoryPanel} from './NativeVersionHistoryPanel';
import {AssetRow} from './AssetRow';
import {railToggle,type RailTarget} from './activityBar';
import { NativeSegmented } from './NativeSegmented';
import { availableEditNotesWorkspace as notesPart } from './availableEditNotesWorkspace';
import {useVoiceNoteEnabled} from '../layout/voiceNotePref';
import type { EditNoteDraft, DraftCommitResult, EditNoteRequestState } from './editNotesUi';
import {TaskProgress,type TransferProgress} from '../components/TaskProgress';
import { NativePreview, type NativePreviewHandle, type NativeVisualPreview } from './NativePreview';
import { NativeDeferredPanel, NativeDeferredReload } from './NativeDeferredPanel';
import { NativeMaterialFolders } from './NativeMaterialFolders';
import {filterMaterialRows,materialListRow,materialTimelineUses,MATERIAL_COLUMNS,MATERIAL_DETAIL_COLUMNS,MATERIAL_COLUMN_LABELS,MATERIAL_TYPE_LABELS,moveMaterialColumn,
  type MaterialColumn,type MaterialSize,type MaterialSort,type MaterialType} from './materialList';
import {pickAdmission} from './previewPick';
import {DEFAULT_RIGHT,fitPanelGains,isNarrow,trackLibraryWidth,rightColumnWidth,timelineBottom,toolbarFit,TOOLBAR_FIT_INITIAL,type ToolbarFit} from './layoutBudget';
import {NativeViewMenu} from './NativeViewMenu';
import type { ShapeData } from './shapeDraft';
import type { ShapeKind } from '../../core/types';
import { shuttleBlur, shuttleCommand, stopCodeReleased, type ShuttleKeyState } from './shuttleKeys';
import {useCutSourcePreview} from './useCutSourcePreview';
import {useTrialSwap} from './useTrialSwap';
import {trialSelectable,trialUsage,type TrialEndMode} from '../../core/sequence/trialSwap';
import { NativeTimeline, type NativeRange, type NativeTool, type NativeTimelineMenuTarget, type NativeTimelineHandle } from './NativeTimeline';
import { NativeAudioMeter } from './NativeAudioMeter';
import { DEFAULT_AUDIO_TRACK_MIX } from '../../core/sequence/audioTrackMix';
import {clipSeekTarget} from './clipSeek';
import { NativeInspector, type NativeInspectorHandle } from './NativeInspector';
import {sceneFadeInsertionIndex,type SceneFadeTarget} from '../../core/sequence/sceneFadeEdits';
import {transitionJoinsForUi} from '../../core/sequence/transitions';
import { NativeExportControl, type NativeExportHandle } from './NativeExportControl';
import { projectExportUi } from './availableProjectExport';
import type { ThumbnailWorkspaceHandle } from './thumbnail/NativeThumbnailWorkspace';
import { useThumbnailSession } from './thumbnail/useThumbnailSession';
import { useAiFocus } from '../useAiFocus';
import { nativeAiScreen } from './aiScreen';
import { ThumbnailExportControl } from './thumbnail/ThumbnailExportControl';
import { useThumbnailExport } from './thumbnail/useThumbnailExport';
import { NativeScriptPanel, type NativeScriptHandle } from './NativeScriptPanel';
import { NativeTranscribeControl } from './NativeTranscribeControl';
import { NativeCaptionPanel, type NativeCaptionHandle } from './NativeCaptionPanel';
import { NativeCutPanel, type NativeCutHandle } from './NativeCutPanel';
import type { NativeCommand, NativeSession } from './api';
import { abandonImportItems,cancelImportBatch,NativeApiError,nativeRequest,retryOnce,uploadImportItem } from './api';
import {IMPORT_REASON,type ImportBatchView} from '../../shared/importBatches';
import {isUninitializedSequence,videoSequenceFormat} from '../../core/sequence/mainAppend';
import { assetUsage, assetUsageNotice, assetUsages as collectAssetUsages, type AssetUsage } from './assetUsage';
import { useNativeMaterialTrash } from './NativeMaterialTrash';
import { retainSelection } from './retainSelection';
import { traceFields, traceRender } from './renderTrace';
import { useAssetAudition } from './useAssetAudition';
import { activeEditGroupIds, clipEnd, sourceTimeAt, DEFAULT_TEXT_APPEARANCE, type SequenceClip, type SequenceTrack } from '../../core/sequence/model';
import { rational, timeNumber, compareTime,type Rational } from '../../core/sequence/time';
import { DEFAULT_MAIN_LAYOUT } from '../../core/mainLayout';
import { clipMenuSelection, expandEditGroups, planClipCopies, planOverwriteClipCopies, planInsertClipCopies, selectedTransferClips } from './editing/clipTransfers';
import {compoundGroupId,isCompoundGroupId} from './editing/editGroups';
import type { NativeSourceTransportHandle } from './NativeSourceTransport';
import { buildSourceMonitorEdit, sourcePlacementFrame, type SourceMonitorEdit, type SourceMonitorRange, type SourceRouting } from './editing/sourceMonitorEdits';
import { selectAlongTimeline } from './trackEditing/trackTools';
import { buildMediaPlacement, buildLibraryPlacement, findLibraryTarget, libraryTemplateTrack } from './library/placement';
import { NativeLibraryPanel } from './library/NativeLibraryPanel';
import { libraryFileUrl, saveToLibrary, useLibraryListing } from './library/libraryApi';
import { NativeLibrarySaveDialog } from './library/NativeLibrarySaveDialog';
import { speechSelectionRange } from '../../core/sequence/sourceSelection';
import { sequenceAssetUrl } from '../../shared/sequenceAssetUrl';
import { readNativeView, readNativeWorkspacePresets, writeNativeView,type NativeWorkspaceArrangement } from './viewState';
import { baseOfChord, displayTokens } from './keymap/keys';
import { requestUpdateCheck } from './statusBarEvents';
import { useSettingsShortcut } from './useSettingsShortcut';
import { isEscape } from './keyboard';
import { followsPlayhead, pickSpeechOccurrence } from './speechOccurrence';
import './native.css';
import './native-polish.css';
import {MATERIAL_TAB_EMPTY,materialTabItems,materialTabOf} from './materialTab';
import {useImportBatches} from './useImportBatches';
import {NativeImportBatches} from './NativeImportBatches';
import {useMediaCopyJobs} from './useMediaCopyJobs';
import {NativeCopyDestinationDialog} from './NativeCopyDestinationDialog';
import {NativeFormatConfirmDialog} from './NativeFormatConfirmDialog';
import {NativeCopyProgress,copySettledMessage} from './NativeCopyProgress';
import {cancelMediaCopy,copyErrorMessage,decideImportBatch,dismissMediaCopy,startMediaCopy,type CopyTargets} from './mediaCopyApi';
import {noteAskedBatch,useSlowMediaAdvice,wasAskedBatch} from './useSlowMediaAdvice';
import {NativeSlowMediaAdvice} from './NativeSlowMediaAdvice';
import './native-restoration.css';
import './native-studio.css';
import './native-edit-style.css';
import './availableTrackTimelineStyles';
import './native-audio-meter.css';
import { SlidesImportNotice } from './slides/SlidesImportNotice';
import { createPlayheadStore } from './playheadStore';
import { LiveFrame, usePlayheadSelector } from './LivePlayhead';

const NativeTrackMixer=lazy(()=>import('./NativeTrackMixer').then(module=>({default:module.NativeTrackMixer})));
const NativeThumbnailWorkspace=lazy(()=>import('./thumbnail/NativeThumbnailWorkspace').then(module=>({default:module.NativeThumbnailWorkspace})));

const newId = () => crypto.randomUUID();
type ContextTarget = NativeTimelineMenuTarget | { kind: 'asset'; id: string } | { kind: 'clip-label'; id: string } |
  { kind: 'program'; items: readonly NativeContextMenuItem[] } | { kind: 'source-marks' };
type EditActionScope = { frame?: number; selected?: readonly string[]; range?: NativeRange | null };
/** 確定した束のうち、映像が無いため一覧に登録だけした素材の知らせ（無ければ null）。 */
function audioOnlyNotice(batch:ImportBatchView):string|null{
  const names=batch.items.filter(item=>item.phase==='ready'&&item.audioOnly).map(item=>`「${item.name}」`);
  return names.length?`${names.join('')}は映像が無いため、メインには並べず素材の一覧に追加しました。`:null;
}
/** 試し中に止めた編集を試みたときの知らせ（設計 §3-8）。 */
/** 仕上げの調整で無音カットを頭に置く絞り込み（音声の調整の一部として「音声」にも出す）。 */
const silenceInFinishTool=(tool:string)=>tool==='all'||tool==='audio';
const TRIAL_LOCKED='試し表示中は編集できません。採用するか戻してから操作してください';
/** 描画で置いた図形の初期色。shapeStyle の DEFAULT_SHAPE_COLOR（赤）ではなく、従来の追加と同じ白のまま
 *  （色は T19 のプロパティで選ぶ。既存の実出力監査が図形の可視画素を白で数えている）。 */
const NEW_SHAPE_COLOR = '#ffffff';
/** 秒を「分:秒.十分の一」で表示する（868.9 秒 → 14:28.9）。 */
const MATERIAL_COLUMN_WIDTHS:Record<MaterialColumn,string>={name:'minmax(94px,1fr)',duration:'49px',size:'70px',fps:'40px',type:'38px',usage:'53px'};
const MATERIAL_DETAIL_WIDTHS:Partial<Record<MaterialColumn,string>>={name:'minmax(104px,1fr)',duration:'50px',fps:'37px',usage:'32px'};
const MATERIAL_KIND_ICONS={video:'film',image:'image',audio:'music',lut:'sliders'} as const;
const MATERIAL_FPS=new Intl.NumberFormat('ja',{maximumFractionDigits:3});
const formatSeconds = (seconds: number) => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;
// I-2: NativeSegmented の items はモジュール定数で渡す（NativeHeader の MODES と同形）。
// JSX 内のインライン配列だと再生中の毎フレーム再レンダーで参照が変わり、observer 再生成と強制リフローを招く。
const PANEL_FOCUS:Partial<Record<ActionId,string>>={
  'focus-materials':'#native-panel-materials',
  'focus-source-monitor':'#native-edit-source',
  'focus-timeline':'.native-timeline',
  'focus-program-monitor':'#native-edit-program',
};

const MATERIAL_SOURCES = [
  {value:'project',label:'この案件'},
  {value:'library',label:'素材置場'},
] as const;
const MATERIAL_SOURCE_KEY='harness.native.materialSource';
const readMaterialSource=():'project'|'library'=>{try{return localStorage.getItem(MATERIAL_SOURCE_KEY)==='library'?'library':'project';}catch{return 'project';}};
const DOCK_TABS = [
  {value:'transcript',label:'字幕一覧',controls:'native-panel-transcript'},
  {value:'script',label:'台本',controls:'native-panel-transcript'},
  {value:'properties',label:'調整',controls:'native-panel-properties'},
] as const;
/** 仕上げの時だけ右の欄に足す「指示」タブ（設計「画面」）。件数は描く時に入れる。 */
const NotesPanel = notesPart?.Panel;
const noNoteRequest: EditNoteRequestState = { view:null, set:()=>{}, refresh:async()=>{}, loaded:true };
const useNotesRequest = notesPart?.useRequest ?? (() => noNoteRequest);
const useOpenNoteDraft = notesPart?.useShareInFlight ?? (<T,>(work:() => Promise<T>) => work);
const SequenceMarkers: React.ComponentType<TrackSequenceMarkersProps> | undefined = NativeSequenceMarkers;
const NOTES_TAB={value:'notes',controls:'native-panel-notes'} as const;
const TRACK_MIXER_TAB={value:'mixer',label:'ミキサー',controls:'native-panel-mixer'} as const;
const COPY_CLIP_FIRST = 'この案件でクリップをコピーするか切り取ってください。';
const TRACK_PANEL_NOTE = '編集タブはトラック配置で並びが決まっています。右パネル・タイムラインの並びは仕上げタブで選べます。';
const TOOL_ITEMS = {
  'rect-mask': {name:'長方形で切り抜く',label:<><Icon name="rect-mask-tool" /><span className="native-sr-only">長方形で切り抜く</span></>},
  'ellipse-mask': {name:'楕円で切り抜く',label:<><Icon name="ellipse-mask-tool" /><span className="native-sr-only">楕円で切り抜く</span></>},

  select: { name: '選択', label: <><Icon name="cursor" /><span className="native-sr-only">選択</span></> },
  razor: { name: '分割', label: <><Icon name="scissors" /><span className="native-sr-only">分割</span></> },
  range: { name: 'なぞってカット', label: <><Icon name="pen" /><span className="native-sr-only">なぞってカット</span></> },
  ripple: { name: '詰めて調整', label: <><Icon name="ripple" /><span className="native-sr-only">詰めて調整</span></> },
  roll: { name: 'つなぎ目を動かす', label: <><Icon name="roll-tool" /><span className="native-sr-only">つなぎ目を動かす</span></> },
  'fit-duration-by-speed': { name: '速度を変えて長さを合わせる', label: <><Icon name="rate-tool" /><span className="native-sr-only">速度を変えて長さを合わせる</span></> },
  'track-select': { name: '後ろのクリップをまとめて選ぶ', label: <><Icon name="step-forward" /><span className="native-sr-only">後ろのクリップをまとめて選ぶ</span></> },
  'track-select-back': { name: '前のクリップをまとめて選ぶ', label: <><Icon name="step-back" /><span className="native-sr-only">前のクリップをまとめて選ぶ</span></> },
  slip: { name: 'スリップ', label: <><Icon name="slip-tool" /><span className="native-sr-only">スリップ</span></> },
  slide: { name: 'スライド', label: <><Icon name="slide-tool" /><span className="native-sr-only">スライド</span></> },
  hand: { name: '手のひら', label: <><Icon name="hand-tool" /><span className="native-sr-only">手のひら</span></> },
  zoom: { name: 'ズーム', label: <><Icon name="search" /><span className="native-sr-only">ズーム</span></> },
} as const;
export function NativeWorkspace({ projectId, navigation, onReload, carry, aiCarry, claimPaidOffer }: { projectId: string; navigation?: NativeNavigation; onReload?():void; carry?: WorkspaceCarryRef; aiCarry?: AiCarryRef; claimPaidOffer?():boolean }) {
  // 前の編集画面から引き継いだ欄の状態（workspaceCarry.ts）。最初の描画で 1 回だけ読む。読んだら消す（同じ案件の読み直しで古い値を使わない）。
  const [carried] = useState(() => carry?.current ?? null);
  useEffect(() => { if (carry) carry.current = null; }, [carry]);
  // ホームで AI の画面を開いたまま案件を開いた時は、AI タブを開いた状態で始める（AI はエディタ全体で 1 本なので、同じ会話が続く）。
  const [arriveWithAi] = useState(() => aiCarry?.current.open ?? false);
  useEffect(() => { if (aiCarry) aiCarry.current = NO_AI_CARRY; }, [aiCarry]);
  const fileReference=useNativeFileReference(),importPending=useRef(false),importOwner=useRef({}),importReads=useRef(new AbortController());
  // 案件を離れたら持ち主を替え、その案件のために始めた長さの先読みを止める。
  useEffect(()=>()=>{importOwner.current={};importReads.current.abort();importReads.current=new AbortController();},[projectId]);
  const timeline=useRef<NativeTimelineHandle>(null),[boundaryWorking,setBoundaryWorking]=useState(false);
  const [panelLayouts,setPanelLayouts]=useState(()=>({edit:loadPanelLayout('edit'),finish:loadPanelLayout('finish')}));
  const cutPanel=useRef<NativeCutHandle>(null),[cutWorking,setCutWorking]=useState(false),[activeCutId,setActiveCutId]=useState<string|null>(()=>readNativeView(projectId).activeCutId??null);
  const [cutRestoreSelected,setCutRestoreSelected]=useState(false);
  const [cutPanelOpen,setCutPanelOpen]=useState(false);
  const cutSnapshot=useRef<{documentId:string;ids:Set<string>;groups:string[][]}|null>(null);
  const captionPanel=useRef<NativeCaptionHandle>(null),[captionDraft,setCaptionDraft]=useState(false);
  const scriptPanel=useRef<NativeScriptHandle>(null),[scriptDraft,setScriptDraft]=useState(false);
  const inspector=useRef<NativeInspectorHandle>(null),[inspectorDraft,setInspectorDraft]=useState(false);
  const inspectorSaving=useRef(0);
  const trackRef=useRef(false);
  const player = useRef<NativePreviewHandle>(null),[manipulationBusy,setManipulationBusy]=useState(false);
  const sourceMedia = useRef<HTMLMediaElement | null>(null);
  const sourceTransport = useRef<NativeSourceTransportHandle>(null);
  const sourceShuttleHeld=useRef<ShuttleKeyState>({kHeld:false});
  const pauseSourceMonitor=()=>{
    if (sourceTransport.current) sourceTransport.current.stop();
    else sourceMedia.current?.pause();
  };
  /** 利用者が再生位置を動かした回数。命令の応答待ちの間に動かしたら、応答後の seekTo（命令が決めた位置）で上書きしない。 */
  const navSeq=useRef(0);
  /** 利用者の操作（マウス・時間表示・ボタン・シャトル）で再生位置を動かす入口。命令の応答後の seekTo や文書変化に伴う補正は通さない。 */
  const userSeek=()=>{navSeq.current++;};
  const [timelineDragging,setTimelineDragging]=useState(false);
  const [silenceOpen,setSilenceOpen]=useState(false),[silenceBusy,setSilenceBusy]=useState(false),[silenceCandidates,setSilenceCandidates]=useState<SilenceRange[]>([]);
  const [silencePreview,setSilencePreview]=useState<{document:SequenceDocument;start:number;end:number}|null>(null);
  const silenceStarted=useRef(false),silenceButton=useRef<HTMLButtonElement>(null);
  // 最初のプレビューの絵が出るまでコマ絵を取りに行かない（設計 §2-1「取得の開始」: 切り出しが最初の絵と CPU を取り合う）。失敗したら待たない。
  const [firstPicture,setFirstPicture]=useState(false);
  const silenceReturnFocus=useRef(false);
  useEffect(()=>{if(!silenceOpen&&silenceReturnFocus.current){silenceReturnFocus.current=false;silenceButton.current?.focus();}},[silenceOpen]);
  const deferExternal = scriptDraft||inspectorDraft||captionDraft||manipulationBusy||timelineDragging||cutWorking||boundaryWorking||silenceOpen;
  const aiModeRef = useRef<'video' | 'thumbnail'>('video');
  /** 送信の口が送る時点で読む鍵（設計 §4(b)。計画 D4）。下でロックの状態から描画ごとに入れる。 */
  const lockedRef = useRef<TrackLocks>(NO_LOCKS);
  const historyTabVisible = useRef(false), historyJumping = useRef(false);
  const historyVisible = useMemo(() => ({get current() { return historyTabVisible.current || historyJumping.current; }}), []);
  const nativeSession = useNativeSession(projectId,deferExternal,lockedRef,historyVisible), agent = useNativeEditorBridge(projectId,nativeSession,deferExternal);
  const [preparingSave,setPreparingSave]=useState(false),viewSave=useRef<Promise<boolean>|null>(null),saveEpoch=useRef(0);
  useEffect(()=>{saveEpoch.current++;viewSave.current=null;setPreparingSave(false);return()=>{saveEpoch.current++;};},[projectId]);
  const save=useCallback(()=>{
    if(viewSave.current)return viewSave.current;
    const generation=saveEpoch.current;
    setPreparingSave(true);
    const task=(async()=>{
      try{
        // Saving cancels a drag in progress. Start that now, before the pointer can be released
        // and commit it; timeline first, then the preview, as the flushes below await them.
        const gestures=[timeline.current?.flush(),player.current?.flushManipulation()];
        void Promise.allSettled(gestures);
        // Let React paint the save indicator before committing pending field edits.
        await new Promise<void>(resolve=>setTimeout(resolve,0));
        for(const flush of [()=>gestures[0],()=>gestures[1],()=>inspector.current?.flush(),()=>scriptPanel.current?.flush(),()=>captionPanel.current?.flush(),()=>cutPanel.current?.flush()]){
          if(generation!==saveEpoch.current||await flush()===false)return false;
        }
        if(generation!==saveEpoch.current)return false;
        const saved=await nativeSession.save();if(saved&&generation===saveEpoch.current){agent.resumeAutoSave();uiSound('success');}return saved;
      }finally{if(generation===saveEpoch.current)setPreparingSave(false);}
    })();
    viewSave.current=task;void task.finally(()=>{if(viewSave.current===task)viewSave.current=null;});return task;
  },[nativeSession.save]);
  // 試し表示はここ（session.busy）に入れない。保存・自動保存・AI 編集の受け取りは試し中も止めないため（設計 §3-8）。編集操作は下の editLocked で止める。
  // プレビューで選ぶ受け付けは AI の操作中を別に扱う（選べるが動かさない。設計書 §4.2）ので、AI を除いた忙しさを分けて持つ。
  const busyBesideAi=nativeSession.busy||cutWorking||boundaryWorking||silenceBusy,workBusy=busyBesideAi||agent.busy;
  const session={...nativeSession,save,busy:workBusy||!!silencePreview}, doc = session.state?.document, theme = useTheme();
  const notifications=useNotificationHistory(projectId),[notificationsOpen,setNotificationsOpen]=useState(false);
  // 書き出し後の学習ループ（OSS 0.3.1 の差分レビューの移植）。書き出しが「実行中→完了」に変わった時だけ開く。
  // 開くのはジョブごとに1回。書き出し部品が作り直されて同じ完了がもう一度届いても、閉じた後に開き直さない。
  const learning=useLearningDiff(),learningJobs=useRef(new Set<string>());
  const openLearning=useCallback((job:{id:string})=>{if(learningJobs.current.has(job.id))return;learningJobs.current.add(job.id);learning.open(projectId,job.id);},[learning.open,projectId]);
  const cutRateWarning=useMemo(()=>doc?nativeCutRateWarning(doc):null,[doc]);
  useEffect(()=>{if(cutRateWarning)notifications.add({severity:'warning',source:'カット率',message:cutRateWarning,revision:doc?.revision});},[cutRateWarning,notifications.add]);
  useEffect(()=>{if(session.state?.historyError)notifications.add({severity:'warning',source:'作業履歴',message:session.state.historyError,revision:doc?.revision});},[session.state?.historyError,notifications.add]);
  useEffect(()=>{if(session.error)notifications.add({severity:'error',source:'編集・保存',message:session.error,revision:doc?.revision});},[session.error,notifications.add]);
  // 旧形式からの移行で外した画像などは、履歴に残すだけでなく通知の一覧を開いて見せる（気づかないまま編集を始めないように）。
  const migrationNotices=session.migrationNotices;
  useEffect(()=>{if(!migrationNotices?.length)return;for(const message of migrationNotices)notifications.add({severity:'warning',source:'旧形式からの移行',message,revision:doc?.revision});setNotificationsOpen(true);},[migrationNotices,notifications.add]);
  useEffect(()=>{if(session.state?.externalChange)notifications.add({severity:'warning',source:'外部変更',message:session.state.externalChange.summary,revision:doc?.revision});},[session.state?.externalChange?.contentHash,notifications.add]);
  useEffect(()=>{
    const error=(event:ErrorEvent)=>notifications.add({severity:'error',source:'画面',message:event.message});
    const rejected=(event:PromiseRejectionEvent)=>notifications.add({severity:'error',source:'非同期処理',message:event.reason instanceof Error?event.reason.message:String(event.reason)});
    window.addEventListener('error',error);window.addEventListener('unhandledrejection',rejected);
    return()=>{window.removeEventListener('error',error);window.removeEventListener('unhandledrejection',rejected);};
  },[notifications.add]);
  const [activityOpen,setActivityOpen]=useState(()=>new URLSearchParams(location.search).get('agentActivity')==='review');
  const connection=useEditorAgentConnection(agent.bridge,projectId,operation=>{
    agent.release();if(operation.request.work && operation.phase==='saved')return;
    if(operation.phase==='saved')setToast('AIの編集内容を保存しました。「AIの作業」で確認できます。');else setNotice('AIの作業結果を確認してください。');
  },!session.loading && !!session.error && !doc);
  useEffect(()=>{if(connection.error){agent.pauseAutoSave();setNotice(`${connection.error} 自動保存を一時停止しました。内容を確認して手動で保存してください。`);}},[connection.error]);
  const [autoSave, setAutoSave] = useState(loadAutoSaveEnabled);
  const [waveform,setWaveform]=useState(loadWaveformPref);
  const [trackHeight,setTrackHeight]=useState(loadTrackHeight);
  useEffect(() => {
    if (hasExplicitAutoSavePref()) return;
    const controller = new AbortController();
    void fetch('/api/config', { signal: controller.signal }).then(response => response.ok ? response.json() : null).then(body => {
      if (!controller.signal.aborted && !hasExplicitAutoSavePref() && body?.autoSaveDefaultEnabled === false) setAutoSave(false);
    }).catch(() => undefined);
    return () => controller.abort();
  }, []);
  // AI 接続の offline は条件に入れない。結果不明の AI 編集は aiPaused / needsReview が止める。
  useAutoSave({ enabled: autoSaveGateOpen({ autoSave, externalChange: !!session.state?.externalChange, drafting: !!(scriptDraft || inspectorDraft || captionDraft),
      working: manipulationBusy || cutWorking || boundaryWorking, aiPaused: agent.autoSavePaused, needsReview: connection.needsReview }),
    dirty: session.state?.dirty ?? false, saveStatus: session.busy ? 'saving' : session.error ? 'error' : 'idle',
    state: doc, save: session.save, delayMs: parseAutoSaveDelayOverride(location.search) ?? undefined });
  const [initialView] = useState(() => readNativeView(projectId));
  // 編集タブはプロモードの時だけ（2026-11-29 段 4）。切なのに前の画面が編集で終わっていたら仕上げで開く。
  const [initialMode] = useState(() => openingMode(initialView.mode, loadProMode()));
  const [mode, setMode] = useState(initialMode), [tab, setTab] = useState(initialView.tab);
  // 有料の取り込み案内が編集タブを見せる間だけ入として扱う（保存値は書き換えない。案内が終われば戻る）。
  const savedProMode = useProMode(), tutorialPro = useTutorialProMode(), proMode = savedProMode || tutorialPro.on;
  // サムネは動画のモード（確認・編集・仕上げ）とは別の画面。動画の mode は保ったまま重ねて開く。
  // 開いていたかは覚えない（案件は常に動画のモードで始める）。サムネの文書を読む・作るのは、切り替えた後で動画の文書が読み込み済みの時だけ。
  const [thumbnailOpen, setThumbnailOpen] = useState(false), [thumbnailPageId, setThumbnailPageId] = useState<string | null>(null);
  const thumbnail = useThumbnailSession(projectId, thumbnailOpen, !!doc), thumbnailWorkspace = useRef<ThumbnailWorkspaceHandle>(null);
  aiModeRef.current = thumbnailOpen ? 'thumbnail' : 'video';
  const flushThumbnail = useCallback(async () => !thumbnailWorkspace.current || await thumbnailWorkspace.current.flush(), []);
  const saveThumbnail = useCallback(async () => await flushThumbnail() && await thumbnail.save(), [flushThumbnail, thumbnail.save]);
  // サムネの自動保存（動画と同じ「操作が落ち着いたら」。トグルは動画と共通）。
  useAutoSave({ enabled: autoSave && !!thumbnail.state && !thumbnail.state.externalChange, dirty: thumbnail.state?.dirty ?? false,
    saveStatus: thumbnail.busy ? 'saving' : thumbnail.error ? 'error' : 'idle', state: thumbnail.state?.document, save: saveThumbnail,
    delayMs: parseAutoSaveDelayOverride(location.search) ?? undefined });
  /** 「再生位置に置く」の強調。画面状態だけで `viewState` には保存しない（C）。
   *  setter は C で足す（noUnusedLocals があるため、使う側が来るまで読み取りだけを置く）。 */
  const [placeHighlight,setPlaceHighlight]=useState<'video'|'image'|'bgm'|'se'|null>(null);
  const editNotesEnabled = !!notesPart;
  const markersEnabled = !!SequenceMarkers;
  const [rightTab,setRightTab]=useState<RailTarget>(()=>carried?dockTabFor(carried.rightTab,initialMode,editNotesEnabled):arriveWithAi?'ai':'properties');
  // はじめてのチェックリスト（下端の帯）: 案件を開いた・AI を開いた。
  useEffect(()=>{if(doc)markMilestone('open');},[doc]);
  useEffect(()=>{if(rightTab==='ai')markMilestone('ai');},[rightTab]);
  // 編集指示（仕上げ）: 開いている入力欄（key は開くたびに変わる）・選んだ指示・AI の端末の作り直し（最初の依頼で起動した時）・依頼の応答待ち。
  const [noteDraft,setNoteDraft]=useState<EditNoteDraft|null>(null),noteDraftKey=useRef(0),[requestingNotes,setRequestingNotes]=useState(false),[noteDraftText,setNoteDraftText]=useState('');
  const [selectedNoteId,setSelectedNoteId]=useState<string|null>(null),[aiTerminalKey,setAiTerminalKey]=useState(0);
  const [leftTab,setLeftTab]=useState<LeftTab>(()=>{const tab=carried?.leftTab??'projects';return !trackLayoutInstalled&&isTrackOnlyLeftTab(tab)?'materials':tab;});
  useEffect(()=>{if(!markersEnabled)setLeftTab(tab=>tab==='markers'?'materials':tab);},[markersEnabled]);
  const [leftPanelOrder,setLeftPanelOrder]=useState(initialView.leftPanelOrder);
  const [playing,setPlaying]=useState(false);
  const [switchingProject,setSwitchingProject]=useState(false),switchPending=useRef(false);
  const kHeld=useRef<ShuttleKeyState>({kHeld:false});
  const [finishTool,setFinishTool]=useState<'all'|'captions'|'color'|'audio'|'layout'|'fades'>('all');
  const [transfer,setTransfer]=useState<(TransferProgress&{name:string})|null>(null);
  const musicInput=useRef<HTMLInputElement>(null),audioRole=useRef<'music'|'effect'>('music');
  const [sceneFadeTarget,setSceneFadeTarget]=useState<SceneFadeTarget>({kind:'head'});
  const [transitionJoinKey,setTransitionJoinKey]=useState('');
  const [sceneFadeSwitching,setSceneFadeSwitching]=useState(false),sceneFadeSwitchPending=useRef(false);
  // 図形ツールバー。null＝閉じている、{kind:null}＝開いているがツール未選択。
  const [shapeTools,setShapeTools]=useState<{kind:ShapeKind|null}|null>(null);
  useEffect(()=>{setShapeTools(null);},[projectId,mode]);
  const prepareViewInputs=async()=>{
    if(player.current&&!await player.current.flushManipulation())return false;
    if(inspector.current&&!await inspector.current.flush())return false;
    if(scriptPanel.current&&!await scriptPanel.current.flush())return false;
    return !captionPanel.current||await captionPanel.current.flush();
  };
  const flushViewInputs=async()=>{
    if(timeline.current&&!await timeline.current.flush())return false;
    if(!await prepareViewInputs())return false;
    if(cutPanel.current&&!await cutPanel.current.flush())return false;
    return true;
  };
  const changeTab=async(next:typeof tab)=>{if(await flushViewInputs()){setPlaceHighlight(null);setTab(next);}};
  const changeMode=async(next:typeof mode)=>{if(silenceBusy)return;if(await flushViewInputs()){if(silenceOpen)closeSilence();cutSource.stop();setMode(next);}};
  // 設定でプロモードを切った時に編集タブにいたら、仕上げへ移る（別の窓で切った時も同じ）。無音カットの処理中は終わってから移る。
  // 入力の確定に失敗して移れない間は、編集タブを出したままにする（editTabVisible。タブの無い編集に取り残さない）。
  useEffect(()=>{if(!proMode&&mode==='edit'&&!silenceBusy)void changeMode('finish');},[proMode,mode,silenceBusy]);// eslint-disable-line react-hooks/exhaustive-deps
  const changeWorkspaceMode=async(next:NativeMode)=>{
    if(next==='thumbnail'){
      if(!doc||thumbnailOpen||silenceBusy||exportBusy)return;
      if(await flushViewInputs()){if(silenceOpen)closeSilence();cutSource.stop();player.current?.pause();pauseSourceMonitor();setThumbnailOpen(true);}
      return;
    }
    if(thumbnailOpen){if(!await flushThumbnail())return;setThumbnailOpen(false);}
    await changeMode(next);
  };
  // ホームの縦タブの「サムネ」から開いた時は、文書を読めたら 1 回だけサムネの画面へ移る（workspaceIntent.ts）。
  const thumbnailIntentChecked=useRef(false);
  useEffect(()=>{if(!doc||thumbnailIntentChecked.current)return;thumbnailIntentChecked.current=true;if(takeThumbnailIntent(projectId))void changeWorkspaceMode('thumbnail');},[doc]);// eslint-disable-line react-hooks/exhaustive-deps
  /** AI から戻る先。既定は「調整」。 */
  const lastDockTab=useRef<DockTab>(editNotesEnabled?carried?.lastDockTab??'properties':dockTabFor(carried?.lastDockTab??'properties',initialMode,false));
  const changeRightTab=async(next:typeof rightTab)=>{if(silenceBusy)return;if(!editNotesEnabled)next=dockTabFor(next,mode,false);if(await flushViewInputs()){if(next!==rightTab&&silenceOpen)closeSilence();if(next!=='ai'&&next!=='history')lastDockTab.current=next;setRightTab(next);setRightHidden(false);}};
  /** 右の縦タブ（O7）: 選んでいるタブを押すと右欄を畳み、畳んでいる時に押すと開く。サムネの画面は AI の列の開閉だけ。 */
  const selectRail=(target:RailTarget)=>{
    if(thumbnailOpen){setRightTab(rightTab==='ai'?dockTabFor(lastDockTab.current,mode,editNotesEnabled):'ai');return;}
    if(silenceBusy)return;
    const next=railToggle({tab:rightTab,hidden:dockHidden},target,!trackLayout);
    if(next.hidden){if(!dockHidden){if(silenceOpen)closeSilence();setRightHidden(true);}return;}
    if(next.tab!==rightTab||dockHidden)void changeRightTab(next.tab);
  };
  const openCut=async(id:string)=>{if(await flushViewInputs()){player.current?.pause();setActiveCutId(id);setCutPanelOpen(true);setRightTab('transcript');setRightHidden(false);}};
  const switchProject=async(id:string)=>{
    if(switchPending.current||session.busy||agent.busy||id===projectId)return;
    switchPending.current=true;setSwitchingProject(true);player.current?.pause();
    try {
      if(navigation){await navigation.navigate(id);return;}
      if(doc&&!await session.save())return;
      if(!await saveThumbnailForLeave())return;
      writeNativeView(projectId,view.current);
      tutorial.beforeNavigate(id);
      window.location.assign(`/?${new URLSearchParams({project:id})}`);
    } finally {switchPending.current=false;setSwitchingProject(false);}
  };
  const selectSceneFade=async(target:SceneFadeTarget)=>{
    if(sceneFadeSwitchPending.current)return false;
    sceneFadeSwitchPending.current=true;
    try{
      // All entry points commit the owned field before disabling it; preserve
      // the existing manipulation/Inspector/script flush order afterwards.
      inspector.current?.blurDraft();setSceneFadeSwitching(true);
      player.current?.pause();
      if(!await flushViewInputs())return false;
      setSceneFadeTarget(target);selectLiveClips(target.kind==='clip'?[target.clipId]:[]);setMode('finish');return true;
    }finally{sceneFadeSwitchPending.current=false;setSceneFadeSwitching(false);}
  };
  // 転換のつなぎ目は文書から導く。消えたつなぎ目を選んだままにしない。
  useEffect(()=>{
    if(!doc)return;
    const keys=transitionJoinsForUi(doc).map(join=>join.joinKey);
    setTransitionJoinKey(current=>keys.includes(current)?current:keys[0]??'');
  },[doc?.id,doc?.revision]);
  const [selected, setSelected] = useState<string[]>(initialView.selected), [range, setRange] = useState<NativeRange | null>(null), [frame, setFrame] = useState(initialView.frame);
  const edgeTrimPending = useRef(false);
  const blockPositionInput = () => {
    if (!edgeTrimPending.current) return false;
    setToast('余白を詰めています。完了してから位置を指定してください。');
    return true;
  };
  // 再生の時刻の入れ物（タイムラインを滑らかにする 段階 1-3・playheadStore.ts）。再生中はプレビューの 1 コマごとの位置をここにだけ書き、
  // frame（React の state）は止まった時・止まっている時のシークで確定させる（commitFrame）。画面全体を毎コマ描き直さないため。
  // 再生中の位置を要る所: 再生ヘッド・追従（NativeTimeline が rAF で直接書く）、再生位置に追従する欄（LiveFrame で 1 秒に数回）、
  // 再生位置で変わる判定（usePlayheadSelector で値が変わった時だけ）、操作の時の位置（liveFrame()）。止まっている時は frame と同じ値。
  const [playhead] = useState(() => createPlayheadStore(initialView.frame));
  const liveFrame = () => playhead.get();
  const commitFrame = (at: number) => { playhead.set(at); setFrame(at); };
  /** プレビューが描けた本編の位置。再生中は入れ物だけ、止まっている時は確定させる。 */
  const programFrame = (at: number) => { if (playhead.isPlaying()) playhead.set(at); else commitFrame(at); };
  /** 再生が始まった・止まった。止まった時は最後に描けた位置を確定させる。 */
  const playbackChanged = (value: boolean) => { playhead.setPlaying(value); if (!value) setFrame(playhead.get()); setPlaying(value); };
  // Live selection and saved-band selection share one editing focus. A saved
  // activeCutId may remain a navigation hint, but never overrides a newer target.
  const selectLiveClips=(ids:string[],locks:TrackLocks=NO_LOCKS)=>{
    const expanded=trackLayout&&doc?expandEditGroups(doc,ids):ids;
    const locked=locks.size&&doc?new Set(doc.clips.filter(clip=>locks.has(clip.trackId)).map(clip=>clip.id)):null;
    setSelected(locked?expanded.filter(id=>!locked.has(id)):expanded);
    setRange(null);setActiveCutId(null);setCutRestoreSelected(false);
  };
  const selectLiveRange=(next:NativeRange|null)=>{if(next&&blockPositionInput())return;setRange(next);if(next){setSelected([]);setActiveCutId(null);setCutRestoreSelected(false);}};
  const [tool, setTool] = useState<NativeTool>('select'), [zoom, setZoom] = useState(initialView.zoom), [snap, setSnap] = useState(()=>loadEditorPrefs().snapDefault), [bypassLut, setBypass] = useState(false);
  const toolSlotHistory = useRef<Record<string, string>>({});
  const [rippleOn, setRipple] = useState(initialView.ripple);
  // 追加の編集配置のイン・アウト（保存しない）。案件・文書が替わったら消す。
  const [marks, setMarks] = useState<InOutMarks>(NO_MARKS);
  const marksRef = useRef(marks);
  marksRef.current = marks;
  useEffect(() => { setMarks(NO_MARKS); }, [projectId, doc?.id]);
  const [minZoom, setMinZoom] = useState(0.01);
  const [left, setLeft] = useState(initialView.left), [right, setRight] = useState(initialView.right), [bottom, setBottom] = useState(initialView.bottom);
  const [leftHidden, setLeftHiddenState] = useState(initialView.leftHidden), [rightHidden, setRightHiddenState] = useState(initialView.rightHidden), [assetPreview, setAssetPreview] = useState<string | null>(null);
  // 仕上げの右欄の下限は既定の 320（2026-11-30 の添削。以前の 340 は内側の余白が 15〜16px だった頃の値）。
  const minLeft=mode==='review'?300:190,minRight=mode==='finish'?DEFAULT_RIGHT:240;
  const leftSize=Math.max(minLeft,left),rightSize=Math.max(minRight,right);
  const [inspectorOpen, setInspectorOpen] = useState(initialView.inspectorOpen);
  const [bottomAuto, setBottomAuto] = useState(initialView.bottomAuto), [leftPinned, setLeftPinned] = useState(false), [shellSize, setShellSize] = useState({ width: 0, height: 0 });
  // 要素は文書取得後にマウントされることがあるので、useEffect([]) ではなく callback ref で購読する（Codex 指摘 8）。
  const shellObserver = useRef<ResizeObserver | null>(null);
  const workspaceRoot=useRef<HTMLElement|null>(null);
  const [rimHost,setRimHost]=useState<HTMLElement|null>(null);
  const shell = useCallback((host: HTMLElement | null) => {
    workspaceRoot.current=host;setRimHost(host);
    shellObserver.current?.disconnect(); shellObserver.current = null;
    if (!host || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => { const rect = entries[0]?.contentRect; if (!rect) return; const next = { width: Math.round(rect.width), height: Math.round(rect.height) }; setShellSize(size => size.width === next.width && size.height === next.height ? size : next); });
    observer.observe(host); shellObserver.current = observer;
  }, []);
  const [toolbarFitState, setToolbarFit] = useState<ToolbarFit>(TOOLBAR_FIT_INITIAL);
  const toolbarNarrow = toolbarFitState.compact;
  // ツールバーは文書取得後にマウントされるので callback ref で購読する（useEffect([]) だと初回に host が無く二度と付かない）。
  // I-7: 幅の固定閾値ではなく実測（scrollWidth > clientWidth）で退避を決める。モードでボタン数が違うため。
  const toolbarObserver = useRef<ResizeObserver | null>(null), toolbarHost = useRef<HTMLDivElement | null>(null);
  // M-6': DOM は observer / effect の本体で 1 度だけ読む（更新関数の中で読むと StrictMode の二重呼び出しで 2 回走る）。
  const measureToolbar = useCallback(() => {
    const host = toolbarHost.current; if (!host) return;
    const measure = { scrollWidth: host.scrollWidth, clientWidth: host.clientWidth };
    setToolbarFit(current => toolbarFit(current, measure));
  }, []);
  const toolbar = useCallback((host: HTMLDivElement | null) => {
    toolbarObserver.current?.disconnect(); toolbarObserver.current = null;
    toolbarHost.current = host;
    if (!host || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measureToolbar());
    observer.observe(host); toolbarObserver.current = observer;
  }, [measureToolbar]);
  // 編集タブの配置（Harness / 追加の編集配置）。設定で切り替えると即座に読み直す。確認・仕上げタブには効かない（keymap/style.ts・layout/editLayout.ts）。
  const editStyle = useEditStyle();
  const editButtons = useEditButtons();
  const [linkedSelection, setLinkedSelection] = useState(false);
  const [markerFrame, setMarkerFrame] = useState<number | null>(null);
  const markerPending = useRef(false);
  const clipboard = useRef<{ projectId: string; documentId: string; clips: SequenceClip[]; frame: number }>();
  const openMarkersAt = (at?: number) => {
    if (!markersEnabled || blockPositionInput()) return;
    player.current?.pause();
    setMarkerFrame(at ?? player.current?.frame?.() ?? liveFrame());
  };
  const openMarkers = () => openMarkersAt();
  /** 画面に出す配置。編集タブの追加の編集配置は既存の配置選択（panelLayouts.edit）より優先し、それを書き換えない。 */
  const layout = resolveWorkspaceLayout(mode, editStyle, panelLayouts);
  const trackLayout = layout === 'track';
  const steel = trackLayout && mode === 'edit' && !thumbnailOpen;
  // 鋼の見た目は全タブ（2026-11-29）。銀の縁の絵と AI の縁の動きは、作業画面の要素が付いたら掛ける。
  useEffect(() => {
    if (rimHost) return mountSteelRims(rimHost);
  }, [rimHost]);
  const showHistory=trackLayout&&leftTab==='history';
  historyTabVisible.current=showHistory;
  const {refreshHistory}=nativeSession;
  const historyMissing=!!session.state&&!session.state.history&&!session.state.externalChange;
  const [historyLoadFailed,setHistoryLoadFailed]=useState(false);
  const [historyLoadAttempt,retryHistory]=useState(0);
  useEffect(()=>{
    if(!showHistory||!historyMissing)return;
    const controller=new AbortController();
    setHistoryLoadFailed(false);
    void refreshHistory(controller.signal).catch(()=>{
      if(!controller.signal.aborted)setHistoryLoadFailed(true);
    });
    return ()=>controller.abort();
  },[showHistory,historyMissing,doc?.revision,session.state?.sessionId,refreshHistory,historyLoadAttempt]);
  useEffect(()=>{
    if (trackLayout) return;
    setRightTab(tab=>tab==='mixer'?'properties':tab);
    if(lastDockTab.current==='mixer')lastDockTab.current='properties';
  },[trackLayout]);
  const [workspacePresetsOpen,setWorkspacePresetsOpen]=useState(false);
  const [reframeOpen,setReframeOpen]=useState(false);
  useEffect(()=>{setWorkspacePresetsOpen(false);},[projectId,trackLayout]);
  const [timelineDisplay, setTimelineDisplay] = useState(DEFAULT_TIMELINE_DISPLAY);
  const [snapDistancePx, setSnapDistancePx] = useState<number>(DEFAULT_SNAP_DISTANCE_PX);
  const [dropFrameEnabled,setDropFrameEnabled] = useState(false);
  const canDropFrame = trackLayout && !!doc && dropFrameCount(timeNumber(doc.fps)) > 0;
  const dropFrame = canDropFrame && dropFrameEnabled;
  const [trackTrackHeightOverride, setTrackTrackHeightOverride] = useState<{height?:number}>();
  useEffect(() => {
    setTimelineDisplay(DEFAULT_TIMELINE_DISPLAY);
    setTrackTrackHeightOverride(undefined); setSnapDistancePx(DEFAULT_SNAP_DISTANCE_PX); setDropFrameEnabled(false);
  }, [projectId, doc?.id]);
  const [contextMenu, setContextMenu] = useState<{point: MenuPoint; target: ContextTarget; focus: HTMLElement | null; scrollAnchor?: HTMLElement} | null>(null);
  const [renameTrackId,setRenameTrackId]=useState<string|null>(null);
  const [renameClipId, setRenameClipId] = useState<string | null>(null);
  const [gainClipIds,setGainClipIds] = useState<string[]>([]);
  const [trackMixId,setTrackMixId]=useState<string|null>(null);
  useEffect(()=>setTrackMixId(null),[projectId,mode]);
  const [rampClipId,setRampClipId]=useState<string|null>(null);
  const [durationClipIds, setDurationClipIds] = useState<string[]>([]);
  const [speedClipId, setSpeedClipId] = useState<string | null>(null);
  const [attributeEdit,setAttributeEdit]=useState<{ids:string[];remove?:true}|null>(null);
  useEffect(() => { setContextMenu(null); setRenameTrackId(null); setRenameClipId(null); setSpeedClipId(null); setDurationClipIds([]); setRampClipId(null); setGainClipIds([]); setAttributeEdit(null); }, [projectId, session.state?.sessionId, trackLayout]);
  useEffect(() => { setContextMenu(null); }, [doc?.revision]);
  const openContextMenu = (event: MouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLElement>, target: ContextTarget, focus?: HTMLElement) => {
    const element = event.target instanceof Element ? event.target : null;
    if (event.defaultPrevented || mode !== 'edit' || !trackLayout || isModalOpen() || document.querySelector('[role=dialog][aria-modal=true]') ||
      element?.closest('input,textarea,select,[contenteditable="true"],[role=menu]')) return;
    event.preventDefault();
    const scrollAnchor = element?.closest<HTMLElement>('.native-timeline') ?? undefined;
    const point = 'clientX' in event ? {x:event.clientX, y:event.clientY} : event.currentTarget.getBoundingClientRect();
    setContextMenu({ point: {x:point.x, y:point.y}, target, focus: focus ?? document.activeElement as HTMLElement | null, scrollAnchor });
  };
  // 開いている右クリックメニューのうち再生位置で決まる項目（再生位置のコマで静止する・前後の共通の隙間）。再生中は画面全体を描き直さないので、
  // 押せる判定が変わった時だけ描き直す（usePlayheadSelector）。押した時は項目の側で今の位置を読み直す。
  const menuTarget = contextMenu?.target;
  const menuGapStarts = useMemo(() => menuTarget?.kind === 'ruler' && doc ? commonGaps(doc).map(gap => gap.startFrame) : null, [menuTarget?.kind, doc]);
  usePlayheadSelector(menuTarget?.kind === 'clip' || menuGapStarts ? playhead : undefined, frame, at => {
    if (menuTarget?.kind === 'clip') { const clip = doc?.clips.find(item => item.id === menuTarget.id); return !!clip && clip.startFrame <= at && at < clipEnd(clip); }
    return menuGapStarts ? `${menuGapStarts.filter(start => start < at).at(-1) ?? ''}|${menuGapStarts.find(start => start > at) ?? ''}` : null;
  });
  const dismissContextMenu = (restore: boolean) => {
    if (restore) contextMenu?.focus?.focus({ preventScroll: true });
    setContextMenu(null);
  };
  /** タイムラインの見た目の種類（設計 §9）。追加の編集配置の編集タブだけ追加の編集配置系。 */
  const timelineChrome = chromeFor(trackLayout, editStyle);
  /** タイムラインと音量計を収める枠で測る。メーターを出し入れしても枠の幅は変わらない。 */
  const [timelinePanelWide, setTimelinePanelWide] = useState<boolean | null>(null);
  const timelinePanelObserver = useRef<ResizeObserver | null>(null);
  const sequenceLayout = useCallback((host: HTMLElement | null) => {
    timelinePanelObserver.current?.disconnect(); timelinePanelObserver.current = null;
    if (!host || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => {
      const width = Math.round(entries[0]?.contentRect.width ?? 0);
      const wide = width ? audioMeterShown('track', width - 8) : null; // 欄の間隔 6px とタイムラインの左右の枠 2px
      setTimelinePanelWide(previous => previous === wide ? previous : wide);
    });
    observer.observe(host); timelinePanelObserver.current = observer;
  }, []);
  // 未計測（null）・非表示中（0）は出す側で描く（最初の全体表示をメーター込みの幅で決めるため）。狭ければ測った後に畳み、広がる側は引き上げで全体表示に揃う
  const meterShown = timelineChrome !== 'harness' && timelinePanelWide !== false;
  /** 音声メーターの読み口（再生中のプレビューの左右の最大値。設計 §9）。 */
  const readAudioLevels = useCallback(() => player.current?.audioLevels() ?? null, []);
  const readTrackLevels = useCallback(() => player.current?.audioTrackLevels() ?? null, []);
  /** ソロにしている音声トラック（設計 §6・§13-5）。画面の状態で、文書・画面の記録・設定のどれにも保存しない。 */
  // どの案件の物かを一緒に持つ（案件を替えた最初の描画で、新しい案件の同じ id の段へ漏らさない）
  const [soloState, setSoloState] = useState<{ projectId: string; ids: ReadonlySet<string> }>({ projectId, ids: NO_SOLO });
  const solo = soloState.projectId === projectId ? soloState.ids : NO_SOLO;
  const setSolo = useCallback((update: ReadonlySet<string> | ((current: ReadonlySet<string>) => ReadonlySet<string>)) =>
    setSoloState(current => {
      const base = current.projectId === projectId ? current.ids : NO_SOLO, ids = typeof update === 'function' ? update(base) : update;
      return ids === base && current.projectId === projectId ? current : { projectId, ids };
    }), [projectId]);
  /** ソロが効くのは編集タブ × 受け渡し先の編集ソフト系だけ（仕上げ・確認タブ、Harness の配置、書き出しには効かない）。 */
  const soloActive = timelineChrome !== 'harness';
  // そこを離れたら空にする。Harness の配置へ替えた時も空にする。
  useEffect(() => { if (!soloActive) setSolo(NO_SOLO); }, [soloActive]);
  // 案件を替えたら空にする
  useEffect(() => { setSolo(NO_SOLO); }, [projectId]);
  // 消えたトラックは外す（変わらなければ同じ集合が返り、描き直さない）
  const soloTracks = doc?.tracks;
  useEffect(() => { if (soloTracks) setSolo(current => liveSoloTracks(soloTracks, current)); }, [soloTracks]);
  const toggleSoloTrack = useCallback((trackId: string) => setSolo(current => toggleSolo(current, trackId)), [setSolo]);
  /** 描画で使うソロ。消えたトラックを除いた集合（上の効果が状態を直すより先の描画でも、消えた段をプレビューへ漏らさない）。 */
  const liveSolo = useMemo(() => (soloTracks ? liveSoloTracks(soloTracks, solo) : solo), [soloTracks, solo]);
  /** 対象トラックの差分。画面の状態で保存しない。どの案件・文書の物かを一緒に持ち、替わった最初の描画から既定に戻す。タブ・配置を替えても残す。 */
  const targetKey = JSON.stringify([projectId, doc?.id ?? null]);
  const [routingState,setRoutingState]=useState<{key:string;routing:SourceRouting}>({key:targetKey,routing:{destinations:{},noFollow:NO_LOCKS}});
  const routing=routingState.routing;
  // 登録済みのキー処理や素材操作からも、実行時の指定先と追従設定を読む。
  const routingRef = useRef<SourceRouting | undefined>(undefined);
  routingRef.current = trackLayout ? routing : undefined;
  if(routingState.key!==targetKey)setRoutingState({key:targetKey,routing:{destinations:{},noFollow:NO_LOCKS}});
  else if(soloTracks){
    const noFollow=liveLocks(soloTracks,routing.noFollow);
    const destinations=routing.destinations;
    const liveDestination=(kind:SequenceTrack['kind'])=>soloTracks.find(track=>track.kind===kind&&track.id===destinations[kind])?.id;
    const visual=liveDestination('visual'),audio=liveDestination('audio');
    if(noFollow!==routing.noFollow||visual!==destinations.visual||audio!==destinations.audio){
      setRoutingState({key:targetKey,routing:{destinations:{visual,audio},noFollow}});
    }
  }
  const trackSourceControls=(track:SequenceTrack)=>({
    destination:routing.destinations[track.kind]===track.id,
    follows:!routing.noFollow.has(track.id),
    canRoute:!doc?.clips.some(clip=>clip.trackId===track.id&&clip.content.kind==='scene-fade'),
    onDestination:()=>setRoutingState(current=>{
      const destinations={...current.routing.destinations};
      if(destinations[track.kind]===track.id)delete destinations[track.kind];else destinations[track.kind]=track.id;
      return {...current,routing:{...current.routing,destinations}};
    }),
    onFollow:()=>setRoutingState(current=>({...current,routing:{...current.routing,noFollow:toggleLock(current.routing.noFollow,track.id)}})),
  });
  const [followSelectionKey, setFollowSelectionKey] = useState<string | null>(null);
  const followSelection = followSelectionKey === targetKey;
  useEffect(()=>setFollowSelectionKey(null),[targetKey]);
  const [targetState, setTargetState] = useState<{ key: string; overrides: TargetOverrides }>({ key: targetKey, overrides: NO_TARGET_OVERRIDES });
  const storedTargets = targetState.key === targetKey ? targetState.overrides : NO_TARGET_OVERRIDES;
  // 案件・文書が替わったら state の中身も捨てる（戻っても既定から）。入れ直した後は key が一致するので条件は偽になり、輪にならない
  if (targetState.key !== targetKey) setTargetState({ key: targetKey, overrides: NO_TARGET_OVERRIDES });
  const setTargetOverrides = useCallback((update: (current: TargetOverrides) => TargetOverrides) => setTargetState(current => {
    const base = current.key === targetKey ? current.overrides : NO_TARGET_OVERRIDES, overrides = update(base);
    return overrides === base && current.key === targetKey ? current : { key: targetKey, overrides };
  }), [targetKey]);
  // 消えた段の差分は外す（段の削除を ⌘Z で戻すと既定から）。描画中に直す: 効果で外すと、React が「props・state・context が変わっていない」と見た再描画（文書の差し替えが React の状態を通らない時＝試験の差し替えモック）では、依存だけ更新して効果を走らせないため、差分が残る。本物のセッションは状態を通るので効果でも動くが、描画中の補正はどちらでも正しい
  const prunedTargets = soloTracks ? liveTargetOverrides(soloTracks, storedTargets) : storedTargets;
  if (prunedTargets !== storedTargets) setTargetState({ key: targetKey, overrides: prunedTargets });
  const targetOverrides = prunedTargets;
  const targets = useMemo(() => (doc ? resolveTargets(doc, targetOverrides) : NO_TARGETS), [doc, targetOverrides]);
  const toggleTargetTrack = useCallback((trackId: string) => { if (doc) setTargetOverrides(current => toggleTarget(doc, current, trackId)); }, [doc, setTargetOverrides]);
  /** 段のロック（設計 §4(b)(d)）。画面の状態で保存しない（§7-3 確定）。対象と同じ鍵で案件・文書と組にし、替わった最初の描画から空。消えた段は描画中に外す。タブ・配置を替えても残す（U9）。 */
  const [lockState, setLockState] = useState<{ key: string; locks: TrackLocks }>({ key: targetKey, locks: NO_LOCKS });
  const storedLocks = lockState.key === targetKey ? lockState.locks : NO_LOCKS;
  if (lockState.key !== targetKey) setLockState({ key: targetKey, locks: NO_LOCKS });
  const prunedLocks = soloTracks ? liveLocks(soloTracks, storedLocks) : storedLocks;
  if (prunedLocks !== storedLocks) setLockState({ key: targetKey, locks: prunedLocks });
  /** 鍵を閉じた段のクリップと範囲だけ選択を外す。開けても選択は戻さない（設計 §4(b) 3c・H10-3）。 */
  const toggleLockTrack = useCallback((trackId: string) => {
    const locking = !prunedLocks.has(trackId);
    setLockState(current => ({ key: targetKey, locks: toggleLock(current.key === targetKey ? current.locks : NO_LOCKS, trackId) }));
    if (!locking || !doc) return;
    const onTrack = new Set(doc.clips.filter(c => c.trackId === trackId).map(c => c.id));
    setSelected(ids => ids.some(id => onTrack.has(id)) ? ids.filter(id => !onTrack.has(id)) : ids);
    setRange(current => current?.trackId === trackId ? null : current);
  }, [targetKey, prunedLocks, doc]);
  /** 効く鍵: 追加の編集配置系の編集タブだけ（仕上げタブ・Harness の配置では空＝今どおり編集できる）。 */
  const activeLocks = timelineChrome !== 'harness' && mode === 'edit' ? prunedLocks : NO_LOCKS;
  lockedRef.current = activeLocks;
  /**
   * 畳み状態の書き込み口。追加の編集配置の間は畳み状態を保持するため書き換えない（素材の取り込み完了・体験の準備・「素材へ」などが
   * 開く操作を呼ぶ）。配置は描画ごとに ref へ入れるので、changeMode の後に呼ばれる非同期の経路でも現在の配置で判定できる。
   */
  trackRef.current = trackLayout;
  const setLeftHidden = useCallback((next: boolean) => { if (!trackRef.current) setLeftHiddenState(next); }, []);
  const setRightHidden = useCallback((next: boolean) => { if (!trackRef.current) setRightHiddenState(next); }, []);
  const narrow = isNarrow(shellSize.width);
  /**
   * F1: 1100px 未満（F12）は左カラムを自動でレールに畳む。ユーザーがその幅で開いた（leftPinned）ならそのまま。
   * 追加の編集配置では上下で独立した列を使い、素材も右パネルも畳まない
   * （保存した畳み状態 leftHidden / rightHidden は Harness 配置に戻すと効く）。
   */
  const leftCollapsed = !trackLayout && (leftHidden || (narrow && !leftPinned));
  const dockHidden = !trackLayout && rightHidden;
  /**
   * I-5: 左カラムを開く唯一の入口。1100px 未満では `leftHidden=false` だけでは開かない
   * （`narrow && !leftPinned` で畳まれたまま）ので、その幅では「ユーザーが開いた」印も立てる。
   * 素の `setLeftHidden(false)` を残さないこと（片側だけ立てる穴の再発防止）。
   */
  const openLeft = (tab?: typeof leftTab) => { setLeftHidden(false); if (narrow) setLeftPinned(true); if (tab) setLeftTab(tab); };
  /** F9（2026-11-30 の添削）: プログラムと素材プレビューは窓の広さに関わらずタブで 1 枚（旧: 1440px 未満だけ）。 */
  const compactMonitors = trackLayout;
  const effectiveLeft = trackLayout ? trackLibraryWidth(shellSize.width, leftSize) : leftSize;
  const effectiveRight = rightColumnWidth(shellSize.width, rightSize, trackLayout);
  const effectiveBottom = timelineBottom({ windowHeight: shellSize.height || window.innerHeight, bottom: bottomAuto ? null : bottom, trackLayout });
  const view = useRef(initialView); view.current = { mode,tab,selected,activeCutId,frame,zoom,left,right,bottom,bottomAuto,inspectorOpen,leftHidden,rightHidden,ripple:rippleOn,leftPanelOrder };
  /** 書き残す見た目。再生中は frame が止まっているので、位置は入れ物の今の値（止まっている時は同じ値）。 */
  const currentView = () => ({ ...view.current, frame: playhead.get() });
  /** F1: 案件の一覧の「ホームですべて見る」。上の帯の家のボタン（NativeHeader の onHome）と同じ手順で離れる。 */
  const goHome=()=>{ if(session.busy||silenceBusy)return;void (async () => { if(navigation){await navigation.navigate(null);return;}if ((!doc||await session.save())&&await saveThumbnailForLeave()) window.location.assign('/'); })(); };
  const saveWorkspaceForLeave=async()=>{
    if(session.busy||silenceBusy)return false;
    player.current?.pause();
    // Failed loads and projects awaiting migration have no editing session to save.
    // Loaded documents must still flush drafts and successfully save before leaving.
    if(doc&&!await session.save())return false;
    return saveThumbnailForLeave();
  };
  useImperativeHandle(navigation?.beforeLeave,()=>async nextProjectId=>{
    if(!await saveWorkspaceForLeave())return false;
    writeNativeView(projectId,currentView());
    if(nextProjectId)tutorial.beforeNavigate(nextProjectId);
    // 保存が通って離れると決まってから書く（保存に失敗して留まる時は書かない）。ホームへ戻る時は消す。
    // 履歴は案件ごとの中身なので、次の案件へは持ち越さず前のタブで開く。
    if(carry)carry.current=nextProjectId?{leftTab,rightTab:rightTab==='history'?lastDockTab.current:rightTab,lastDockTab:lastDockTab.current}:null;
    // ホームへ戻る時は、AI タブを開いていたかをホームへ渡す（ホームでも AI の画面を開いたまま）。
    // 戻った先のホームでは、この案件を AI の対象にする。
    if(aiCarry)aiCarry.current=nextProjectId?NO_AI_CARRY:{open:rightTab==='ai'&&!dockHidden,target:projectId};
    return true;
  });
  useEffect(() => {
    const saveView = () => writeNativeView(projectId,currentView());
    window.addEventListener('pagehide',saveView); return () => { saveView(); window.removeEventListener('pagehide',saveView); };
  }, [projectId]);
  useEffect(() => {
    const timer = setTimeout(() => writeNativeView(projectId,currentView()),250); return () => clearTimeout(timer);
  }, [projectId,mode,tab,selected,activeCutId,frame,zoom,left,right,bottom,bottomAuto,inspectorOpen,leftHidden,rightHidden,rippleOn,leftPanelOrder]);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [sourceMonitor, setSourceMonitor] = useState<{projectId: string; assetId?: string; active: EditMonitor; match?: {seconds:number}}>();
  const monitorState = sourceMonitor?.projectId === projectId ? sourceMonitor : undefined;
  const [waveformsReleased,setWaveformsReleased] = useState(false);
  const beforeFirstPicture = !firstPicture && !!doc?.sequenceEndFrame;
  const waveformsHeld = beforeFirstPicture && !waveformsReleased && !!doc?.clips.some(clip => clip.content.kind !== 'audio')
    && !(compactMonitors && monitorState?.active === 'source');
  useEffect(() => {
    if (!beforeFirstPicture || waveformsReleased) return;
    if (!waveformsHeld) { setWaveformsReleased(true); return; }
    // A stalled renderer must not keep the waveform waiting for its own timeout.
    const fallback = window.setTimeout(() => setWaveformsReleased(true), 2500);
    return () => window.clearTimeout(fallback);
  }, [beforeFirstPicture, waveformsHeld, waveformsReleased, projectId]);
  const selectMonitor = (active: EditMonitor) => {
    if (active === 'program') pauseSourceMonitor();
    else player.current?.pause();
    setSourceMonitor({projectId, assetId: monitorState?.assetId, active});
  };
  const audition = useAssetAudition();
  const [materialView,setMaterialView] = useState<'list'|'icons'>('list');
  const [materialSort,setMaterialSort] = useState<MaterialSort|null>(null);
  const [materialQuery,setMaterialQuery]=useState('');
  const [materialType,setMaterialType]=useState<MaterialType|''>('');
  const [materialFiltersOpen,setMaterialFiltersOpen]=useState(false);
  const [materialColumnOrder,setMaterialColumns]=useState<readonly MaterialColumn[]>(MATERIAL_DETAIL_COLUMNS);
  const [legacyMaterialColumns,setLegacyMaterialColumns]=useState<readonly MaterialColumn[]>(MATERIAL_COLUMNS);
  const [movingColumn,setMovingColumn]=useState<MaterialColumn>('name');
  const [imageSizes,setImageSizes]=useState<ReadonlyMap<string,MaterialSize>>(()=>new Map());
  const clearMaterialFilter=()=>{setMaterialQuery('');setMaterialType('');};
  const [materialSource,setMaterialSourceState]=useState<'project'|'library'>(readMaterialSource);
  const folderShortcutPending=useRef(false);
  const openNewMaterialFolder=useCallback(()=>{
    const button=window.document.querySelector<HTMLButtonElement>('#native-panel-materials:not([hidden]) [data-native-create-folder]');
    if(!button)return false;
    button.click();
    return true;
  },[]);
  useLayoutEffect(()=>{
    if(!folderShortcutPending.current||leftTab!=='materials'||materialSource!=='project'||!doc||!trackLayout)return;
    folderShortcutPending.current=false;
    openNewMaterialFolder();
  },[leftTab,materialSource,doc,trackLayout,openNewMaterialFolder]);
  const library = useLibraryListing(leftTab==='materials'&&materialSource==='library');
  const [librarySave,setLibrarySave]=useState<{asset:SequenceAsset;kind:'se'|'bgm'|'image'}|null>(null);
  const setMaterialSource=(value:'project'|'library')=>{setMaterialSourceState(value);try{localStorage.setItem(MATERIAL_SOURCE_KEY,value);}catch{/* 記憶できなくても切り替えは有効 */}};
  // 「外した素材」の枠は素材のゴミ箱（useNativeMaterialTrash の unplaced）がサーバーの登録済みの素材から作る。
  useEffect(() => { audition.stop(); }, [projectId, audition.stop]);
  const [notice, setNotice] = useState<string | null>(null), [legacyChanged, setLegacyChanged] = useState(false), [speechId, setSpeechId] = useState('');
  const [timelineNoticeReset,setTimelineNoticeReset]=useState(0);
  // 編集の開始ごとに前の知らせを片付けるのは追加の編集配置の編集タブだけ。Harness 配置と仕上げタブは、第 3 段 d の前と同じ時機にだけ知らせが消える
  const beginManualEdit=()=>{if(!trackLayout||mode!=='edit')return;setTimelineNoticeReset(value=>value+1);setNotice(null);};
  // 成功の知らせ（ロック中の段を残して編集しました）は、キーでもマウスでもタイムラインの帯の 1 か所だけに出す（通知センターには出さない）
  const [keptNotice,setKeptNotice]=useState<{text:string;serial:number}|null>(null);
  const showKept=(text:string)=>setKeptNotice(current=>({text,serial:(current?.serial??0)+1}));
  // AI の編集が始まった時も、前の知らせを片付ける（追加の編集配置の編集タブだけ。beginManualEdit が絞る）
  useEffect(()=>{if(agent.busy)beginManualEdit();},[agent.busy]);
  // 適用外の道（取り消し・やり直し・無音カット・AI・全文の取り直し）でロック中の段が変わったら知らせる（設計 §4(b)・U16）。共通の検査を通った命令は段を変えないので鳴らない。同じ文書・同じ鍵の間だけ比べる
  const lockWatch = useRef<{ doc: SequenceDocument | undefined; locks: TrackLocks }>({ doc: undefined, locks: NO_LOCKS });
  useEffect(() => {
    const previous = lockWatch.current; lockWatch.current = { doc, locks: activeLocks };
    if (!doc || !previous.doc || previous.doc === doc || previous.doc.id !== doc.id) return;
    // 文書が変わった時は、整理される前（直前）の鍵で比べる。消えた段は prunedLocks が描画中に鍵から外すので、今の鍵だけで比べると、消えた段も同時に変わったほかの段も数えそこなう。
    // 利用者が同時に開けた鍵は数えない（直前の鍵のうち、今も鍵が掛かっているか、文書から消えた段だけ）。鍵だけが変わった時（文書が同じ）は上で抜ける。
    const watched = previous.locks === activeLocks ? activeLocks : new Set([...previous.locks].filter(id => activeLocks.has(id) || !doc.tracks.some(t => t.id === id)));
    const names = changedLockedTracks(previous.doc, doc, watched);
    if (names.length) setNotice(lockedChangedAfterNotice(names));
  }, [doc, activeLocks]);
  // 共通の検査で止めた知らせ（保存のエラーではない）。次の操作が始まって useNativeSession が消したら、この帯からも消す。
  const lockNoticeShown = useRef<string | null>(null);
  useEffect(() => {
    const message = nativeSession.lockNotice?.message ?? null;
    if (message) { lockNoticeShown.current = message; setNotice(message); }
    else if (lockNoticeShown.current !== null) { const shown = lockNoticeShown.current; lockNoticeShown.current = null; setNotice(current => current === shown ? null : current); }
  }, [nativeSession.lockNotice]);
  useEffect(()=>{if(notice)notifications.add({severity:'info',source:'編集画面',message:notice,revision:doc?.revision});},[notice,notifications.add]);
  const [exportBusy,setExportBusy]=useState(false);
  const videoExport=useRef<NativeExportHandle>(null);
  // 別のウィンドウで変えたキー設定も storage イベントで読み直す（後から保存した側が相手の変更を消さない）
  const keymapState = useKeymapPrefs();
  useEffect(() => { if (keymapState.repaired) notifications.add({ severity: 'info', source: 'ショートカット', message: '保存されていたショートカットの一部を読めなかったため、その部分を初期値に戻しました。' }); }, []); // 起動時 1 回
  const setKeymapPrefs = useCallback((prefs: KeymapPrefs) => { saveKeymapPrefs(prefs); }, []);
  const [keymapEditorOpen, setKeymapEditorOpen] = useState(false);
  const keymap = useMemo(() => resolveFor(keymapState.prefs, mode, editStyle, {editNotes:editNotesEnabled,markers:markersEnabled}), [keymapState.prefs, mode, editStyle, editNotesEnabled, markersEnabled]);
  const timelineAddMenu = useRef<TimelineAddMenuHandle>(null);
  // 工具のヒントと読み上げには、現在のショートカット割り当てを使う。
  const toolItems = useMemo(() => toolsFor(mode, editStyle).map(value => {
    const item = TOOL_ITEMS[value];
    const action = TOOL_ACTIONS[value];
    const k = keyLabel(keymap, action);
    return {value, label:item.label, name:item.name, shortcut:ariaFor(keymap, action), menuShortcut:contextMenuShortcut(keymap, action),
      tip:k ? `${item.name} ${k}` : item.name};
  }), [keymap, mode, editStyle]);
  // 追加の編集配置の工具（詰めて調整・つなぎ目を動かす）は編集タブだけ。使えないタブ・配置へ移ったら選択に戻す。
  useEffect(() => { if (!toolsFor(mode, editStyle).includes(tool)) setTool('select'); }, [mode, editStyle, tool]);
  // 隙間の選択も追加の編集配置の編集タブだけ。ほかのタブ・配置の ⌫ は隙間を「なぞった範囲」として全トラックから詰めてしまう（確認を通らない）
  useEffect(() => { if (!trackLayout) setRange(current => current?.gap ? null : current); }, [trackLayout]);
  const [shortcutsOpen, setShortcutsOpen] = useState(false), [toast, setToastState] = useState<{ id: number; message: string } | null>(null);
  // M-3: 同一文言を続けて出してもタイマーが数え直されるよう、毎回新しい id を振る。
  const toastId = useRef(0);
  const setToast = useCallback((message: string | null) => { setToastState(message === null ? null : { id: ++toastId.current, message }); }, []);
  // サムネの書き出しはサムネ画面の外で見張る（書き出し中に動画のモードへ戻っても、終わったら知らせる）。
  const thumbnailExport = useThumbnailExport({ projectId, session: thumbnail, flush: flushThumbnail, onToast: setToast });
  /** 画面を離れる前にサムネの入力を確定して保存する。失敗したら編集を残して離れない（受け入れ 11）。 */
  const saveThumbnailForLeave=async()=>{
    if(!thumbnail.readCurrent())return true;
    if(await saveThumbnail())return true;
    setNotice('サムネを保存できなかったため、移動を止めました。サムネの編集はそのまま残っています。');
    return false;
  };
  const [prefs,setPrefsState]=useState(loadEditorPrefs);
  // 設定の全画面（O1）。⌘, と openSettings()（帯の歯車・⌘K・「…」）で開く。setSettingsOpen は今までの呼び方のまま使える。
  const settingsPage=useSettingsPage(),settingsOpen=settingsPage.open,setSettingsOpen=settingsPage.setOpen;
  // 設定から現行UIのヘルプ（チュートリアル図鑑）を開く。
  const [helpTopic,setHelpTopic]=useState<string | null>(null);
  useSettingsShortcut(()=>setSettingsOpen(true));
  const helpOpener=useRef<HTMLElement>();
  const openHelp=(topicId?:string)=>{
    const opener=document.activeElement;
    helpOpener.current=topicId && opener instanceof HTMLElement ? opener : undefined;
    setHelpTopic(topicId ?? '');
  };
  const setPrefs=(next:EditorPrefs)=>{setPrefsState(next);saveEditorPrefs(next);};
  useEffect(()=>{document.documentElement.toggleAttribute('data-reduce-motion',prefs.reduceMotion);return()=>document.documentElement.removeAttribute('data-reduce-motion');},[prefs.reduceMotion]);
  useEffect(()=>{configureUiSound(prefs.sound);},[prefs.sound]);
  const cutSource=useCutSourcePreview({projectId,sessionId:session.state?.sessionId,document:doc??null,mode,activeCutId,player,prepare:flushViewInputs,readDocument:()=>nativeSession.readCurrent()?.document??null,onError:setNotice,onProgramFrame:programFrame});
  const [inclusive,setInclusive]=useState<(ReturnType<typeof cutInclusivePreview>&{source:SequenceDocument;sessionId:string;initialFrame:number})|null>(null);
  const [inclusiveFrame,setInclusiveFrame]=useState(0);
  const inclusiveActive=inclusive&&inclusive.source.id===doc?.id&&inclusive.source.revision===doc?.revision&&inclusive.sessionId===session.state?.sessionId&&mode==='finish'?inclusive:null;
  useEffect(()=>{if(inclusive&&!inclusiveActive)setInclusive(null);},[inclusive,inclusiveActive]);
  // 素材・BGM の試し差し替え。案件・セッション・文書 id・版が変わればフックが解除して知らせる。
  const trialSwap=useTrialSwap({current:{projectId,sessionId:session.state?.sessionId,document:doc},executeAt:nativeSession.executeAt,refresh:nativeSession.refreshStatus,onNotice:message=>{player.current?.pause();setNotice(message);}});
  const trial=trialSwap.trial,editLocked=session.busy||!!trial;
  const placementUndoReady=!!session.state && connection.readySnapshot?.projectId===projectId &&
    connection.readySnapshot.revision===sequenceEditorRevision(session.state.sessionId,session.state.document.revision) &&
    !editLocked && !deferExternal && !switchingProject && !preparingSave && !session.state.dirty && !session.state.externalChange;
  const undoAvailable=useRef(false);
  undoAvailable.current=placementUndoReady;
  const preparePlacementUndo=async()=>{
    const epoch=saveEpoch.current;
    const ready=()=>{
      const live=nativeSession.readCurrent();
      return epoch===saveEpoch.current && undoAvailable.current && !trialSwap.readTrial() && !isAgentEditBlocked() &&
        !!live && !live.dirty && !live.externalChange && connection.readySnapshot?.revision===sequenceEditorRevision(live.sessionId,live.document.revision);
    };
    return ready() && await flushViewInputs() && ready();
  };
  const followedFrame = useRef<number | null>(null);
  // 再生中は frame が止まったままなので、入れ物の位置が変わるたびに同じ判定を走らせる（選ぶ物が変わった時だけ描き直す）。
  const followPlayheadSelection = useRef<(at: number) => void>(() => {});
  followPlayheadSelection.current = (at: number) => {
    if (!doc || !followSelection || !trackLayout || mode !== 'edit' || thumbnailOpen) {
      followedFrame.current = null;
      return;
    }
    if (followedFrame.current === at || timelineDragging || manipulationBusy || inspectorDraft || captionDraft ||
        range || editLocked || cutSource.active || silencePreview || switchingProject) return;
    followedFrame.current = at;
    const ids = playheadSelection(doc,at,targets,targetOverrides,activeLocks,linkedSelection);
    const locked = new Set(doc.clips.filter(clip=>activeLocks.has(clip.trackId)).map(clip=>clip.id));
    const next = expandEditGroups(doc,ids).filter(id=>!locked.has(id));
    setSelected(previous=>previous.length === next.length && previous.every((id,index)=>id === next[index]) ? previous : next);
  };
  useEffect(() => { followPlayheadSelection.current(frame); },
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 本体は followPlayheadSelection（毎回の描画の値）。走らせる契機は前と同じ
  [doc,followSelection,trackLayout,mode,thumbnailOpen,frame,timelineDragging,manipulationBusy,inspectorDraft,captionDraft,
    range,editLocked,cutSource.active,silencePreview,switchingProject,targets,targetOverrides,activeLocks,linkedSelection]);
  useEffect(() => playhead.subscribe(() => { if (playhead.isPlaying()) followPlayheadSelection.current(playhead.get()); }), [playhead]);
  const [unlinkedTrim,setUnlinkedTrim]=useState(false);
  const unlinkedTrimEligible=mode==='edit'&&trackLayout&&!trial&&!cutSource.active&&!silencePreview&&!inclusiveActive&&!switchingProject;
  useLayoutEffect(()=>{setUnlinkedTrim(false);},[projectId,session.state?.sessionId,doc?.id,mode,trackLayout,!!trial,!!cutSource.active,!!silencePreview,!!inclusiveActive,switchingProject]);
  /** プレビューへ渡すソロ。効かない所では空。無音カットの試聴・試し差し替えは編集中のタイムラインとは別の中身を聞く場面なので、聞く対象の音が欠けないよう外す。 */
  const previewSolo = soloActive && !silencePreview && !trial ? liveSolo : NO_SOLO;
  const imports=useImportBatches(projectId,{ready:!!doc&&!trial&&!switchingProject,confirm:(batchId,skipFailed)=>nativeSession.confirmImport(batchId,skipFailed),
    onPlaced:batch=>{const message=audioOnlyNotice(batch);if(message)setNotice(message);}});
  // フォルダから作った案件などの「素材欄に入れる」取り込みは、素材の欄を開いて見せる（既定の欄のままだと取り込めていないように見える）。
  const openMaterialBatches=imports.batches.filter(batch=>batch.placement==='materials').map(batch=>batch.batchId).join(',');
  useEffect(()=>{if(openMaterialBatches)setLeftTab('materials');},[openMaterialBatches]);
  const importFramesNow=useMemo(()=>doc?imports.frames(doc):[],[doc,imports.frames]),importUnplaced=useMemo(()=>doc?imports.unplaced(doc):[],[doc,imports.unplaced]);
  const cancelImport=(batchId:string)=>{void imports.cancel(batchId).then(message=>{if(message)setNotice(message);});};
  // 開いた時に確定を促す（設計 §1）: 案件を開いて最初に一覧が届いた時、促す束（素材の欄に出す「準備済み・未配置」・失敗を含む束・確定の印があるのに文書に無い束）が
  // あれば、左の欄を素材タブへ1回だけ切り替える。以後（利用者がタブを選んだ後・開いている間に来た束）は切り替えない。自動確定の束（自分・ホーム・AI）は pending に入らない。
  const importPromptDecided=useRef<string|null>(null);
  // 開いた時の案内（遅い媒体）も同じ規則で、最初に案内が届いた時に1回だけ素材タブへ切り替える（2026-10-06 決定）。利用者がタブを選んだ後は切り替えない。
  // 案内は裏の照合が速さを測ってから届くので、取り込みの一覧（開いてすぐ届く）とは別に決める。
  const slowAdvicePrompted=useRef<string|null>(null);
  const chooseLeftTab=(tab:typeof leftTab)=>{if(!isTrackOnlyLeftTab(tab)){importPromptDecided.current=projectId;slowAdvicePrompted.current=projectId;}setLeftTab(tab);};
  const applyWorkspacePreset=async(arrangement:NativeWorkspaceArrangement)=>{
    if(switchingProject||session.busy||silenceBusy||!await flushViewInputs())return false;
    if(silenceOpen)closeSilence();
    setLeft(arrangement.left);setRight(arrangement.right);
    setBottom(arrangement.bottom);setBottomAuto(arrangement.bottomAuto);
    importPromptDecided.current=projectId;slowAdvicePrompted.current=projectId;
    setLeftTab(arrangement.leftTab);setTab(arrangement.tab);setMaterialSource(arrangement.materialSource);
    setLeftPanelOrder(arrangement.leftPanelOrder);
    if(arrangement.rightTab!=='ai')lastDockTab.current=arrangement.rightTab;
    setRightTab(arrangement.rightTab);
    return true;
  };
  // 追加の編集配置だけのタブは、Harness の配置へ替えたら開いたままにしない
  useLayoutEffect(()=>{if(!trackLayout&&isTrackOnlyLeftTab(leftTab))setLeftTab('projects');},[trackLayout,leftTab]);
  useEffect(()=>{importPromptDecided.current=null;slowAdvicePrompted.current=null;},[projectId]);   // 別の案件から戻った時も、開き直しとして判断し直す
  useEffect(()=>{
    if(!doc||switchingProject||!imports.listed||importPromptDecided.current===projectId)return;
    importPromptDecided.current=projectId;if(imports.pending.length||importUnplaced.length)setLeftTab('materials');
  },[doc,switchingProject,imports.listed,imports.pending,importUnplaced,projectId]);
  /** プレビューが読み込めなかった試し用文書。作り直す（候補・終わり方・始め直し）と別物になり、採用の無効も解ける。 */
  const [trialFailed,setTrialFailed]=useState<SequenceDocument|null>(null);
  const trialStartMode=useRef(mode);
  // 終了の条件（設計 §3-9）: 使用箇所の外のクリップを選ぶ・設定欄の別タブへ移る・編集モードを切り替える。採用中は採用の完了に任せる。
  // 選択が空になるだけでは終えない（タイムラインの空き部分を押して再生位置を動かしても試しは続き、帯の採用・戻すで抜ける）。
  // 続けるかどうかは、節の表示・開始の受付と同じ述語（trialSelectable）で決める。
  useEffect(()=>{
    if(!trial||trial.adopting||!doc)return;
    if(rightTab!=='properties'||mode!==trialStartMode.current||!trialSelectable(doc,selected,trial.result.clipIds)){player.current?.pause();trialSwap.revert();}
  },[trial,doc,selected,rightTab,mode,trialSwap.revert]);
  // 試せなかった理由は、選択が変わったら消す。
  const selectionKey=selected.join('\n');
  useEffect(()=>{trialSwap.clearError();},[selectionKey,trialSwap.clearError]);
  /**
   * I'-2: 再測定の契機を「箱の変化」（ResizeObserver）だけにすると、箱は同じで**中身だけが増える**
   * 状態変化で退避が発火しない。仕上げでカットを選ぶと「選択範囲を戻す」が現れて必要幅が約 110px
   * 増えるので、ツールバーの中身を決める state を依存にして同じ判定を回す。
   * `toolbarFitState.compact` も依存に入れる（退避・復帰の直後に、減った／戻った中身で測り直す）。
   * M-1: `zoom.toFixed(2)` の桁数が変わる（例: "1.00×"→"10.00×"）とズーム欄の幅が変わり必要幅も
   * 動くので、桁数が変わった時だけ再測定する（値そのものではなく `.length` を依存にして、
   * 小数第2位の変化のたびには測り直さない）。
   */
  useLayoutEffect(()=>{measureToolbar();},
    [measureToolbar,mode,cutRestoreSelected,range,selected.length,!!inclusiveActive,toolbarFitState.compact,zoom.toFixed(2).length]);
  const inclusivePoint=inclusiveActive?finishDisplayPoint(inclusiveActive.map,inclusiveFrame,'after'):null;
  const inclusiveMarker=inclusivePoint?.kind==='archived'?{entryId:inclusivePoint.entryId,localFrame:inclusivePoint.localFrame}:undefined;
  // 編集指示（仕上げ）。足す位置は仕上げの表示の換算を通し、カットした部分では足さない（設計「画面」）。
  const editNotes=useMemo(()=>doc&&editNotesEnabled&&mode==='finish'&&notesPart?notesPart.numbered(doc,noteDraft?.frame??null):{notes:[],draft:null},[doc,mode,editNotesEnabled,noteDraft?.frame]);
  const noteInsert=(at:number)=>notesPart!.insert({mode,inclusive:!!inclusiveActive,inclusivePoint:inclusivePoint??null,cutSourceActive:!!cutSource.active,
    frame:at,sequenceEndFrame:doc?.sequenceEndFrame??0});
  const openNoteDraft=async():Promise<EditNoteDraft|null>=>{
    if(mode!=='finish'||!editNotesEnabled||!notesPart||blockPositionInput())return null;
    player.current?.pause();
    if(!await flushViewInputs())return null;
    lastDockTab.current='notes';setRightTab('notes');setRightHidden(false);
    const insert=noteInsert(inclusiveActive?liveFrame():player.current?.frame()??liveFrame());
    if(!insert.ok){setNotice(insert.reason);return null;}
    // 書きかけがあれば、先に Enter と同じ処理で確定する。確定できない間は文を残し、新しい入力欄は開かない。
    const committed=await commitNoteDraft.current?.()??'moved';
    if(committed==='wait'){setNotice(notesPart.draftWait);return null;}
    if(committed==='failed'){const message=notesPart.draftFailed;setNotice(previous=>previous??message);return null;}
    if(blockPositionInput())return null;
    const draft={key:++noteDraftKey.current,frame:insert.frame};setNoteDraft(draft);return draft;
  };
  const commitNoteDraft=useRef<(()=>Promise<DraftCommitResult>)|null>(null);
  const registerNoteCommit=useCallback((commit:(()=>Promise<DraftCommitResult>)|null)=>{commitNoteDraft.current=commit;},[]);
  // 書きかけの確定を待つ間の二重押しは同じ結果を返す（key が 2 回進むと声の入力先が食い違う）。
  const openNoteDraftOnce=useOpenNoteDraft(openNoteDraft);
  const openNoteDraftRef=useRef(openNoteDraftOnce);openNoteDraftRef.current=openNoteDraftOnce;
  // 帯の仮の点を押したら入力欄へ焦点を移すだけ（移動も選択もしない）。
  const focusNoteDraft=()=>{lastDockTab.current='notes';setRightTab('notes');setRightHidden(false);
    requestAnimationFrame(()=>document.querySelector<HTMLInputElement>('#native-panel-notes .native-edit-notes-draft input')?.focus());};
  const pickEditNote=async(id:string)=>{
    const note=doc?.editNotes?.find(item=>item.id===id);if(!note)return;
    player.current?.pause();
    if(!await flushViewInputs())return;
    setSelectedNoteId(id);seekProgram(note.frame);lastDockTab.current='notes';setRightTab('notes');setRightHidden(false);
  };
  useEffect(()=>{if(mode!=='finish'||!editNotesEnabled){setNoteDraft(null);setRightTab(tab=>tab==='notes'?'properties':tab);lastDockTab.current=dockTabFor(lastDockTab.current,mode,editNotesEnabled);}},[mode,editNotesEnabled]);
  useEffect(()=>{setNoteDraft(null);setSelectedNoteId(null);},[projectId]);
  const toggleInclusive=async()=>{
    if(inclusiveActive){player.current?.pause();setInclusive(null);return;}
    if(!await flushViewInputs())return;
    const current=nativeSession.readCurrent();if(!current)return;
    try{
      const preview=cutInclusivePreview(current.document),at=finishLiveToDisplay(preview.map,liveFrame(),'before')??0;
      cutSource.stop();setInclusiveFrame(at);setInclusive({...preview,source:current.document,sessionId:current.sessionId,initialFrame:at});
    }catch(error){setNotice(error instanceof Error?error.message:String(error));}
  };
  /** 試しの切り替えの前に再生を止め、プレイヤーの実際の位置を次の表示へ引き継ぐ（設計 §3-3）。 */
  const holdTrialFrame=()=>{const at=player.current?.frame()??liveFrame();player.current?.pause();commitFrame(at);};
  /** 開始の処理中か。並んだ開始は後の方を捨てて知らせる（前の開始の確定を待つ間に2本目が走ると、同じ基準から別の試しが2つ作られる。設計 §5）。 */
  const trialStarting=useRef(false);
  const startTrial=async(clipId:string,assetId:string)=>{
    if(trialStarting.current){setNotice('操作が終わってから試してください');return;}
    trialStarting.current=true;
    try{await startTrialNow(clipId,assetId);}finally{trialStarting.current=false;}
  };
  const startTrialNow=async(clipId:string,assetId:string)=>{
    if(!await flushViewInputs())return;
    if(manipulationBusy||workBusy||preparingSave){setNotice('操作が終わってから試してください');return;}
    const current=nativeSession.readCurrent();if(!current)return;
    // 確認表示中のプレイヤーは本編と別の位置で動いているので、そのときは本編の位置（frame）から始める。
    const at=inclusiveActive||cutSource.active||silencePreview?liveFrame():player.current?.frame()??liveFrame();
    setInclusive(null);cutSource.stop();setSilencePreview(null);setInspectorVisual(null);player.current?.pause();
    // 初回の開始時だけ、再生位置が使用箇所の外なら使用箇所の先頭へ移す。自動では再生しない。
    const usage=trialUsage(current.document,clipId),inside=usage.some(clip=>at>=clip.startFrame&&at<clipEnd(clip));
    trialStartMode.current=mode;
    if(trialSwap.start({projectId,sessionId:current.sessionId,document:current.document},clipId,assetId))commitFrame(inside||!usage[0]?at:usage[0].startFrame);
  };
  const chooseTrial=(assetId:string)=>{if(!trial||trial.adopting)return;holdTrialFrame();trialSwap.choose(assetId);};
  const trialEndMode=(next:TrialEndMode)=>{if(!trial||trial.adopting)return;holdTrialFrame();trialSwap.setEndMode(next);};
  const revertTrial=()=>{if(!trial||trial.adopting)return;holdTrialFrame();trialSwap.revert();};
  const adoptTrial=()=>{if(!trial||trial.adopting)return;holdTrialFrame();void trialSwap.adopt();};
  const seekProgram=(at:number)=>{
    if(inclusiveActive){void player.current?.seek(finishLiveToDisplay(inclusiveActive.map,at,'after')??at);return;}
    cutSource.seekProgram(at);
  };
  const previewFrame=(at:number)=>{
    if(silencePreview){if(at>=silencePreview.end)player.current?.pause();return;}
    if(!inclusiveActive){cutSource.onFrame(at);return;}
    setInclusiveFrame(at);
    const point=finishDisplayPoint(inclusiveActive.map,at,'after');
    if(point?.kind==='live')commitFrame(point.frame);
    else if(point){const block=inclusiveActive.map.blocks.find(b=>b.kind==='archived'&&b.entryId===point.entryId);if(block?.kind==='archived')commitFrame(block.atFrame);}
  };
  /**
   * 「詰める」を今この操作に適用してよいか。トグルの disabled と NativeTimeline へ渡す値を
   * 同じ 1 式から出す（最終広域レビュー I-2）。確認モード・カット確認中はトグルが無効なのに
   * 挙動だけ ON のままだと、元素材を見比べている最中の端ドラッグが全トラックを詰めてしまう。
   * 記憶する値（`rippleOn`）とは分ける — 確認を抜ければ元の ON/OFF に戻る。
   */
  const rippleUsable=mode!=='review'&&!cutSource.active&&!inclusiveActive&&!silencePreview&&!trial;
  /** 詰めて調整の工具を選んでいるのに詰められない時の理由。端をつかませずに出す（黙ってふつうのトリムにしない）。 */
  const rippleUnavailable=tool==='ripple'&&!rippleUsable?cutSource.active?'元映像の試聴中は詰めて調整を使えません':silencePreview?'無音の確認中は詰めて調整を使えません':'今は詰めて調整を使えません':undefined;
  const showSilencePreview=(document:SequenceDocument|null,start=0,end=0)=>{player.current?.pause();silenceStarted.current=false;setSilencePreview(document?{document,start,end}:null);};
  const closeSilence=()=>{showSilencePreview(null);silenceReturnFocus.current=true;setSilenceOpen(false);};
  const fileInput = useRef<HTMLInputElement>(null), lutInput = useRef<HTMLInputElement>(null);
  const [referencePicker,setReferencePicker]=useState<SequenceAsset|'add'|null>(null),[mediaGeneration,setMediaGeneration]=useState(0);
  const referenceStatuses=useNativeReferenceStatus(projectId,doc?.assets,mediaGeneration,()=>setMediaGeneration(value=>value+1));
  // 照合中（checking）はエラーではないのでバナーに入れない（素材行に「確認中」だけ出す）。
  const unavailableReferences=(doc?.assets??[]).filter(asset=>referenceUnavailable(referenceStatuses[asset.id]));
  // 速いドライブへのコピー（設計 §6）。この画面で見ていた作業が終わったら知らせる。
  // 裏で接続が変わった素材は、作業の終わりにまとめて1回読み直す（プレビュー・タイムラインを作り直す）。再生中なら止まってから（再生を途中で切らない）。
  const [copyReload,setCopyReload]=useState<string|null>(null);
  const copyJobs=useMediaCopyJobs(projectId,()=>setCopyReload(projectId),job=>setToast(copySettledMessage(job)));
  useEffect(()=>{if(copyReload===null||playing)return;setCopyReload(null);if(copyReload===projectId)setMediaGeneration(value=>value+1);},[copyReload,playing,projectId]);
  // コピー先を選ぶ対象は選んだ時の案件と組で持つ（案件を切り替えたら、前の案件の対象で候補を調べない）
  const [copyRequest,setCopyRequest]=useState<{projectId:string;targets:CopyTargets}|null>(null);
  const copyTargets=copyRequest?.projectId===projectId?copyRequest.targets:null;
  const setCopyTargets=(targets:CopyTargets|null)=>setCopyRequest(targets&&{projectId,targets});
  // 開いた時の案内（設計 §1・§2）。このエディターがコピー中の素材と、今の文書に無い素材は出さない。
  // 追加時に「今回はこのまま」を選んだ素材は、この画面を閉じるまで開いた時の案内にも出さない（このページで判断待ちとして見た束の項目の選択だけを素材 ID へ引き継ぐ）。
  const slowAdvice=useSlowMediaAdvice(projectId,referenceStatuses,!!doc&&!switchingProject);
  const visibleAdvice=useMemo(()=>{
    const advice=slowAdvice.advice,targets=(advice?.targets??[]).filter(target=>!copyJobs.activeAssetIds.has(target.assetId)&&!!doc?.assets.some(asset=>asset.id===target.assetId));
    return advice&&targets.length?{...advice,targets,totalBytes:targets.reduce((sum,target)=>sum+target.sizeBytes,0),totalSeconds:targets.reduce((sum,target)=>sum+target.seconds,0)}:null;
  },[slowAdvice.advice,copyJobs.activeAssetIds,doc?.assets]);
  useEffect(()=>{
    if(!visibleAdvice||switchingProject||slowAdvicePrompted.current===projectId)return;
    slowAdvicePrompted.current=projectId;setLeftTab('materials');
  },[visibleAdvice,switchingProject,projectId]);
  const keepSlowOnce=slowAdvice.keepOnce;
  useEffect(()=>{
    // 引き継ぐのは、このページで判断待ち（decision 付き）として見た束だけ（ディスクに残る前のページの束は引き継がない＝読み直すと再び出る）。
    // 「今後この場所では出さない」はサーバが案内から外すので引き継がない（接続先が変われば再び出る）。切り替えた直後の描画に残る前の案件の束は使わない。
    const mine=imports.all.filter(batch=>batch.projectId===projectId);
    for(const batch of mine)if(batch.decision)noteAskedBatch(batch.projectId,batch.batchId);
    const ids=mine.filter(batch=>wasAskedBatch(batch.projectId,batch.batchId)).flatMap(batch=>batch.items.flatMap(item=>item.choice==='keep-once'&&item.assetId?[item.assetId]:[]));
    if(ids.length)keepSlowOnce(ids);
  },[imports.all,keepSlowOnce,projectId]);
  // 追加時のコピーで終わらなかった項目（残りを中止・失敗・結果不明）。同じ束に判断の案内が再び付いた時、前回のコピーが終わらなかったことを添える。
  const unfinishedCopies=useMemo(()=>new Set(copyJobs.jobs.filter(job=>job.mode==='add'&&job.state!=='running')
    .flatMap(job=>job.items.flatMap(item=>item.batchItem&&item.phase!=='done'?[`${item.batchItem.batchId}:${item.batchItem.itemId}`]:[]))),[copyJobs.jobs]);
  const [inspectorVisual,setInspectorVisual]=useState<(NativeVisualPreview&{projectId:string;sessionId:string;mediaGeneration:number})|null>(null);
  const visualPreview=inspectorVisual&&inspectorVisual.projectId===projectId&&inspectorVisual.sessionId===session.state?.sessionId
    &&inspectorVisual.documentId===doc?.id&&inspectorVisual.revision===doc?.revision&&inspectorVisual.mediaGeneration===mediaGeneration
    &&selected[0]===inspectorVisual.clipId&&rightTab==='properties'&&mode!=='review'&&!cutSource.active?inspectorVisual:null;
  const previewInspectorVisual=(clipId:string,visual:ClipVisual|null)=>{
    const current=nativeSession.readCurrent();
    if(!visual){setInspectorVisual(value=>value?.clipId===clipId?null:value);return;}
    if(!current||!doc||current.sessionId!==session.state?.sessionId||current.document.id!==doc.id||current.document.revision!==doc.revision
      ||agent.busy||cutWorking||boundaryWorking||nativeSession.busy&&inspectorSaving.current===0||selected[0]!==clipId||cutSource.active)return;
    setInspectorVisual({projectId,sessionId:current.sessionId,mediaGeneration,documentId:doc.id,revision:doc.revision,clipId,visual});
  };
  const referenceOwner=useRef({}),referencePending=useRef<object|null>(null);
  const closeReferencePicker=()=>{referenceOwner.current={};setReferencePicker(null);};
  const openReferencePicker=(target:SequenceAsset|'add')=>{referenceOwner.current={};setReferencePicker(target);};
  useEffect(()=>{referenceOwner.current={};return()=>{referenceOwner.current={};};},[projectId]);
  const wordStart = useRef<number | null>(null);
  const resize = usePanelResize();
  // 消えたクリップを選択から外す。何も消えていなければ同じ配列を返して再描画を起こさない（retainSelection）。
  useEffect(() => { if (doc) setSelected(ids => retainSelection(ids, doc.clips) as string[]); }, [doc?.revision]);
  useEffect(()=>{
    if(!doc)return;
    const ids=new Set(doc.cutArchive?.entries.map(entry=>entry.id)??[]),previous=cutSnapshot.current;
    const added=previous?.documentId===doc.id?[...ids].filter(id=>!previous.ids.has(id)):[];
    cutSnapshot.current={documentId:doc.id,ids,groups:doc.cutArchive?.groups?.map(group=>group.entryIds)??[]};
    setActiveCutId(current=>{
      const retained=current&&ids.has(current)?current:previous?.documentId===doc.id?previous.groups.find(group=>current&&group.includes(current))?.find(id=>ids.has(id)):null;
      return added.at(-1)??retained??null;
    });
  },[doc]);
  useEffect(() => {
    if (!doc) return;
    const controller = new AbortController();
    void nativeRequest<{ status: string }>(projectId, '/legacy-status', undefined, controller.signal).then(value => setLegacyChanged(value.status === 'changed')).catch(() => undefined);
    return () => controller.abort();
  }, [projectId, doc?.id]);
  const committedUnverified = () => nativeSession.committedUnverified?.() ?? false;
  // 直近に送った命令に鍵の範囲指定（残す段）があったか。核が何もしなかった時の特別な扱いは、これがある命令だけ。普通の命令は第 3 段 d の前と同じ後片付け
  const scopedRun = useRef(false);
  const noChange = () => (nativeSession.unchanged?.() ?? false) && scopedRun.current;
  // 失敗で終わった実行が「確定したが照合できなかった」か「保存形式の確認でやめた」か。この時、各入口は自分の失敗の文を出さない。
  const runEnd = (): RunEnd => committedUnverified() ? 'committed' : (nativeSession.declined?.() ?? false) ? 'declined' : null;
  const inspectorCommand = async (operation: NativeCommand, quiet?: (error: unknown) => boolean): Promise<boolean> => {
    // 編集操作の共通入口。各入口の止めに漏れがあっても、試し中（最新の状態を ref で読む）は送らずに知らせる（設計 §3-8）。
    beginManualEdit();
    if (trialSwap.readTrial()) { nativeSession.clearLockStop?.(); scopedRun.current = false; setNotice(TRIAL_LOCKED); return false; }
    if (operation.type !== 'switch-camera-angle' || cutSource.active) cutSource.stop(false);
    setInclusive(null); setNotice(null);
    scopedRun.current = operation.type !== 'undo' && operation.type !== 'redo' && ripplePreservedIds(operation).length > 0;
    // 既存の試験は execute が引数 1 個で呼ばれることを確かめているので、quiet がある時だけ第 2 引数を渡す。
    const ok = await (quiet ? session.execute(operation, quiet) : session.execute(operation));
    // 確定したが照合できなかった時も、範囲などは成功した時と同じに片付ける（もう一度押すと二重に詰まる）。呼び手へ返す値は失敗のまま
    if(ok&&noChange()){
      // 核が何もしなかった（版が進まない）時は、成功の知らせを出さず、範囲も外さない。詰める編集には理由を知らせる
      if(operation.type!=='undo'&&operation.type!=='redo'&&ripplePreservedIds(operation).length)setNotice(ALL_LOCKED_NOTICE);
    }
    else if(ok||committedUnverified()){
      if(operation.type !== 'set-track-enabled')setRange(null);
      if(ok&&doc&&operation.type!=='undo'&&operation.type!=='redo'){const notice=rippleSuccessNotice(doc,operation,lockedRef.current);if(notice)showKept(notice);}
    }
    return ok;
  };
  const propertyCommand=async(operation:NativeCommand):Promise<boolean>=>{
    beginManualEdit();
    inspectorSaving.current++;
    try{return await inspectorCommand(operation);}finally{inspectorSaving.current--;}
  };
  const flushEditInputs = async (): Promise<boolean> => {
    if(timeline.current&&!await timeline.current.flush())return false;
    if(player.current&&!await player.current.flushManipulation())return false;
    if(inspector.current&&!await inspector.current.flush())return false;
    if(captionPanel.current&&!await captionPanel.current.flush())return false;
    return true;
  };
  const command = async (operation: NativeCommand, quiet?: (error: unknown) => boolean): Promise<boolean> => {
    beginManualEdit();
    const plan=doc&&operation.type!=='undo'&&operation.type!=='redo'?scopedRipplePlan(doc,{command:operation},lockedRef.current):null;
    if(plan&&'notice' in plan){nativeSession.clearLockStop?.();setNotice(plan.notice);return false;}
    const planned=plan?.command??operation;
    if(!await flushEditInputs()){nativeSession.clearLockStop?.();return false;}
    const applied=await inspectorCommand(planned, quiet);
    // はじめてのチェックリスト（下端の帯）: 切る・文字を入れる操作が通ったら付ける。
    if(applied){const milestone=milestoneForCommand(planned,clipId=>TEXT_CLIP_KINDS.includes(doc?.clips.find(clip=>clip.id===clipId)?.content.kind??''));if(milestone)markMilestone(milestone);}
    return applied;
  };
  const [cameraSetup,setCameraSetup]=useState<{videos:SequenceClip[];audio:SequenceClip[]}|null>(null);
  const cameraPending=useRef(false);
  const cameraVideos=useMemo(()=>doc?.clips.filter(clip=>clip.cameraAngle)??[],[doc]);
  // 再生中もアングルの欄は今の位置で出す。描き直すのは、その位置のグループ・並ぶアングルが変わった時だけ（usePlayheadSelector）。
  const cameraKey=usePlayheadSelector(playhead,frame,at=>{
    const owner=cameraVideos.find(clip=>clip.startFrame<=at&&at<clipEnd(clip))?.cameraAngle?.groupId;
    return owner&&doc?`${owner}\n${cameraMembersAt(doc,owner,at).map(clip=>clip.id).join('\n')}`:'';
  });
  const cameraOwner=cameraKey?cameraKey.split('\n')[0]:undefined;
  const visibleCameras=useMemo(()=>{
    if(!doc||!cameraKey)return [];
    const ids=cameraKey.split('\n').slice(1);
    return ids.map(id=>doc.clips.find(clip=>clip.id===id)).filter((clip):clip is SequenceClip=>!!clip);
  },[doc,cameraKey]);
  const selectedCameras=doc&&trackLayout&&selected.length>=2?alignedCameras(doc,
    doc.clips.filter(clip=>selected.includes(clip.id)&&clip.content.kind==='video').map(clip=>clip.id)):null;
  function selectCameraAngle(angle:number){
    const live=nativeSession.readCurrent(),at=player.current?.frame()??liveFrame();
    const owner=live?.document.clips.find(clip=>clip.cameraAngle&&clip.startFrame<=at&&at<clipEnd(clip))?.cameraAngle?.groupId;
    if(!owner||!live||!isCameraAngleNumber(angle))return false;
    const candidates=cameraMembersAt(live.document,owner,at);
    if(!candidates.some(clip=>clip.cameraAngle?.number===angle))return false;
    if(editLocked||switchingProject||cameraPending.current||live.externalChange)return true;
    cameraPending.current=true;
    void command({type:'switch-camera-angle',groupId:owner,angle,frame:at}).finally(()=>{cameraPending.current=false;});
    return true;
  }
  const prepareCaption=async()=>{
    player.current?.pause();
    if(player.current&&!await player.current.flushManipulation())return false;
    return !inspector.current||await inspector.current.flush();
  };
  // 隙間の選択は追加の編集配置の消去（clear-selection）で詰める。ここ（なぞった範囲のカット）では扱わない
  const cut = () => { if (range?.gap) return; if (range && range.endFrame > range.startFrame) void command({ type: 'ripple-delete', startFrame: range.startFrame, endFrame: range.endFrame }).then(ok => { if ((ok && !noChange()) || committedUnverified()) seekProgram(range.startFrame); }); };
  const closeCommonGaps = async (edge?: GapEdge) => {
    if (blockPositionInput() || !sourceEditAvailable()) return;
    const readPlan = () => {
      const current = session.readCurrent();
      if (!current || current.externalChange) return null;
      const plan = edge ? planCloseEdgeGap(current.document, edge, lockedRef.current, marksRef.current) : planCloseGaps(current.document, lockedRef.current);
      if (plan && 'command' in plan) return plan;
      setToast(plan?.notice ?? (edge ? '選んだ端に詰められる余白がありません。' : '全トラックに共通する隙間がありません。'));
      return null;
    };
    // 拒否が分かっている端詰めのために、別の書きかけを確定しない。
    if (edge && !readPlan()) return;
    if (edge) edgeTrimPending.current = true;
    try {
      if (!await flushEditInputs() || (!edge && blockPositionInput()) || !sourceEditAvailable()) return;
      const plan = readPlan();
      if (!plan) return;
      const sentAt = navSeq.current;
      if ((await inspectorCommand(plan.command) || committedUnverified()) && navSeq.current === sentAt && plan.seekTo !== undefined) seekProgram(plan.seekTo);
    } finally {
      if (edge) edgeTrimPending.current = false;
    }
  };
  const addMarker = (text: string, at: number, marker?:EditNoteMarkerDetails) =>
    command({type:'add-edit-note',text,frame:at,at:new Date().toISOString(),marker:marker??{}});
  const trackEffect = (id: ActionId, scope?: EditActionScope) =>
    doc ? trackKeyEffect(id, { document: doc, frame: liveFrame(), selected, range, marks, zoom, minZoom, targetOverrides, locks: lockedRef.current, noFollow: routingRef.current?.noFollow, ...scope }) : null;
  /** 文書を変えない追加の編集配置の操作（印・移動・ズーム・対象）を当てる。当てたら true。 */
  const applyTrackView = (effect: ReturnType<typeof trackKeyEffect>, repeat = false): boolean => {
    if (effect?.kind === 'marks') {
      if (!blockPositionInput()) setMarks(effect.marks);
    }
    else if (effect?.kind === 'seek') { navSeq.current++; void player.current?.seek(effect.frame); }
    else if (effect?.kind === 'zoom') setZoom(effect.zoom);
    else if (effect?.kind === 'targets') { if (!repeat) setTargetOverrides(() => effect.overrides); } // 押しっぱなしの自動連打では切り替えない
    else if (effect?.kind === 'selection') selectLiveClips(effect.clipIds);
    else if (effect?.kind === 'fit') timeline.current?.fitZoom();
    else return false;
    return true;
  };
  const transferClips = (id: 'copy-clips' | 'cut-clips' | 'paste-clips' | 'insert-paste-clips' | 'duplicate-clips', scope?: EditActionScope): boolean => {
    if (!doc || switchingProject || session.state?.externalChange) return false;
    if (!scope && id === 'copy-clips' && window.getSelection()?.toString()) return false;
    const saved = clipboard.current;
    const paste = id === 'paste-clips' || id === 'insert-paste-clips';
    const clips = paste
      ? (saved?.projectId === projectId && saved.documentId === doc.id ? saved.clips : [])
      : selectedTransferClips(doc, scope?.selected ?? selected);
    if (!clips.length) {
      if (paste) setToast(COPY_CLIP_FIRST);
      return paste;
    }
    const snapshot = () => ({ projectId, documentId: doc.id, clips: structuredClone(clips), frame: scope?.frame ?? player.current?.frame?.() ?? liveFrame() });
    if (id === 'copy-clips') clipboard.current = snapshot();
    else if (id === 'cut-clips') {
      if (clips.some(clip => lockedRef.current.has(clip.trackId))) { setToast('切り取る前にトラックのロックを外してください。'); return true; }
      const payload = snapshot();
      void command({ type: 'delete', clipIds: clips.map(clip => clip.id), linked: false }).then(ok => {
        if (ok && !noChange()) { clipboard.current = payload; selectLiveClips([]); }
      });
    } else {
      const at = paste ? scope?.frame ?? player.current?.frame?.() ?? liveFrame() : Math.max(...clips.map(clipEnd));
      const plan = (id === 'insert-paste-clips' ? planInsertClipCopies : paste ? planOverwriteClipCopies : planClipCopies)(doc, clips, at, lockedRef.current, newId);
      if ('notice' in plan) setToast(plan.notice);
      else void command(plan.command).then(ok => {
        if (!ok || noChange()) return;
        selectLiveClips(plan.ids);
      });
    }
    return true;
  };
  const sourceEditAvailable = () => {
    if (mode === 'review') return false;
    if (trialSwap.readTrial()) { setNotice(TRIAL_LOCKED); return false; }
    if (session.busy || switchingProject || inclusiveActive) {
      setToast('処理中です。処理が終わってからもう一度操作してください。');
      return false;
    }
    return true;
  };
  const openClipGain = (ids: readonly string[] = selected) => {
    if (!doc || !sourceEditAvailable() || session.state?.externalChange) return;
    const audio = doc.clips.filter(clip => ids.includes(clip.id) && clip.content.kind === 'audio');
    if (!audio.length || audio.length > 50 || audio.some(clip=>lockedRef.current.has(clip.trackId))) {
      setToast('ロックされていない音声クリップを1〜50件選んでください。'); return;
    }
    setGainClipIds(audio.map(clip=>clip.id));
  };
  const saveClipGain = (value:number, relative:boolean) => {
    const current = session.readCurrent()?.document;
    if (!current || !sourceEditAvailable()) return Promise.resolve(false);
    const clips = current.clips.filter(clip=>gainClipIds.includes(clip.id));
    if (clips.length !== gainClipIds.length || clips.some(clip=>clip.content.kind!=='audio' || lockedRef.current.has(clip.trackId))) return Promise.resolve(false);
    const operation=planClipGain(clips,value,relative,lockedRef.current);
    return operation?command(operation):Promise.resolve(true);
  };
  const setBatchDuration = async (frames: number) => {
    const current = session.readCurrent();
    if (!current || current.externalChange || !sourceEditAvailable()) return false;
    try {
      const operation = planBatchDuration(current.document, durationClipIds, frames, lockedRef.current);
      return operation ? command(operation) : true;
    } catch (error) {
      setToast(error instanceof Error ? error.message : '長さを変更できません。');
      return false;
    }
  };
  const openClipSpeed = (id?: string) => {
    if (!doc || !sourceEditAvailable() || session.state?.externalChange) return;
    const clips = id ? doc.clips.filter(clip => clip.id === id) : doc.clips.filter(clip => selected.includes(clip.id));
    const clip = clips.find(item => item.content.kind === 'video') ?? clips[0];
    if (!clip || clips.some(item => item.id !== clip.id && (!clip.linkGroupId || item.linkGroupId !== clip.linkGroupId))) {
      setToast('速度を変えるクリップを1つ選んでください。'); return;
    }
    if (!clipSpeedEdit(doc, clip, lockedRef.current)) {
      setToast('このクリップの速度は変更できません。素材の種類とトラックのロックを確認してください。'); return;
    }
    setSpeedClipId(clip.id);
  };
  const applyAttributes=(fields:ClipAttribute[])=>{
    const current=session.readCurrent()?.document,saved=clipboard.current;
    if(!current||!attributeEdit||!sourceEditAvailable())return Promise.resolve(false);
    try{
      if(attributeEdit.remove){
        const operation=planAttributeRemoval(current,attributeEdit.ids,fields,lockedRef.current);
        if(!operation){setToast(NO_ATTRIBUTES_TO_RESET);return Promise.resolve(true);}
        return command(operation);
      }
      if(!saved||saved.documentId!==current.id||saved.projectId!==projectId)return Promise.resolve(false);
      return command(planAttributePaste(current,saved.clips,attributeEdit.ids,fields,lockedRef.current,player.current?.frame?.()??liveFrame(),saved.frame));
    }catch(error){setToast(error instanceof Error?error.message:'クリップの属性を変更できません。');return Promise.resolve(false);}
  };
  const updateEditGroup = (clipIds: string[], editGroupId: string | null) => {
    if (clipIds.length > 50) { setToast('一度にまとめるクリップを50個以下にしてください。'); return; }
    void command({type:'batch',commands:clipIds.map(clipId=>({type:'update-clip',clipId,patch:{editGroupId}}))});
  };
  const replaceClipMedia=(assetId:string,ids:readonly string[],sourceIn?:Rational)=>{
    const current=session.readCurrent()?.document;
    if(!current||!sourceEditAvailable()||referenceUnavailable(referenceStatuses[assetId]))return;
    try{void command(planReplaceClipMedia(current,ids,assetId,lockedRef.current,sourceIn));}
    catch(error){setToast(error instanceof Error?error.message:'素材を置き換えられません。');}
  };
  // 追加の編集配置の操作を実行する。追加の編集配置の操作でなければ false（従来の分岐へ進む）。
  function runTrackContext(id:TrackContextAction,scope?:EditActionScope){
    if(!doc||!sourceEditAvailable()||session.state?.externalChange||manipulationBusy)return;
    const ids=[...(scope?.selected??selected)];
    const clips=doc.clips.filter(clip=>ids.includes(clip.id));
    const first=clips[0], at=scope?.frame??player.current?.frame()??liveFrame();
    const focus=window.document.activeElement instanceof HTMLElement?window.document.activeElement:null;
    const trackId=focus?.closest<HTMLElement>('[data-native-track]')?.dataset.nativeTrack??first?.trackId;
    const track=doc.tracks.find(item=>item.id===trackId);
    const editable=clips.every(clip=>!lockedRef.current.has(clip.trackId));
    const selectedAsset=doc.assets.find(item=>item.id===assetPreview);
    switch(id){
      case 'rename-clip':
        if(first&&editable)setRenameClipId(first.id);
        break;
      case 'remove-clip-attributes':{
        const targets=expandEditGroups(doc,ids),items=doc.clips.filter(clip=>targets.includes(clip.id));
        if(items.every(clip=>!lockedRef.current.has(clip.trackId)&&!isCompoundGroupId(clip.editGroupId??''))){
          if(availableAttributeRemoval(items).length)setAttributeEdit({ids:targets,remove:true});
          else if(items.length)setToast(NO_ATTRIBUTES_TO_RESET);
        }
        break;
      }
      case 'replace-clip-from-material':
        if(editable&&clips.length&&(selectedAsset?.kind==='image'||selectedAsset?.kind==='media'))replaceClipMedia(selectedAsset.id,ids);
        break;
      case 'replace-clip-from-source-in':{
        const sourceIn=sourceTransport.current?.inPoint();
        if(sourceAsset?.kind==='media'&&sourceIn&&editable&&clips.length)replaceClipMedia(sourceAsset.id,ids,sourceIn);
        else if(editable&&clips.length)setToast('素材プレビューに開始点を設定してください。');
        break;
      }
      case 'unlink-clips':
        if(first?.linkGroupId&&editable)void command({type:'unlink',clipIds:ids});
        break;
      case 'compound-clip':
        if(editable&&ids.length>=2)updateEditGroup(ids,compoundGroupId(newId()));
        break;
      case 'unwrap-compound-clip':
        if(first?.editGroupId&&isCompoundGroupId(first.editGroupId)){
          const group=doc.clips.filter(clip=>clip.editGroupId===first.editGroupId);
          if(group.every(clip=>!lockedRef.current.has(clip.trackId)))updateEditGroup(group.map(clip=>clip.id),null);
        }
        break;
      case 'clip-speed-ramp':case 'reverse-clip':{
        const edit=first&&clipSpeedEdit(doc,first,lockedRef.current);
        if(!edit||(id==='clip-speed-ramp'?edit.rampReason:edit.reverseReason)||!first||!editable)break;
        if(id==='clip-speed-ramp')setRampClipId(first.id);
        else void command(edit.operation(edit.rate,!edit.reverse));
        break;
      }
      case 'hold-current-frame':case 'hold-clip-in':case 'hold-clip-out':case 'split-and-hold':case 'release-held-frame':
        if(first?.content.kind==='video'&&editable){
          const point=id==='release-held-frame'?null:id==='hold-clip-in'?'in':id==='hold-clip-out'?'out':at;
          try{void command(planFrameHold(doc,first.id,point,id==='split-and-hold'));}
          catch(error){setToast(error instanceof Error?error.message:'コマを静止できません。');}
        }
        break;
      case 'clip-label-menu':
        if(first){
          const row=Array.from(window.document.querySelectorAll<HTMLElement>('[data-native-clip-id]')).find(item=>item.dataset.nativeClipId===first.id);
          const box=row?.getBoundingClientRect();
          setContextMenu({point:{x:box?.left??innerWidth/2,y:box?.bottom??innerHeight/2},focus,target:{kind:'clip-label',id:first.id}});
        }
        break;
      case 'add-adjustment-layer':{
        const layer=planAdjustmentLayer(doc,at,newId);
        void command(layer.command).then(ok=>{if(ok)selectLiveClips([layer.clipId]);});
        break;
      }
      case 'create-camera-angles':
        if(selectedCameras){player.current?.pause();setCameraSetup(selectedCameras);}
        break;
      case 'create-reframed-copy':
        void flushViewInputs().then(ok=>{if(ok){player.current?.pause();setReframeOpen(true);}});
        break;
      case 'export-current-frame':
        void player.current?.saveStill?.();
        break;
      case 'add-video-track':case 'add-audio-track':
        addTrack(id==='add-video-track'?'visual':'audio');
        break;
      case 'remove-empty-track':
        if(track&&!lockedRef.current.has(track.id)&&!doc.clips.some(clip=>clip.trackId===track.id))void command({type:'remove-track',trackId:track.id});
        break;
      case 'track-lock-toggle':
        if(track)toggleLockTrack(track.id);
        break;
      case 'track-mix-dialog':
        if(track?.kind==='audio'&&!lockedRef.current.has(track.id))setTrackMixId(track.id);
        break;
      case 'audio-track-mute-toggle':
        if(track?.kind==='audio'&&!lockedRef.current.has(track.id))void command({type:'set-track-enabled',trackId:track.id,enabled:!track.enabled});
        break;
      case 'clip-gain-up':case 'clip-gain-down':
        try{
          const operation=planClipGain(clips,id==='clip-gain-up'?1:-1,true,lockedRef.current);
          if(operation)void command(operation);
        }catch(error){setToast(error instanceof Error?error.message:'音量を変更できません。');}
        break;
      case 'remove-selected-material':
        if(selectedAsset)void removeAsset(selectedAsset.id);
        break;
    }
  }
  const runTrack = (id: ActionId, repeat = false, scope?: EditActionScope): boolean => {
    const panel=PANEL_FOCUS[id];
    if (panel) {
      if (!repeat&&doc) {
        if (id==='focus-materials') {setMaterialSource('project');openLeft('materials');}
        if (id==='focus-source-monitor') selectMonitor('source');
        if (id==='focus-program-monitor') selectMonitor('program');
        requestAnimationFrame(()=>workspaceRoot.current?.querySelector<HTMLElement>(panel)?.focus({preventScroll:true}));
      }
      return true;
    }
    if (id==='select-at-playhead') {
      if (!repeat&&doc) {
        const at=scope?.frame??player.current?.frame?.()??liveFrame();
        const locks=lockedRef.current;
        selectLiveClips(playheadSelection(doc,at,targets,targetOverrides,locks,linkedSelection),locks);
      }
      return true;
    }
    if(isTrackContextAction(id)){
      if(!trackLayout||mode!=='edit')return false;
      if(!repeat)runTrackContext(id,scope);
      return true;
    }
    if (id === 'create-material-folder') {
      if (repeat || !doc || !sourceEditAvailable() || session.state?.externalChange) return true;
      if (!openNewMaterialFolder()) {
        folderShortcutPending.current=true;
        setMaterialSource('project');
        setLeftTab('materials');
      }
      return true;
    }
    if (!markersEnabled && isTrackMarkerAction(id)) return false;
    if (id === 'remove-marker-at-playhead') {
      if (repeat || !doc || !sourceEditAvailable() || session.state?.externalChange) return true;
      const at=player.current?.frame?.()??liveFrame();
      const marker=markerForShortcutRemoval(doc,at);
      if(marker?.kind==='ambiguous')setNotice('このコマに複数のマーカーや編集メモがあります。マーカーの一覧から選んでください。');
      if(marker?.kind==='unclassified')setNotice('このコマではマーカーと編集メモを見分けられません。マーカーのパネルで項目を確認し、削除ボタンを使ってください。');
      if(marker?.kind==='remove')void command({type:'remove-edit-note',noteId:marker.noteId});
      return true;
    }
    if (id === 'queue-video-export') {
      if (!repeat) videoExport.current?.queue();
      return true;
    }
    if (id === 'focus-effects' || id === 'focus-track-mixer') {
      if (!repeat) {
        const panel = id === 'focus-effects' ? 'native-panel-effects' : 'native-panel-mixer';
        const tab = window.document.querySelector<HTMLButtonElement>(`button[role="tab"][aria-controls="${panel}"]`);
        tab?.click();
        tab?.focus({preventScroll:true});
      }
      return true;
    }
    if (id === 'source-insert' || id === 'source-overwrite') {
      if (!repeat && sourceEditAvailable() && !sourceTransport.current?.place(id === 'source-insert' ? 'insert' : 'overwrite')) {
        setToast('素材プレビューで素材を開き、読み込みが終わってから操作してください。');
      }
      return true;
    }
    if (id === 'copy-clips' || id === 'cut-clips' || id === 'paste-clips' || id === 'insert-paste-clips' || id === 'duplicate-clips') return transferClips(id, scope);
    if (id === 'paste-clip-attributes' || id === 'group-clips' || id === 'ungroup-clips') {
      if (repeat || !doc || !sourceEditAvailable() || session.state?.externalChange || manipulationBusy) return true;
      const ids = expandEditGroups(doc, scope?.selected ?? selected);
      const clips = doc.clips.filter(clip => ids.includes(clip.id));
      if (!clips.length || clips.some(clip => lockedRef.current.has(clip.trackId))) return true;
      const groups = activeEditGroupIds(doc.clips);
      if (clips.some(clip => clip.editGroupId && groups.has(clip.editGroupId) && isCompoundGroupId(clip.editGroupId))) return true;
      if (id === 'paste-clip-attributes') {
        const saved = clipboard.current;
        if (saved?.projectId === projectId && saved.documentId === doc.id && availableAttributes(saved.clips, clips).length) {
          setAttributeEdit({ids});
        }
      } else if (id === 'group-clips' && clips.length >= 2) {
        updateEditGroup(ids, newId());
      } else if (id === 'ungroup-clips') {
        const groupedIds = clips.filter(clip => clip.editGroupId && groups.has(clip.editGroupId)).map(clip => clip.id);
        if (groupedIds.length) updateEditGroup(groupedIds, null);
      }
      return true;
    }
    if (id === 'add-marker') {
      const at = scope?.frame ?? player.current?.frame?.() ?? liveFrame();
      if (!doc || markerPending.current || switchingProject || session.state?.externalChange || at < 0 || at >= doc.sequenceEndFrame) return true;
      const notes = doc.editNotes ?? [];
      if (notes.some(note => note.frame === at) || notes.length >= MAX_EDIT_NOTES) openMarkersAt(at);
      else {
        markerPending.current = true;
        void addMarker('マーカー', at).finally(() => { markerPending.current = false; });
      }
      return true;
    }
    const effect = trackEffect(id, scope);
    if (!effect) return false;
    if (applyTrackView(effect, repeat)) return true;
    if (effect.kind === 'notice') {beginManualEdit();setNotice(effect.text);}
    // 転換・場面フェードに当たって断られた時は、サーバーの文言（原因・解除の案内・クリップ名）をそのまま通知にする。共有のエラー欄には書かない。
    else if (effect.kind === 'command') { const sentAt = navSeq.current;
      void command(effect.command, error => {
      if (typeof error !== 'object' || error === null || (error as { code?: unknown }).code !== 'TRANSITION_INTERSECTION') return false;
      setNotice((error as { message?: string }).message || '転換や場面フェードの途中ではこの操作はできません。転換・フェードの外で操作してください。'); return true; })
      .then(ok => { if (!ok && !committedUnverified()) return; if (ok && noChange()) return; if (effect.afterNotice && ok) showKept(effect.afterNotice); if (effect.clearMarks) setMarks(NO_MARKS); if (effect.seekTo !== undefined && navSeq.current === sentAt) seekProgram(effect.seekTo); }); }
    return true;
  };
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (thumbnailOpen) return; // サムネの操作は NativeThumbnailWorkspace が受ける
      const target = event.target as HTMLElement;
      if (event.defaultPrevented || isModalOpen() || document.querySelector('[role=dialog][aria-modal=true]') || event.isComposing
        || target.closest('input,textarea,select,[contenteditable=true],[role=dialog]')) return;
      const id = matchAction(event, keymap);
      if (id === null) return;
      const shuttle = SHUTTLE_ACTIONS[id];
      if (target.closest('.native-edit-source')) {
        if (shuttle) {
          shuttleCommand(shuttle.kind,shuttle.slow,event,sourceShuttleHeld.current,sourceTransport.current,prefs.shuttleMax);
          return;
        }
        if (sourceTransport.current?.keyAction(id,event.repeat)) {event.preventDefault();return;}
      }
      if(id.startsWith('camera-angle-')){
        if(mode==='edit'&&trackLayout&&(event.repeat?!!cameraOwner:selectCameraAngle(Number(id.at(-1)))))event.preventDefault();
        return;
      }
      if (id === 'help') { event.preventDefault(); setShortcutsOpen(true); return; }
      if (id === 'clip-speed-dialog') { event.preventDefault(); if (doc && !event.repeat) openClipSpeed(); return; }
      // 読み込み中（文書が無い間）は再生・編集のキーを受けない（送る相手の文書が無く、失敗の知らせだけが出るため）。
      if (!doc) return;
      if (id === 'open-text-add') {
        if (!target.closest('.native-timeline-panel') ||
          switchingProject || manipulationBusy || session.state?.externalChange || inclusiveActive || playing) return;
        if (!event.repeat && timelineAddMenu.current?.open()) event.preventDefault();
        return;
      }
      if (id === 'escape') { setRange(null); setSelected([]); setActiveCutId(null); return; }
      if (id === 'import-project-media') {
        event.preventDefault();
        if (!event.repeat && sourceEditAvailable()) {
          if (transfer) setToast('素材の取り込みが終わってから操作してください。');
          else { openLeft('materials'); setMaterialSource('project'); openReferencePicker('add'); }
        }
        return;
      }
      if (id === 'open-program-timecode') {
        event.preventDefault();
        if (!event.repeat) {
          if (compactMonitors && monitorState?.active === 'source') selectMonitor('program');
          player.current?.openTimecode?.();
        }
        return;
      }
      if (id === 'play-toggle') { event.preventDefault(); player.current?.toggle(); return; }
      const step = FRAME_STEPS[id];
      if (step !== undefined) { event.preventDefault(); navSeq.current++; player.current?.seekBy(step); return; }
      // I-3: トランスポートの title が約束する先頭 / 末尾。末尾はボタン（NativePreview の「末尾へ」）と同じ式に揃える。
      if (id === 'go-start' || id === 'go-end') { event.preventDefault(); navSeq.current++; void player.current?.seek(id === 'go-start' ? 0 : Math.max(0, (inclusiveActive?.document.sequenceEndFrame??doc?.sequenceEndFrame ?? 1) - 1)); return; }
      if (shuttle) { navSeq.current++; shuttleCommand(shuttle.kind, shuttle.slow, event, kHeld.current, player.current, prefs.shuttleMax); return; }
      // 仕上げの指示。文字の入力中は上で除いている。再生中なら止めて、今の位置で入力欄を開く。
      if (id === 'edit-note') { if (mode === 'finish' && editNotesEnabled) { event.preventDefault(); openNoteDraftRef.current(); } return; }
      if (mode === 'review') return;
      if (id === 'track-heights-expand' || id === 'track-heights-compact') {
        event.preventDefault();
        if (!event.repeat) setTrackTrackHeightOverride({height:id === 'track-heights-expand' ? TRACK_TRACK_HEIGHT_MAX : MIN_TRACK_HEIGHT});
        return;
      }
      if (id === 'clip-gain-dialog') {event.preventDefault(); if (!event.repeat) openClipGain(); return;}
      if (id === 'source-insert' || id === 'source-overwrite') {
        event.preventDefault(); runTrack(id, event.repeat); return;
      }
      if(inclusiveActive){
        if(!session.busy&&id==='delete'&&cutRestoreSelected&&!range&&!selected.length){event.preventDefault();void timeline.current?.restoreCut();}
        return;
      }
      // 文書を変えない追加の編集配置の操作（印・移動・ズーム）は、保存・AI 編集・命令の応答待ちの間も効かせる。
      // 下の門で捨てると、打ったつもりのイン点が無いまま後の : ; が先頭から消す。文書を変える操作は従来どおり下で止める。
      if (!TRACK_EDIT_ACTIONS.has(id) && applyTrackView(trackEffect(id), event.repeat)) { event.preventDefault(); return; }
      const action = ACTIONS.find(entry => entry.id === id);
      if (action?.tool === 'hand' || action?.tool === 'zoom') {
        event.preventDefault();
        setTool(action.tool);
        return;
      }
      if (session.busy) return;
      if (id === 'save') { event.preventDefault(); void session.save(); }
      // 試し中: 工具・スナップなど内容を変えないキーは通し、編集のキー（詰めるを含む）は止めて知らせる（設計 §3-8）。
      else if (trial && (id === 'undo' || id === 'redo' || id === 'split' || id === 'delete' || id === 'ripple-toggle')) { event.preventDefault(); setNotice(TRIAL_LOCKED); }
      else if (id === 'undo' || id === 'redo') { event.preventDefault(); void command({ type: id }); }
      else if (id === 'split' && selected.length) { event.preventDefault(); void command({ type: 'split', clipIds: selected, frame: liveFrame() }); }
      else if (id === 'delete') { event.preventDefault(); if (range) cut(); else if (selected.length) void command({ type: 'delete', clipIds: selected }); else if (mode==='finish'&&cutRestoreSelected) void timeline.current?.restoreCut(); }
      // 押しっぱなしの自動連打では編集しない（W の後は再生位置が次のクリップの頭になり、連打が後ろのクリップを 1 本ずつ消す）
      else if (event.repeat && TRACK_EDIT_ACTIONS.has(id)) event.preventDefault();
      else if (trial && TRACK_EDIT_ACTIONS.has(id)) { event.preventDefault(); setNotice(TRIAL_LOCKED); }
      else if (action?.tool) { event.preventDefault(); setTool(action.tool); }
      else if (runTrack(id, event.repeat)) event.preventDefault();
      else if (id === 'snap-toggle') { event.preventDefault(); setSnap(value => !value); }
      // 工具帯のトグルと同じ条件で止める（確認モードは上の早期 return、カット確認中はここ）。
      else if (id === 'ripple-toggle') { if (!cutSource.active) { event.preventDefault(); setRipple(value => !value); } }
    };
    const keyUp=(event:KeyboardEvent)=>{
      for (const state of [kHeld.current,sourceShuttleHeld.current])
        if (stopCodeReleased(event,state)||releases(event,keymap,'shuttle-stop')) shuttleBlur(state);
    };
    const blur=()=>{shuttleBlur(kHeld.current);shuttleBlur(sourceShuttleHeld.current);};
    window.addEventListener('keydown', key); window.addEventListener('keyup', keyUp); window.addEventListener('blur', blur);
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('keyup', keyUp); window.removeEventListener('blur', blur); };
  }, [frame, selected, range, session.busy, trial, session.execute, session.save,mode,cutRestoreSelected,prefs.shuttleMax,doc?.sequenceEndFrame,cutSource.active,inclusiveActive,thumbnailOpen,keymap,doc,cameraOwner,assetPreview,monitorState?.assetId,monitorState?.active,compactMonitors,narrow,marks,zoom,minZoom,targets,targetOverrides,setTargetOverrides,linkedSelection,switchingProject,session.state?.externalChange,transfer,manipulationBusy,playing]);
  const startResize = (event: PointerEvent<HTMLDivElement>, axis: 'left' | 'right' | 'bottom') => {
    const start = axis === 'bottom' ? event.clientY : event.clientX;
    const value = axis === 'left' ? leftSize : axis === 'right' ? rightSize : effectiveBottom;
    resize.start(event, move => {
      const delta = (axis === 'bottom' ? move.clientY : move.clientX) - start;
      if (axis === 'left') setLeft(Math.min(420, Math.max(minLeft, value + delta)));
      else if (axis === 'right') setRight(Math.min(460, Math.max(minRight, value - delta)));
      else { setBottomAuto(false); setBottom(Math.min(window.innerHeight * .6, Math.max(170, value - delta))); }
    });
  };
  const resizeProps = (axis: 'left' | 'right' | 'bottom') => ({ role: 'separator', tabIndex: 0, 'aria-label': `${axis === 'left' ? '素材' : axis === 'right' ? '設定' : 'タイムライン'}パネルのサイズ`,
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => startResize(event, axis), onPointerMove: resize.onPointerMove, onLostPointerCapture: resize.onLostPointerCapture,
    onKeyDown: (event: React.KeyboardEvent) => { if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      if (axis === 'left' && leftCollapsed || axis === 'right' && dockHidden) return;
      event.preventDefault();event.stopPropagation(); const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 20 : -20;
      if (axis === 'left') setLeft(Math.max(minLeft, Math.min(420, leftSize + delta)));
      else if (axis === 'right') setRight(Math.max(minRight, Math.min(460, rightSize - delta)));
      // 自動だった時だけ表示値から始め、以後は前の値へ積む。同一描画内に連続で来ても増分を落とさない（M-10）。
      else { const from = bottomAuto ? effectiveBottom : null; setBottomAuto(false); setBottom(value => Math.max(170, Math.min(window.innerHeight * .6, (from ?? value) - delta))); }
    } } });
  const fitPreviewPanels = () => {
    const box=document.querySelector('.native-workspace .native-preview-box');
    const image=document.querySelector('.native-workspace .native-preview-stage');
    if(!box||!image)return;
    // Use only horizontal letterboxing. Never crop or enlarge the image past its available height.
    const space=Math.max(0,box.getBoundingClientRect().width-image.getBoundingClientRect().width-24);
    const gains=fitPanelGains({space,narrow,leftCollapsed:leftCollapsed||trackLayout,rightHidden:dockHidden,leftSize,rightSize});
    setRight(rightSize+gains.right);setLeft(leftSize+gains.left);
  };
  const addTrack = (kind: 'visual' | 'audio') => { if (doc) void command({ type: 'add-track', track: { id: newId(), name: `${kind === 'visual' ? '映像' : '音声'}${doc.tracks.filter(t => t.kind === kind).length + 1}`, kind, enabled: true },...(kind==='visual'?{index:sceneFadeInsertionIndex(doc)}:{}) }); };
  const insertAsset = (assetId: string, at = liveFrame(), targetTrackId?: string,role?:'music'|'effect',targetKind?:'visual'|'audio') => {
    const doc=nativeSession.readCurrent()?.document;
    if (!doc) return;
    if (trial) { setNotice(TRIAL_LOCKED); return; }
    const asset = doc.assets.find(a => a.id === assetId); if (!asset || asset.kind === 'lut' || asset.kind === 'component') return;
    // 「再生位置に置く」・ダブルクリック・ドラッグは役割を渡さない。効果音タブの素材は効果音として置く（渡さないと
    // 音声だけの素材は BGM〔music・繰り返し〕になり、効果音の一覧から消えて BGM として扱われていた。2026-10-15）。
    // BGM タブの素材は従来どおり（役割を渡すと音量の初期値が -18dB に変わるため、ここでは足さない）。
    const placedRole = role ?? (materialTabOf(doc, asset) === 'se' ? 'effect' : undefined);
    // まだ何も置いていない案件（フォルダから素材だけ入れた案件）の最初の動画は、案件の fps・大きさを決める必要がある。
    // 書式の決定はサーバが組み立てる /main/append でしかできない（set-sequence-format は画面の編集命令で受けない）ので、そちらで置く（空なので位置は先頭）。
    if (!placedRole && isUninitializedSequence(doc) && videoSequenceFormat(asset) && (targetKind??doc.tracks.find(track => track.id === targetTrackId)?.kind) !== 'audio') { void appendMain([asset.id]); return; }
    const placed = buildMediaPlacement(doc, asset, at, targetTrackId, { ...(placedRole ? { role: placedRole } : {}), locked: lockedRef.current, ...(targetKind?{targetKind}:{}) }, newId);
    if ('error' in placed) { setToast(placed.error); return; }
    void command({ type: 'batch', commands: placed.commands }).then(ok => { if (ok) selectLiveClips([placed.selectId]); });
  };
  /** メインの末尾に順に並べる（設計 §1 ①②）。断られた理由（速度など）はそのまま知らせる。 */
  const appendMain=async(assetIds:string[]):Promise<boolean>=>{
    if(trialSwap.readTrial()){setNotice(TRIAL_LOCKED);return false;}
    const owner=importOwner.current;
    if(!assetIds.length||!await flushViewInputs()||owner!==importOwner.current)return false;
    // 共通の入口（inspectorCommand）と同じ手順: 入力の確定の後に試し中を最新の状態で判定し、送信前にカット元の再生と範囲の印を止める。
    if(trialSwap.readTrial()){setNotice(TRIAL_LOCKED);return false;}
    cutSource.stop(false);setInclusive(null);setNotice(null);
    const result=await session.appendToMain(assetIds);
    // 成功したら範囲の選択を解除する（共通の入口 command と同じ）。断られた時は理由を知らせ、選択は残す。
    if(owner===importOwner.current){if(result.ok)setRange(null);else setNotice(result.message);}
    return result.ok;
  };
  const placingKeys = useRef(new Set<string>());
  const [placingList, setPlacingList] = useState<string[]>([]);
  const placeLibrary = async (key: string, at = liveFrame(), trackId?: string,targetKind?:'visual'|'audio') => {
    if (trial) { setNotice(TRIAL_LOCKED); return; }
    if (editLocked || placingKeys.current.has(key)) return;
    const listing = library.listing; if (!listing?.ok) return;
    const target = findLibraryTarget(listing.catalog, key); if (!target) return;
    placingKeys.current.add(key); setPlacingList([...placingKeys.current]);
    try {
      // 共通の入口（command → inspectorCommand）と同じ手順: 入力の確定 → 試し中かの最新判定 → 送信 → 後始末。
      if (!await flushEditInputs()) return;
      if (trialSwap.readTrial()) { setNotice(TRIAL_LOCKED); return; }
      cutSource.stop(false); setInclusive(null); setNotice(null);
      const result = await nativeSession.placeFromLibrary(key, (doc, asset) => buildLibraryPlacement(doc, asset, target, at, trackId, newId, lockedRef.current,targetKind), () => trialSwap.readTrial() ? TRIAL_LOCKED : null);
      if (!result.ok) { if (result.message === TRIAL_LOCKED) setNotice(TRIAL_LOCKED); else setToast(result.message); return; }
      setRange(null);
      selectLiveClips([result.selectId]);
      if (target.kind === 'template') { setRightTab('properties'); setRightHidden(false); }
    } finally { placingKeys.current.delete(key); setPlacingList([...placingKeys.current]); }
  };
  const auditionLibrary = (key: string) => {
    const listing = library.listing; if (!listing?.ok) return;
    const item = listing.catalog.media.find(m => m.key === key); if (!item) return;
    player.current?.pause(); pauseSourceMonitor(); audition.toggle(item.key, libraryFileUrl(item.key, 'media'), item.kind === 'bgm' ? 'bgm' : 'se');
  };
  // 「案件から外す」＝ remove-asset（未参照のみ・Undo可・ファイルは残る）。
  // 参照が1件でもあれば送らず、場所を示して拒否する（設計 I）。
  // サーバー側も同じ判定を二重に行うが（remove-asset の実装は sequenceAssetReferences）、
  // command() は内部で失敗を捕まえて false を返すだけで例外を投げないため、
  // ここでの再拒否メッセージはサーバー到達前のプリチェック専用。サーバー拒否時は
  // 既存の通知バー（session.error、対象クリップ名つき）がそのまま表示される。
  const removeAsset = async (assetId: string) => {
    const current = nativeSession.readCurrent()?.document; if (!current) return;
    const usage = assetUsage(current, assetId);
    // R3-M6: 行動指示は参照の種類（place）ごとに assetUsage 側で出し分ける
    // （audio-fix-origin はタイムラインではなく補正の解除を案内する）。
    if (usage.count > 0) { setNotice(assetUsageNotice(usage)); return; }
    const ok = await command({ type: 'remove-asset', assetId });
    // 外した素材は doc.assets からすぐ消える（一覧の行も消える）。ゴミ箱ボタンは「外した素材」の枠に出る
    // （枠はサーバーの登録済みの素材のうち文書に無い物から作るので、開き直しても辿れる）。
    if (ok) setToast('素材を案件から外しました。ファイルは案件フォルダに残ります。');
  };
  const placeSource = async (asset: SequenceAsset | undefined, kind: SourceMonitorEdit, range: SourceMonitorRange) => {
    if (!sourceEditAvailable()) return false;
    const current = nativeSession.readCurrent()?.document;
    if (!current || !asset) return false;
    if (isUninitializedSequence(current) && videoSequenceFormat(asset)) {
      setToast('最初の動画はメインに追加して、案件の大きさとフレームレートを決めてください');
      return false;
    }
    try {
      const {at,notice,fitFrames}=sourcePlacementFrame(current,player.current?.frame?.()??liveFrame(),range,marks,kind);
      const plan = buildSourceMonitorEdit(current, asset, kind, {...range,at,fitFrames}, targets, lockedRef.current, newId,routingRef.current);
      const ok = await command(plan.command);
      if (ok) {selectLiveClips([plan.selectId]);if(notice)setToast(notice);}
      return ok;
    } catch (error) { setToast(error instanceof Error ? error.message : String(error)); return false; }
  };
  const contextItems = (target: ContextTarget): {label: string; items: readonly NativeContextMenuItem[]} | null => {
    if (!doc) return null;
    if (target.kind === 'program') return {label:'プログラムの操作', items:target.items};
    if (target.kind === 'source-marks') {
      const item = (action: 'mark-in' | 'mark-out', label: string): NativeContextMenuItem => {
        const chord = keymap.byAction.get(action)?.[0];
        const hint = chord && !contextMenuOwnsKey(baseOfChord(chord)) ? contextMenuShortcut(keymap, action) : undefined;
        return {
          label, ...hint,
          matchesShortcut: event => matchAction(event, keymap) === action,
          run: () => { sourceTransport.current?.keyAction(action,false); },
        };
      };
      return {label:'素材プレビューの操作', items:[item('mark-in','開始点を設定'),item('mark-out','終了点を設定')]};
    }
    const blocked = editLocked || switchingProject || manipulationBusy || !!inclusiveActive || !!session.state?.externalChange;
    const blockedReason=blocked?'処理が終わってから操作してください。':undefined;
    if(target.kind==='volume-key'){
      const clip=doc.clips.find(item=>item.id===target.id);
      const point=clip?.content.kind==='audio'?clip.content.volumeCurve?.find(item=>item.at===target.at):undefined;
      if(!clip||!point)return null;
      const disabledReason=blockedReason??(prunedLocks.has(clip.trackId)?'トラックのロックを外してください。':undefined);
      const interpolationItems=keyframeInterpolationMenu(point.interpolation??'linear',interpolation=>{
        const operation=volumePointCommand(clip,point.at,{...point,interpolation});
        if(operation)void command(operation);
      },!!disabledReason);
      return {label:'音量の次の点までの補間',items:[...interpolationItems,{
        label:'音量の点をすべて消す',divider:true,disabled:!!disabledReason,disabledReason,run:()=>{
          const latest=nativeSession.readCurrent()?.document.clips.find(item=>item.id===clip.id);
          if(latest?.content.kind!=='audio'||!latest.content.volumeCurve?.length||lockedRef.current.has(latest.trackId))return;
          const {volumeCurve,...content}=latest.content;
          void command({type:'update-clip',clipId:latest.id,patch:{content}});
        },
      }]};
    }
    if (target.kind === 'clip-label') {
      const clip = doc.clips.find(item => item.id === target.id);
      if (!clip) return null;
      const disabled = blocked || prunedLocks.has(clip.trackId);
      const assign = (labelColor: SequenceClip['labelColor'] | null) =>
        void command({type:'update-clip',clipId:clip.id,patch:{labelColor}});
      return {label:'クリップのラベル色',items:[
        ...CLIP_LABEL_COLOR_IDS.map(value => ({
          ...CLIP_LABEL_COLORS[value],radio:true,disabled,checked:clip.labelColor === value,run:() => assign(value),
        })),
        {label:'トラックの色に戻す',radio:true,disabled,checked:!clip.labelColor,divider:true,run:() => assign(null)},
      ]};
    }
    const liveClipboard = clipboard.current?.projectId === projectId && clipboard.current.documentId === doc.id
      && clipboard.current.clips.length > 0;
    const menuShortcut = (id: ActionId) => contextMenuShortcut(keymap, id);
    const action = (label: string, id: ActionId, scope: EditActionScope, disabled = blocked, showShortcut = true): NativeContextMenuItem =>
      ({label, disabled, ...(showShortcut ? menuShortcut(id) : {}), run: () => { runTrack(id, false, scope); }});
    const actionWithReason=(label:string,id:ActionId,scope:EditActionScope,reason:string|undefined,showShortcut=true):NativeContextMenuItem=>
      ({...action(label,id,scope,!!reason,showShortcut),disabledReason:reason});
    if (target.kind === 'clip') {
      const clip = doc.clips.find(item => item.id === target.id);
      if (!clip) return null;
      const linked = clip.linkGroupId ? doc.clips.filter(item => item.linkGroupId === clip.linkGroupId) : [];
      const group = linkedSelection ? linked.map(item => item.id) : [];
      const {ids,compound}=clipMenuSelection(doc,clip,selected,group);
      const readOnly = blocked || prunedLocks.has(clip.trackId) || !ids.length;
      const allEditable = ids.every(id => !prunedLocks.has(doc.clips.find(item => item.id === id)!.trackId));
      const lockReason='トラックのロックを外してください。';
      const editReason=blockedReason??(!ids.length?'編集するクリップを選んでください。':readOnly||!allEditable?lockReason:undefined);
      const scope = {selected:ids, range:null, frame:target.frame};
      const selectedClips=doc.clips.filter(item=>ids.includes(item.id));
      const canReset = availableAttributeRemoval(selectedClips).length > 0;
      const activeGroups=activeEditGroupIds(doc.clips);
      const grouped = doc.clips.filter(item => ids.includes(item.id) && item.editGroupId && activeGroups.has(item.editGroupId));
      const reverseEdit = clipSpeedEdit(doc,clip,prunedLocks);
      const medium=clip.content.kind==='video'||clip.content.kind==='audio'?clip.content:undefined;
      const mediaAssetId=medium?.assetId??(clip.content.kind==='image'?clip.content.assetId:undefined);
      const original=doc.assets.find(asset=>asset.id===mediaAssetId&&(asset.kind==='media'||asset.kind==='image'));
      const stream=original?.streams.find(item=>item.index===medium?.streamIndex);
      const matchReason=!stream?'元の素材が見つかりません。'
        : target.frame<clip.startFrame||target.frame>=clipEnd(clip)?'クリップの範囲内のコマを選んでください。':undefined;
      const matchSource=()=>{
        if (!original||!medium||!stream) return;
        const held=medium.kind==='video'?medium.heldSourceTime:undefined;
        const sample=timeNumber(held??mediaSourceSampleAt(clip,target.frame,doc.fps)), duration=timeNumber(stream.duration);
        const sourceFps=stream.kind==='video'?(stream.frameRate??doc.fps):doc.fps;
        const seconds=sample<duration?sample:medium.kind==='audio'&&medium.loop?sample%duration:Math.max(0,duration-1/timeNumber(sourceFps));
        openAssetPreview(original,{seconds});
      };
      // 押せる判定は描いた時の位置（再生中は上の usePlayheadSelector が判定の変わり目で描き直す）。静止する位置は押した時の今の位置。
      const holdAt=liveFrame(),canHold=clip.startFrame<=holdAt&&holdAt<clipEnd(clip);
      const holdReason=readOnly?editReason:!canHold?'再生位置をクリップの内側に移してください。':undefined;
      const hold=(at:FrameHoldPoint,split:boolean)=>{
        try { void command(planFrameHold(doc,clip.id,at,split)); }
        catch(error){setToast(error instanceof Error?error.message:'コマを静止できません。');}
      };
      if(compound.length){
        const compoundIds=compound.map(item=>item.id);
        const compoundScope={...scope,selected:compoundIds};
        const reason=blockedReason??(compound.some(item=>prunedLocks.has(item.trackId))?lockReason:undefined);
        return {label:'まとめクリップの操作',items:[
          actionWithReason('切り取る','cut-clips',compoundScope,reason),
          action('コピーする','copy-clips',compoundScope,switchingProject),
          actionWithReason('直後に複製する','duplicate-clips',compoundScope,reason),
          {...actionWithReason('隙間を残して削除','clear-selection',compoundScope,reason),divider:true},
          actionWithReason('後ろを詰めて削除','ripple-delete-selection',compoundScope,reason),
          {label:'まとめを解除する',divider:true,disabled:!!reason,disabledReason:reason,run:()=>updateEditGroup(compoundIds,null)},
        ]};
      }
      const chosenMaterial=doc.assets.find(item=>item.id===assetPreview&&(item.kind==='media'||item.kind==='image'));
      const reconnectReason='素材を接続し直してから置き換えてください。';
      const replaceReason=editReason??(!chosenMaterial?'素材一覧で置き換え先の素材を選んでください。'
        :referenceUnavailable(referenceStatuses[chosenMaterial.id])?reconnectReason:undefined);
      const replaceSourceReason=editReason??(sourceAsset?.kind!=='media'?'素材プレビューで映像か音声を開いてください。'
        :referenceUnavailable(referenceStatuses[sourceAsset.id])?reconnectReason
        :!sourceTransport.current?.inPoint()?'素材プレビューで開始点を設定してください。':undefined);
      const split=readOnly?null:trackEffect('add-edit',scope);
      const splitReason=readOnly?editReason
        :split?.kind==='command'?undefined:split?.kind==='notice'?split.text:'分割する位置をクリップの内側に置いてください。';
      const pasteAttributesReason=editReason??(!liveClipboard?COPY_CLIP_FIRST
        :!availableAttributes(clipboard.current?.clips??[],selectedClips).length?'選択したクリップへ貼り付けられる属性がありません。':undefined);
      return {label:'クリップの操作', items:[
        ...(medium?[{label:'このコマを元の素材で開く',disabled:!!matchReason,disabledReason:matchReason,run:matchSource}]:[]),
        ...(original?[{label:'素材一覧で表示する',run:()=>revealAsset(original.id)}]:[]),

        actionWithReason('切り取る','cut-clips',scope,editReason),
        action('コピーする','copy-clips',scope,switchingProject || !ids.length),
        actionWithReason('ここに貼り付ける','paste-clips',scope,blockedReason??(!liveClipboard?COPY_CLIP_FIRST:undefined),false),
        actionWithReason('直後に複製する','duplicate-clips',scope,editReason),
        actionWithReason('属性を選んで貼り付ける','paste-clip-attributes',scope,pasteAttributesReason),
        actionWithReason('属性を削除する','remove-clip-attributes',scope,editReason??(!canReset?NO_ATTRIBUTES_TO_RESET:undefined)),
        {label:'選択中の素材で置き換える',disabled:!!replaceReason,disabledReason:replaceReason,
          run:()=>{if(chosenMaterial)replaceClipMedia(chosenMaterial.id,ids);}},
        actionWithReason('素材プレビューの開始点で置き換える','replace-clip-from-source-in',scope,replaceSourceReason),
        {...actionWithReason('ここで分割する','add-edit',scope,splitReason,false), divider:true},
        actionWithReason('隙間を残して削除','clear-selection',scope,editReason),
        actionWithReason('後ろを詰めて削除','ripple-delete-selection',scope,editReason),
        { ...action('有効にする','toggle-clip-enabled',scope,readOnly || !allEditable), divider:true,
          label:ids.every(id => doc.clips.find(item => item.id === id)?.enabled === false) ? '有効にする' : '無効にする' },
        ...(linked.length ? [{label:'映像と音声の連動を解除',disabled:readOnly || linked.some(item => prunedLocks.has(item.trackId)),
          run:() => { void command({type:'unlink',clipIds:[clip.id]}); }}] : []),
        action('グループにする','group-clips',scope,readOnly || !allEditable || ids.length < 2),
        action('グループを解除する','ungroup-clips',scope,readOnly || !allEditable || !grouped.length),
        {label:'まとめクリップにする',disabled:readOnly || !allEditable || ids.length<2,
          run:()=>updateEditGroup(ids,compoundGroupId(newId()))},
        ...(ids.length > 1 ? [{label:'クリップの長さを揃える', disabled:readOnly || !allEditable,
          run:()=>{if(sourceEditAvailable())setDurationClipIds(ids);}}] : []),
        ...(clip.content.kind === 'video' || clip.content.kind === 'audio' ? [{
          label:'速度と長さを変更',divider:true,...menuShortcut('clip-speed-dialog'),
          disabled:readOnly || !reverseEdit, run:() => openClipSpeed(clip.id),
        }, {
          label:'途中の速度を変更',disabled:readOnly||!reverseEdit||!!reverseEdit.rampReason,
          run:()=>{if(sourceEditAvailable())setRampClipId(clip.id);},
        }, {
          label:isReverseMedia(clip)?'順再生に戻す':'逆再生する',
          disabled:readOnly || !reverseEdit || !!reverseEdit.reverseReason,
          run:()=>{if(reverseEdit && sourceEditAvailable())void command(reverseEdit.operation(reverseEdit.rate,!reverseEdit.reverse));},
        }] : []),
        ...(clip.content.kind==='video'?[
          {label:'再生位置のコマで静止する',disabled:readOnly||!canHold,disabledReason:holdReason,run:()=>hold(liveFrame(),false)},
          {label:'クリップの開始点で静止する',...menuShortcut('hold-clip-in'),disabled:readOnly,disabledReason:readOnly?editReason:undefined,run:()=>hold('in',false)},
          {label:'クリップの終了点で静止する',...menuShortcut('hold-clip-out'),disabled:readOnly,disabledReason:readOnly?editReason:undefined,run:()=>hold('out',false)},
          {label:'再生位置で分けて後ろを静止する',disabled:readOnly||!canHold||!allEditable,disabledReason:holdReason??(!allEditable?editReason:undefined),run:()=>hold(liveFrame(),true)},
          ...(clip.content.heldSourceTime!==undefined?[{label:'静止を解除する',disabled:readOnly,run:()=>hold(null,false)}]:[]),
        ]:[]),
        ...(clip.content.kind === 'audio' ? [{label:'ゲインを調整する',divider:true,...menuShortcut('clip-gain-dialog'),
          disabled:readOnly || !allEditable,run:()=>openClipGain(ids)}] : []),
        {label:'クリップ名を変更',...menuShortcut('rename-clip'),divider:clip.content.kind !== 'audio',disabled:readOnly,run:() => setRenameClipId(clip.id)},
        {label:'ラベル色を選ぶ',run:() => {
          if(contextMenu)setContextMenu({...contextMenu,target:{kind:'clip-label',id:clip.id}});
        }},
      ]};
    }
    if (target.kind === 'track') {
      const track = doc.tracks.find(item => item.id === target.id);
      if (!track) return null;
      const locked = prunedLocks.has(track.id);
      const trackEditReason=locked?'トラックのロックを外してください。':blocked?'処理が終わってから操作してください。':undefined;
      const renameReason=track.name===MOTION_TRACK_NAME?MOTION_TRACK_RENAME_REASON:trackEditReason;
      const removeReason=trackEditReason??(doc.clips.some(item=>item.trackId===track.id)?'先にトラック上のクリップを外してください。':undefined);
      const visibilityLabel=track.kind==='audio'?(track.enabled?'音を消す':'音を戻す'):(track.enabled?'映像を隠す':'映像を表示する');
      return {label:'トラックの操作', items:[
        {label:track.kind === 'audio' ? '音声トラックを足す' : '映像トラックを足す',disabled:blocked,run:() => addTrack(track.kind)},
        {label:'トラック名を変更',disabled:!!renameReason,disabledReason:renameReason,run:()=>setRenameTrackId(track.id)},
        {label:'空のトラックを削除',disabled:!!removeReason,disabledReason:removeReason,
          run:() => { void command({type:'remove-track',trackId:track.id}); }},
        {label:locked ? 'ロックを解除する' : 'トラックをロックする',disabled:blocked,run:() => toggleLockTrack(track.id),divider:true},
        ...(track.kind==='audio'?[{label:'トラックの音量とパンを調整',disabled:!!trackEditReason,disabledReason:trackEditReason,run:()=>setTrackMixId(track.id)}]:[]),
        {label:visibilityLabel,disabled:!!trackEditReason,disabledReason:trackEditReason,
          run:() => { void command({type:'set-track-enabled',trackId:track.id,enabled:!track.enabled}); }},
        {label:'高さを標準に戻す',run:target.resetHeight},
      ]};
    }
    if (target.kind === 'asset') {
      const asset = doc.assets.find(item => item.id === target.id);
      if (!asset) return null;
      const stream = asset.streams.find(item => item.kind === 'video') ?? asset.streams.find(item => item.kind === 'audio');
      const usageCount=assetUsage(doc,asset.id).count;
      const replaceReason=blockedReason??(asset.kind!=='media'&&asset.kind!=='image'?'映像・音声・画像の素材を選んでください。'
        :!selected.length?'タイムラインで置き換えるクリップを選んでください。'
        :referenceUnavailable(referenceStatuses[asset.id])?'素材を接続し直してから置き換えてください。'
        :doc.clips.some(clip=>selected.includes(clip.id)&&prunedLocks.has(clip.trackId))?'トラックのロックを外してください。':undefined);
      return {label:'素材の操作', items:[
        ...(asset.kind==='media'||asset.kind==='image' ? [{label:'素材プレビューで開く',run:()=>openAssetPreview(asset)}] : []),
        ...(asset.kind === 'media' && stream ? (['insert','overwrite'] as const).map(kind => ({
          label:kind === 'insert' ? '再生位置に挿入する' : '再生位置から上書きする', disabled:blocked,
          run:() => { void placeSource(asset,kind,{inSeconds:rational(0),outSeconds:stream.duration}); },
        })) : []),
        {label:'選択クリップをこの素材で置き換える',disabled:!!replaceReason,disabledReason:replaceReason,
          run:()=>replaceClipMedia(asset.id,selected)},
        // O11: 素材の行の文字ボタン（素材置場に保存・メインの末尾に追加・試聴・コピー・ゴミ箱へ移す）はここへ移した。
        ...materialMenuItems(asset,{place:false,remove:false}).filter(item=>item.label!=='ゴミ箱へ移す'),
        {label:'案件から素材を外す',disabled:blocked || usageCount>0,
          disabledReason:usageCount>0?`案件内の ${usageCount} 箇所で使用中です。先に使用箇所から外してください。`
            :blocked?'処理が終わってから操作してください。':undefined,
          run:() => {void removeAsset(asset.id);}},
        ...materialMenuItems(asset,{place:false,remove:false}).filter(item=>item.label==='ゴミ箱へ移す'),
      ]};
    }
    if (target.kind === 'ruler') {
      const scope = {frame:Math.min(target.frame, Math.max(0,doc.sequenceEndFrame - 1))};
      const at=()=>player.current?.frame?.()??liveFrame();
      const gapStarts=commonGaps(doc).map(gap=>gap.startFrame);
      const edgeGaps = sequenceEdgeGaps(doc);
      const previousGap=(from:number)=>gapStarts.filter(start=>start<from).at(-1),nextGap=(from:number)=>gapStarts.find(start=>start>from);
      // 押せる判定は描いた時の位置、移る先は押した時の今の位置から選び直す（再生中は描き直さない）。
      const goToGap=(label:string,pick:(from:number)=>number|undefined,disabledReason:string):NativeContextMenuItem=>{
        const start=pick(at());
        return {label,disabled:start===undefined,disabledReason:start===undefined?disabledReason:undefined,
          run:()=>{const target=pick(at());if(target===undefined){setToast(disabledReason);return;}selectMonitor('program');seekProgram(target);}};
      };
      return {label:'目盛りの操作', items:[
        ...(markersEnabled ? [action('ここにマーカーを付ける','add-marker',scope,blocked || !doc.sequenceEndFrame,false),
        action('次のマーカーへ移動','go-next-marker',scope,!trackEffect('go-next-marker',scope)),
        action('前のマーカーへ移動','go-prev-marker',scope,!trackEffect('go-prev-marker',scope))] : []),
        goToGap('前の共通の隙間へ移動',previousGap,'前に共通の隙間がありません。'),
        goToGap('次の共通の隙間へ移動',nextGap,'次に共通の隙間がありません。'),
        {label:'共通の隙間をすべて詰める', disabled:blocked, run:()=>{void closeCommonGaps();}},
        ...(edgeGaps.leading ? [{label:'先頭の余白を詰める', disabled:blocked, run:()=>{void closeCommonGaps('leading');}}] : []),
        ...(edgeGaps.trailing ? [{label:'末尾の余白を詰める', disabled:blocked, run:()=>{void closeCommonGaps('trailing');}}] : []),
        ...(!edgeGaps.visible && edgeGaps.hasHidden ? [{label:'端の余白を詰める', disabled:true,
          disabledReason:'再生範囲に素材がないため、余白を詰められません。', run:()=>{}}] : []),
        {...action('ここを開始点にする','mark-in',scope,!doc.sequenceEndFrame,false),divider:true},
        action('ここを終了点にする','mark-out',scope,!doc.sequenceEndFrame,false),
        action('開始点を外す','clear-in',scope,marks.inFrame === null),
        action('終了点を外す','clear-out',scope,marks.outFrame === null),
      ]};
    }
    const gap = target.trackId && gapAt(doc,target.trackId,target.frame);
    return {label:'タイムラインの操作',items:[
      {...action('ここに貼り付ける','paste-clips',target,blocked || !liveClipboard,false),disabledReason:!liveClipboard?COPY_CLIP_FIRST:undefined},
      {label:'ここに調整レイヤーを置く',disabled:blocked,run:()=>{
        const layer=planAdjustmentLayer(doc,target.frame,newId);
        void command(layer.command).then(ok=>{if(ok)selectLiveClips([layer.clipId]);});
      }},
      ...(gap && target.trackId ? [action('この隙間を詰める','ripple-delete-selection',
        {selected:[],range:{...gap,trackId:target.trackId,gap:true}},blocked || prunedLocks.has(target.trackId),false)] : []),
    ]};
  };
  /** チュートリアルの手順に入るとき、対象が見える画面へ整える（既存の入力確定処理を通す）。 */
  const prepareTutorial = async (prep: NativeStepPrep): Promise<void> => {
    // 編集タブを見せる手順（有料の取り込み案内）は、案内の間だけプロモードを入として扱う（保存値は変えない。段 4 の見直し）。
    if (prep.mode === 'edit' && !proMode) tutorialPro.enter();
    if (prep.mode !== undefined && mode !== prep.mode) await changeMode(prep.mode);
    if (prep.left !== undefined) openLeft(prep.left);
    if (prep.right) setRightHidden(false);
  };
  /** 体験で本人が足したテロップ 1 件（と空になったトラック）だけを消す。後続の編集は巻き戻さない。 */
  const removeTutorialTelop = async (record: NativeTelopRecord): Promise<boolean> => {
    const current = nativeSession.readCurrent()?.document;
    if (!current) return false;
    const operation = telopRemovalCommand(current, record);
    if (operation === null) return true;
    const ok = await command(operation);
    if (ok) setSelected(ids => ids.filter(id => id !== record.clipId));
    return ok;
  };
  const tutorial = useNativeTutorial({
    scene: 'edit', projectId, documentId: doc?.id ?? null, hasProjects: true,
    ready: !!doc && !session.loading, loadFailed: !session.loading && !!session.error && !doc,
    dirty: session.state?.dirty ?? false, trackLayout, editNotesUi: editNotesEnabled || markersEnabled,
    projectExportUi: !!projectExportUi, projectExportPrprojUi: projectExportUi?.projectExportPrprojInstalled(),
    prepare: prepareTutorial, removeTelop: removeTutorialTelop, claimPaidOffer,
  });
  useEndWhenInactive(tutorial.active, tutorialPro.end);
  const feedback = useFeedbackBox(tutorial.feedbackEnvironment);
  // 有料版では画面の検索（setupOpen）まで進めない。指示の欄は見えている間、描き直しのたびにこの口を聞く。
  const claimWorkspaceOffer = () => tutorial.edition === 'free' && shouldShowExportOffer({
    edition: tutorial.edition, exportOutcome: 'success', shownThisSession: false,
    tutorialEnabled: tutorial.configEnabled, tutorialRunning: tutorial.active || !tutorial.decided,
    setupOpen: document.querySelector('.ai-setup-dialog') !== null,
  }) && (claimPaidOffer?.() ?? false);
  const addText = () => {
    if (!doc) return;
    const documentId = doc.id;
    const track: SequenceTrack = { id: newId(), kind: 'visual', enabled: true, name: 'テキスト' }, id = newId(), duration = Math.round(timeNumber(doc.fps) * 3);
    void command({ type: 'batch', commands: [{ type: 'add-track', track,index:sceneFadeInsertionIndex(doc) }, { type: 'insert', clips: [{ id, trackId: track.id, name: 'テキスト', startFrame: liveFrame(), durationFrames: duration,
      clock: { offset: rational(0), rate: rational(1), duration: rational(duration) }, content: { kind: 'telop', data: { text: 'テキスト', animation: 'none', manual: true, position: { x: 0, y: -.5 } }, appearance: { ...DEFAULT_TEXT_APPEARANCE } }, anchor: { kind: 'timeline' } }] }] })
      .then(ok => { if (ok) {selectLiveClips([id]);setRightTab('properties');setRightHidden(false);tutorial.recordTelopAdded({documentId,clipId:id,trackId:track.id});} });
  };
  const addElement=(kind:'title')=>{
    if(!doc)return;
    const documentId=doc.id;
    const id=newId(),name='タイトル',duration=Math.round(timeNumber(doc.fps)*3);
    const track:SequenceTrack={id:newId(),kind:'visual',enabled:true,name};
    const content:SequenceClip['content']={kind,data:{text:'タイトル'},style:{top:Math.round(doc.resolution.height*.03),left:Math.round(doc.resolution.width*.03),fontSize:Math.round(doc.resolution.height*.04)}};
    void command({type:'batch',commands:[{type:'add-track',track,index:sceneFadeInsertionIndex(doc)},{type:'insert',clips:[{id,trackId:track.id,name,startFrame:liveFrame(),durationFrames:duration,
      clock:{offset:rational(0),rate:rational(1),duration:rational(duration)},content,anchor:{kind:'timeline'},
      visual:{layout:structuredClone(DEFAULT_MAIN_LAYOUT),opacity:1,keyframes:[],enter:{kind:'none',frames:0},exit:{kind:'none',frames:0}}}]}]}).then(ok=>{if(ok){selectLiveClips([id]);setRightTab('properties');setRightHidden(false);tutorial.recordTelopAdded({documentId,clipId:id,trackId:track.id});}});
  };
  /** 描画で完成した図形を 1 コマンド（トラック追加＋挿入の batch）で入れる。Undo 1 回で消えるのが根拠。 */
  const insertShape=async(data:ShapeData):Promise<boolean>=>{
    const current=nativeSession.readCurrent()?.document;
    if(!current)return false;
    const id=newId(),duration=Math.round(timeNumber(current.fps)*3);
    const track:SequenceTrack={id:newId(),kind:'visual',enabled:true,name:'図形'};
    const ok=await command({type:'batch',commands:[
      {type:'add-track',track,index:sceneFadeInsertionIndex(current)},
      {type:'insert',clips:[{id,trackId:track.id,name:'図形',startFrame:liveFrame(),durationFrames:duration,
        clock:{offset:rational(0),rate:rational(1),duration:rational(duration)},content:{kind:'shape',data},anchor:{kind:'timeline'},
        visual:{layout:structuredClone(DEFAULT_MAIN_LAYOUT),opacity:1,keyframes:[],enter:{kind:'none',frames:0},exit:{kind:'none',frames:0}}}]},
    ]});
    if(ok){selectLiveClips([id]);setRightTab('properties');setRightHidden(false);setShapeTools(null);}
    else setToast('図形を追加できませんでした。もう一度お試しください。');
    return ok;
  };
  const importMedia=async(file:File,copy:boolean,onRegistered?:(assetId:string)=>void,role?:'music'|'effect')=>{
    const owner=importOwner.current,progress=(value:TransferProgress)=>{if(owner===importOwner.current)setTransfer({...value,name:file.name});};
    if(copy||file.name.toLowerCase().endsWith('.cube'))return session.upload(file,progress,onRegistered,role);
    const reference=await fileReference.resolve(file,progress);if(owner!==importOwner.current)return false;return session.reference(reference.path,reference.expectedFingerprint,onRegistered,role);
  };
  /**
   * 動画は取り込みの束へ（設計 §1 ②）。デスクトップ版は実パスでリンク（ブラウザで全体のハッシュをしない）、コピーは画面から束へ送る。
   * コピーに実パスは渡さない（サーバが実パスからコピーすると、許可された場所の外のファイルを「コピーして追加」できなくなるため。今の挙動を変えない）。
   * 長さの先読み（デスクトップ版）は束の作成と並行に行い、読めた分から枠に出す。返す delivered は受け付けた本数（リンクは全部、コピーは送れた本数）。
   */
  const importVideos=async(files:File[],copy:boolean,owner:object):Promise<{delivered:number;failure?:unknown}>=>{
    const paths=files.map(desktopFilePath),desktop=paths.every(Boolean),link=desktop&&!copy;
    const {view,stop}=await createWithDurations(desktop?files:null,()=>imports.start({mode:link?'link':'copy',placement:trackLayout?'materials':undefined,items:files.map((file,index)=>({key:String(index),name:file.name,...(link?{path:paths[index]}:{})}))}),{signal:importReads.current.signal});
    if(link)return {delivered:files.length};
    // ブラウザ版: 受付順に1本ずつ送る。1本の失敗で残りを止めない（失敗した素材は束の中で失敗にし、残りは並べられる）。
    // 取り消し（合図が止まる）と受け付けの終了（IMPORT_CLOSED）では黙って止める。案件を離れたら残りは送らない。
    const signal=imports.uploadSignal(view.batchId),undelivered:string[]=[];let delivered=0,failure:unknown,closed=false;
    try{
      for(const item of view.items){
        if(closed||signal.aborted||owner!==importOwner.current){undelivered.push(item.itemId);continue;}
        const file=files[Number(item.key)]!;
        try{await uploadImportItem(projectId,view.batchId,item.itemId,file,progress=>{if(owner===importOwner.current)setTransfer({...progress,name:file.name});},signal);delivered++;}
        catch(error){
          undelivered.push(item.itemId);
          if(signal.aborted||error instanceof NativeApiError&&error.code===IMPORT_REASON.closed)closed=true;else failure??=error;
        }
      }
    }finally{imports.releaseUploads(view.batchId);}
    // 1本も送れなかった束は取り消す（並べるものが無い）。一部を送れた束は、送らなかった素材だけを束の中で失敗にし、残りを並べられるようにする。
    // 受け付けを終えた束はサーバが変えない。要求が届かなくても、枠の「取り消す」で束を消せる。
    if(undelivered.length&&!delivered)stop();
    if(undelivered.length)void (delivered?retryOnce(()=>abandonImportItems(projectId,view.batchId,undelivered)):cancelImportBatch(projectId,view.batchId)).catch(()=>undefined);
    return failure===undefined?{delivered}:{delivered,failure};
  };
  const importFiles = async (files: FileList | File[] | null,copy=false,dropped=false):Promise<number> => {
    if(files&&trial){setNotice(TRIAL_LOCKED);return 0;}
    if(!files||editLocked||transfer||importPending.current)return 0;
    const {videos,others}=splitVideoFiles(Array.from(files)),owner=importOwner.current;importPending.current=true;
    let added=0;
    try{if(!await flushViewInputs()||owner!==importOwner.current)return 0;setLeftTab('materials');
      // 一部だけ送れた時も、送れた本数を受領の表示に数えてから理由を出す。
      if(videos.length){const result=await importVideos(videos,copy||dropped&&!videos.every(file=>desktopFilePath(file)),owner);added+=result.delivered;if(result.failure!==undefined)throw result.failure;}
      let last='';for(const file of others){if(owner!==importOwner.current)break;if(!await importMedia(file,copy||(dropped&&!desktopFilePath(file)),id=>{last=id;}))break;added++;}
      if(last&&owner===importOwner.current)revealAsset(last);}
    catch(error){if(owner===importOwner.current)setNotice(error instanceof Error?error.message:'素材を取り込めませんでした。');}
    finally{importPending.current=false;if(owner===importOwner.current)setTransfer(null);}
    return added;
  };
  const pickReference=async(file:{path:string;name:string})=>{
    const target=referencePicker,owner=referenceOwner.current;
    if(!target||editLocked||transfer||referencePending.current===owner)return;
    referencePending.current=owner;
    try{
      if(!await flushViewInputs()||referenceOwner.current!==owner)return;
      setReferencePicker(null);setTransfer({phase:'preparing',name:file.name});player.current?.pause();
      let registered='';
      if(target==='add'&&createMediaKind(file.name)==='video'){
        setLeftTab('materials');
        try{await imports.start({mode:'link',placement:trackLayout?'materials':undefined,items:[{key:'0',name:file.name,path:file.path}]});}catch(error){if(referenceOwner.current===owner)setNotice(error instanceof Error?error.message:'動画を取り込めませんでした。');}
        return;
      }
      const ok=target==='add'?await session.reference(file.path,undefined,id=>{registered=id;}):await session.reconnect(target.id,file.path);
      if(ok&&referenceOwner.current===owner){setLeftTab('materials');if(registered)revealAsset(registered);if(target!=='add'){setSourceOpen(false);setMediaGeneration(value=>value+1);}}
    }finally{if(referencePending.current===owner)referencePending.current=null;if(referenceOwner.current===owner)setTransfer(null);}
  };
  const addMusic=(role:'music'|'effect')=>{audioRole.current=role;musicInput.current?.click();};
  const importMusic=async(file:File)=>{
    if(importPending.current||editLocked||transfer)return;importPending.current=true;
    const role=audioRole.current,at=liveFrame(),owner=importOwner.current;
    let assetId='';
    try{if(!await flushViewInputs()||owner!==importOwner.current)return;const ok=await importMedia(file,false,id=>{assetId=id;},role);if(ok&&assetId&&owner===importOwner.current){insertAsset(assetId,at,undefined,role);revealAsset(assetId);setRightTab('properties');setRightHidden(false);}}
    catch(error){if(owner===importOwner.current)setNotice(error instanceof Error?error.message:'素材を取り込めませんでした。');}
    finally{importPending.current=false;if(owner===importOwner.current)setTransfer(null);}
  };
  const chooseFinish=async(next:typeof finishTool)=>{
    if(silenceBusy)return;
    if(!await flushViewInputs())return;
    // 無音カットは「すべて」「音声」の頭にだけ置く。ほかへ移る時は開いた解析ごと閉じる（候補を残さない）。
    if(silenceOpen&&!silenceInFinishTool(next))closeSilence();
    setFinishTool(next);setRightTab('properties');setRightHidden(false);
    const match=(clip:SequenceClip)=>next==='color'?(clip.content.kind==='video'||clip.content.kind==='image'):next==='audio'?clip.content.kind==='audio':next==='captions'?['telop','title'].includes(clip.content.kind):next==='layout'?clip.content.kind!=='audio':false;
    const current=doc?.clips.find(c=>selected.includes(c.id)&&match(c))??doc?.clips.find(match);
    if(current)selectLiveClips([current.id]);else if(next!=='all'&&next!=='fades')selectLiveClips([]);else selectLiveClips(selected);
    if(next==='audio'){setLeftTab('materials');setTab('bgm');}
  };
  const speech = doc?.clips.filter(c => c.content.kind === 'audio' && c.content.role === 'speech') ?? [];
  const selectedClip = doc?.clips.find(c => selected.includes(c.id));
  const finishHint=mode!=='finish'?null:finishTool==='color'&&selectedClip?.content.kind!=='video'&&selectedClip?.content.kind!=='image'?'カラーを調整する映像・画像を選んでください。':finishTool==='audio'&&selectedClip?.content.kind!=='audio'?'音声を選ぶか、「＋ BGM」から追加してください。':finishTool==='captions'&&!['telop','title'].includes(selectedClip?.content.kind??'')?'字幕を選ぶか、「＋ テロップ」から追加してください。':null;
  // 再生位置の原音（文字起こしの一覧が開いている時は、再生中も位置に追従する。描き直すのは使用箇所が変わった時だけ）。
  const occurrenceId = usePlayheadSelector(rightTab === 'transcript' ? playhead : undefined, frame,
    at => doc ? pickSpeechOccurrence(doc, { speechId, selected, selectedClip, frame: at })?.id : undefined);
  const occurrence = doc && occurrenceId !== undefined ? doc.clips.find(clip => clip.id === occurrenceId) : undefined;
  // 明示した使用箇所（再生位置に追従しない）。台本の照合先と、文字起こし一覧の選択欄の値（空＝再生位置の原音）に使う。
  const chosenOccurrence = doc ? pickSpeechOccurrence(doc, { speechId, selected, selectedClip }) : undefined, following = !!doc && followsPlayhead(doc);
  // 文字起こし一覧で操作を始めたら、その時の原音に固定する（なぞる途中や生成中に再生位置で別素材へ移らない）。
  const pinOccurrence = () => { if (following && !speechId && occurrence) setSpeechId(occurrence.id); };
  const speechContent = occurrence?.content;
  const transcript = speechContent?.kind === 'audio' ? doc?.transcripts.find(t => t.assetId === speechContent.assetId && t.streamIndex === speechContent.streamIndex) : undefined;
  const words = doc && occurrence ? transcript?.words.filter(w => compareTime(w.end, sourceTimeAt(occurrence, occurrence.startFrame, doc.fps)) > 0 && compareTime(w.start, sourceTimeAt(occurrence, clipEnd(occurrence), doc.fps)) < 0) ?? [] : [];
  const selectWords = (from: number, to: number) => {
    if (!doc || !occurrence || occurrence.content.kind !== 'audio') return;
    pinOccurrence();
    const first = words[Math.min(from, to)]!, last = words[Math.max(from, to)]!, start = sourceTimeAt(occurrence, occurrence.startFrame, doc.fps), end = sourceTimeAt(occurrence, clipEnd(occurrence), doc.fps);
    try {
      const selectedRange = speechSelectionRange(doc, { assetId: occurrence.content.assetId, streamIndex: occurrence.content.streamIndex, occurrenceId: occurrence.id,
        start: compareTime(first.start, start) < 0 ? start : first.start, end: compareTime(last.end, end) > 0 ? end : last.end });
      selectLiveRange({...selectedRange,trackId:occurrence.trackId}); seekProgram(selectedRange.startFrame);
    } catch (error) { setNotice(error instanceof Error ? error.message : String(error)); }
  };
  const assets = doc?.assets.filter(a => a.kind !== 'component') ?? [], previewAsset = assets.find(a => a.id === assetPreview);
  const sourceAsset = assets.find(asset => asset.id === monitorState?.assetId && (asset.kind === 'media' || asset.kind === 'image'));
  useEffect(() => {
    setContextMenu(current => current?.target.kind === 'source-marks' ? null : current);
  }, [sourceAsset?.id, monitorState?.active]);
  const openAssetPreview = (asset = previewAsset, match?:{seconds:number}) => {
    if (!asset || (asset.kind !== 'media' && asset.kind !== 'image')) return;
    if (!trackLayout) { setSourceOpen(true); return; }
    if (compactMonitors) player.current?.pause();
    pauseSourceMonitor();
    setAssetPreview(asset.id);
    setSourceMonitor({projectId, assetId: asset.id, active: 'source', match});
  };
  const closeAssetPreview = () => {
    pauseSourceMonitor();
    setSourceMonitor({projectId, active: 'program'});
  };
  const onProgramPlay = () => {
    pauseSourceMonitor();
    scriptPanel.current?.pauseSource();
    audition.stop();
    setSourceMonitor(current => current?.projectId === projectId && current.active === 'source'
      ? {...current, active: 'program'} : current);
  };
  const onSourcePlay = () => {
    // A play event can arrive after switching tabs. Keep the hidden monitor silent.
    if (compactMonitors && monitorState?.active !== 'source') {
      pauseSourceMonitor();
      return;
    }
    player.current?.pause();
    scriptPanel.current?.pauseSource();
    audition.stop();
    setSourceMonitor(current => current?.projectId === projectId && current.active === 'program'
      ? {...current, active: 'source'} : current);
  };
  // M-b: assetUsage は core の参照走査（O(クリップ数)）を含むため、素材一覧の行数ぶん毎レンダー呼ぶと重い。doc が変わった時だけ作り直す。
  const assetUsages = useMemo(() => doc ? collectAssetUsages(doc, assets.map(asset => asset.id)) : new Map<string, AssetUsage>(), [doc]); // eslint-disable-line react-hooks/exhaustive-deps
  // 件数バッジは doc から導出する（assets は doc 由来）。毎レンダーの再生成を避けるため doc だけを deps にする。
  const materialTabs=useMemo(()=>doc?materialTabItems(doc,doc.assets.filter(a=>a.kind!=='component')):[],[doc]);
  const materialIcons = trackLayout && materialView === 'icons';
  const materialDetails = trackLayout && !materialIcons;
  const twoLineMaterials = steel && materialDetails;
  const materialColumns = twoLineMaterials ? materialColumnOrder : legacyMaterialColumns;
  const compactMaterialFilters=shellSize.width>0&&shellSize.width<1100&&shellSize.height<820;
  const filteringMaterials=materialDetails&&!!(materialQuery.trim()||materialType);
  const materialRows=useMemo(()=>{
    if(!doc)return new Map<string,ReturnType<typeof materialListRow>>();
    const uses=materialTimelineUses(doc);
    return new Map(doc.assets.filter(asset=>asset.kind!=='component').map(asset=>[asset.id,
      materialListRow(asset,uses.get(asset.id)??0,imageSizes.get(asset.fingerprint))]));
  },[doc,imageSizes]);
  const rowsInTab=useMemo(()=>doc?[...materialRows.values()].filter(row=>materialTabOf(doc,row.asset)===tab):[],[doc,materialRows,tab]);
  const visibleAssets=useMemo(()=>{
    const rows=filteringMaterials?[...materialRows.values()]:rowsInTab;
    return filterMaterialRows(rows,filteringMaterials?materialQuery:'',filteringMaterials?materialType:'',trackLayout?materialSort:null).map(row=>row.asset);
  },[filteringMaterials,materialRows,rowsInTab,materialQuery,materialType,trackLayout,materialSort]);
  const lutAssets=doc&&!filteringMaterials?assets.filter(asset=>materialTabOf(doc,asset)==='lut'):[];
  const movingMaterialColumn=materialColumns.includes(movingColumn)?movingColumn:'name';
  const columnIndex=materialColumns.indexOf(movingMaterialColumn);
  const shiftMaterialColumn=(offset:-1|1)=>(twoLineMaterials?setMaterialColumns:setLegacyMaterialColumns)(
    current=>moveMaterialColumn(current,movingMaterialColumn,offset));
  const sortMaterialColumn=(column:MaterialColumn)=>setMaterialSort(current=>({column,direction:current?.column===column&&current.direction==='asc'?'desc':'asc'}));
  const materialGrid=materialColumns.map(column=>(twoLineMaterials?MATERIAL_DETAIL_WIDTHS[column]:undefined)??MATERIAL_COLUMN_WIDTHS[column]).join(' ');
  const selectedMaterial = !trackLayout || (previewAsset &&
    (visibleAssets.includes(previewAsset) || (tab === 'video' && lutAssets.includes(previewAsset)))) ? previewAsset : undefined;
  const materialPreviewReason = !selectedMaterial ? '確認したい素材を一覧から選んでください。'
    : selectedMaterial.kind !== 'media' && !(trackLayout && selectedMaterial.kind === 'image')
      ? 'この種類の素材はプレビューできません。' : undefined;
  /** 素材のタブとフォルダを開き、その行を選んで表示する。 */
  const revealAsset=(assetId:string)=>{
    const current=nativeSession.readCurrent()?.document,asset=current?.assets.find(item=>item.id===assetId);
    if(!current||!asset)return;
    const target=materialTabOf(current,asset);
    openLeft('materials');
    if (trackLayout) setMaterialSource('project');
    // LUT は専用タブを持たず、動画タブの <details> の中に並ぶ。切り替えないと BGM タブ表示中に
    // .cube を入れたとき、選ばれてはいるが行が別タブにあって見えない（M-5）。
    clearMaterialFilter();
    setTab(target==='lut'?'video':target);
    setAssetPreview(assetId);
    requestAnimationFrame(()=>{
      if (nativeSession.readCurrent()?.document.id!==current.id) return;
      const rows=workspaceRoot.current?.querySelectorAll<HTMLElement>('[data-native-asset-id]');
      const row=rows&&Array.from(rows).find(item=>item.dataset.nativeAssetId===assetId);
      for(let folder=row?.closest<HTMLDetailsElement>('details.native-material-folder');folder;folder=folder.parentElement?.closest<HTMLDetailsElement>('details.native-material-folder')){
        folder.open=true;
      }
      const name=row?.querySelector<HTMLElement>('[data-material-column="name"]')??row;
      name?.scrollIntoView?.({block:'nearest',inline:'nearest'});
    });
  };
  // 素材のゴミ箱（NativeMaterialTrash.tsx）: 行・「外した素材」の枠の「ゴミ箱へ移す」と、素材欄上部の「ゴミ箱」。
  const materialTrash=useNativeMaterialTrash({projectId,readCurrent:nativeSession.readCurrent,documentAssets:doc?.assets??null,removeFromDocument:assetId=>command({type:'remove-asset',assetId}),
    restoreFromTrash:nativeSession.restoreFromTrash,reveal:revealAsset,notice:setNotice,toast:setToast});
  // 強調は次の操作（どのボタンの押下でも・タブ切替・Esc・案件切替）で消える。画面状態だけで viewState には保存しない。
  useEffect(()=>{
    if(!placeHighlight)return;
    const clear=()=>setPlaceHighlight(null);
    const key=(event:globalThis.KeyboardEvent)=>{if(isEscape(event))clear();};
    const pointer=()=>clear();
    window.addEventListener('pointerdown',pointer,true);window.addEventListener('keydown',key,true);
    return()=>{window.removeEventListener('pointerdown',pointer,true);window.removeEventListener('keydown',key,true);};
  },[placeHighlight]);
  useEffect(()=>{setPlaceHighlight(null);},[projectId]);
  /** 素材置場へ保存できる種類（画像・BGM・効果音）。 */
  const materialLibraryKind=(asset:SequenceAsset)=>{const rowTab=doc?materialTabOf(doc,asset):null;return rowTab==='se'||rowTab==='bgm'||rowTab==='image'?rowTab:null;};
  /**
   * 素材の行の「…」と右クリックのメニュー（束 C の O11）。トラック配置の右クリックの「素材の操作」にも同じ項目を足す
   * （そちらは挿入・上書きと、使用中は押せない「案件から素材を外す」を持つので place・remove を外す）。
   */
  const materialMenuItems=(asset:SequenceAsset,{place,remove}:{place:boolean;remove:boolean}):NativeContextMenuItem[]=>{
    const audible=asset.kind==='media'&&asset.streams.some(s=>s.kind==='audio');
    const video=asset.kind==='media'&&asset.streams.some(s=>s.kind==='video');
    const libKind=materialLibraryKind(asset),copying=copyJobs.activeAssetIds.has(asset.id);
    return [
      ...(place&&asset.kind!=='lut'?[{label:'再生位置に置く',icon:'plus' as const,disabled:editLocked,run:()=>insertAsset(asset.id)}]:[]),
      ...(libKind?[{label:'素材置場に保存',icon:'archive' as const,run:()=>setLibrarySave({asset,kind:libKind})}]:[]),
      ...(video?[{label:'メインの末尾に追加',icon:'film' as const,disabled:editLocked,run:()=>void appendMain([asset.id])}]:[]),
      ...(audible?[{label:audition.playingId===asset.id?'試聴を止める':'試聴',icon:'play' as const,disabled:session.busy,
        run:()=>{player.current?.pause();pauseSourceMonitor();audition.toggle(asset.id,sequenceAssetUrl(projectId,asset.id),asset.file.startsWith('public/BGM/')?'bgm':'se');}}]:[]),
      // 手でコピーする入口（設計 §1）: 判定に関係なく、リンク素材ならいつでも。このエディターがコピー中の素材は押せない。
      ...(asset.file.startsWith('.harness/references/')?[{label:copying?'コピー中':'速いドライブへコピー',icon:'disk' as const,disabled:copying||editLocked||!!transfer,run:()=>setCopyTargets({assetIds:[asset.id]})}]:[]),
      ...(remove?[{label:'案件から外す',icon:'remove' as const,disabled:editLocked,run:()=>void removeAsset(asset.id)}]:[]),
      {label:'ゴミ箱へ移す',icon:'trash',divider:true,disabled:editLocked||copying,run:()=>materialTrash.request(asset)},
    ];
  };
  /** 2 行目の後ろの札（補正済み・リンク素材の状態）。 */
  const assetBadges=(asset:SequenceAsset)=><>
    {asset.origin?.kind==='audio-fix'&&<span className="native-asset-fixed">補正済み</span>}
    {asset.file.startsWith('.harness/references/')&&<span className="native-asset-link" data-unavailable={referenceUnavailable(referenceStatuses[asset.id])?'true':undefined}><Icon name="link" size={12}/>{referenceStatuses[asset.id]?.state==='missing'?'未接続':'リンク素材・コピーなし'}
      {referenceStatuses[asset.id]?.state==='checking'&&<span className="native-asset-link-checking" title={referenceStatuses[asset.id]?.message}>確認中</span>}
      {(referenceStatuses[asset.id]?.state==='copying'||copyJobs.activeAssetIds.has(asset.id))&&<span className="native-asset-link-checking" title={referenceStatuses[asset.id]?.message}>コピー中</span>}</span>}
  </>;
  const assetKindIcon=(asset:SequenceAsset):IconName=>asset.kind==='lut'?'adjust':asset.kind==='image'?'image':asset.kind==='media'&&asset.streams.some(s=>s.kind==='video')?'film':'music';
  /** 仕上げタブの素材の行（O11）。トラック配置の一覧・アイコン表示は列と工具の配置が別にあるので下の分岐のまま。 */
  const assetLine=(asset:SequenceAsset)=>{
    const usage=assetUsages.get(asset.id)?.count??0,libKind=materialLibraryKind(asset);
    const media=asset.kind==='media'?asset.streams[0]:undefined;
    const meta=asset.kind==='lut'?'カラー設定':asset.kind==='image'?'画像':`${asset.streams.some(s=>s.kind==='video')?'動画':'音声'} · ${media?formatSeconds(timeNumber(media.duration)):'—'}`;
    return <AssetRow key={asset.id} assetId={asset.id} name={asset.name} kindIcon={assetKindIcon(asset)} meta={meta} extra={assetBadges(asset)}
      thumbSrc={asset.kind==='image'?sequenceAssetUrl(projectId,asset.id):undefined} usageCount={usage} selected={assetPreview===asset.id}
      draggable={asset.kind!=='lut'} onDragStart={event=>event.dataTransfer.setData('application/x-harness-asset',asset.id)}
      onSelect={()=>{selectLiveClips([]);setAssetPreview(asset.id);}} onActivate={()=>insertAsset(asset.id)}
      quick={[
        ...(libKind?[{label:`${asset.name}を素材置場に保存`,tip:'素材置場に保存',icon:'archive' as const,className:'native-asset-save',run:()=>setLibrarySave({asset,kind:libKind})}]:[]),
        ...(asset.kind!=='lut'?[{label:`${asset.name}を再生位置に置く`,tip:'再生位置に置く',icon:'plus' as const,className:'native-asset-place',disabled:editLocked,highlight:placeHighlight===tab,run:()=>insertAsset(asset.id)}]:[]),
      ]}
      menu={()=>materialMenuItems(asset,{place:true,remove:true})}/>;
  };
  const assetRow=(asset:SequenceAsset)=>{
    if(!trackLayout)return assetLine(asset);
    const row=materialDetails?materialRows.get(asset.id):undefined;
    const values=row?{name:asset.name,duration:row.duration===null?'—':formatSeconds(row.duration),size:row.size?.join(' × ')??'—',
      fps:row.fps===null?'—':MATERIAL_FPS.format(row.fps),
      type:MATERIAL_TYPE_LABELS[row.type],usage:String(row.usage)}:null;
    return <div key={asset.id} data-native-asset-id={asset.id} className={`native-asset-row ${assetPreview === asset.id ? 'is-selected' : ''}`}
      onContextMenu={trackLayout ? event => openContextMenu(event,{kind:'asset',id:asset.id}) : undefined}>
      <div className="native-asset-head">
      <button className="native-asset" draggable={asset.kind !== 'lut'} title={trackLayout ? asset.name : undefined} aria-label={row?asset.name:undefined}
        aria-description={row&&values?[
          ...(twoLineMaterials?[`${MATERIAL_COLUMN_LABELS.type} ${values.type}`]:[]),
          ...(twoLineMaterials&&row.specification!=='—'?[row.specification]:[]),
          ...materialColumns.filter(column=>column!=='name').map(column=>`${MATERIAL_COLUMN_LABELS[column]} ${values[column]}`),
        ].join(', '):undefined}
        onDragStart={event => event.dataTransfer.setData('application/x-harness-asset', asset.id)} onClick={() => {if(!trackLayout)selectLiveClips([]);setAssetPreview(asset.id);}}
        onDoubleClick={() => trackLayout ? openAssetPreview(asset) : insertAsset(asset.id)}
        onKeyDown={trackLayout && asset.kind !== 'lut' ? event=>{
          if(event.key==='Enter' && !event.nativeEvent.isComposing && event.keyCode!==229){
            event.preventDefault();event.stopPropagation();if(!event.repeat)openAssetPreview(asset);
          }
        } : undefined}>
        {row&&values?<span className="native-material-cells" style={{gridTemplateColumns:materialGrid}}>
          {materialColumns.map(column=><span key={column} data-material-column={column} title={values[column]}>
            {twoLineMaterials&&column==='name'?<>
              <Icon name={MATERIAL_KIND_ICONS[row.type]} size={16}/>
              <span><strong>{asset.name}</strong><small data-material-specification title={row.specification}>{row.specification}</small></span>
            </>:values[column]}
          </span>)}
        </span>:<><span className={`native-asset-type native-asset-${asset.kind}`} aria-hidden="true"><Icon name={assetKindIcon(asset)} size={14}/></span>
        <span className="native-asset-body"><strong>{asset.name}</strong><small className="native-asset-meta">{asset.kind === 'media' ? formatSeconds(timeNumber(asset.streams[0]!.duration)) : asset.kind === 'lut' ? 'カラー設定' : '画像'}</small>{asset.origin?.kind === 'audio-fix' && <small className="native-asset-fixed">補正済み</small>}</span></>}
      </button>
      {asset.kind !== 'lut' && <button className="native-asset-place" data-native-highlight={placeHighlight===tab?'on':undefined} aria-label={`${asset.name}を再生位置に置く`}
        title={twoLineMaterials?'再生位置に置く':undefined} disabled={editLocked} onClick={() => insertAsset(asset.id)}>
        {twoLineMaterials ? <Icon name="plus" size={14}/> : '再生位置に置く'}
      </button>}
      </div>
      {row?.type==='image'&&!imageSizes.has(asset.fingerprint)&&<img data-native-image-size src={sequenceAssetUrl(projectId,asset.id)} alt="" loading="lazy"
        onLoad={event=>{const {naturalWidth,naturalHeight}=event.currentTarget;if(naturalWidth&&naturalHeight)setImageSizes(current=>new Map(current).set(asset.fingerprint,[naturalWidth,naturalHeight]));}}/>}
    </div>;
  };
  // Undo で文書に戻った素材は外した素材の枠から消え、ゴミ箱の操作も出さない。
  const trashableRemovedAssets = materialTrash.unplaced;
  const rightContents=doc&&<div className="native-right-content" id="native-panel-transcript" hidden={rightTab!=='transcript'&&rightTab!=='script'}>
        {rightTab==='script' && session.state && <><div className="native-transcript"><label>照合する原音<select aria-label="台本と照合する原音" value={chosenOccurrence?.id??''} onChange={event=>{setSpeechId(event.target.value);selectLiveClips(event.target.value?[event.target.value]:[]);}}>
          <option value="">原音を選択してください</option>{speech.map(c=><option key={c.id} value={c.id}>{c.name} · {(c.startFrame/timeNumber(doc.fps)).toFixed(1)}秒から</option>)}</select></label></div>
          {activeLocks.size>0&&<p className="native-settings-hint">{LOCK_NOT_APPLIED_NOTICE}</p>}
          <NativeScriptPanel ref={scriptPanel} projectId={projectId} state={session.state} busy={editLocked} occurrenceId={chosenOccurrence?.id??''}
            adoption={{bridge:{sessionId:agent.bridge.sessionId,read:()=>{const current=nativeSession.readCurrent();return current?{projectId,revision:sequenceEditorRevision(current.sessionId,current.document.revision),dirty:current.dirty,saving:session.busy,humanBusy:isAgentEditBlocked()||scriptDraft}:null;}},onOpenActivity:()=>setActivityOpen(true),connectionReady:connection.connection==='connected'&&!connection.needsReview&&connection.readySnapshot?.projectId===projectId&&connection.readySnapshot.revision===sequenceEditorRevision(session.state.sessionId,doc.revision)}}
            read={nativeSession.readCurrent} execute={command} save={nativeSession.save} onSourcePreview={()=>player.current?.pause()} onDraft={setScriptDraft} /></>}
        {rightTab === 'transcript' && <div className="native-transcript"><label>発話の使用箇所<select aria-label="発話の使用箇所" value={chosenOccurrence?.id ?? ''} onChange={event=>{setSpeechId(event.target.value);selectLiveClips(event.target.value?[event.target.value]:[]);}}><option value="">{following ? '再生位置の原音（自動）' : '原音を選択してください'}</option>{speech.map(c => <option key={c.id} value={c.id}>{c.name} · {(c.startFrame / timeNumber(doc.fps)).toFixed(1)}秒から</option>)}</select></label>
          {occurrence&&speechContent?.kind==='audio'&&session.state&&<NativeTranscribeControl key={`${projectId}:${speechContent.assetId}:${speechContent.streamIndex}`} projectId={projectId} occurrenceId={occurrence.id}
            assetId={speechContent.assetId} streamIndex={speechContent.streamIndex} state={session.state} busy={editLocked} read={nativeSession.readCurrent} accept={nativeSession.accept} onEngage={pinOccurrence} />}
          <p className="native-subtle">ことばをなぞって、カットする範囲を選択</p><div className="native-words">{words.map((word, index) => <button key={word.id} onPointerDown={() => { wordStart.current = index; pinOccurrence(); }} onPointerUp={() => { selectWords(wordStart.current ?? index, index); wordStart.current = null; }} onClick={event => { if (event.detail === 0) selectWords(index, index); }}>{word.text}</button>)}</div>
          <div className="native-library-actions"><button disabled={!range||!!range.gap||editLocked} onClick={cut}>選択したことばをカット</button>{range&&<button onClick={()=>setRange(null)}>選択を解除</button>}</div>
          {!words.length && <p className="native-subtle">この使用箇所には文字起こしがありません。</p>}
        </div>}
        {rightTab === 'transcript' && session.state && <><div className="native-library-actions"><button disabled={editLocked} onClick={addText}><Icon name="plus" />字幕・テロップ</button><button disabled={editLocked} onClick={()=>addElement('title')}><Icon name="plus" />タイトル</button></div>
          {!!doc.cutArchive?.entries.length&&<button disabled={editLocked||!doc.clips.some(c=>c.content.kind==='telop'&&c.content.data.manual!==true)} onClick={()=>{
            const template=doc.clips.find(c=>selected.includes(c.id)&&c.content.kind==='telop'&&c.content.data.manual!==true)??doc.clips.find(c=>c.content.kind==='telop'&&c.content.data.manual!==true);
            if(template)void command({type:'fill-cut-captions',templateClipId:template.id}).then(ok=>{if(ok)setToast('カット区間の発話に字幕を補完しました');});
          }}>カット区間の字幕を補完</button>}
          <LiveFrame store={playhead} frame={frame} active={!dockHidden}>{captionFrame=>session.state&&<NativeCaptionPanel batchShift={trackLayout} ref={captionPanel} projectId={projectId} state={session.state} read={nativeSession.readCurrent} busy={editLocked||switchingProject} switching={switchingProject} lockedTracks={activeLocks}
            frame={captionFrame} readFrame={liveFrame} playing={playing} selected={selected} onDraft={setCaptionDraft} prepare={prepareCaption} execute={inspectorCommand} runEnd={runEnd}
            onCollapse={id=>setSelected(current=>current.filter(value=>value!==id))}
            onSelect={(id,at)=>{
              userSeek();selectLiveClips([id]);
              // 行の先頭ではなく「字幕が出ているところ」へ送る。共通ガードはタイムラインと同じ。
              const clip=nativeSession.readCurrent()?.document.clips.find(item=>item.id===id);
              if(!clip||playing||activeCutId!==null||cutSource.active){seekProgram(at);return;}
              const target=clipSeekTarget(clip,liveFrame(),null);
              if(target.frame!==null)seekProgram(target.frame);
              else if(target.reason)setNotice(target.reason);
            }}
            onStyle={id=>{selectLiveClips([id]);void changeRightTab('properties');}}/>}</LiveFrame>
          {cutPanelOpen&&<button disabled={session.busy} onClick={()=>void flushViewInputs().then(ok=>{if(ok)setCutPanelOpen(false);})}>カットの詳細を閉じる</button>}
          <LiveFrame store={playhead} frame={frame} active={mode!=='review'&&!dockHidden}>{cutFrame=>session.state&&<NativeCutPanel ref={cutPanel} readFrame={liveFrame} allowEndRestore={unlinkedTrimEligible} playing={playing} compact={!cutPanelOpen} visible={mode!=='review'&&!dockHidden} projectId={projectId} state={session.state} read={nativeSession.readCurrent} busy={nativeSession.busy||agent.busy||switchingProject}
            onImportLegacyHistory={async()=>{if(timeline.current&&!await timeline.current.flush())return false;return nativeSession.importLegacyCutHistory();}}
            frame={cutFrame} activeId={activeCutId} prepare={prepareViewInputs} execute={inspectorCommand} runEnd={runEnd} onWorking={setCutWorking}
            onRestored={at=>{setRange(null);setActiveCutId(null);seekProgram(at);}}/>}</LiveFrame>
        </>}
  </div>;
  const addBar = mode==='review'?undefined:(
    <NativeAddBar vertical={!trackLayout} inTimeline={trackLayout} disabled={editLocked} onAddText={addText}
      timelineMenu={timelineAddMenu} ariaShortcut={ariaFor(keymap,'open-text-add')}
      onAddTitle={()=>addElement('title')} onPickShape={kind=>setShapeTools({kind})}
      onGoMaterials={target=>{openLeft('materials');void changeTab(target).then(()=>setPlaceHighlight(target));}}/>
  );
  const overrideHeight = trackLayout ? trackTrackHeightOverride?.height : undefined;
  const heightSetting = overrideHeight === undefined ? trackHeight : overrideHeight === MIN_TRACK_HEIGHT ? MIN_TRACK_HEIGHT : MAX_TRACK_HEIGHT;
  const timelineOptions = (<div className="native-timeline-options"><button className="btn-ghost" disabled={editLocked} onClick={() => addTrack('visual')}><Icon name="plus" />映像トラック</button><button className="btn-ghost" disabled={editLocked} onClick={() => addTrack('audio')}><Icon name="plus" />音声トラック</button><button className="native-toggle" aria-pressed={waveform==='large'} onClick={()=>{const next=waveform==='large'?'standard':'large';setWaveform(next);saveWaveformPref(next);}}>大きい波形</button><label className="native-track-height-control">高さ<input aria-label="トラックの高さ" title="全トラックの高さを調整" type="range" min={MIN_TRACK_HEIGHT} max={MAX_TRACK_HEIGHT} step="1" value={heightSetting} onChange={event=>{const value=Number(event.target.value);if(trackLayout)setTrackTrackHeightOverride({});setTrackHeight(value);saveTrackHeight(value);}} /></label><label>ズーム<input aria-label="タイムラインのズーム" type="range" min={minZoom} max="12" step=".01" value={zoom} onChange={event => setZoom(Number(event.target.value))} /><span className="native-zoom-value">{zoom.toFixed(2)}×</span></label><button className="btn-ghost" aria-label="タイムラインを全体表示" title="動画全体が画面に収まる倍率へ戻す" disabled={session.busy} onClick={()=>timeline.current?.fitZoom()}>全体</button></div>);
  // AI タブの土台: 今の状況を送る（AI タブを開くと、この画面が主画面になる）。
  const thumbnailTarget = thumbnail.state ? { documentId: thumbnail.state.document.id, sessionId: thumbnail.state.sessionId, revision: thumbnail.state.document.revision } : null;
  const aiScreen = useMemo(() => nativeAiScreen({ projectId, document: doc ?? null, thumbnailOpen, thumbnail: thumbnailTarget, thumbnailPageId,
    editorSessionId: agent.bridge.sessionId, frame, selected }),
  // eslint-disable-next-line react-hooks/exhaustive-deps -- thumbnailTarget は中身の 3 つで比べる
  [projectId, doc, thumbnailOpen, thumbnailTarget?.documentId, thumbnailTarget?.sessionId, thumbnailTarget?.revision, thumbnailPageId, agent.bridge.sessionId, frame, selected]);
  // 送る時の再生位置は今の値（再生中は描き直さないので aiScreen の位置は再生を始めた時のまま）。
  const aiFocus = useAiFocus(aiScreen, () => nativeAiScreen({ projectId, document: doc ?? null, thumbnailOpen, thumbnail: thumbnailTarget, thumbnailPageId,
    editorSessionId: agent.bridge.sessionId, frame: liveFrame(), selected }));
  const voiceNoteEnabled=useVoiceNoteEnabled();
  const editNoteRequest=useNotesRequest(projectId,editNotesEnabled&&mode==='finish'&&!!doc&&!!notesPart?.requested(doc).length);
  const editNoteStatus=editNotesEnabled&&mode==='finish'?notesPart?.progress(doc,editNoteRequest.view):null;
  const dockTabs:ReadonlyArray<ActivityTab&{controls:string}>=useMemo(()=>{
    const captionCount=doc?.clips.reduce((count,clip)=>clip.content.kind==='telop'?count+1:count,0);
    const base=DOCK_TABS.map(tab=>tab.value==='transcript'?{...tab,count:captionCount}:tab);
    if(editNotesEnabled&&mode==='finish')return [...base,{...NOTES_TAB,label:'指示',count:doc?.editNotes?.length??0}];
    return trackLayout?[...base,{...TRACK_MIXER_TAB,count:doc?.tracks.filter(track=>track.kind==='audio').length}]:base;
  },[doc?.clips,doc?.editNotes,doc?.tracks,editNotesEnabled,mode,trackLayout]);
  /** 右欄の上の 28px の見出し（名前＋件数。O7）。 */
  const dockTitle=rightTab==='ai'?{label:'AI',count:undefined}:rightTab==='history'?{label:'履歴',count:undefined}:dockTabs.find(tab=>tab.value===rightTab)??{label:'調整',count:undefined};
  const requestFlight=useRef(notesPart?.singleFlight()),cancelFlight=useRef(notesPart?.singleFlight());
  const requestNotes=()=>requestFlight.current?.(async()=>{
    if(!notesPart||!editNotesEnabled)return;
    if(!await flushViewInputs())return;
    let current=nativeSession.readCurrent();if(!current)return;
    setRequestingNotes(true);
    try{
      // 依頼は保存した文書に対して固定する（サーバーは未保存を断る）。
      if(current.dirty&&!await session.save())return;
      current=nativeSession.readCurrent();if(!current)return;
      const noteIds=notesPart.openIds(current.document);if(!noteIds.length)return;
      const result=await notesPart.request({projectId,sessionId:current.sessionId,expectedRevision:current.document.revision,noteIds,
        focus:aiFocus.beat(),theme:theme.theme==='light'?'light':'dark',tool:notesPart.savedTool()});
      if(result.session)nativeSession.accept(result.session);
      editNoteRequest.set(result.request);
      if(result.action==='launched')setAiTerminalKey(key=>key+1);
      if(result.action!=='queued')void changeRightTab('ai');
    }catch(error){
      setNotice(notesPart.error(error,false));
      if(notesPart.shouldOpenAi(error))void changeRightTab('ai');
    }finally{setRequestingNotes(false);}
  });
  const cancelNotes=(requestId:string)=>cancelFlight.current?.(async()=>{
    if(!notesPart||!editNotesEnabled)return;
    const current=nativeSession.readCurrent();if(!current)return;
    try{
      nativeSession.accept((await notesPart.cancel({projectId,requestId,sessionId:current.sessionId,expectedRevision:current.document.revision})).session);
      void editNoteRequest.refresh();
    }catch(error){setNotice(notesPart.error(error,true));}
  });
  // プロモードで初めて編集タブを開いた時に、案内を 1 回だけ出す（2026-11-29 段 4。旧い配置の案内の置き換え・新しい鍵）。
  // 出した時点で記録する（閉じ方・再読み込みに関係なく 2 回目は出さない）。編集タブを離れたら閉じる。体験（チュートリアル）の最中と、始めるかどうかが決まるまでは待つ。
  const [styleIntroOpen,setStyleIntroOpen]=useState(false);
  const docReady=!!doc;
  useEffect(()=>{
    if(!proMode||mode!=='edit'||!docReady||thumbnailOpen||tutorial.active||!tutorial.decided){setStyleIntroOpen(false);return;}
    if(proModeIntroShown())return;
    markProModeIntroShown();setStyleIntroOpen(true);
  },[proMode,mode,docReady,thumbnailOpen,tutorial.active,tutorial.decided]);
  // 描画の理由の記録（計測用。window.__harnessRenderTrace が真の時だけ残す。第4弾: 1 操作で何回・なぜ描かれるか）。
  const workspaceTrace=useRef<Record<string,unknown>|null>(null);
  const maskKind=tool==='rect-mask'?'rect':tool==='ellipse-mask'?'ellipse':null;
  const maskTargets=maskKind&&doc?doc.clips.filter(clip=>selected.includes(clip.id)&&(clip.content.kind==='image'||clip.content.kind==='video')):[];
  const maskTarget=maskTargets.length===1?maskTargets[0]:undefined;
  const maskLocked=!!maskTarget&&prunedLocks.has(maskTarget.trackId);
  const effectEditsBlocked=editLocked||workBusy||switchingProject||!!session.state?.externalChange||mode==='review'||!!silencePreview||!!cutSource.active||!!inclusiveActive||thumbnailOpen;
  traceRender('NativeWorkspace',{revision:doc?.revision,sessionState:nativeSession.state,sessionLoading:nativeSession.loading,sessionError:nativeSession.error,saveProgress:nativeSession.saveProgress,workBusy,agentBusy:agent.busy,frame,selected,range,transitionJoinKey,notice,editLocked,
    activeCutId,firstPicture,timelineDragging,playing,minZoom,placeHighlight,inclusiveFrame,inspectorVisual,manipulationBusy,preparingSave,transfer,sceneFadeTarget,cutRestoreSelected,prefs,autoSave,silencePreview,trial,
    ...traceFields('notifications',notifications),...traceFields('learning',learning),...traceFields('thumbnail',thumbnail),...traceFields('trialSwap',trialSwap),...traceFields('imports',imports),...traceFields('resize',resize),...traceFields('materialTrash',materialTrash),...traceFields('agent',agent),...traceFields('nativeSession',nativeSession)},workspaceTrace);
  const shownMenu = trackLayout && !thumbnailOpen && contextMenu ? contextItems(contextMenu.target) : null;
  const renameTrack = trackLayout && !thumbnailOpen && renameTrackId ? doc?.tracks.find(item=>item.id===renameTrackId) : undefined;
  const renameClip = trackLayout && !thumbnailOpen && renameClipId ? doc?.clips.find(item => item.id === renameClipId) : undefined;
  const mixTrack=trackLayout&&!thumbnailOpen&&trackMixId?doc?.tracks.find(track=>track.id===trackMixId&&track.kind==='audio'):undefined;
  const speedClip = trackLayout && !thumbnailOpen && speedClipId ? doc?.clips.find(item => item.id === speedClipId) : undefined;
  const rampClip=trackLayout&&!thumbnailOpen&&rampClipId?doc?.clips.find(item=>item.id===rampClipId):undefined;
  const speedEdit = doc && speedClip && clipSpeedEdit(doc, speedClip, prunedLocks);
  /** 検索窓を開くキー（⌘K・⌘P のうち操作に割り当てられていない方。両方とも割り当て済みなら「…」の「検索窓を開く」からだけ）。 */
  const paletteChord=!keymap.byChord.has('Mod+K')?'Mod+K':!keymap.byChord.has('Mod+P')?'Mod+P':null;
  /** 検索窓（O13）の結果。操作はショートカットの表から、素材は今の案件の素材（workspacePalette.ts）。 */
  const paletteItems=():PaletteItem[]=>workspacePaletteItems({keymap,thumbnailOpen,assets:doc?.assets??[],revealAsset,openSettingsRow:row=>settingsPage.openAt({row})});
  /** 案件（開く）と素材置場の素材（素材タブの素材置場を開く）は、開いた時に読む。 */
  const loadPaletteMore=async(signal:AbortSignal):Promise<PaletteItem[]>=>{
    const [projects,library]=await Promise.allSettled([fetchJson<{projects:ProjectSummary[]}>('/api/projects',{signal}),fetchLibrary(signal)]);
    return [
      ...(projects.status==='fulfilled'?projects.value.projects.filter(project=>project.id!==projectId).map(project=>({id:project.id,group:'projects' as const,label:project.name,hint:'案件を開く',icon:'folder' as const,run:()=>void switchProject(project.id)})):[]),
      // サムネの作業画面には素材タブが無いので、素材置場の素材は出さない（動画の操作と同じ扱い）。
      ...(!thumbnailOpen&&library.status==='fulfilled'&&library.value.ok?[...library.value.catalog.templates.map(item=>({key:item.key,name:item.name})),...library.value.catalog.media.map(item=>({key:item.key,name:item.name}))]
        .map(item=>({id:`library:${item.key}`,group:'assets' as const,label:item.name,hint:'素材置場',icon:'archive' as const,run:()=>{setMaterialSource('library');openLeft('materials');}})):[]),
    ];
  };
  // 始めの画面（下の .native-start と同じ条件: 案件が無く、切り替えの間の枠でもない）の間は、作業画面の要素に data-native-start を付ける
  // （透過の入の規則 native-mg.css がそれで見分ける。:has() で選ぶと、タイムラインの要素を出し入れするたびに全体の見た目を計算し直す）。
  const startShown=!doc&&!(session.loading&&(carried||arriveWithAi));
  return <NativeDeferredReload.Provider value={{
    save:async()=>{
      const generation=saveEpoch.current;
      return await session.save() && generation===saveEpoch.current &&
        await saveThumbnailForLeave() && generation===saveEpoch.current;
    },
    // Reload this page to clear a rejected lazy import from the browser's module cache.
    reload:()=>{tutorial.beforeNavigate(projectId);window.location.reload();},
  }}><main ref={shell} data-panel-layout={layout} data-density={prefs.density} data-thumbnail={thumbnailOpen?'true':undefined} data-native-start={startShown?'true':undefined} {...(timelineDragging?{'data-native-drag':'true'}:{})} className={`native-workspace native-mode-${mode} ${leftCollapsed ? 'native-hide-left' : ''} ${dockHidden ? 'native-hide-right' : ''}`}
    onPointerDownCapture={event=>{
      {const target=event.target as HTMLElement;const control=target.closest<HTMLElement>('button,.native-switch');if(control&&!(control as HTMLButtonElement).disabled)uiSound(control.classList.contains('native-toggle')||control.classList.contains('native-track-toggle')||control.classList.contains('native-switch')?'toggle':'press');}
      const active=document.activeElement,target=event.target as HTMLElement;
      if(!target.closest('[data-native-manipulation]'))player.current?.cancelManipulation();
      if(active instanceof HTMLElement&&active.closest('.native-inspector')&&!target.closest('.native-inspector')) {
        // Save/command buttons flush explicitly on click; keep focus until then so
        // the blur commit cannot disable the button before its click is delivered.
        if(target.closest('button,[role=button],[data-native-script-flush]'))event.preventDefault();else active.blur();
      }
    }}
    onKeyDownCapture={event=>{if(event.key!=='Enter'&&event.key!==' ')return;const target=event.target as HTMLElement;if(target.matches('button:not(:disabled)'))uiSound(target.classList.contains('native-toggle')||target.classList.contains('native-track-toggle')?'toggle':'press');else if(target.matches('.native-switch input:not(:disabled)'))uiSound('toggle');}}
    onClickCapture={event=>{
      const active=document.activeElement;
      const target=event.target as HTMLElement;
      if(active instanceof HTMLElement&&active.closest('.native-inspector')&&!target.closest('.native-inspector,[data-native-script-flush]'))active.blur();
    }}
    style={{ '--native-left': `${leftCollapsed ? 0 : effectiveLeft}px`, '--native-right': `${dockHidden ? 0 : effectiveRight}px`, '--native-bottom': `${effectiveBottom}px` } as CSSProperties}>
    <NativeHeader title={doc?.name ?? projectId}
      saveState={thumbnailOpen
        ? (thumbnail.busy ? 'busy' : thumbnail.state?.dirty ? 'dirty' : thumbnail.state ? 'saved' : 'none')
        : session.busy ? 'busy' : (session.state?.dirty || scriptDraft || inspectorDraft) ? 'dirty' : doc ? 'saved' : 'none'}
      mode={thumbnailOpen ? 'thumbnail' : mode} onMode={value => void changeWorkspaceMode(value)} thumbnailUnavailable={doc ? null : '動画の編集データを読み込んでから使えます'}
      canUndo={thumbnailOpen ? !!thumbnail.state?.canUndo : !!session.state?.canUndo} canRedo={thumbnailOpen ? !!thumbnail.state?.canRedo : !!session.state?.canRedo}
      busy={thumbnailOpen ? thumbnail.busy || !thumbnail.state : editLocked}
      onUndo={() => void (thumbnailOpen ? thumbnail.execute({ type: 'undo' }) : command({ type: 'undo' }))}
      pro={editTabVisible(proMode, thumbnailOpen ? 'finish' : mode)} undoLabel={thumbnailOpen ? undefined : nextUndoLabel(session.state?.history)}
      onUndoHint={() => { if (!thumbnailOpen && historyMissing) void refreshHistory(new AbortController().signal).catch(() => {}); }}
      onRedo={() => void (thumbnailOpen ? thumbnail.execute({ type: 'redo' }) : command({ type: 'redo' }))}
      onNotifications={()=>{notifications.markRead();setNotificationsOpen(true);}} notificationsOpen={notificationsOpen} unreadNotifications={notifications.unread}
      onHome={goHome}
      onActivity={() => { connection.clearError(); setActivityOpen(true); if (thumbnailOpen) setNotice('サムネの画面でも、AI が扱うのは動画の編集内容だけです（サムネは対象外）。'); }}
      onWorkspaces={trackLayout&&!thumbnailOpen&&doc?()=>setWorkspacePresetsOpen(true):undefined}
      workspacePresets={()=>readNativeWorkspacePresets().map(preset=>({label:preset.name,run:()=>void applyWorkspacePreset(preset.arrangement)}))}
      onShortcuts={()=>setShortcutsOpen(true)} shortcutsKey={keymap.byAction.get('help')?.[0]?displayTokens(keymap.byAction.get('help')![0]!):undefined}
      onTutorial={()=>{setHelpTopic(null);setSettingsOpen(false);openOnboarding();}} onCheckUpdate={requestUpdateCheck}
      onPalette={openCommandPalette} paletteKey={paletteChord?displayTokens(paletteChord):undefined}
      onSettings={()=>setSettingsOpen(open=>!open)} settingsOpen={settingsOpen} onHelp={()=>openHelp()} themePreference={theme.preference} onTheme={theme.setPreference}
      autoSave={autoSave} onAutoSave={value => { setAutoSave(value); saveAutoSaveEnabled(value); }}
      onSave={() => void (thumbnailOpen ? saveThumbnail() : session.save())}
      saveDisabled={thumbnailOpen ? !thumbnail.state || thumbnail.busy : !doc || session.busy || preparingSave}
      saveProgress={thumbnailOpen ? thumbnail.saveProgress : nativeSession.saveProgress??(preparingSave?0:null)}
      exportControl={thumbnailOpen ? <ThumbnailExportControl projectId={projectId} session={thumbnail} exporter={thumbnailExport} pageId={thumbnailPageId} /> : doc && <NativeExportControl key={projectId} ref={videoExport} sequence={doc} projectId={projectId} disabled={session.busy} disabledReason={trial?'試し表示中は書き出せません':undefined} revision={doc.revision} resolution={doc.resolution} save={session.save} onBusyChange={setExportBusy} onComplete={openLearning} claimPaidOffer={claimWorkspaceOffer} onOpenHelp={()=>openHelp('render')} />} />
    {doc && !thumbnailOpen && <SlidesImportNotice key={projectId} projectId={projectId} frame={frame} readFrame={liveFrame} busy={session.busy} read={nativeSession.readCurrent} accept={nativeSession.accept} />}
    {connection.transportError && <div className="native-notice native-connection-notice" role="status"><span>{connection.transportError}</span></div>}
    {!!unavailableReferences.length&&<div className="native-notice native-reference-notice" role="alert">
      <div><strong>{unavailableReferences.some(asset=>referenceStatuses[asset.id]?.state==='missing')?'素材が見つかりません':'素材の接続を確認してください'}（{unavailableReferences.length}件）</strong><p>外付けドライブが接続されているか確認してください。場所が変わった場合はリンクし直せます。編集内容は保持されています。</p></div>
      <div className="native-reference-actions">{unavailableReferences.map(asset=><button key={asset.id} className="btn-ghost" disabled={editLocked||!!transfer} title={referenceStatuses[asset.id]?.message} onClick={()=>openReferencePicker(asset)}>{asset.name}をリンクし直す</button>)}</div>
    </div>}
    {session.state?.externalChange && <div className="native-notice" role="alert"><span>外部で編集データが変更されました。{session.state.externalChange.summary}。
      {session.state.dirty || scriptDraft || inspectorDraft || captionDraft ? '未保存の編集があります。現在の内容は保持しています。' : '再読み込みで保存済みの変更を取り込めます。'}</span>
      <button className="btn-ghost" disabled={session.busy} onClick={() => {
        if (!window.confirm('外部の保存内容を読み込みます。現在の未保存入力とUndo履歴は破棄されます。続けますか？')) return;
        void session.reloadExternal().then(ok=>{if(ok){tutorial.beforeNavigate(projectId);if(onReload)onReload();else window.location.reload();}});
      }}>保存内容を再読み込み</button></div>}
    {(session.error || notice || legacyChanged || connection.needsReview) && <div className="native-notice" role="alert"><span>{session.error ?? notice ?? (connection.needsReview?'AI編集の結果を確認するまで自動保存を停止しています。「AIの作業」で現在の内容を確認してください。':'旧形式のファイルに変更があります。現在の編集には取り込まれていません。')}</span><button className="btn-ghost native-header-icon" aria-label="通知を閉じる" onClick={() => { session.clearError(); setNotice(null); setLegacyChanged(false); }}><Icon name="x" /></button></div>}
    {styleIntroOpen&&mode==='edit'&&!thumbnailOpen&&<NativeProModeIntro onHelp={()=>openHelp('layout')} onClose={()=>setStyleIntroOpen(false)}/>}
    <div className="native-toast-region" data-native-toast-announcement role={toast ? "status" : undefined} aria-live="polite" aria-atomic="true">
      {toast && <NativeToast key={toast.id} id={toast.id} message={toast.message} announce={false} onClose={() => setToast(null)} />}
    </div>
    {materialTrash.dialogs}
    {librarySave && <NativeLibrarySaveDialog assetName={librarySave.asset.name} onClose={() => setLibrarySave(null)} onSave={async (name, desc) => {
      const result = await saveToLibrary({ projectId, assetId: librarySave.asset.id, kind: librarySave.kind, name, desc });
      library.reload();
      setToast([result.created ? '素材置場に保存しました' : '同じ素材が素材置場にあります', result.warning].filter(Boolean).join(' '));
    }} />}
    {shortcutsOpen && <NativeShortcutsDialog rows={shortcutRows(keymap)} onClose={() => setShortcutsOpen(false)} onOpenHelp={()=>openHelp(trackLayout?'track-context':undefined)} />}
    {settingsOpen && <NativeSettingsPage target={settingsPage.target} onOpenOnboarding={openOnboarding} editNotesEnabled={editNotesEnabled} prefs={prefs} onPrefs={setPrefs} themePreference={theme.preference} onTheme={theme.setPreference} onOpenShortcuts={() => setShortcutsOpen(true)} onOpenKeymapEditor={() => setKeymapEditorOpen(true)} onOpenHelp={openHelp} covered={helpTopic !== null} onClose={() => setSettingsOpen(false)}
      showPluginSettings={tutorial.decided&&!tutorial.active} beforePluginRestart={saveWorkspaceForLeave}
      panelLayout={mode==='review'?null:panelLayouts[mode as 'edit'|'finish']} panelLayoutNote={trackLayout?TRACK_PANEL_NOTE:undefined}
      onPanelLayout={next=>{setPanelLayouts(previous=>({...previous,[mode]:next}));savePanelLayout(mode as 'edit'|'finish',next);}} />}
    {keymapEditorOpen && <NativeKeymapEditor editNotesEnabled={editNotesEnabled} markersEnabled={markersEnabled} proMode={proMode} prefs={keymapState.prefs} style={editStyle} initialMode={mode} onChange={setKeymapPrefs} onClose={() => setKeymapEditorOpen(false)} />}
    {helpTopic !== null && <HelpModal initialTopicId={helpTopic || undefined} returnFocusTo={helpOpener.current} trackLayout={steel} onClose={() => setHelpTopic(null)} onRestartTutorial={() => { setHelpTopic(null); setSettingsOpen(false); tutorial.start(); }} onFeedback={()=>{setHelpTopic(null);setSettingsOpen(false);feedback.launch(thumbnailOpen?'other':exportBusy?'export':'edit');}} />}
    {feedback.card}
    {/* 「…」→「はじめの案内」（O2）。編集画面では ⑤ を「ホームで作る」にする。 */}
    <OnboardingHost themePreference={theme.preference} onTheme={theme.setPreference} onGoHome={goHome} />
    <CommandPalette modKTaken={keymap.byChord.has('Mod+K')} modPTaken={keymap.byChord.has('Mod+P')} items={paletteItems} loadMore={loadPaletteMore} />
    {notificationsOpen && <NativeNotifications projectId={projectId} history={notifications.history} storageError={notifications.storageError} onClear={notifications.clear} onClose={()=>{notifications.markRead();setNotificationsOpen(false);}}
      onReport={record=>{
        notifications.markRead();setNotificationsOpen(false);
        feedback.launch(record.source.includes('書き出し')?'export':thumbnailOpen?'other':'edit',record.message,doc?.name);
      }}/>}
    <NativeLearningReview learning={learning} />
    {activityOpen && <AgentActivityDialog externalHistory projectId={projectId} credentials={connection.credentials} connection={connection.connection}
      connectionError={connection.error??connection.transportError} onClose={()=>setActivityOpen(false)} />}
    <TutorialOverlay tutorial={tutorial} options={tutorial.overlayOptions} />
    <input ref={fileInput} type="file" multiple hidden accept="video/*,audio/*,image/*,.cube" onChange={event => { void importFiles(event.target.files,true); event.target.value = ''; }} />
    {fileReference.picker}
    {referencePicker&&<MediaPicker media="all" title={referencePicker==='add'?'素材を参照して追加':'元の素材に接続し直す'} note={referencePicker==='add'?'元の素材はコピーしません。編集中は保存先のドライブを接続してください。':`「${referencePicker.name}」と同じ内容のファイルを選んでください。カットや字幕はそのまま保持します。`} onPick={file=>void pickReference(file)} onCancel={closeReferencePicker}/>}
    {nativeSession.formatPrompt&&<NativeFormatConfirmDialog onAnswer={nativeSession.formatPrompt.resolve} copyName={nativeSession.formatPrompt.copyName}/>}
    {copyTargets&&<NativeCopyDestinationDialog key={JSON.stringify(copyTargets)} projectId={projectId} targets={copyTargets} onCancel={()=>setCopyTargets(null)}
      onStart={async destination=>{
        if('assetIds' in copyTargets)await startMediaCopy(projectId,copyTargets.assetIds,destination);else await decideImportBatch(projectId,copyTargets.batchId,'copy',destination);
        setCopyTargets(null);setLeftTab('materials');
      }}/>}
    <input ref={lutInput} type="file" hidden accept=".cube" onChange={event => { void importFiles(event.target.files); event.target.value = ''; }} />
    <input ref={musicInput} type="file" hidden aria-label="BGM・効果音ファイル" accept="audio/*,.wav,.mp3,.m4a,.aac,.flac,.ogg" onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)void importMusic(file);}}/>
    {transfer&&<div className="native-transfer"><TaskProgress label={transfer.phase==='uploading'?'素材をコピーしています':transfer.phase==='checking'?'元の素材を確認しています':'素材を解析しています'} compact value={transfer.total?(transfer.loaded??0)/transfer.total:undefined} detail={transfer.name}/>{transfer.phase==='checking'&&<button onClick={fileReference.cancel}>キャンセル</button>}</div>}
    <div className="native-body">
    {!doc&&session.loading&&(carried||arriveWithAi) ? <NativeSwitchFrame trackLayout={trackLayout} markers={markersEnabled} compactMonitors={compactMonitors} meterShown={meterShown} projectId={projectId} leftTab={leftTab} onLeftTab={setLeftTab} leftCollapsed={leftCollapsed} onOpenLeft={tab=>openLeft(tab)} onCollapseLeft={()=>{setLeftHidden(true);setLeftPinned(false);}}
        rightTab={rightTab==='history'?lastDockTab.current:rightTab} dockTabs={dockTabs} ai={dockHidden?null:<AiTerminalSlot terminalKey={aiTerminalKey} focus={aiFocus}/>}/>
    : !doc ? <div className="native-start"><span className="native-start-label">編集ワークスペース</span><h1>{projectId}</h1>{session.loading ? <TaskProgress label="案件を読み込んでいます…"/> : <p>編集内容と素材を、新しい編集画面へ引き継ぎます。</p>}
      {!session.loading && (session.error ? <button onClick={session.retry}>もう一度読み込む</button> : <><button className="btn-primary" disabled={session.busy} onClick={() => void session.migrate()}>{session.busy ? '素材と編集内容を引き継いでいます…' : '編集を始める'}</button><small>元の編集ファイルはそのまま残ります。</small></>)}
    </div> : <div className="native-main">
      {leftCollapsed&&<NativeColumnRail side="left" items={LEFT_RAIL_ITEMS} onExpand={value=>{if(value){importPromptDecided.current=projectId;slowAdvicePrompted.current=projectId;}openLeft(value?value as typeof leftTab:undefined);}}/>}
      <NativeLibraryDrop key={projectId} disabled={session.busy||!!transfer||switchingProject} onFiles={files=>importFiles(files,false,true)}>
        <div className="native-column-head">
          {/* F11: 畳むボタンは欄の外側の角（左欄は左上）。工具の高さのアイコンだけで、名前は吹き出しと aria-label。右欄と鏡写し。 */}
          <button type="button" className="btn-ghost native-column-collapse" aria-expanded={true} aria-label="左パネルを畳む" data-tip="左パネルを畳む" data-tip-side="right" onClick={()=>{setLeftHidden(true);setLeftPinned(false);}}><Icon name="chevron-left" size={14} strokeWidth={2.75} /></button>
          <NativeLeftPanelTabs track={trackLayout} markers={markersEnabled} value={leftTab} onChange={chooseLeftTab} order={leftPanelOrder} onReorder={setLeftPanelOrder}/>
        </div>
        {leftTab==='projects'&&<div id="native-panel-projects"><NativeProjectList projectId={projectId} disabled={session.busy||switchingProject||agent.busy} onPick={id=>void switchProject(id)} onGoHome={goHome}/></div>}
        {showHistory&&NativeHistoryPanel&&<NativeDeferredPanel><NativeHistoryPanel history={session.state?.history} failed={historyMissing&&historyLoadFailed}
          onRetry={()=>retryHistory(attempt=>attempt+1)}
          disabled={!session.state?.history||editLocked||workBusy||switchingProject||!!session.state?.externalChange||mode==='review'||!!silencePreview||!!cutSource.active||!!inclusiveActive||thumbnailOpen}
          onJump={target=>void jumpHistory(command,()=>{const current=nativeSession.readCurrent();return current?{sessionId:current.sessionId,cursor:current.history?.cursor??0}:null;},target,historyJumping)}/></NativeDeferredPanel>}
        {trackLayout&&leftTab==='info'&&doc&&NativeInfoPanel&&<NativeDeferredPanel><LiveFrame store={playhead} frame={frame}>{at=><NativeInfoPanel document={doc} selected={selected} frame={at}/>}</LiveFrame></NativeDeferredPanel>}
        {trackLayout&&leftTab==='effects'&&doc&&NativeEffectsPanel&&<NativeDeferredPanel><NativeEffectsPanel document={doc} selected={selected} locks={activeLocks} onApply={operation=>command(operation)}
          blocked={effectEditsBlocked}/></NativeDeferredPanel>}
        {trackLayout&&markersEnabled&&leftTab==='markers'&&doc&&NativeMarkersPanel&&<NativeDeferredPanel><LiveFrame store={playhead} frame={frame}>{at=><NativeMarkersPanel document={doc} frame={at} readFrame={liveFrame} blocked={editLocked||workBusy||switchingProject||!!session.state?.externalChange}
          onSeek={seekProgram} onAdd={addMarker} onRename={(noteId,text)=>command({type:'update-edit-note',noteId,text,at:new Date().toISOString()})}
          onRemove={noteId=>command({type:'remove-edit-note',noteId})}/>}</LiveFrame></NativeDeferredPanel>}
        {switchingProject&&<TaskProgress label="保存して切り替えています…" compact/>}
        <div className="native-material-content" id="native-panel-materials" role="tabpanel" tabIndex={trackLayout?-1:undefined} aria-label="素材" data-material-source={trackLayout ? materialSource : undefined} data-tutorial="materials" hidden={leftTab!=='materials'}>
        {/* 案内・コピーの進み具合・取り込みの束は、置き場の切替より上（素材置場の表示でも見える。判断待ちの束を選ぶ場所が隠れない） */}
        {visibleAdvice&&<NativeSlowMediaAdvice advice={visibleAdvice} disabled={editLocked||!!transfer} onCopy={ids=>setCopyTargets({assetIds:ids})} onKeepOnce={keepSlowOnce}
          onKeepAlways={ids=>slowAdvice.keepAlways(ids).catch(error=>setNotice(copyErrorMessage(error,'「今後この場所では出さない」を記録できませんでした。')))}/>}
        <NativeCopyProgress jobs={copyJobs.jobs} onCancel={jobId=>cancelMediaCopy(projectId,jobId).then(()=>undefined,error=>{setNotice(copyErrorMessage(error,'コピーを中止できませんでした。'));throw error;})}
          onDismiss={jobId=>dismissMediaCopy(projectId,jobId).then(()=>undefined,error=>{
            // 見つからない（二度押し・他の画面で閉じた後）は閉じられたものとして扱う
            if(error instanceof NativeApiError&&error.status===404)return;setNotice(copyErrorMessage(error,'コピーの作業を閉じられませんでした。'));throw error;})}/>
        <NativeImportBatches batches={imports.pending} unplaced={importUnplaced} disabled={editLocked||switchingProject} onConfirm={(batchId,skipFailed)=>{const owner=importOwner.current;void imports.confirm(batchId,skipFailed).then(ok=>{if(ok&&owner===importOwner.current)setRange(null);});}} onCancel={cancelImport}
          onDecide={(batchId,choice)=>{noteAskedBatch(projectId,batchId);return decideImportBatch(projectId,batchId,choice).catch(error=>{setNotice(copyErrorMessage(error,'選んだ扱いを伝えられませんでした。'));throw error;});}}
          onCopyBatch={batchId=>setCopyTargets({batchId})} unfinishedCopies={unfinishedCopies}/>
        <div className="native-material-source-row"><NativeSegmented<'project'|'library'> className="native-material-source native-seg-grow" role="radiogroup" label="素材の保存先" items={MATERIAL_SOURCES} value={materialSource} onChange={setMaterialSource}/>{materialTrash.button}</div>
        {materialSource==='library'?<NativeLibraryPanel listing={library.listing} loading={library.loading} playingKey={audition.playingId}
          onAudition={auditionLibrary} onPlace={key=>void placeLibrary(key)} disabled={editLocked} busyKeys={placingList} onReload={library.reload}/>:<>
        <NativeSegmented className="native-material-tabs native-seg-grow" role="tablist" label="素材の種類" items={materialTabs} value={tab} onChange={value=>{clearMaterialFilter();void changeTab(value);}}/>
        {(tab==='video'||tab==='image')&&<div className="native-library-actions">
          <button className="btn-tonal" disabled={editLocked} aria-keyshortcuts={ariaFor(keymap,'import-project-media')} onClick={() => openReferencePicker('add')}><Icon name="plus" />素材を追加</button>
          <button className="btn-ghost" disabled={editLocked} onClick={()=>fileInput.current?.click()}>コピーして追加</button>
          </div>}
        {(tab==='bgm'||tab==='se')&&<div className="native-library-actions">
          <button className="btn-tonal" disabled={editLocked} onClick={()=>addMusic(tab==='se'?'effect':'music')}><Icon name="plus" />{tab==='se'?'効果音を追加':'BGM を追加'}</button>
        </div>}
        {!trackLayout && sourceOpen && previewAsset && previewAsset.kind === 'media' && <div className="native-source-preview"><video controls src={sequenceAssetUrl(projectId, previewAsset.id)} onPlay={() => player.current?.pause()} /><button onClick={() => setSourceOpen(false)}>素材プレビューを閉じる</button></div>}
        {placeHighlight===tab&&<p className="native-library-hint" role="status">一覧の「再生位置に置く」（＋）で、再生位置に置けます。</p>}
        {trackLayout&&<div className="native-library-actions" data-material-view-controls>
          <NativeSegmented<'list'|'icons'> label="素材の表示" items={[{value:'list',label:'一覧表示'},{value:'icons',label:'アイコン表示'}] as const}
            value={materialView} onChange={setMaterialView}/>
          <select aria-label="素材の並べ替え" value={materialSort?`${materialSort.column}-${materialSort.direction}`:'added'} onChange={event=>{
            const [column,direction]=event.currentTarget.value.split('-') as [MaterialColumn,'asc'|'desc'];
            setMaterialSort(direction?{column,direction}:null);
          }}>
            <option value="added">追加順</option>
            {MATERIAL_COLUMNS.map(column=><optgroup key={column} label={MATERIAL_COLUMN_LABELS[column]}>
              <option value={`${column}-asc`}>{MATERIAL_COLUMN_LABELS[column]}の昇順</option>
              <option value={`${column}-desc`}>{MATERIAL_COLUMN_LABELS[column]}の降順</option>
            </optgroup>)}
          </select>
        </div>}
        {materialDetails&&<details className="native-material-filter-group" data-compact={compactMaterialFilters||undefined}
          open={!compactMaterialFilters||materialFiltersOpen}>
          <summary onClick={event=>{event.preventDefault();setMaterialFiltersOpen(open=>!open);}}>
            素材の絞り込みと列の設定{filteringMaterials?'（絞り込み中）':''}
          </summary>
          <div className="native-material-filters">
          <input type="search" aria-label="素材の名前を検索" placeholder="素材の名前を検索" value={materialQuery} onChange={event=>setMaterialQuery(event.currentTarget.value)}/>
          <select aria-label="素材の種類を絞る" value={materialType} onChange={event=>setMaterialType(event.currentTarget.value as MaterialType|'')}>
            <option value="">すべての種類</option>
            {Object.entries(MATERIAL_TYPE_LABELS).map(([type,label])=><option key={type} value={type}>{label}</option>)}
          </select>
          <details><summary>列の順番</summary>
            <select aria-label="移動する列" value={movingMaterialColumn} onChange={event=>setMovingColumn(event.currentTarget.value as MaterialColumn)}>
              {materialColumns.map(column=><option key={column} value={column}>{MATERIAL_COLUMN_LABELS[column]}</option>)}
            </select>
            <button type="button" disabled={columnIndex===0} onClick={()=>shiftMaterialColumn(-1)}>左へ</button>
            <button type="button" disabled={columnIndex===materialColumns.length-1} onClick={()=>shiftMaterialColumn(1)}>右へ</button>
          </details>
          </div>
        </details>}
        {trackLayout?<NativeMaterialFolders folders={doc.materialFolders??[]} assets={visibleAssets} selected={selectedMaterial}
          disabled={effectEditsBlocked} icons={materialIcons} renderAsset={assetRow} filtering={filteringMaterials}
          columns={materialDetails&&<div className="native-edit-asset-columns native-material-cells" style={{gridTemplateColumns:materialGrid}}>
            {materialColumns.map(column=><button key={column} type="button" data-material-column={column}
              aria-label={`${MATERIAL_COLUMN_LABELS[column]}で並べ替え${materialSort?.column===column?`（${materialSort.direction==='asc'?'昇順':'降順'}）`:''}`}
              onClick={()=>sortMaterialColumn(column)}>{twoLineMaterials&&column==='usage'?'使用':MATERIAL_COLUMN_LABELS[column]}{materialSort?.column===column&&<span aria-hidden="true"> {materialSort.direction==='asc'?'▲':'▼'}</span>}</button>)}
          </div>}
          empty={<p className="native-library-hint">{filteringMaterials?'条件に合う素材がありません。':MATERIAL_TAB_EMPTY[tab]}</p>}
          luts={tab==='video'&&lutAssets.length>0?<details open className="native-asset-luts"><summary>カラー設定（LUT）</summary>{lutAssets.map(assetRow)}</details>:undefined}
          onSave={(folderId,change)=>command({type:'set-material-folder',folderId:folderId??newId(),...change})}
          onMove={(assetId,folderId)=>{void command({type:'move-material-to-folder',assetId,folderId});}}/>:
        <div className="native-asset-list">
          {!visibleAssets.length&&!(tab==='video'&&lutAssets.length)&&<p className="native-library-hint">{MATERIAL_TAB_EMPTY[tab]}</p>}
          {visibleAssets.map(assetRow)}
          {tab==='video'&&lutAssets.length>0&&<details open className="native-asset-luts"><summary>カラー設定（LUT）</summary>{lutAssets.map(assetRow)}</details>}
        </div>}
        {(tab==='bgm'||tab==='se')&&<><p className="native-library-hint">音声を選んで、音量・ミュート・フェードを調整します。</p>
          <div className="native-caption-list">{doc.clips.filter(c=>c.content.kind==='audio'&&(tab==='se'?c.content.role==='effect':c.content.role!=='effect')).map(c=><button key={c.id} aria-pressed={selected.includes(c.id)} onClick={()=>{void flushViewInputs().then(ok=>{if(ok){selectLiveClips([c.id]);setRightTab('properties');setRightHidden(false);}});}}><small>{c.content.kind==='audio'&&c.content.role==='speech'?'原音':c.content.kind==='audio'&&c.content.role==='music'?'BGM':'効果音'}</small>{c.name}</button>)}</div></>}
        {/* 外した素材は doc.assets から消えるため一覧の行は残らない。ここは「案件から外す」で外した素材と、
            行の「ゴミ箱へ移す」でゴミ箱への移動だけ失敗した素材を拾う別枠（ボタンは行と同じ素材のゴミ箱 API）。
            I2: Undo で doc.assets へ戻った asset は trashableRemovedAssets の時点で除かれている
            （このボタンから doc が参照中のファイルをゴミ箱へ送ってしまう事故を防ぐ。サーバーも同じ条件で断る）。 */}
        {trashableRemovedAssets.length > 0 && <div className="native-asset-removed">
          {/* T28 Minor: 「まだ残っています」と「案件フォルダに残ります」が同じことを二度言っていた。 */}
          <p className="native-library-hint">案件から外した素材（ファイルは案件フォルダに残っています）</p>
          {trashableRemovedAssets.map(asset =>
            <div key={asset.id} className="native-asset-row">
              <span className="native-asset-body"><strong>{asset.name}</strong></span>
              <button className="native-asset-trash" aria-label={`${asset.name}のファイルをゴミ箱へ移す`} disabled={session.busy||copyJobs.activeAssetIds.has(asset.id)}
                onClick={() => void materialTrash.sendToTrash(asset)}>ゴミ箱へ移す</button>
            </div>)}
        </div>}
        <div className="native-library-actions">
          <button disabled={!!materialPreviewReason} aria-describedby={trackLayout&&materialPreviewReason?'native-material-preview-reason':undefined} onClick={()=>openAssetPreview()}>素材を確認</button>
          {selectedMaterial?.file.startsWith('.harness/references/')&&<button disabled={editLocked} onClick={()=>openReferencePicker(selectedMaterial)}>リンクし直す</button>}
        </div>
        {trackLayout&&materialPreviewReason&&<p id="native-material-preview-reason" className="native-library-hint">{materialPreviewReason}</p>}
        <p className="native-library-hint">ドラッグして配置 · {trackLayout?'ダブルクリックで素材を確認':'ダブルクリックで再生位置に追加'}</p>
        </>}
        </div>
      </NativeLibraryDrop>
      <div className="native-resizer native-resizer-left" {...resizeProps('left')} />
      <NativeEditMonitors enabled={trackLayout} compact={compactMonitors} active={monitorState?.active} onChange={selectMonitor}
        onSourceContextMenu={(event, monitor) => openContextMenu(event, {kind:'source-marks'}, monitor)}
        transport={trackLayout ? {
          editRef: sourceTransport, buttons: editButtons.source, fps: doc.fps, canFit:marks.inFrame!==null&&marks.outFrame!==null, onError: setToast,
          onEdit: (kind, range) => placeSource(sourceAsset, kind, range),
          onPreparing: () => setToast(PREPARING_NOTICE), onSettings: () => setSettingsOpen(true),
        } : undefined}
        source={{projectId, asset: sourceAsset, media: sourceMedia, match:monitorState?.match, onPlay: onSourcePlay, onClose: closeAssetPreview}}>
      <NativePreview timecodeEntry={trackLayout} timecodeShortcut={ariaFor(keymap,'open-program-timecode')} releaseSeekFocus={trackLayout} dropFrame={dropFrame}
        onDropFrameChange={canDropFrame ? setDropFrameEnabled : undefined}
        cameraTools={selectedCameras&&<button type="button" disabled={editLocked||switchingProject}
          onClick={()=>{player.current?.pause();setCameraSetup(selectedCameras);}}>アングルの組を作る</button>}
        cameraAngles={trackLayout&&visibleCameras.length>=2&&NativeCameraAngles&&<LiveFrame store={playhead} frame={frame}>{at=>NativeCameraAngles&&<NativeCameraAngles document={doc} projectId={projectId} frame={at}
          clips={visibleCameras} disabled={editLocked||switchingProject} onAngle={selectCameraAngle}
          keyLabel={angle=>keyLabel(keymap,`camera-angle-${angle}` as ActionId)}/>}</LiveFrame>}
        programControls={trackLayout ? {
          panWithHand: tool === 'hand',
          openContextMenu: (event,items) => openContextMenu(event,{kind:'program',items}),
          buttons: editButtons.program, onMarkers: markersEnabled ? openMarkers : undefined, onStillError: setToast, onPreparing: () => setToast(PREPARING_NOTICE), openButtonSettings: () => settingsPage.openAt({ row: 'edit-buttons' }),
          run: runTrack, keyLabel: action => keyLabel(keymap, action), shortcut: action => ariaFor(keymap, action),
          allowIn: marks.inFrame !== null, allowOut: marks.outFrame !== null,
          canRemove: !editLocked && markedRange(marks, doc.sequenceEndFrame) !== null,
          removeReason:editLocked ? '処理が終わってから操作してください。' : undefined,
          blocked: mode === 'review' || !!(trial || silencePreview || cutSource.active || inclusiveActive),
        } : undefined} soloTrackIds={previewSolo} measureAudioTracks={trackLayout&&rightTab==='mixer'&&!thumbnailOpen}
        sessionId={session.state?.sessionId} addBar={trackLayout?undefined:addBar}
        notice={<>{maskKind&&<p className="native-subtle" role="status">{session.state?.externalChange?'外部で編集データが変更されました。画面上部の「保存内容を再読み込み」の案内を確認してください。':
          maskLocked?'切り抜くトラックのロックを外してください。':
          effectEditsBlocked?'処理が終わってから切り抜いてください。':
          maskTarget?'プログラムの画面で切り抜く範囲をドラッグしてください。':'切り抜く映像か画像を1本選んでください。'}</p>}
          {session.state&&<NativeProxyBanner projectId={projectId} sessionId={session.state.sessionId} revision={session.state.document.revision}
          onReady={()=>{player.current?.pause();setMediaGeneration(value=>value+1);setToast('軽量版でプレビューを読み込みました');}}/>}</>}
        onFitPanels={fitPreviewPanels} key={`${projectId}:${mediaGeneration}:${silencePreview?.document.id??cutSource.active?.serial??'program'}`} projectId={projectId} document={trial?.result.preview??silencePreview?.document??inclusiveActive?.document??cutSource.active?.preview??doc} ref={player} onError={failure=>{if(!firstPicture)setFirstPicture(true);if(trial)setTrialFailed(trial.result.preview);notifications.add({severity:'error',source:'プレビュー',message:failure.message,revision:doc.revision,frame:player.current?.frame()??liveFrame()});}} onPlay={onProgramPlay} onPlaybackChanged={playbackChanged} onFrame={previewFrame} onRendered={()=>{if(!firstPicture)setFirstPicture(true);if(silencePreview&&!silenceStarted.current){silenceStarted.current=true;void player.current?.play().catch(e=>setNotice(String(e)));}}} bypassLut={cutSource.active?false:bypassLut} initialFrame={trial?liveFrame():silencePreview?.start??inclusiveActive?.initialFrame??cutSource.active?.initialFrame??liveFrame()} monitor={trial?'プログラム':silencePreview?'変更案':inclusiveActive?'カット込み確認':cutSource.active?'ソース':'プログラム'} onUserSeek={userSeek} onShuttle={key=>{userSeek();player.current?.shuttle(key,false,prefs.shuttleMax);}}
        safeArea={prefs.safeArea&&mode!=='review'}
        visualPreview={silencePreview||inclusiveActive||trial?null:visualPreview}
        shapeDraw={mode==='review'||!!silencePreview||cutSource.active||!!inclusiveActive||!!trial?undefined:maskKind?{kind:maskKind,hideTools:true,owner:maskTarget?.id,color:NEW_SHAPE_COLOR,
          disabled:effectEditsBlocked||!maskTarget||maskLocked,onPick:()=>setTool('select'),onComplete:async shape=>{
            if(!maskTarget||effectEditsBlocked||maskLocked||(shape.kind!=='rect'&&shape.kind!=='ellipse'))return false;
            const current=nativeSession.readCurrent()?.document;
            if(!current)return false;
            try{
              const ok=await command(planShapeMask(current,maskTarget.id,{...shape,kind:shape.kind}));
              if(ok){setTool('select');setRightTab('properties');lastDockTab.current='properties';}
              return ok;
            }catch(error){setToast(error instanceof Error?error.message:'切り抜きを設定できませんでした。');return false;}
          }}:!shapeTools?undefined:{kind:shapeTools.kind,disabled:editLocked||manipulationBusy,color:NEW_SHAPE_COLOR,
          onPick:kind=>setShapeTools({kind}),onComplete:insertShape}}
        monitorControls={trial?<div className="native-cut-source-controls native-trial-controls">
          <span>{`試し表示中：${trial.result.preview.assets.find(asset=>asset.id===trial.assetId)?.name??trial.assetId}。保存されていません`}</span>
          <button disabled={trial.adopting||trialFailed===trial.result.preview} onClick={adoptTrial}>採用</button>
          <button disabled={trial.adopting} onClick={revertTrial}>戻す</button>
        </div>:mode==='finish'&&(inclusiveActive||cutSource.owners.length>0)?<div className="native-cut-source-controls">
          {inclusiveActive&&<span>確認用です。書き出しには含めません。</span>}
          {!!inclusiveActive?.map.unresolved.length&&<button onClick={()=>void openCut(inclusiveActive.map.unresolved[0]!.entryIds[0]!)}
            title="位置や順序が不明なカットは再生に含めていません。詳細から素材を確認し、復元位置を指定できます。">
            位置の確認が必要な{inclusiveActive.map.unresolved.length}区間は再生対象外 · 詳細</button>}
          {!inclusiveActive&&cutSource.owners.length>0&&<><label>確認する素材<select aria-label="カット前を確認する使用箇所" value={cutSource.clipId} disabled={cutSource.pending||session.busy} onChange={event=>cutSource.choose(event.target.value)}><option value="" disabled>使用箇所を選択</option>{cutSource.owners.map((clip,index)=><option key={clip.id} value={clip.id}>{index+1}. {clip.name} · {clip.content.kind==='video'?'映像':'音声'}</option>)}</select></label>
          <button disabled={cutSource.pending||session.busy||!cutSource.clipId||silenceOpen&&!cutSource.active} aria-pressed={!!cutSource.active} onClick={()=>{if(cutSource.active)cutSource.stop();else void cutSource.open();}}>{cutSource.active?'完成動画に戻る':'カット前を確認'}</button></>}
        </div>:undefined}
        manipulation={mode==='review'||!!silencePreview||cutSource.active||!!inclusiveActive||!!trial?undefined:{selected,disabled:session.busy||!!visualPreview,externalBusy:agent.busy,snapEnabled:snap,readDocument:()=>nativeSession.readCurrent()?.document??null,lockStopped:nativeSession.lockStopped,runEnd,onBusy:setManipulationBusy,
          prepare:async()=>{if(inspector.current&&!await inspector.current.flush())return false;return !scriptPanel.current||await scriptPanel.current.flush();},
          commit:async change=>{
            const current=nativeSession.readCurrent()?.document;
            // レビュー M9: 開始時の選択列そのままとの完全一致にはしていない。直接操作できない要素が
            // 選択に混じるドラッグ（begin の除外＝manipulableSelection）では changes が selected の
            // 真部分集合になるのが正しい挙動で、完全一致にすると「除外して残りで操作を続ける」経路が
            // ここで拒否されてしまう。NativePreviewManipulation 側の valid() が
            // gesture 開始時の選択列そのままとの一致を既に見ているため、ここでは
            // 「今 commit しようとしている変更が、現在の選択に含まれるか」だけを二重に確認する。
            if(agent.busy||!current||current.id!==change.documentId||current.revision!==change.revision
              ||!change.changes.length||!change.changes.every(item=>selected.includes(item.clipId))||player.current?.frame()!==change.frame)
              throw new Error('表示や編集内容が変わったため、配置を保存できませんでした。');
            // 複数件でも 1 コマンド。件数ぶんの Undo にしない（競合検査 after.revision>revision+1 もそのまま効く）。
            beginManualEdit();
            const ok=await nativeSession.execute(change.changes.length===1
              ?{type:'update-clip',clipId:change.changes[0]!.clipId,patch:{visual:change.changes[0]!.visual}}
              :{type:'batch',commands:change.changes.map(item=>({type:'update-clip',clipId:item.clipId,patch:{visual:item.visual}}))});
            const after=nativeSession.readCurrent()?.document;
            if(ok&&(!after||after.id!==change.documentId||after.revision>change.revision+1))throw new Error('保存中に別の編集が入りました。最新の配置を確認してください。');
            return ok;
          },
          commitShape:async change=>{
            const current=nativeSession.readCurrent()?.document;
            if(agent.busy||!current||current.id!==change.documentId||current.revision!==change.revision||selected.length!==1||selected[0]!==change.clipId)
              throw new Error('表示や編集内容が変わったため、図形を保存できませんでした。');
            const clip=current.clips.find(item=>item.id===change.clipId);
            if(clip?.content.kind!=='shape')throw new Error('図形を選び直してください。');
            beginManualEdit();
            const ok=await nativeSession.execute({type:'update-clip',clipId:change.clipId,patch:{content:{...clip.content,data:change.data}}});
            const after=nativeSession.readCurrent()?.document;
            if(ok&&(!after||after.id!==change.documentId||after.revision>change.revision+1))throw new Error('保存中に別の編集が入りました。最新の形を確認してください。');
            return ok;
          }}}
        // プレビューで選ぶ（設計書 §4.2）。枠の層と同じ条件で、確認タブ・無音の確認・カット前／カット込みの確認・試し表示では渡さない。
        // 再生中の一時停止と図形ツールの間に選ばない事は NativePreview が受け持つ。鍵は追加の編集配置の編集タブでだけ中身がある（lockedRef）。
        pick={mode==='review'||!!silencePreview||cutSource.active||!!inclusiveActive||!!trial?undefined:{
          selected:()=>selected,
          locks:()=>lockedRef.current,
          // session.busy は AI の操作中も真なので、保存中には AI を除いた忙しさを渡す（AI は aiBusy で別に見る）。
          // 案件の切り替え中（保存の後にサムネの保存を待つ間も含む）は、タイムラインと同じく選ばない。
          admission:()=>pickAdmission({saving:busyBesideAi||switchingProject,manipulationSaving:manipulationBusy,aiBusy:agent.busy,inspectorTrial:!!visualPreview,pendingDraft:inspectorDraft||scriptDraft||captionDraft}),
          flush:flushViewInputs,
          readDocument:()=>nativeSession.readCurrent()?.document??null,
          select:ids=>{selectLiveClips(ids);const last=ids.at(-1);if(last)timeline.current?.revealClipRow(last);},
          clear:()=>setSelected([]),
        }}/>
      </NativeEditMonitors>
      <div className="native-resizer native-resizer-right" {...resizeProps('right')} />
      <section className="native-right-dock" data-finish-tool={mode==='finish'?finishTool:'all'}>
      {connection.placementNotice&&<NativePlacementNotice key={projectId} toastVisible={!!toast} notice={connection.placementNotice} credentials={connection.credentials} onNotice={setToast}/>}
      <div className="native-placement-list">{connection.works?.map(work=><NativePlacementProgress key={JSON.stringify([projectId,work.id])} work={work}
        undoReady={placementUndoReady} prepareUndo={preparePlacementUndo} credentials={connection.credentials} onNotice={setToast}/>)}</div>
      <div className="native-dock-title"><h2>{dockTitle.label}</h2>{dockTitle.count!==undefined&&<span className="native-dock-title-count">{dockTitle.count}</span>}</div>
      {rightContents}
      {trackLayout&&doc&&rightTab==='mixer'&&!thumbnailOpen&&<NativeDeferredPanel><NativeTrackMixer tracks={doc.tracks} playing={playing}
        blocked={effectEditsBlocked} soloDisabled={!!silencePreview||!!trial} locked={prunedLocks} solo={liveSolo}
        read={readTrackLevels}
        onMix={(id,change)=>{
          const track=nativeSession.readCurrent()?.document.tracks.find(item=>item.id===id&&item.kind==='audio');
          return track&&!prunedLocks.has(id)&&sourceEditAvailable()
            ?command({type:'set-track-mix',trackId:id,mix:{...(track.mix??DEFAULT_AUDIO_TRACK_MIX),...change}})
            :Promise.resolve(false);
        }}
        onEnabled={(id,enabled)=>{if(!prunedLocks.has(id)&&sourceEditAvailable())void command({type:'set-track-enabled',trackId:id,enabled});}}
        onSolo={toggleSoloTrack}/></NativeDeferredPanel>}
      {editNotesEnabled&&notesPart&&NotesPanel&&doc&&mode==='finish'&&notesPart.host(rightTab!=='notes',
        <LiveFrame store={playhead} frame={frame} active={rightTab==='notes'&&!dockHidden}>{noteAt=><NotesPanel key={projectId} projectId={projectId} document={doc} insert={noteInsert(noteAt)} draft={noteDraft}
          voiceEnabled={voiceNoteEnabled} active={rightTab==='notes'&&!dockHidden} onVoiceError={setNotice} claimOffer={claimWorkspaceOffer}
          onOpenDraft={openNoteDraftOnce} onCloseDraft={()=>setNoteDraft(null)} registerCommit={registerNoteCommit} onDraftText={setNoteDraftText} selectedId={selectedNoteId} onPick={pickEditNote}
          onAdd={async(at,text)=>{
            const created=new Date().toISOString(),ok=await command({type:'add-edit-note',text,frame:at,at:created});
            if(ok){const added=nativeSession.readCurrent()?.document.editNotes?.find(note=>note.createdAt===created&&note.frame===at);if(added)setSelectedNoteId(added.id);}
            return ok;
          }}
          onUpdate={(id,text)=>command({type:'update-edit-note',noteId:id,text,at:new Date().toISOString()})}
          onRemove={id=>command({type:'remove-edit-note',noteId:id})}
          onStatus={(id,status)=>command({type:'set-edit-note-status',noteId:id,status})}
          request={editNoteRequest.view} onRequest={()=>void requestNotes()} onCancelRequest={id=>void cancelNotes(id)} busy={session.busy||requestingNotes}
          loading={!editNoteRequest.loaded&&notesPart!.requested(doc).length>0}/>}</LiveFrame>)}
      {mode==='finish'&&rightTab==='properties'&&<nav className="native-finish-tools" aria-label="仕上げの調整">{([['all','すべて'],['captions','字幕・テロップ'],['color','カラー'],['audio','音声'],['layout','動き・配置'],['fades','シーン転換']] as const).map(([value,label])=><button key={value} className="native-toggle" aria-pressed={finishTool===value} disabled={silenceBusy} onClick={()=>void chooseFinish(value)}>{label}</button>)}</nav>}
      <div className="native-inspector-host" id="native-panel-properties" hidden={rightTab!=='properties'}>
      {finishHint&&<p className="native-finish-empty" role="status">{finishHint}</p>}
      <TrackNumberFields.Provider value={trackLayout}>{/* 再生位置を読むのは選んだクリップの値（キーフレーム）だけ。何も選んでいない・隠れている時は購読しない。 */}<LiveFrame store={playhead} frame={frame} active={rightTab==='properties'&&!dockHidden&&selected.length>0}>{inspectorFrame=><NativeInspector trackEdit={steel} leadingTools={<>{(mode==='edit'||mode==='finish'&&silenceInFinishTool(finishTool))&&<section className="native-inspector-section" data-group="silence">
        <h3><button type="button" ref={silenceButton} aria-label="無音カット" aria-expanded={silenceOpen} aria-controls="native-silence-settings" disabled={editLocked||!!cutSource.active||!!inclusiveActive} onClick={()=>{if(silenceOpen){closeSilence();return;}void flushViewInputs().then(ok=>{if(ok){player.current?.pause();setSilenceOpen(true);}});}}>
          <span className="native-inspector-section-label">無音カット</span>{!silenceOpen&&<span className="native-inspector-section-summary">トークの間を短縮</span>}<Icon name="chevron-down" size={14}/>
        </button></h3>
        {activeLocks.size>0&&<p className="native-settings-hint">{LOCK_NOT_APPLIED_NOTICE}</p>}
        <div id="native-silence-settings" hidden={!silenceOpen}>
          {silenceOpen&&session.state&&<NativeSilenceCutPanel key={projectId} projectId={projectId} state={session.state} read={nativeSession.readCurrent} accept={nativeSession.accept}
            prepare={flushViewInputs} blocked={nativeSession.busy||agent.busy||cutWorking||boundaryWorking||switchingProject||!!session.state.externalChange||!!trial||!!cutSource.active||!!inclusiveActive}
            selection={range} onBusy={setSilenceBusy} onCandidates={setSilenceCandidates} onPreview={showSilencePreview} onClose={closeSilence}
            finishLabel={mode==='finish'?'完了':undefined} onFinish={mode==='finish'?closeSilence:()=>{closeSilence();void changeMode('finish');}} onUndo={async()=>{showSilencePreview(null);beginManualEdit();await nativeSession.execute({type:'undo'});}}/>}
        </div>
      </section>}
      {/* F1: 「縦・正方形に作り替え」は案件の一覧の下から、案件全体の操作（無音カットの下）へ移した。案件を複製するので、選んだクリップに関わらず出す。 */}
      {trackLayout&&mode==='edit'&&doc&&<section className="native-inspector-section" data-group="reframe">
        <h3><button type="button" aria-label="縦・正方形に作り替え" disabled={session.busy||switchingProject||agent.busy||!!trial} onClick={()=>void flushViewInputs().then(ok=>{if(ok){player.current?.pause();setReframeOpen(true);}})}>
          <span className="native-inspector-section-label">縦・正方形に作り替え</span><span className="native-inspector-section-summary">別の案件として作る</span><Icon name="chevron-right" size={14}/>
        </button></h3>
      </section>}</>} ref={inspector} groupOpen={inspectorOpen} onGroupOpen={(key,open)=>setInspectorOpen(current=>current[key]===open?current:{...current,[key]:open})} projectId={projectId} readDocument={()=>session.readCurrent()?.document??null} frame={inspectorFrame} readFrame={liveFrame} onSeek={seekProgram} onPrepareTextStyles={session.prepareTextStyles} onDraftChange={setInspectorDraft} document={doc} selected={selected} disabled={editLocked} maskExternalChange={!!session.state?.externalChange} externalBusy={agent.busy} bypassLut={bypassLut} onBypass={setBypass} onCommand={propertyCommand} onUploadLut={() => lutInput.current?.click()} showSceneFades={mode==='finish'} sceneFadeSwitching={sceneFadeSwitching} sceneFadeTarget={sceneFadeTarget} onSceneFadeTargetChange={selectSceneFade} transitionJoinKey={transitionJoinKey} onTransitionJoin={async key=>{if(!await flushViewInputs())return false;setTransitionJoinKey(key);return true;}} onPreviewVisual={previewInspectorVisual} exporting={exportBusy} onNotice={setNotice} lockStopped={nativeSession.lockStopped} runEnd={runEnd}
        trialSwap={{trial,error:trialSwap.error,disabled:trial?trial.adopting:workBusy||switchingProject,onStart:assetId=>{
          // 選択が試しの対象として成り立たなければ何もしない（節の表示・試しの継続と同じ述語）。同じ使用箇所で試し中なら切替として扱う。
          const id=selected[0];if(!id||!trialSelectable(doc,selected))return;if(trial?.result.clipIds.includes(id))chooseTrial(assetId);else void startTrial(id,assetId);},onChoose:chooseTrial,onEndMode:trialEndMode}} onRegisterAssets={async assetIds=>{
        const current=nativeSession.readCurrent();if(!current)return false;
        try{nativeSession.accept(await nativeRequest<NativeSession>(projectId,'/register',{sessionId:current.sessionId,expectedRevision:current.document.revision,executionId:crypto.randomUUID(),assetIds}));return true;}
        catch(error){setNotice(error instanceof Error?error.message:'補正した音声を取り込めませんでした。');return false;}
      }}/>}</LiveFrame></TrackNumberFields.Provider>
      </div>
      {rightTab==='history'&&!thumbnailOpen&&!dockHidden&&session.state&&<NativeVersionHistoryPanel key={projectId} projectId={projectId}
        savedContentHash={session.state.savedContentHash} dirty={session.state.dirty}
        disabled={session.busy||switchingProject||!!session.state.externalChange||!!trial}
        read={()=>{const current=nativeSession.readCurrent();return current?{sessionId:current.sessionId,revision:current.document.revision}:null;}}
        prepare={flushViewInputs} onRestored={nativeSession.accept} onOpenProject={id=>void switchProject(id)} onNotice={setToast}/>}
      {rightTab==='ai'&&!thumbnailOpen&&!dockHidden&&<div className="native-ai-panel" id="native-panel-ai">
        {editNoteStatus&&notesPart?.status(editNoteStatus)}
        <AiTerminalSlot terminalKey={aiTerminalKey} focus={aiFocus}/></div>}
      </section>
      <div className="native-resizer native-resizer-bottom" {...resizeProps('bottom')} onDoubleClick={()=>setBottomAuto(true)} title="ドラッグで高さを調整。ダブルクリックで自動に戻す" />
      {trackLayout&&<NativeToolColumn items={toolItems} buttons={editButtons.tools} value={tool} onChange={setTool} history={toolSlotHistory.current}
        onText={addText} onTitle={()=>addElement('title')} addDisabled={editLocked}
        onShape={kind => setShapeTools({kind})}/>}
      <div className="native-edit-sequence" ref={trackLayout ? sequenceLayout : undefined} data-audio-meter={meterShown?'true':undefined}>
      <section className="native-timeline-panel" data-tutorial="timeline">

        <div className="native-timeline-toolbar" ref={toolbar}>
        {trackLayout&&<NativePreparingButton control="sequence:close-tab" label="シーケンスタブを閉じる" icon="x" className="native-toggle-icon" onNotice={()=>setToast(PREPARING_NOTICE)}/>}
        <strong>シーケンス</strong>
        {trackLayout&&<>
          <NativePreparingButton control="sequence:tab-menu" label="シーケンスタブのメニュー" icon="rows" className="native-toggle-icon" onNotice={()=>setToast(PREPARING_NOTICE)}/>
          <NativePreparingButton control="sequence:select-tab" label="別のシーケンスタブを選ぶ" icon="chevron-right" className="native-toggle-icon" onNotice={()=>setToast(PREPARING_NOTICE)}/>
        </>}{mode==='finish'&&<button data-native-script-flush disabled={session.busy} onClick={()=>void flushViewInputs().then(ok=>{if(ok){player.current?.pause();setCutPanelOpen(true);setRightTab('transcript');setRightHidden(false);}})}>カットの詳細</button>}{mode==='finish'&&cutRestoreSelected&&!range&&!selected.length&&<button disabled={editLocked} onClick={()=>void timeline.current?.restoreCut()}>選択範囲を戻す</button>}
        {mode==='edit'&&trackLayout&&<label className="native-unlinked-trim"><input type="checkbox" checked={unlinkedTrimEligible&&unlinkedTrim} disabled={!unlinkedTrimEligible||session.busy} onChange={event=>setUnlinkedTrim(event.target.checked)}/>連動せずにトリム</label>}
        {!trackLayout&&<NativeSegmented className="native-tools" label="工具" items={toolItems} value={tool} onChange={value => setTool(value as NativeTool)} />}
        {mode==='finish'&&<NativeSwitch className="native-cut-playback-toggle" label="カット区間も再生" checked={!!inclusiveActive}
          disabled={editLocked||!doc.cutArchive?.entries.length||silenceOpen&&!inclusiveActive} onChange={()=>void toggleInclusive()}/> }
        {trackLayout&&<NativePreparingButton control="sequence:insert-sequence" label="別の並びをまとめて入れる" icon="panel-left" className="native-toggle-icon" onNotice={()=>setToast(PREPARING_NOTICE)}/>}
        <button className="native-toggle native-toggle-icon" aria-pressed={snap} aria-keyshortcuts={ariaFor(keymap,'snap-toggle')} aria-label="スナップ" data-tip={['スナップ', keyLabel(keymap,'snap-toggle')].filter(Boolean).join(' ')} onClick={() => setSnap(!snap)}><Icon name="magnet" /></button>
        {trackLayout&&<><button type="button" className="native-toggle native-toggle-icon" aria-label="映像と音声をまとめて選ぶ"
          data-tip={linkedSelection ? "映像と音声をまとめて選ぶ（入）" : "映像と音声をまとめて選ぶ（切）"} aria-pressed={linkedSelection} onClick={()=>setLinkedSelection(current=>!current)}><Icon name="link"/></button><button type="button" className="native-toggle native-toggle-icon"
          aria-label="再生ヘッドの後のクリップを選択" data-tip="再生ヘッドの後のクリップを選択"
          onClick={()=>selectLiveClips(selectAlongTimeline(doc, liveFrame(), 'forward', null, activeLocks))}><Icon name="step-forward"/></button>{markersEnabled&&<button type="button" className="native-toggle native-toggle-icon" aria-label="マーカーを追加"
          data-tip="マーカーを追加" onClick={openMarkers}><Icon name="message"/></button>}<NativeViewMenu label="タイムライン表示設定" iconOnly>
          <div className="native-timeline-display-options" role="group" aria-label="タイムラインに表示するもの">
            {TIMELINE_DISPLAY_ITEMS.filter(([id])=>markersEnabled||id!=='markers').map(([id,label]) => <label key={id} className="native-check">
              <input type="checkbox" checked={timelineDisplay[id]} onChange={event => {
                const checked=event.currentTarget.checked;
                setTimelineDisplay(previous=>({...previous,[id]:checked}));
              }}/>{label}
            </label>)}
          </div>
          <label className="native-check"><input type="checkbox" checked={followSelection}
            onChange={event=>setFollowSelectionKey(event.currentTarget.checked ? targetKey : null)}/>再生位置に選択を追従</label>
          <label className="native-timeline-display-choice">吸着の距離 <select value={snapDistancePx}
            onChange={event => setSnapDistancePx(Number(event.currentTarget.value))}>
            {TIMELINE_SNAP_DISTANCES.map(([distance,label]) => <option key={distance} value={distance}>{label}</option>)}
          </select></label>
          {canDropFrame && <label className="native-check"><input type="checkbox" checked={dropFrame}
            onChange={event => setDropFrameEnabled(event.currentTarget.checked)}/>ドロップフレーム表示</label>}
          <div className="native-timeline-options" role="group" aria-label="全トラックの高さ">
            <button type="button" className="btn-ghost" aria-keyshortcuts={ariaFor(keymap,'track-heights-compact')}
              onClick={()=>setTrackTrackHeightOverride({height:MIN_TRACK_HEIGHT})}>すべてのトラックを狭める</button>
            <button type="button" className="btn-ghost" aria-keyshortcuts={ariaFor(keymap,'track-heights-expand')}
              onClick={()=>setTrackTrackHeightOverride({height:TRACK_TRACK_HEIGHT_MAX})}>すべてのトラックを広げる</button>
            <button type="button" className="btn-ghost" disabled={overrideHeight===undefined}
              onClick={()=>setTrackTrackHeightOverride({})}>個別の高さに戻す</button>
          </div>
          {timelineOptions}
        </NativeViewMenu></>}

        {/* Track 配置の編集タブでは詰めるかどうかを工具で決める（詰めて調整）。効かない切替は出さない */}
        {!trackLayout&&<button className="native-toggle native-toggle-icon" aria-pressed={rippleOn} aria-keyshortcuts={ariaFor(keymap,'ripple-toggle')} aria-label="詰める" data-tip={['詰める', keyLabel(keymap,'ripple-toggle')].filter(Boolean).join(' ')}
          aria-description="端を短くした範囲を全トラックから取り除き（元映像から戻すで復元可）、延長で右隣を押し出す"
          disabled={!rippleUsable} onClick={() => setRipple(!rippleOn)}><Icon name="ripple" /></button>}
        {trackLayout ? addBar : toolbarNarrow ? <NativeViewMenu>{timelineOptions}</NativeViewMenu> : timelineOptions}
      </div>
        {trackLayout && !doc.clips.length && <div className="native-timeline-empty-actions">
          {assets.some(asset=>asset.kind==='media'||asset.kind==='image') ? <>
            <span>素材一覧の「再生位置に置く」で編集を始められます。</span>
            <button type="button" className="btn-ghost" onClick={()=>{openLeft('materials');setMaterialSource('project');}}>素材一覧を表示</button>
          </> : <>
            <span>素材を読み込んで編集を始めます。</span>
            <button type="button" className="btn-ghost" disabled={editLocked||!!transfer||switchingProject}
              title={editLocked||transfer||switchingProject?'処理が終わってから操作してください。':undefined}
              onClick={()=>{openLeft('materials');setMaterialSource('project');openReferencePicker('add');}}>素材を読み込む</button>
          </>}
        </div>}
        <NativeTimeline effectDropBlocked={effectEditsBlocked} showSequenceMarkers={trackLayout&&markersEnabled} linkedSelection={trackLayout && linkedSelection} onPreparing={trackLayout ? () => setToast(PREPARING_NOTICE) : undefined} editNotes={editNotesEnabled&&mode==='finish'?{notes:editNotes.notes,draft:editNotes.draft&&{...editNotes.draft,text:noteDraftText,onFocus:focusNoteDraft},selectedId:selectedNoteId,onPick:pickEditNote}:undefined} key={`${projectId}:${mediaGeneration}`} ref={timeline} noticeReset={timelineNoticeReset} keptNotice={keptNotice} projectId={projectId} sessionId={session.state?.sessionId} trackHeight={trackHeight} waveform={waveform} archivedPlayhead={inclusiveActive?inclusiveMarker:cutSource.marker} silenceCandidates={silenceCandidates} cutSourceActive={!!silencePreview||!!cutSource.active||!!inclusiveActive} playing={playing} busy={session.busy||switchingProject||manipulationBusy} trialClipIds={trial?.result.clipIds} editLocked={!!trial} onEditLocked={()=>setNotice(TRIAL_LOCKED)} mode={mode} activeCutId={activeCutId} onSelectCut={id=>{player.current?.pause();setActiveCutId(id);setSelected([]);setRange(null);}} onOpenCut={id=>void openCut(id)} onZoomChange={setZoom} onDragStateChange={setTimelineDragging} onMinZoom={setMinZoom} solo={liveSolo} soloDisabled={!!silencePreview||!!trial} onToggleSolo={toggleSoloTrack} targets={targets} targetsTouched={targetOverrides.size>0} onToggleTarget={toggleTargetTrack} locked={prunedLocks} onToggleLock={toggleLockTrack} chrome={timelineChrome} document={doc} frame={frame} playheadStore={playhead} selected={selected} range={range} tool={tool} zoom={zoom} snap={snap} ripple={(trackLayout?tool==='ripple':rippleOn)&&rippleUsable} rippleUnavailable={rippleUnavailable} inOut={trackLayout&&doc?markedRange(marks,doc.sequenceEndFrame):null} selectGaps={trackLayout} seekOnClipClick={!trackLayout} stopAtMediaEnd={trackLayout} followPlayhead={trackLayout} onSelect={ids=>{player.current?.pause();void flushViewInputs().then(ok=>{if(ok)selectLiveClips(ids);});}} onRange={selectLiveRange}
          trackSourceControls={trackLayout?trackSourceControls:undefined}
          steelClips={steel} prepareCut={prepareViewInputs} readDocument={()=>nativeSession.readCurrent()?.document??null} onCutWorking={setBoundaryWorking} onRestoreSelection={setCutRestoreSelected}
          onCutCommand={async(operation,expected)=>{
            // The row owns this pending operation; do not recursively flush it.
            if(trial){setNotice(TRIAL_LOCKED);return false;}
            if(!await prepareViewInputs())return false;
            const current=nativeSession.readCurrent()?.document;
            if(agent.busy||switchingProject||!current||current.id!==expected.documentId||current.revision!==expected.revision)return false;
            const reviewing=!!inclusiveActive,reviewFrame=inclusiveFrame;
            const ok=await inspectorCommand(operation);
            if(ok&&reviewing){
              const next=nativeSession.readCurrent();
              if(next)try{
                const preview=cutInclusivePreview(next.document),at=Math.max(0,Math.min(reviewFrame,preview.map.displayEnd-1));
                setInclusiveFrame(at);setInclusive({...preview,source:next.document,sessionId:next.sessionId,initialFrame:at});
              }catch(error){setNotice(error instanceof Error?error.message:String(error));}
            }
            return ok;
          }}
          resolveLibraryDropTrack={(key, at, trackId) => {
            const listing = library.listing;
            if (!doc || !listing?.ok) return undefined;
            const target = findLibraryTarget(listing.catalog, key);
            if (!target) return undefined;
            // trackId は Timeline で鍵を避けた後の段。テンプレートだけ共有の空き判定を加える。
            return target.kind === 'template' ? libraryTemplateTrack(doc, target.item, at, trackId, lockedRef.current) : trackId;
          }}
          libraryDuration={key => {
            const listing = library.listing, fps = doc ? timeNumber(doc.fps) : 0;
            if (!listing?.ok || !fps) return undefined;
            const target = findLibraryTarget(listing.catalog, key);
            if (!target) return undefined;
            const seconds = target.item.durationSec;
            return seconds === undefined ? undefined : target.kind === 'template' ? Math.max(1, Math.round(seconds * fps)) : Math.max(1, Math.ceil(seconds * fps));
          }}
          onDisplaySeek={inclusiveActive?at=>{void player.current?.seek(at);}:undefined}
          display={trackLayout ? timelineDisplay : undefined}
          dropFrame={dropFrame}
          snapDistancePx={trackLayout ? snapDistancePx : undefined}
          trackTrackHeightOverride={trackLayout ? trackTrackHeightOverride : undefined}
          onEditContextMenu={trackLayout ? openContextMenu : undefined}
          unlinkedTrim={unlinkedTrimEligible&&unlinkedTrim}
          onSeek={at=>{userSeek();seekProgram(at);}} onCommand={command} runEnd={runEnd} onDrop={(assetId,at,trackId,targetKind)=>insertAsset(assetId,at,trackId,undefined,targetKind)} importFrames={importFramesNow} beforeFirstPicture={beforeFirstPicture} waveformsHeld={waveformsHeld} onCancelImport={cancelImport} onLibraryDrop={(key,at,trackId,targetKind)=>{void placeLibrary(key,at,trackId,targetKind);}} onSceneFade={target=>{void selectSceneFade(target);}}/>
        <div className="native-timeline-footer"><NativeTimelineHints hints={footerHints(tool, !!range, keymap)} range={range && <span className="native-hint native-hint-range">{range.startFrame}–{range.endFrame} fr</span>} onAll={() => setShortcutsOpen(true)}/><span>{doc.clips.length} クリップ · {doc.tracks.length} トラック</span></div>
      </section>
      {meterShown&&<NativeAudioMeter playing={playing} read={readAudioLevels}/>}
      </div>
    </div>}
    {contextMenu && shownMenu && <NativeContextMenu {...shownMenu} point={contextMenu.point} scrollAnchor={contextMenu.scrollAnchor} onDismiss={dismissContextMenu}/>}
    {renameTrack && <NativeClipNameDialog key={renameTrack.id} kind="track" name={renameTrack.name} onClose={()=>setRenameTrackId(null)}
      onSave={name=>sourceEditAvailable() ? command({type:'rename-track',trackId:renameTrack.id,name}) : Promise.resolve(false)}/>}
    {renameClip && <NativeClipNameDialog key={renameClip.id} name={renameClip.name} onClose={() => setRenameClipId(null)}
      onSave={name => command({type:'update-clip',clipId:renameClip.id,patch:{name}})}/>}
    {trackLayout&&cameraSetup&&NativeCameraDialog&&<NativeCameraDialog {...cameraSetup} onClose={()=>setCameraSetup(null)} onCreate={async audioId=>{
      const applied=await command({type:'create-camera-group',groupId:crypto.randomUUID(),
        videoIds:cameraSetup.videos.map(clip=>clip.id),audioId});
      if(applied)seekProgram(cameraSetup.videos[0]!.startFrame);
      return applied;
    }}/>}
    {trackLayout&&reframeOpen&&doc&&NativeReframeDialog&&<NativeReframeDialog key={projectId} projectName={doc.name} onClose={()=>setReframeOpen(false)}
      onOpen={id=>{setReframeOpen(false);void switchProject(id);}} onCopy={async(name,ratio,signal)=>{
        const current=nativeSession.readCurrent();
        if(!current||session.busy||switchingProject||agent.busy)throw new Error('編集中の案件を確認してください。');
        return nativeRequest(projectId,'/reframe',{name,ratio,sessionId:current.sessionId,revision:current.document.revision},signal);
      }}/>}
    {trackLayout&&!thumbnailOpen&&workspacePresetsOpen&&NativeWorkspacePresetsDialog&&<NativeWorkspacePresetsDialog
      arrangement={{left,right,bottom,bottomAuto,leftTab,rightTab:rightTab==='notes'||rightTab==='mixer'||rightTab==='history'?'properties':rightTab,tab,materialSource,leftPanelOrder}}
      onApply={applyWorkspacePreset} onClose={()=>setWorkspacePresetsOpen(false)}/>}
    {mixTrack&&NativeTrackMixDialog&&<NativeTrackMixDialog key={mixTrack.id} track={mixTrack} onClose={()=>setTrackMixId(null)}
      onSave={mix=>!prunedLocks.has(mixTrack.id)&&sourceEditAvailable()?command({type:'set-track-mix',trackId:mixTrack.id,mix}):Promise.resolve(false)}/>}
    {trackLayout && !thumbnailOpen && gainClipIds.length > 0 && <NativeAudioGainDialog count={gainClipIds.length}
      onClose={()=>setGainClipIds([])} onSave={saveClipGain}/>}
    {trackLayout&&!thumbnailOpen&&doc&&attributeEdit&&<NativeAttributePasteDialog remove={attributeEdit.remove}
      available={attributeEdit.remove?availableAttributeRemoval(doc.clips.filter(clip=>attributeEdit.ids.includes(clip.id)))
        :availableAttributes(clipboard.current?.clips??[],doc.clips.filter(clip=>attributeEdit.ids.includes(clip.id)))}
      onClose={()=>setAttributeEdit(null)} onApply={applyAttributes}/>}
    {rampClip&&<NativeSpeedRampDialog key={`${rampClip.id}:${doc?.revision}`} clip={rampClip} onClose={()=>setRampClipId(null)}
      onSave={rates=>sourceEditAvailable()?command({type:'set-media-ramp',clipId:rampClip.id,rates}):Promise.resolve(false)}/>}
    {trackLayout && doc && durationClipIds.length > 1 && <NativeBatchDurationDialog count={durationClipIds.length} fps={timeNumber(doc.fps)}
      dropFrame={dropFrame} onClose={()=>setDurationClipIds([])} onSave={setBatchDuration}/>}
    {doc && speedClip && speedEdit && <NativeClipSpeedDialog key={`${speedClip.id}:${doc.revision}`} clip={speedClip}
      fps={timeNumber(doc.fps)} edit={speedEdit} onClose={() => setSpeedClipId(null)}
      onSave={(rate,reverse) => sourceEditAvailable() ? command(speedEdit.operation(rate,reverse)) : Promise.resolve(false)}/>}
    {trackLayout && markersEnabled && SequenceMarkers && doc && markerFrame !== null && <LiveFrame store={playhead} frame={frame}>{at=><SequenceMarkers notes={doc.editNotes ?? []} details={doc.editNoteMarkerDetails} endFrame={doc.sequenceEndFrame} frame={at} at={markerFrame} fps={timeNumber(doc.fps)}
      blocked={editLocked || workBusy || switchingProject || !!session.state?.externalChange}
      canAddAtFrame={markerFrame >= 0 && markerFrame < doc.sequenceEndFrame} onSeek={seekProgram}
      onAdd={addMarker}
      onUpdate={(noteId, text, marker) => command({type:'update-edit-note',noteId,text,marker,at:new Date().toISOString()})}
      onRemove={noteId => command({type:'remove-edit-note',noteId})}
      onClose={() => setMarkerFrame(null)} />}</LiveFrame>}
    {doc&&thumbnailOpen&&<div className="native-thumbnail-host">
      <NativeDeferredPanel pending={<TaskProgress label="サムネを読み込んでいます…"/>}>
        <NativeThumbnailWorkspace ref={thumbnailWorkspace} projectId={projectId} session={thumbnail} videoDocument={doc}
          pageId={thumbnailPageId} onPage={setThumbnailPageId} onToast={setToast} exporter={thumbnailExport} onOpenAi={()=>setRightTab('ai')}/>
      </NativeDeferredPanel>
      {/* AI タブの土台: サムネを見ながら AI に頼めるように、右端に AI の列を置く（開閉は動画側と同じ rightTab）。 */}
      {/* 開く入口は右端の縦タブの AI（O7）。閉じている間は列ごと出さない。 */}
      {rightTab==='ai'&&<aside className="native-thumbnail-ai" aria-label="AI" data-open="true">
        <><div className="native-thumbnail-ai-head"><strong>AI に頼む</strong>
              <button type="button" className="btn-ghost native-header-icon" aria-label="AI を閉じる" data-tip="AI を閉じる" data-tip-side="left" onClick={()=>setRightTab(dockTabFor(lastDockTab.current,mode,editNotesEnabled))}><Icon name="x"/></button></div>
            <div className="native-ai-panel" id="native-panel-ai-thumbnail"><AiTerminalSlot focus={aiFocus}/></div></>
      </aside>}
    </div>}
    {/* O7: 右端の縦タブ。編集・仕上げ（と案件の切り替え中の枠）は右欄のタブと AI、サムネの画面は AI だけ。確認タブは右欄が無いので出さない。 */}
    {(doc||(session.loading&&(carried||arriveWithAi)))&&(thumbnailOpen||mode!=='review')&&<NativeActivityBar tabs={dockTabs} aiOnly={thumbnailOpen}
      selected={thumbnailOpen?(rightTab==='ai'?'ai':null):dockHidden?null:rightTab} onSelect={selectRail} ai={{busy:agent.busy}}
      onHistory={thumbnailOpen?undefined:()=>selectRail('history')}/>}
    </div>
    <NativeStatusBar onSettings={() => setSettingsOpen(true)} />
    <NativeFpsMeterSlot />
  </main></NativeDeferredReload.Provider>;
}
