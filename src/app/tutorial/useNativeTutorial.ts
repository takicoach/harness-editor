import { trackCompatibility } from '../layout/trackCompatibility';
import type { FeedbackEnvironment } from '../../shared/feedbackDraft';
import type { AppEdition } from '../../shared/paidOffer';
/**
 * 新画面（native）専用のチュートリアル進行。旧画面の useTutorial は変えない。
 * 開始の種類（初回自動・自動復元・手動再実行）、準備待ち、ページまたぎの再開、前提状態の整え、
 * 体験の判定（本人の追加成功＋追加 ID＋対象文書）、ダイアログ中の非表示をここで持つ。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { TutorialOverlayOptions } from './TutorialOverlay';
import { shouldAutoAdvance, takeSnapshot } from './tutorialMachine';
import type { TutorialCtx, TutorialSnapshot } from './tutorialSteps';
import type { TutorialApi } from './useTutorial';
import { NATIVE_TUTORIAL_STEPS, NATIVE_UNAVAILABLE_TEXT, type NativeStepPrep, type NativeTutorialStep } from './nativeTutorialSteps';
import {
  firstEditStepAfter, importStepIndex, nativeTutorialView, nextNativeIndex, resumableStepIds,
  type NativeScene, type NativeTelopRecord, type NativeTutorialView,
} from './nativeTutorialFlow';
import {
  clearNativeTutorialResume, isNativeTutorialDone, markNativeTutorialDone, saveNativeTutorialResume, takeNativeTutorialResume,
} from './nativeTutorialStorage';
import { locateUsableTarget, readDialogState, readImportState, type DialogState } from './nativeTutorialDom';

export type { NativeTelopRecord } from './nativeTutorialFlow';

export interface NativeTutorialInputs {
  scene: NativeScene;
  /** 編集画面の作品 ID（ホームは null）。 */
  projectId: string | null;
  /** いま開いている編集文書の ID（未取得・ホームは null）。 */
  documentId: string | null;
  hasProjects: boolean;
  /** ホーム: 一覧の取得済み。編集: 文書が操作可能。 */
  ready: boolean;
  /** 編集: 文書の読み込みに失敗し、既存のエラー表示が出ている。 */
  loadFailed: boolean;
  dirty: boolean;
  trackLayout?: boolean;
  projectImportUi?: boolean;
  projectImportPrprojUi?: boolean;
  editNotesUi?: boolean;
  projectExportUi?: boolean;
  projectExportPrprojUi?: boolean;
  /** 手順に入るとき、対象が見える画面状態へ整える（NativeWorkspace が既存の入力確定処理を通す）。 */
  prepare?: (prep: NativeStepPrep) => Promise<void>;
  /** 体験で本人が追加した1件（と空になったトラック）だけを消す。成功で true。 */
  removeTelop?: (record: NativeTelopRecord) => Promise<boolean>;
  /**
   * true の間は自動経路（初回・復元）の判定をしない（ホームの初回の「AI の準備」が出る・閉じるまで待たせる）。
   * 外れた時に 1 回だけ判定する。手で始める操作は妨げない。渡さない呼び出し（編集画面）は今までどおり。
   */
  hold?: boolean;
  /** ホーム・編集・書き出しで共用する、この起動中の表示枠。 */
  claimPaidOffer?: () => boolean;
}

export interface NativeTutorialApi extends TutorialApi {
  step: NativeTutorialStep | null;
  view: NativeTutorialView;
  overlayOptions: TutorialOverlayOptions;
  /** addText / addElement('title') のコマンド成功時に呼ぶ。体験の手順の間だけ受け付ける。 */
  recordTelopAdded: (record: NativeTelopRecord) => void;
  /**
   * 編集画面へ全ページ遷移する直前に呼ぶ（作成成功・作品カード・作品の切り替え・外部変更の再読み込み）。
   * 案内の表示中なら、遷移先で続ける手順を保存する: 編集画面で再開できる手順ならその手順、
   * それ以外（ホーム・welcome・記録が要る telop-done）はその先で最初の編集画面の手順。無ければ保存しない。
   */
  beforeNavigate: (projectId: string) => void;
  /** チュートリアルの最初に選ぶ読み込みの入口。今の手順が出している行き先だけ受け付ける。 */
  choose: (stepId: string) => void;
  /**
   * 自動経路（初回・復元）で始めるかどうかの判定が終わった。false の間は、まだ始まる可能性がある。
   * 始める場合は active と同じ描画で true になる（decided かつ非 active のまま自動で始まることはない）。
   */
  decided: boolean;
  configEnabled: boolean;
  edition?: AppEdition;
  projectImport: boolean;
  feedbackEnvironment: FeedbackEnvironment;
}

