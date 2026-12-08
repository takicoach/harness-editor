/**
 * 初回の案内（Orca の型 O2）の段と進み方、済んだ記録。画面（OnboardingFlow）は描くだけ。
 * 段: ① 使う AI ② 明るさ ③ 案件の置き場 ④ 素材置場 ⑤ 最初の案件。
 * 出すかの判定は「AI の準備」の初回（setup/useAiSetupFirstRun）を流用する。済んだら既存の記録（harness-ai-setup-seen-v1）と
 * この記録（harness-onboarding-done-v1）の両方を立てる。監査は scripts/native-audit-shared.ts の「見た扱い」で両方を先に入れる。
 */
import { markAiSetupSeen } from '../setup/aiSetupFirstRun';

export const ONBOARDING_DONE_KEY = 'harness-onboarding-done-v1';
const DONE = '{"v":1,"done":true}';

export type OnboardingStepId = 'ai' | 'theme' | 'projects' | 'library' | 'create';
export const ONBOARDING_STEPS: readonly { id: OnboardingStepId; title: string; lead: string }[] = [
  { id: 'ai', title: '使う AI を選ぶ', lead: '編集を頼む AI を選びます。入っていない AI は、ここから入れられます。あとで帯や AI の画面から切り替えられます。' },
  { id: 'theme', title: '明るさ', lead: '画面の明るさを選びます。あとで設定から変えられます。' },
  { id: 'projects', title: '案件の保存先', lead: '動画ごとの編集データ（案件）は、このフォルダに保存されます。' },
  { id: 'library', title: '素材置場', lead: 'テロップ・効果音・BGM・画像を入れておくと、どの案件からでも使えます。' },
  { id: 'create', title: '最初の案件を作る', lead: '動画を 1 本選ぶと、最初の案件ができます。あとで作ってもかまいません。' },
];
export const ONBOARDING_STEP_COUNT = ONBOARDING_STEPS.length;

export type OnboardingAction = { type: 'next' } | { type: 'back' } | { type: 'go'; index: number };

/** 段の番号（0 始まり）を動かす。端では止まる（最後の段の「次へ」は画面が「はじめる」として扱う）。 */
export function onboardingStep(index: number, action: OnboardingAction): number {
  const last = ONBOARDING_STEP_COUNT - 1;
  const next = action.type === 'next' ? index + 1 : action.type === 'back' ? index - 1 : action.index;
  return Math.max(0, Math.min(last, Math.trunc(next)));
}

export function isLastOnboardingStep(index: number): boolean { return index >= ONBOARDING_STEP_COUNT - 1; }

/** 「2 / 5」の文字。 */
export function onboardingProgressLabel(index: number): string { return `${index + 1} / ${ONBOARDING_STEP_COUNT}`; }

export function onboardingDone(): boolean {
  try { return localStorage.getItem(ONBOARDING_DONE_KEY) !== null; } catch { return true; }
}

/** 案内を終えた・「あとで」で閉じた。この記録と、AI の準備の初回の記録の両方を立てる（次の起動で出さない）。 */
export function markOnboardingDone(): void {
  try { localStorage.setItem(ONBOARDING_DONE_KEY, DONE); } catch { /* 記録できなくても、閉じればこの画面では出ない */ }
  markAiSetupSeen();
}
