import { trackCompatibility } from '../layout/trackCompatibility';
import { useFeedbackBox } from '../feedback/FeedbackCard';
import { lazy, useCallback, useEffect, useRef, useState } from 'react';
import { HomeDashboardWithAgentBoard, type CreateManyResult, type CreateSource } from '../panels/HomeDashboard';
import { useTheme } from '../layout/useTheme';
import { Icon } from '../Icon';
import { useEventBusProjectId } from '../eventBus';
import { useProjectsWatch } from '../useProjectsWatch';
import { mergeProjectSummaries, applyStatusPatch, type ProjectListEntry } from '../projectSummaries';
import { fetchJson, putJsonPost } from '../fetchJson';
import type { ProjectSummary } from '../../shared/types';
import type { ProjectStage } from '../../shared/projectStage';
import { HelpModal } from '../help/HelpModal';
import { TutorialOverlay } from '../tutorial/TutorialOverlay';
import { useNativeTutorial } from '../tutorial/useNativeTutorial';
import { AiSetupDialog } from '../setup/AiSetupDialog';
import { OnboardingHost } from '../onboarding/OnboardingFlow';
import { useAiSetupFirstRun } from '../setup/useAiSetupFirstRun';
// 編集画面の JS は後読み。CSS は元の重なり順の位置で先に読む（nativeWorkspaceStyles.ts）。
import './nativeWorkspaceStyles';
import { createNativeEmptyProject, createNativeImageProject, createNativeProject } from './api';
import {createFolderProject,folderProjectNotes,waitForImportPrepared} from './createFolderProject';
import {useNativeFileReference} from './useNativeFileReference';
import './native.css';
import './native-polish.css';
import '../panels/home-steel.css';
import type {TransferProgress} from '../components/TaskProgress';
import {useNativeNavigation} from './useNativeNavigation';
import {NativeStatusBar} from './NativeStatusBar';
import {AiTerminalDock, AiTerminalHold} from './aiTerminalDock';
import {NO_AI_CARRY, type AiCarryRef} from './aiCarry';
import {TooltipLayer} from '../ui/TooltipLayer';
import type {WorkspaceCarry} from './workspaceCarry';
import { SlidesHomeSection } from './slides/SlidesHomeSection';
import { ProjectImportSection, projectImportPrprojUiInstalled } from './availableNativeParts';
import { PluginBanner } from './paidPlugin/PluginBanner';
import { NativeDeferredPanel } from './NativeDeferredPanel';
import { NativeAiBand } from './NativeAiBand';
import { NativeMenuButton, themeMenuItems, type NativeMenuItem } from './NativeMenuButton';
import { requestUpdateCheck } from './statusBarEvents';
import type { ThemePreference } from '../../core/theme';
import { HomeAiPanel } from './HomeAiPanel';
import { mountSteelRims } from './steelRims';
import { markMilestone } from './milestones';
import { NativeSettingsPage } from './NativeSettings';
import { useApplyWindowGlass } from './windowGlass';
import { useSettingsPage } from './settings/useSettingsPage';
import { openOnboarding, openSettings } from './appCommands';
import { loadEditorPrefs, saveEditorPrefs } from '../layout/editorPrefs';
import './native-shell.css';
import { HomeRail } from './home/HomeRail';
import { HOME_RAIL_WORK_ENABLED, type HomeView } from './home/homeRailModel';
import { HomeWorkPage } from './home/HomeWorkPage';
import { hasUnseenWork, latestWorkAt, readWorkSeenAt, writeWorkSeenAt } from './home/homeWorkModel';
import { useAiWork } from './home/useAiWork';
import { useEditorProjectBoard } from '../useEditorProjectBoard';
import { HomeLibraryPage, HomePageHead, HomeThumbnailsPage } from './home/HomePages';
import { requestThumbnailOnOpen } from './workspaceIntent';
import { CommandPalette } from './palette/CommandPalette';
import { settingsPaletteItems, type PaletteItem } from './palette/paletteModel';
import { fetchLibrary } from './library/libraryApi';