/** 元の手順の後ろに他の編集ソフトから読み込む手順を付ける。読み込みに進む位置は手順の並びで決める。 */
const extensions = import.meta.glob<NativeTutorialStep[]>('./projectImportGuide.paid.ts', { eager: true, import: 'default' });
const projectImportSteps = extensions['./projectImportGuide.paid.ts'];
const FULL_STEPS = [...NATIVE_TUTORIAL_STEPS, ...(projectImportSteps ?? [])];
const PROJECT_IMPORT_START = NATIVE_TUTORIAL_STEPS.length;
const isLastStep = (step: NativeTutorialStep | undefined) => step?.id === 'finish' ||
  (step && (trackCompatibility?.step(step.id) ?? step.id) === 'track-finish');
const TICK_MS = 350;

function ctxOf(inputs: NativeTutorialInputs): TutorialCtx {
  return {
    home: inputs.scene === 'home',
    hasProjects: inputs.hasProjects,
    editorReady: inputs.scene === 'edit' && inputs.ready,
    telopCount: 0,
    dirty: inputs.dirty,
    trackLayout: inputs.trackLayout,
    domHas: (selector: string) => document.querySelector(selector) !== null,
  };
}

/** 吹き出し内のボタンにフォーカスが残ると、編集画面のキー処理（[role=dialog] 内は無視）が ⌘S を捨てる。 */
function releaseBubbleFocus(): void {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.closest('.tut-bubble') !== null) active.blur();
}

