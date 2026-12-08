/**
 * 初回の案内（Orca の型 O2、2026-12-01）。「AI の準備」の初回の全画面を、5 段の全画面に置き換えた。
 * ① 使う AI を選ぶ（AiMark 22px のタイル・入っている／いない・入れる） ② 明るさ ③ 案件の置き場 ④ 素材置場 ⑤ 最初の案件を作る。
 * 上に進み具合の短い棒（今 36px・ほかは 20px）と「2 / 5」、見出し 22px、下に「あとで」・戻る・次へ（主ボタン）。
 * 「あとで」・Esc・最後の段で閉じると記録を立てる（markOnboardingDone。AI の準備の初回の記録も）。
 * 鋼の変数を受けるため、重ねの面は AI の準備の全画面と同じ .ai-setup-overlay の作り（native-mg.css の変数の範囲）を使う。
 * 出す場所はホーム（初回と「…」→「はじめの案内」）と編集画面（「はじめの案内」）。OnboardingHost が合図を聞く。
 */
import { useEffect, useId, useRef, useState } from 'react';
import { Icon, type IconName } from '../Icon';
import { useFocusTrap } from '../useFocusTrap';
import type { ThemePreference } from '../../core/theme';
import { AI_TOOL_IDS, isAiToolId, type AiToolId } from '../../shared/aiToolId';
import { setupItemUsable, type SetupItem } from '../../shared/aiSetup';
import { AI_TOOL_STORAGE_KEY } from '../panels/aiToolSwitcher';
import { AiMark } from '../native/AiMark';
import { fetchLibrary } from '../native/library/libraryApi';
import { OPEN_ONBOARDING_EVENT, useAppCommand } from '../native/appCommands';
import { AiSetupDialog } from '../setup/AiSetupDialog';
import { useAiSetup } from '../setup/useAiSetup';
import { isLastOnboardingStep, markOnboardingDone, ONBOARDING_STEPS, onboardingProgressLabel, onboardingStep } from './onboardingModel';

const TOOL_NAMES: Record<AiToolId, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };
const THEMES: readonly { value: ThemePreference; label: string; icon: IconName }[] = [
  { value: 'system', label: 'システムに合わせる', icon: 'monitor' }, { value: 'light', label: 'ライト', icon: 'sun' }, { value: 'dark', label: 'ダーク', icon: 'moon' },
];

function readTool(): AiToolId | null {
  try { const value = localStorage.getItem(AI_TOOL_STORAGE_KEY); return isAiToolId(value) ? value : null; } catch { return null; }
}

/** タイルの状態の文字。 */
export function toolStateText(item: SetupItem | undefined, loaded: boolean): string {
  if (!loaded) return '確かめています…';
  if (!item || item.state === 'missing') return '入っていません';
  if (item.state === 'installing') return '入れています…';
  if (item.state === 'failed') return '入りませんでした';
  if (item.state === 'outdated') return '新しい版が要ります';
  return setupItemUsable(item) ? '使えます' : 'ログインはまだ';
}

function usePath(read: (signal: AbortSignal) => Promise<string | null>): string | null | undefined {
  const [path, setPath] = useState<string | null | undefined>(undefined);
  const latest = useRef(read); latest.current = read;
  useEffect(() => {
    const controller = new AbortController();
    void latest.current(controller.signal).then(value => { if (!controller.signal.aborted) setPath(value); })
      .catch(() => { if (!controller.signal.aborted) setPath(null); });
    return () => controller.abort();
  }, []);
  return path;
}

async function readProjectRoot(signal: AbortSignal): Promise<string | null> {
  const response = await fetch('/api/config', { signal });
  const body = response.ok ? await response.json() as { projectRoot?: unknown } | null : null;
  return typeof body?.projectRoot === 'string' && body.projectRoot ? body.projectRoot : null;
}
async function readLibraryDir(signal: AbortSignal): Promise<string | null> {
  return (await fetchLibrary(signal)).directory || null;
}