/** ホームの初回だけのヒント（「＋ 新しく作る」の説明）を出した記録。監査は scripts/native-audit-shared.ts の「見た扱い」で先に入れる。 */
export const HOME_CREATE_HINT_KEY = 'harness-home-create-hint-v1';
function readHomeCreateHintSeen(): boolean { try { return localStorage.getItem(HOME_CREATE_HINT_KEY) !== null; } catch { return true; } }
function markHomeCreateHintSeen(): void { try { localStorage.setItem(HOME_CREATE_HINT_KEY, JSON.stringify({ v: 1, shown: true })); } catch { /* 記録できなくても今回は出す */ } }

// 看板（ホーム）だけの時は編集画面のコードを読まない（案件を開いた時に初めて読む。配布版の束では別の塊になる）。
// 塊を読めなかった時は NativeDeferredPanel が「再読み込み」を出す（画面全体を白くしない）。
const NativeWorkspace = lazy(() => import('./NativeWorkspace').then(module => ({ default: module.NativeWorkspace })));

/** Keep the established project dashboard while making native editing the normal entry. */
export function NativeApp() {
  const navigation = useNativeNavigation(), {projectId} = navigation;
  // 背景の透過（Mac のデスクトップ版だけ）。ホームと編集画面の共通の根で、根元の印と窓の vibrancy を設定に合わせる。
  useApplyWindowGlass();
  const [workspaceVersion, setWorkspaceVersion] = useState(0);
  const paidOfferShown = useRef(false);
  const claimPaidOffer = () => {
    if (paidOfferShown.current) return false;
    paidOfferShown.current = true;
    return true;
  };
  /** 切り替えの時に次の編集画面へ渡す欄の状態（workspaceCarry.ts）。描画に使わないので ref。 */
  const carry = useRef<WorkspaceCarry | null>(null);
  /** ホームと編集画面の間で「AI の画面を開いていたか」と「AI の対象の案件」を渡す（aiCarry.ts）。 */
  const aiCarry = useRef(NO_AI_CARRY);
  useEventBusProjectId(projectId ?? '');
  useEffect(() => {
    const prevent = (event: DragEvent) => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault(); };
    window.addEventListener('dragover', prevent); window.addEventListener('drop', prevent);
    return () => { window.removeEventListener('dragover', prevent); window.removeEventListener('drop', prevent); };
  }, []);
  // 編集画面は案件ごとに作り直す（案件ごとの状態・購読・編集画面の ID を持ち越さないため）。AI タブの端末だけは作り直しの外（AiTerminalDock）で持つ。
  // ツールチップの層（data-tooltip）はホームと編集画面の両方に効くよう、作り直しの外に 1 つだけ置く。
  return <><TooltipLayer /><AiTerminalDock>{projectId ? <NativeDeferredPanel onReload={()=>location.reload()} pending={aiCarry.current.open ? <AiTerminalHold /> : undefined}><NativeWorkspace key={`${projectId}:${workspaceVersion}`} projectId={projectId} navigation={navigation} carry={carry} aiCarry={aiCarry} claimPaidOffer={claimPaidOffer} onReload={()=>setWorkspaceVersion(value=>value+1)} /></NativeDeferredPanel> : <NativeHome navigate={id=>void navigation.navigate(id)} claimPaidOffer={claimPaidOffer} aiCarry={aiCarry} />}</AiTerminalDock></>;
}

/** 編集画面へ全ページ遷移する（テストでは NativeHome の navigate で差し替える）。 */
export function navigateToProject(id: string): void {
  location.assign(`/?${new URLSearchParams({ project: id })}`);
}