export function useNativeTutorial(inputs: NativeTutorialInputs): NativeTutorialApi {
  const [active, setActive] = useState(false);
  const [index, setIndex] = useState(0);
  const [preparing, setPreparing] = useState(false);
  const [dialogs, setDialogs] = useState<DialogState>({ dialogOpen: false, createDialogOpen: false });
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [edition, setEdition] = useState<AppEdition>();
  const projectImport = inputs.projectImportUi !== false;
  const projectImportGuide = projectImport && !!projectImportSteps;
  const steps = projectImportGuide ? FULL_STEPS : NATIVE_TUTORIAL_STEPS;
  const [finishOffer, setFinishOffer] = useState<boolean>();
  const [feedbackEnvironment,setFeedbackEnvironment] = useState<FeedbackEnvironment>({});
  const [decided, setDecided] = useState(false);
  const [, setTick] = useState(0);
  const latest = useRef(inputs);
  latest.current = inputs;
  const activeRef = useRef(false);
  const indexRef = useRef(0);
  /** 手順に入った後の基準値。null の間は未取得（tick が最初の操作可能な描画で取る）。 */
  const snapRef = useRef<TutorialSnapshot | null>(null);
  const recordRef = useRef<NativeTelopRecord | null>(null);
  const autoRef = useRef(false);
  const removingRef = useRef(false);

  const activate = useCallback((value: boolean) => {
    activeRef.current = value;
    setActive(value);
  }, []);

  // 基準値はここでは取らない。「取り除く」の then は削除後の描画より先に走るので、ここで取ると古い描画の値になる。
  const moveTo = useCallback((i: number) => {
    indexRef.current = i;
    snapRef.current = null;
    setIndex(i);
  }, []);

  // サーバー設定（e2e では SME_TUTORIAL=0 で自動経路を無効化）。
  useEffect(() => {
    let alive = true;
    void fetch('/api/config')
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { tutorialEnabled?: boolean; edition?: unknown; editNotes?: unknown; projectImport?: { xml?: unknown; prproj?: unknown };
        projectExport?: { xml?: unknown; prproj?: unknown }; appVersion?: unknown; osVersion?: unknown } | null) => {
        if (!alive) return;
        const installed = latest.current;
        if (installed.editNotesUi && body?.editNotes === false)
          console.warn('[sme] 編集指示の画面とサーバーの同梱部品が一致しません');
        const exports = body?.projectExport ?? (body && trackCompatibility?.exportFormats(body));
        const imports = body?.projectImport ?? (body && trackCompatibility?.importFormats(body));
        if ((installed.projectExportUi && exports?.xml === false)
          || (installed.projectExportPrprojUi && exports?.prproj === false))
          console.warn('[sme] Track 書き出しの画面とサーバーの同梱部品が一致しません');
        if ((installed.projectImportUi && imports?.xml === false)
          || (installed.projectImportPrprojUi && imports?.prproj === false))
          console.warn('[sme] Track 読み込みの画面とサーバーの同梱部品が一致しません');
        setEnabled(body?.tutorialEnabled === true);
        if (body?.edition === 'free' || body?.edition === 'paid') setEdition(body.edition);
        setFeedbackEnvironment({
          appVersion: typeof body?.appVersion === 'string' ? body.appVersion : undefined,
          os: typeof body?.osVersion === 'string' ? body.osVersion : undefined,
        });
      })
      .catch(() => { if (alive) setEnabled(false); });
    return () => {
      alive = false;
    };
  }, []);

  const close = useCallback(() => {
    activate(false);
    recordRef.current = null;
    markNativeTutorialDone();
    clearNativeTutorialResume();
  }, [activate]);

  const goTo = useCallback(
    (from: number) => {
      const current = latest.current;
      const i = nextNativeIndex(steps, from, current.scene, { hasProjects: current.hasProjects, hasRecord: recordRef.current !== null });
      if (i >= steps.length) {
        close(); // finish は any なので通常は到達しない保険
        return;
      }
      moveTo(i);
    },
    [close, moveTo, steps],
  );

  const start = useCallback(() => {
    clearNativeTutorialResume();
    recordRef.current = null;
    activate(true);
    goTo(0);
  }, [activate, goTo]);

  const next = useCallback(() => {
    const at = indexRef.current;
    if (removingRef.current && steps[at]?.id === 'telop-done') return; // 「取り除く」の処理中は「残す」も無視（消えたまま save へ進むのを防ぐ）
    if (isLastStep(steps[at])) close();
    else goTo(at + 1);
    releaseBubbleFocus();
  }, [close, goTo, steps]);

  const skip = useCallback(() => {
    const at = indexRef.current;
    if (removingRef.current && steps[at]?.id === 'telop-done') return; // 「取り除く」の処理中の二重押し
    const record = recordRef.current;
    const remove = latest.current.removeTelop;
    if (steps[at]?.id === 'telop-done' && record !== null && remove !== undefined) {
      removingRef.current = true;
      void remove(record)
        .then((ok) => {
          if (ok && activeRef.current && indexRef.current === at) goTo(at + 1);
        })
        .catch(() => undefined)
        .finally(() => {
          removingRef.current = false;
        });
    } else {
      goTo(at + 1);
    }
    releaseBubbleFocus();
  }, [goTo, steps]);

  /** チュートリアルの最初に選ぶ読み込みの入口。今の手順が出している行き先だけ受け付ける。 */
  const choose = useCallback(
    (stepId: string) => {
      if (!activeRef.current) return;
      const current = steps[indexRef.current];
      const offered = current?.choices?.({ ...ctxOf(latest.current), edition, projectImport: projectImportGuide })?.some((choice) => choice.to === stepId);
      const to = steps.findIndex((candidate) => candidate.id === stepId);
      if (offered === true && to >= 0) goTo(to);
    },
    [edition, goTo, projectImportGuide, steps],
  );

  const recordTelopAdded = useCallback(
    (entry: NativeTelopRecord) => {
      if (!activeRef.current) return;
      const at = indexRef.current;
      if (steps[at]?.experience !== 'telop') return;
      if (entry.documentId !== latest.current.documentId) return;
      recordRef.current = entry;
      goTo(at + 1);
    },
    [goTo, steps],
  );

  const beforeNavigate = useCallback((projectId: string) => {
    if (!activeRef.current) return;
    const at = indexRef.current;
    const current = steps[at];
    if (current === undefined) return;
    if (isLastStep(current)) {
      markNativeTutorialDone(); // 遷移先で「ようこそ」から出直さない
      return;
    }
    const stepId = resumableStepIds(steps).includes(current.id) ? current.id : firstEditStepAfter(steps, at);
    if (stepId !== null) saveNativeTutorialResume({ projectId, stepId });
  }, [steps]);

  // 自動経路（初回・復元）は設定の取得後、許可されているときだけ。1 回だけ判定する。
  // hold の間は判定そのものをしない（autoRef も立てない）。判定の前にチュートリアルが始まって完了の記録が残り、
  // 「AI の準備」を閉じた後に出なくなる、を作らないため。
  const hold = inputs.hold === true;
  useEffect(() => {
    if (enabled === null || autoRef.current || hold) return;
    autoRef.current = true;
    // 始める分岐では activate(true) と同じ effect 内でまとめて更新し、次の描画で active と decided が同時に true になる。
    setDecided(true);
    if (activeRef.current) return; // 手動で既に始まっている
    const current = latest.current;
    if (!enabled) {
      clearNativeTutorialResume();
      return;
    }
    if (current.scene === 'edit') {
      const stepId = takeNativeTutorialResume(current.projectId, resumableStepIds(steps));
      const at = stepId === null ? -1 : steps.findIndex((step) => step.id === stepId);
      if (at >= 0) {
        activate(true);
        moveTo(at);
        return;
      }
    } else {
      clearNativeTutorialResume();
    }
    if (!isNativeTutorialDone()) start();
  }, [enabled, hold, activate, moveTo, start, steps]);

  const step = active ? (steps[index] ?? null) : null;
  const prep = step?.prep;

  // 手順に入るとき（編集画面・文書が操作可能）に画面状態を整える。整え終わるまでは隠す。
  useEffect(() => {
    if (!active || prep === undefined || inputs.scene !== 'edit' || !inputs.ready) return;
    const prepare = latest.current.prepare;
    if (prepare === undefined) return;
    let alive = true;
    setPreparing(true);
    void prepare(prep)
      .catch(() => undefined)
      .finally(() => {
        if (alive) setPreparing(false);
      });
    return () => {
      alive = false;
      setPreparing(false);
    };
  }, [active, index, prep, inputs.scene, inputs.ready]);

  // 進行 tick: ダイアログの有無・保存の自動前進・照準追従の再描画。
  useEffect(() => {
    if (!active) return;
    const tick = () => {
      const found = readDialogState();
      setDialogs((previous) =>
        previous.dialogOpen === found.dialogOpen && previous.createDialogOpen === found.createDialogOpen ? previous : found,
      );
      const current = latest.current;
      const at = indexRef.current;
      const s = steps[at];
      if (s !== undefined && s.scene === current.scene && current.ready) {
        // 「受け渡し先の編集ソフトから読み込む」の欄の実際の状態に案内を合わせる（進む・やめる・中止・失敗で戻る、の全部）。
        const synced = current.scene === 'home' ? importStepIndex(steps, at, readImportState()) : null;
        if (synced !== null) {
          moveTo(synced);
          return;
        }
        const snap = snapRef.current;
        if (snap === null) {
          snapRef.current = takeSnapshot(ctxOf(current)); // 手順に入った後、最初に操作可能な描画で基準値を取る
        } else if (shouldAutoAdvance(s, ctxOf(current), snap)) {
          goTo(at + 1);
          return;
        }
      }
      setTick((t) => t + 1);
    };
    tick();
    const timer = setInterval(tick, TICK_MS);
    return () => clearInterval(timer);
  }, [active, goTo, moveTo, steps]);

  // 欄の外のダイアログ（ファイル選び・読み込み報告）が出ている間は、隠さず 1 行の案内帯にする。
  const bandSpec = step?.dialogBand;
  const dialogBand = bandSpec !== undefined && document.querySelector(bandSpec.selector) !== null ? bandSpec.text : null;
  const view = nativeTutorialView({
    active,
    step,
    scene: inputs.scene,
    ready: inputs.ready,
    loadFailed: inputs.loadFailed,
    dialogOpen: dialogs.dialogOpen,
    createDialogOpen: dialogs.createDialogOpen,
    preparing,
    dialogBand,
  });
  // ホームの下の方にある欄を指す手順は、入ったときに画面内へ寄せる。
  const scrollSelector = step?.scrollToTarget && typeof step.target === 'string' ? step.target : null;
  useEffect(() => {
    if (!active || scrollSelector === null) return;
    const element = document.querySelector(scrollSelector);
    if (element instanceof HTMLElement && typeof element.scrollIntoView === 'function') element.scrollIntoView({ block: 'center' });
  }, [active, index, scrollSelector]);
  const onFinishStep = step?.id === 'finish';
  const finishVisible = onFinishStep && view.kind === 'step';
  useLayoutEffect(() => {
    if (!onFinishStep) {
      setFinishOffer(undefined);
      return;
    }
    if (finishVisible && enabled === true && edition === 'free' && finishOffer === undefined && !readDialogState().dialogOpen) {
      setFinishOffer(latest.current.claimPaidOffer?.() ?? false);
    }
  }, [onFinishStep, finishVisible, enabled, edition, finishOffer]);

  const overlayOptions: TutorialOverlayOptions =
    view.kind === 'hidden'
      ? { hidden: true }
      : view.kind === 'band'
        ? { band: view.text }
        : view.kind === 'waiting'
          ? { waiting: view.text }
          : {
              locate: locateUsableTarget,
              unavailableText: NATIVE_UNAVAILABLE_TEXT,
              besideTarget: inputs.trackLayout && (step?.id === 'add-button' || step?.id === 'telop-try'),
            };

  return {
    active,
    step,
    // 進捗は道ごとに数える（追加の編集配置の道は welcome を 1 つ目として、その道の手順数まで）。
    index: index >= PROJECT_IMPORT_START ? index - PROJECT_IMPORT_START + 2 : index + 1,
    total: index >= PROJECT_IMPORT_START ? steps.length - PROJECT_IMPORT_START + 1 : PROJECT_IMPORT_START,
    ctx: {...ctxOf(inputs), edition, projectImport: projectImportGuide, paidOfferEnabled: enabled === true && finishOffer === true},
    next,
    skip,
    close,
    start,
    choose,
    view,
    overlayOptions,
    recordTelopAdded,
    beforeNavigate,
    decided,
    configEnabled: enabled === true,
    edition,
    projectImport,
    feedbackEnvironment,
  };
}
