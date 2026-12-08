/**
 * 初めて起動した人に「AI の準備」を全画面で出すかの判定と、見た記録（計画 B2b Task 1）。
 * 判定は純粋な関数（記録・サーバーの設定・状態の 3 つから）にして、ホームの hook（useAiSetupFirstRun）が使う。
 * 記録はこの Mac の localStorage（harness-ai-setup-seen-v1）。読めない・書けない時は「見た」扱いにする
 * （毎回出し続けて煩わせない。編集タブの配置の案内 editStyleIntroPref と同じ考え方）。値の中身は見ない（あれば見た）。
 */
import type { SetupStatus } from '../../shared/aiSetup';

export const AI_SETUP_SEEN_KEY = 'harness-ai-setup-seen-v1';
const SEEN = '{"v":1,"seen":true}';

export function aiSetupSeen(): boolean {
  try { return localStorage.getItem(AI_SETUP_SEEN_KEY) !== null; } catch { return true; }
}

export function markAiSetupSeen(): void {
  try { localStorage.setItem(AI_SETUP_SEEN_KEY, SEEN); } catch { /* 記録できなくても、閉じればこの画面では出ない */ }
}

export type FirstRunDecision = 'pending' | 'show' | 'skip-ready' | 'skip';

export interface FirstRunInput {
  seen: boolean;
  /** /api/config の aiSetupEnabled。まだ読めていない間は null。 */
  enabled: boolean | null;
  /** /api/setup/status。まだ読めていない・読めなかった時は null。 */
  status: SetupStatus | null;
  /** /api/setup/status を読めなかった。 */
  statusFailed: boolean;
}

/**
 * 'pending': まだ決められない（設定か状態を読んでいる）。
 * 'show': 全画面を出す。
 * 'skip-ready': もう AI を使えるので出さない。次から判定しないよう記録を付ける。
 * 'skip': 出さず、記録も付けない（記録済み・無効・状態を読めなかった。読めなかった時は次の起動でもう一度判定する）。
 */
export function firstRunDecision(input: FirstRunInput): FirstRunDecision {
  if (input.seen) return 'skip';
  if (input.enabled === null) return 'pending';
  if (!input.enabled) return 'skip';
  if (input.statusFailed) return 'skip';
  if (input.status === null) return 'pending';
  return input.status.ready ? 'skip-ready' : 'show';
}