export function NativeHome({ navigate = navigateToProject, claimPaidOffer, aiCarry }: { navigate?: (id: string) => void; claimPaidOffer?: () => boolean; aiCarry?: AiCarryRef }) {
  const importHelpTopic = trackCompatibility?.importHelpTopic;
  const fileReference=useNativeFileReference();
  const theme = useTheme();
  const [projects, setProjects] = useState<ProjectListEntry[]>([]), [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null);
  const mounted = useRef(false), generation = useRef(0), request = useRef<AbortController | null>(null);
  const stages = useRef(new Map<string, Promise<unknown>>());
  const [helpTopic, setHelpTopic] = useState<string | null>(null);
  /** 設定の全画面（O1）。ホームでは並び（右パネル・タイムライン）とキーの一覧は選べない（編集画面の物）。値は編集画面と同じ保存先。 */
  const settingsPage = useSettingsPage();
  const [prefs, setPrefs] = useState(loadEditorPrefs);
  /** 左の縦タブの行き先（O8）。案件＝今のホーム。 */
  const [view, setView] = useState<HomeView>('projects');
  /** 縦タブ「作業」（束 D1）: AI に頼んでいる案件の様子。ベルの点のためにホームの間はずっと読む。作業板は作業の画面の間だけ。 */
  const work = useAiWork(HOME_RAIL_WORK_ENABLED);
  const workBoard = useEditorProjectBoard(view === 'work');
  const [workSeenAt, setWorkSeenAt] = useState(readWorkSeenAt);
  useEffect(() => {
    // 作業の画面を開いている間に届いた分も「見た」にする（開いたままなら点を出さない）。
    if (view !== 'work') return;
    const latest = latestWorkAt(work);
    if (latest > workSeenAt) { setWorkSeenAt(latest); writeWorkSeenAt(latest); }
  }, [view, work, workSeenAt]);
  /** ホームの入口から開いた「AI の準備」（普通のダイアログ。閉じても初回の記録は変えない）。 */
  const [setupOpen, setSetupOpen] = useState(false);
  /** 初めて起動した時の「AI の準備」の全画面。判定が済むまでチュートリアルの自動開始を待たせる（計画 B2b）。 */
  const firstRunSetup = useAiSetupFirstRun();
  /** ホームの右に開く AI の画面（作業画面の AI タブと同じ端末）。編集画面から AI を開いたまま戻った時は開いたまま。 */
  const [carriedAi] = useState(() => aiCarry?.current ?? NO_AI_CARRY);
  const [aiOpen, setAiOpen] = useState(carriedAi.open);
  useEffect(() => { if (aiCarry) aiCarry.current = NO_AI_CARRY; }, [aiCarry]);
  useEffect(() => { if (aiOpen) markMilestone('ai'); }, [aiOpen]);
  /** AI の対象の案件（null は案件の置き場全体）。編集画面から戻った時はその案件。AI を開いている間に看板で 1 件だけ選んだ時はそれ、AI の上の「対象」でも替えられる。 */
  const [aiTarget, setAiTarget] = useState<string | null>(carriedAi.target);
  const [aiRimHost, setAiRimHost] = useState<HTMLElement | null>(null);
  // 「AI に頼む」の縁の動き（作業画面と同じ描き方）。ボタンの囲いだけに掛け、ホームの銀の金具の見た目は変えない。
  // 金の止め絵（「新しく作る」などの主なボタンの縁）だけ、ホーム全体へ出す。
  useEffect(() => (aiRimHost ? mountSteelRims(aiRimHost, aiRimHost.closest<HTMLElement>('.native-home-app') ?? aiRimHost) : undefined), [aiRimHost]);
  const refresh = useCallback(async () => {
    const current = ++generation.current; request.current?.abort();
    const controller = new AbortController(); request.current = controller;
    try {
      const value = await fetchJson<{ projects: ProjectSummary[] }>('/api/projects', { signal: controller.signal });
      if (mounted.current && generation.current === current) {
        setProjects(previous => mergeProjectSummaries(previous, value.projects)); setError(null);
      }
    } catch (error) {
      if (mounted.current && generation.current === current && !controller.signal.aborted) setError(error instanceof Error ? error.message : String(error));
    } finally { if (mounted.current && generation.current === current) setLoading(false); }
  }, []);
  useEffect(() => { mounted.current = true; void refresh(); return () => { mounted.current = false; generation.current++; request.current?.abort(); }; }, [refresh]);
  useProjectsWatch(true, (id, patch) => setProjects(previous => applyStatusPatch(previous, id, patch)), () => void refresh());
  const tutorial = useNativeTutorial({
    scene: 'home', projectId: null, documentId: null, hasProjects: projects.length > 0,
    ready: !loading, loadFailed: false, dirty: false, hold: !firstRunSetup.settled, claimPaidOffer, projectImportUi: !!ProjectImportSection,
    projectImportPrprojUi: projectImportPrprojUiInstalled,
  });
  const feedback = useFeedbackBox(tutorial.feedbackEnvironment);
  const showPluginBanner = firstRunSetup.settled && !setupOpen && tutorial.decided && !tutorial.active;
  /** 「＋ 新しく作る」のメニューから Track の読み込み・スライドを始める合図（増えるたびに欄が始める。F6）。 */
  const [importRequest, setImportRequest] = useState(0), [slidesRequest, setSlidesRequest] = useState(0);
  // Track から引き継ぐ案内の手順の間は、欄を畳まずに出す（案内が欄と「読み込む」ボタンを照らすため）。
  const importGuideActive = tutorial.active && tutorial.step?.importStates !== undefined;
  /** 初回だけのヒント（常設の 3 段の説明の代わり。F6）。チュートリアルの判定が済み、出ていない時に 1 度だけ出して記録する。 */
  const [createHintOpen, setCreateHintOpen] = useState(false);
  const createHintReady = firstRunSetup.settled && !firstRunSetup.open && !setupOpen && tutorial.decided && !tutorial.active && !loading;
  useEffect(() => {
    if (!createHintReady || readHomeCreateHintSeen()) return;
    markHomeCreateHintSeen(); setCreateHintOpen(true);
  }, [createHintReady]);
  // チュートリアルは案件の一覧の部品を照らすので、出ている間は案件へ戻す。
  useEffect(() => { if (tutorial.active) setView('projects'); }, [tutorial.active]);
  /** 初回の案内の「動画から作る」: 案件の一覧へ戻り、「＋ 新しく作る」のメニューを開く。 */
  const openCreateMenu = () => { setView('projects'); window.setTimeout(() => document.querySelector<HTMLButtonElement>('.native-home-app [data-tutorial="home-create"]')?.click(), 0); };
  /** 編集画面へ移る（作品カード・作成成功）。案内の表示中なら、遷移の直前に続きの手順を残す。 */
  const pick = (id: string) => { tutorial.beforeNavigate(id); if (aiCarry) aiCarry.current = { open: aiOpen, target: null }; navigate(id); };
  const setStage = (id: string, stage: ProjectStage) => {
    // Serialize rapid changes per project; never roll an older response over a newer choice.
    const task = (stages.current.get(id) ?? Promise.resolve()).then(async () => {
      await putJsonPost('/api/project/status', { id, stage }); await refresh();
    }).catch(error => { if (mounted.current) setNotice(error.message); });
    stages.current.set(id, task); void task.finally(() => { if (stages.current.get(id) === task) stages.current.delete(id); });
  };
  const create = async (name: string, source: CreateSource,preferCopy:boolean,onProgress?:(progress:TransferProgress)=>void,onStep?:(index:number,count:number)=>void):Promise<void|CreateManyResult> => {
    if (source.kind === 'empty') { const result = await (source.format?createNativeEmptyProject(name,source.format):createNativeEmptyProject(name)); pick(result.id); return; }
    if (source.kind === 'video-projects') {
      // 1 本ずつ単発の作成を順に呼び、どれも開かない（作り終えたらホームに留まる。設計 3-3）。1 本の失敗で残りを止めない。
      const result: CreateManyResult = { created: [], failed: [], stopped: [] };
      for (const [index, file] of source.files.entries()) {
        const projectName = source.names[index]!;
        onStep?.(index + 1, source.files.length);
        try {
          const reference = preferCopy ? null : await fileReference.resolve(file, onProgress);
          const created = await createNativeProject(projectName, reference?.path ?? file, onProgress, reference?.expectedFingerprint);
          result.created.push(created.id);
        } catch (error) {
          // 保存場所の選択を取り消したら残りは作らない（選択が本数分開き続けないように）。
          if ((error as { name?: string } | null)?.name === 'AbortError') { result.stopped.push(...source.names.slice(index)); break; }
          result.failed.push({ name: projectName, reason: error instanceof Error ? error.message : String(error) });
        }
      }
      return result;
    }
    if (source.kind === 'folders') {
      // フォルダごとに 1 プロジェクト。動画の準備が終わるまで待ってからトップに留まる（準備済みの束は再起動しても残り、開いた時に素材欄へ入る）。
      const result: CreateManyResult = { created: [], failed: [], stopped: [], unit: 'folder', notes: [] };
      for (const [index, folder] of source.folders.entries()) {
        const projectName = source.names[index]!;
        onStep?.(index + 1, source.folders.length);
        try {
          const made = await createFolderProject(projectName, folder, preferCopy, fileReference, onProgress);
          result.created.push(made.id);
          onProgress?.({ phase: 'preparing' });
          result.notes!.push(...folderProjectNotes(projectName, made, await waitForImportPrepared(made.id, made.batchId)));
          if (made.aborted) { result.stopped.push(...source.names.slice(index + 1)); break; }
        } catch (error) {
          // 保存場所の選択を取り消したら残りは作らない（選択が本数分開き続けないように）。
          if ((error as { name?: string } | null)?.name === 'AbortError') { result.stopped.push(...source.names.slice(index)); break; }
          result.failed.push({ name: projectName, reason: error instanceof Error ? error.message : String(error) });
        }
      }
      return result;
    }
    if (source.kind === 'folder') {
      const made = await createFolderProject(name, source, preferCopy, fileReference, onProgress);
      // 全ページ遷移で通知が消えるので、書類の失敗があれば開かずにトップで見せる。
      // 開かずに留まる時は、複数フォルダと同じく準備が終わるまで待つ（準備中の動画は再起動で失敗に変わるため）。
      if (made.documentFailures.length) {
        onProgress?.({ phase: 'preparing' });
        return { created: [made.id], failed: [], stopped: [], unit: 'folder', notes: folderProjectNotes(name, made, await waitForImportPrepared(made.id, made.batchId)) };
      }
      pick(made.id); return;
    }
    if (source.kind === 'upload-images' || source.kind === 'link-images') {
      const result = await createNativeImageProject(name, source.kind === 'upload-images' ? source.files : source.files.map(file => file.path), onProgress);
      pick(result.id); return;
    }
    const reference=source.kind==='upload'&&!preferCopy?await fileReference.resolve(source.file,onProgress):null;
    const result = await createNativeProject(name,reference?.path??(source.kind==='upload'?source.file:source.path),onProgress,reference?.expectedFingerprint);
    pick(result.id); // 作成成功 → 遷移の直前に再開位置を残す（失敗時はここへ来ないので残さない）
  };
  /** ⌘K の検索窓（O13）。ホームの操作・設定の項目・案件（開く）・素材置場の素材（縦タブの素材置場を開く）。 */
  const paletteItems = (): PaletteItem[] => [
    { id: 'create', group: 'actions', label: '新しく作る', icon: 'plus', run: openCreateMenu },
    { id: 'slides', group: 'actions', label: 'スライドの一覧を見る', icon: 'slides', run: () => setView('slides') },
    { id: 'thumbnails', group: 'actions', label: 'サムネの一覧を見る', icon: 'image', run: () => setView('thumbnails') },
    { id: 'library', group: 'actions', label: '素材置場を見る', icon: 'archive', run: () => setView('library') },
    ...(HOME_RAIL_WORK_ENABLED ? [{ id: 'work', group: 'actions' as const, label: 'AI の作業の一覧を見る', icon: 'bell' as const, run: () => setView('work') }] : []),
    { id: 'settings', group: 'actions', label: '設定を開く', icon: 'settings', keys: '⌘ ,', run: () => openSettings() },
    { id: 'help', group: 'actions', label: '使い方（ヘルプ）', icon: 'help', run: () => setHelpTopic('') },
    { id: 'onboarding', group: 'actions', label: 'はじめの案内', icon: 'book', run: openOnboarding },
    { id: 'ai-setup', group: 'actions', label: 'AI の準備', icon: 'sparkles', run: () => setSetupOpen(true) },
    ...settingsPaletteItems(row => openSettings({ row })),
    ...projects.map(project => ({ id: project.id, group: 'projects' as const, label: project.name, hint: '案件を開く', icon: 'folder' as const, run: () => pick(project.id) })),
  ];
  const loadPaletteLibrary = useCallback(async (signal: AbortSignal): Promise<PaletteItem[]> => {
    const listing = await fetchLibrary(signal);
    if (!listing.ok) return [];
    return [...listing.catalog.templates, ...listing.catalog.media].map(item => ({ id: `library:${item.key}`, group: 'assets' as const, label: item.name, hint: '素材置場', icon: 'archive' as const, run: () => setView('library') }));
  }, []);
  return <main className="native-home-app">
    {/* 上の帯（添削 F3 A、2026-11-30）: 右端の群に「AI に頼む」と「…」。使い方・AI の準備・テーマは「…」の中（作業画面と同じ）。 */}
    <header className="native-header"><span className="native-brand">Harness <span>Editor</span></span>
      <div className="native-header-actions">
        <div className="native-header-group" data-group="act">
          <span className="native-home-ai-button" ref={setAiRimHost}><NativeAiBand open={aiOpen} disabled={false} onOpen={() => setAiOpen(true)} onBack={() => setAiOpen(false)} backLabel="AI を閉じる" /></span>
          <NativeMenuButton className="native-header-more" label="その他" buttonProps={{ className: 'native-home-icon', 'data-tutorial': 'help', 'data-header-more': '', 'data-tooltip': 'その他（使い方・AI の準備・テーマ）' }}
            items={homeMenuItems({ onHelp: () => setHelpTopic(''), onTutorial: openOnboarding, onSettings: () => openSettings(), onAiSetup: () => setSetupOpen(true), theme: theme.preference, onTheme: theme.setPreference, onCheckUpdate: requestUpdateCheck })}>
            <Icon name="more" strokeWidth={3} /></NativeMenuButton>
        </div>
      </div>
    </header>
    {error && <div className="native-notice" role="alert"><span>{error}</span><button onClick={() => void refresh()}>一覧を再読み込み</button></div>}
    <div className="native-home-body" data-ai-open={aiOpen || undefined} data-home-view={view}>
      <HomeRail view={view} onView={setView} workEnabled={HOME_RAIL_WORK_ENABLED} workDot={hasUnseenWork(work, workSeenAt)} onAction={action => { if (action === 'help') setHelpTopic(''); else openSettings(); }} />
      {view === 'work' && <HomeWorkPage work={work} projects={projects} board={workBoard.items} loading={loading} now={Date.now()} onOpen={pick} />}
      {view === 'slides' && <section className="home-page home-slides" aria-label="スライドの一覧"><HomePageHead title="スライド" /><SlidesHomeSection /></section>}
      {view === 'thumbnails' && <HomeThumbnailsPage projects={projects} loading={loading} onOpen={id => { requestThumbnailOnOpen(id); pick(id); }} />}
      {view === 'library' && <HomeLibraryPage />}
      {view === 'projects' && <HomeDashboardWithAgentBoard managedMedia steel projects={projects} error={projects.length ? null : error} notice={notice} loading={loading} onPick={pick} onSetStage={setStage}
        onCreate={create} onProjectsChanged={refresh} onSelectionChange={ids => { if (aiOpen && ids.length === 1) setAiTarget(ids[0]!); }}
        createItems={[
          ...(ProjectImportSection ? [{ label: projectImportPrprojUiInstalled ? 'Track のファイルを読み込む' : 'Track の XML を読み込む', run: () => setImportRequest(value => value + 1), testId: 'home-create-track' }] : []),
          { label: 'スライドを作る', run: () => setSlidesRequest(value => value + 1), testId: 'home-create-slides' },
        ]}
        headNote={createHintOpen && <div className="home-hint" role="note" data-testid="home-create-hint">
          <span>「新しく作る」から、動画・フォルダ・空のプロジェクト・素材フォルダ・Track のファイル・スライドで作れます。処理中のタブを開いたまま、別の動画も編集できます。</span>
          <button type="button" className="home-hint-close" aria-label="ヒントを閉じる" title="閉じる" onClick={() => setCreateHintOpen(false)}><Icon name="x" size={14} /></button>
        </div>}
        extraSection={<>{showPluginBanner && <PluginBanner />}{ProjectImportSection && <ProjectImportSection open={pick} onCreated={() => void refresh()} onOpenHelp={importHelpTopic ? () => setHelpTopic(importHelpTopic) : undefined}
          collapsed={!importGuideActive} openRequest={importRequest} />}<SlidesHomeSection collapsed createRequest={slidesRequest} /></>} />}
      {aiOpen && <HomeAiPanel projects={projects} targetId={aiTarget} onTarget={setAiTarget} onClose={() => setAiOpen(false)} />}
    </div>
    {fileReference.picker}
    {helpTopic !== null && <HelpModal initialTopicId={helpTopic || undefined} onClose={() => setHelpTopic(null)} onRestartTutorial={() => { setHelpTopic(null); tutorial.start(); }} onFeedback={()=>{setHelpTopic(null);feedback.launch('home');}} />}
    {feedback.card}
    {settingsPage.open && <NativeSettingsPage backLabel="ホームに戻る" target={settingsPage.target} prefs={prefs} onPrefs={next => { setPrefs(next); saveEditorPrefs(next); }}
      themePreference={theme.preference} onTheme={theme.setPreference} onOpenHelp={topic => setHelpTopic(topic ?? '')} onClose={settingsPage.close}
      panelLayout={null} covered={helpTopic !== null} showPluginSettings={tutorial.decided && !tutorial.active} onOpenOnboarding={openOnboarding} />}
    <TutorialOverlay tutorial={tutorial} options={tutorial.overlayOptions} />
    {/* 初回の案内（O2）。初回は「AI の準備」の初回の判定（firstRunSetup）で出し、「…」→「はじめの案内」でいつでも出す。 */}
    <CommandPalette items={paletteItems} loadMore={loadPaletteLibrary} />
    <OnboardingHost forceOpen={firstRunSetup.open} onFirstRunClose={firstRunSetup.close} themePreference={theme.preference} onTheme={theme.setPreference}
      onCreateProject={openCreateMenu} />
    {!firstRunSetup.open && setupOpen && <AiSetupDialog onClose={() => setSetupOpen(false)} onFinish={() => setSetupOpen(false)} />}
    <NativeStatusBar onSettings={() => openSettings()} />
  </main>;
}

/** ホームの「…」（束 A O3）: 使い方・AI の準備・はじめの案内 ｜ テーマ ｜ 新しい版を確かめる。設定とキーの一覧は作業画面にだけある。 */
export function homeMenuItems(p: { onHelp(): void; onTutorial(): void; onSettings?(): void; onAiSetup(): void; theme: ThemePreference; onTheme(preference: ThemePreference): void; onCheckUpdate(): void }): NativeMenuItem[] {
  return [
    { label: '使い方（ヘルプ）', icon: 'book', run: p.onHelp },
    { label: 'はじめの案内', icon: 'help', run: p.onTutorial },
    { label: 'AI の準備', icon: 'sparkles', run: p.onAiSetup },
    ...(p.onSettings ? [{ label: '設定', icon: 'settings' as const, shortcut: '⌘ ,', run: p.onSettings, separatorBefore: true }] : []),
    ...themeMenuItems(p.theme, p.onTheme),
    { label: '新しい版を確かめる', icon: 'download', run: p.onCheckUpdate, separatorBefore: true },
  ];
}