function PathBox({ path, unknown }: { path: string | null | undefined; unknown: string }) {
  return <div className="onb-path" title={path ?? undefined}><Icon name="folder" size={16} /><span>{path === undefined ? '読み込んでいます…' : path ?? unknown}</span></div>;
}

export interface OnboardingFlowProps {
  themePreference: ThemePreference;
  onTheme(preference: ThemePreference): void;
  /** 閉じた（記録は立て済み）。 */
  onFinish(): void;
  /** ⑤ の「動画から作る」。渡さない画面（編集画面）では「ホームで作る」を出す。 */
  onCreateProject?(): void;
  /** 編集画面で ⑤ の「ホームで作る」。 */
  onGoHome?(): void;
}

export function OnboardingFlow({ themePreference, onTheme, onFinish, onCreateProject, onGoHome }: OnboardingFlowProps) {
  const [index, setIndex] = useState(0);
  const [tool, setTool] = useState<AiToolId | null>(readTool);
  const [setupOpen, setSetupOpen] = useState(false);
  const setup = useAiSetup(index === 0 && !setupOpen);
  const projectRoot = usePath(readProjectRoot), libraryDir = usePath(readLibraryDir);
  const root = useRef<HTMLDivElement>(null), titleId = useId();
  const step = ONBOARDING_STEPS[index]!;
  const last = isLastOnboardingStep(index);
  const interaction = useRef({ setupOpen }); interaction.current = { setupOpen };
  useFocusTrap(root, !setupOpen);
  useEffect(() => { root.current?.focus(); }, []);
  // 段が変わったら見出しへ焦点を移す（読み上げが新しい段を読む）。
  const heading = useRef<HTMLHeadingElement>(null), first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } heading.current?.focus(); }, [index]);

  const finish = (after?: () => void) => {
    if (tool) { try { localStorage.setItem(AI_TOOL_STORAGE_KEY, tool); } catch { /* 選択を覚えられないだけ */ } }
    markOnboardingDone();
    onFinish();
    after?.();
  };
  const latestFinish = useRef(finish); latestFinish.current = finish;
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || interaction.current.setupOpen || (event.target as Element | null)?.closest?.('.cmdk')) return;
      event.stopPropagation();
      latestFinish.current();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);

  const items = new Map((setup.status?.items ?? []).map(item => [item.id, item] as const));
  // まだ選んでいなければ、使える AI の最初の 1 つを選んでおく（状態を読めた後に 1 回だけ）。
  const firstUsable = AI_TOOL_IDS.find(id => setupItemUsable(items.get(id))) ?? null;
  useEffect(() => { if (firstUsable) setTool(current => current ?? firstUsable); }, [firstUsable]);
  return <div ref={root} className="ai-setup-overlay ai-setup-overlay--first-run onb" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} data-testid="onboarding" data-step={step.id}>
    <div className="onb-card">
      <div className="onb-progress" aria-hidden="true">
        {ONBOARDING_STEPS.map((item, at) => <span key={item.id} className="onb-progress-seg" data-current={at === index ? 'true' : undefined} data-done={at < index ? 'true' : undefined} />)}
        <span className="onb-progress-label">{onboardingProgressLabel(index)}</span>
      </div>
      <p className="onb-eyebrow">はじめに</p>
      <h1 ref={heading} id={titleId} className="onb-title" tabIndex={-1}>{step.title}</h1>
      <p className="onb-lead">{step.lead}</p>
      <div className="onb-body">
        {step.id === 'ai' && <div className="onb-tiles" role="radiogroup" aria-label="使う AI">
          {AI_TOOL_IDS.map(id => {
            const item = items.get(id), usable = setupItemUsable(item), installable = !usable && !!setup.status && item?.state !== 'installing';
            return <div key={id} className="onb-tile" data-selected={tool === id ? 'true' : undefined}>
              <button type="button" role="radio" aria-checked={tool === id} className="onb-tile-pick" onClick={() => setTool(id)}>
                <AiMark tool={id} size={22} />
                <span className="onb-tile-text"><strong>{TOOL_NAMES[id]}</strong><span>{toolStateText(item, !!setup.status)}</span></span>
                {tool === id && <Icon name="check" className="onb-tile-check" />}
              </button>
              {installable && <button type="button" className="btn-secondary onb-tile-install" aria-label={`${TOOL_NAMES[id]}を入れる`} onClick={() => { setTool(id); setSetupOpen(true); }}>入れる</button>}
            </div>;
          })}
        </div>}
        {step.id === 'theme' && <div className="onb-tiles onb-tiles-row" role="radiogroup" aria-label="明るさ">
          {THEMES.map(item => <div key={item.value} className="onb-tile" data-selected={themePreference === item.value ? 'true' : undefined}>
            <button type="button" role="radio" aria-checked={themePreference === item.value} className="onb-tile-pick" onClick={() => onTheme(item.value)}>
              <Icon name={item.icon} size={22} /><span className="onb-tile-text"><strong>{item.label}</strong></span>
            </button>
          </div>)}
        </div>}
        {step.id === 'projects' && <>
          <PathBox path={projectRoot} unknown="場所を読めませんでした" />
          <p className="onb-note">場所を変える時は、アプリの上のメニュー「保存先」→「保存先を変える…」で選びます。</p>
        </>}
        {step.id === 'library' && <>
          <PathBox path={libraryDir} unknown="場所を読めませんでした" />
          <p className="onb-note">保存先のフォルダの中にあります。編集画面の素材から「素材置場に保存」で足せます。ホームの左の「素材置場」で中身を見られます。</p>
        </>}
        {step.id === 'create' && <div className="onb-create">
          {onCreateProject
            ? <button type="button" className="btn-secondary onb-create-btn" onClick={() => finish(onCreateProject)}><Icon name="plus" />動画から作る</button>
            : onGoHome && <button type="button" className="btn-secondary onb-create-btn" onClick={() => finish(onGoHome)}><Icon name="home" />ホームで作る</button>}
          <p className="onb-note">ホームの「新しく作る」から、フォルダ・空のプロジェクト・Track のファイル・スライドでも作れます。</p>
        </div>}
      </div>
      <div className="onb-footer">
        <button type="button" className="btn-ghost onb-later" onClick={() => finish()}>あとで</button>
        <span className="onb-footer-gap" />
        <button type="button" className="btn-secondary" disabled={index === 0} onClick={() => setIndex(value => onboardingStep(value, { type: 'back' }))}>戻る</button>
        <button type="button" className="btn-primary onb-next" data-steel-primary="" onClick={() => { if (last) finish(); else setIndex(value => onboardingStep(value, { type: 'next' })); }}>{last ? 'はじめる' : '次へ'}</button>
      </div>
    </div>
    {setupOpen && <AiSetupDialog onClose={() => setSetupOpen(false)} onFinish={() => { setSetupOpen(false); setTool(readTool() ?? tool); }} />}
  </div>;
}

/**
 * 「…」→「はじめの案内」（openOnboarding()）で、初回でなくても案内を最初から出す。ホームと編集画面がそれぞれ 1 つ置く。
 * forceOpen はホームの初回の判定（useAiSetupFirstRun の open）。閉じたら onFirstRunClose を呼ぶ（判定の記録を閉じる）。
 */
export function OnboardingHost({ forceOpen = false, onFirstRunClose, onClose, ...props }: Omit<OnboardingFlowProps, 'onFinish'> & { forceOpen?: boolean; onFirstRunClose?(): void; onClose?(): void }) {
  const [requested, setRequested] = useState(false);
  useAppCommand(OPEN_ONBOARDING_EVENT, () => setRequested(true));
  if (!forceOpen && !requested) return null;
  return <OnboardingFlow {...props} onFinish={() => { setRequested(false); if (forceOpen) onFirstRunClose?.(); onClose?.(); }} />;
}
