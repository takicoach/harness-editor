/**
 * アプリが入れた AI の道具（Claude Code・Codex）の、1 日 1 回の更新の見張り（計画 B2c Task 1・設計 6 節）。
 *
 * 入れる・確かめる・切り替えるは `toolInstallJobs.start` に任せる（最新版が今の版と同じなら入れ直さず、
 * 確かめに落ちた版は消して今の版のまま）。ここが決めるのは「今、その道具の確認を始めてよいか」だけ。
 *
 * - アプリが入れた道具（管理フォルダに今の版がある）だけ。利用者が自分で入れた PATH の道具には触らない。
 *   管理フォルダに何も無ければ、通信も起動もしない。
 * - 1 つの道具につき 24 時間に 1 回。時刻は管理フォルダに残す（サーバーを開き直しても 1 日 1 回に保つ）。
 * - 起動の直後には走らせない（既定 60 秒後）。試験・監査で短く起動するサーバーが、通信を始めないため。
 * - HARNESS_AI_AUTO_UPDATE=0 で止まる（試験の共通の設定 src/testSetup.ts は 0）。
 */
import { AI_TOOLS } from '../aiTools';
import type { AiToolId } from '../../shared/aiToolId';
import { readCurrent, readUpdateCheck, writeUpdateCheck } from '../managedTools';
import { ptySessions } from '../ptySession';
import { toolInstallJobs } from '../toolInstallJob';

export const UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** 起動から最初の確認までの待ち。 */
const DEFAULT_FIRST_DELAY_MS = 60_000;
/**
 * 見張りの間隔。24 時間たったかは記録の時刻で決めるので、ここは短くてよい。
 * 24 時間のタイマー 1 本にしないのは、Mac のスリープ中はタイマーが進まず、確認が何日も遅れるため。
 */
const DEFAULT_TICK_MS = 60 * 60 * 1000;

export interface AutoUpdateDeps {
  now?(): Date;
  current?(toolId: AiToolId): { version: string } | null;
  lastCheck?(toolId: AiToolId): Date | null;
  markChecked?(toolId: AiToolId, at: Date): void;
  busy?(toolId: AiToolId): boolean;
  start?(toolId: AiToolId): { ok: true } | { ok: false; error: string };
}

// 自動で入れられない道具（Antigravity・installPackage が null）は更新もしない（管理フォルダに入らないので current も無い）。
const TOOL_IDS = (Object.keys(AI_TOOLS) as AiToolId[]).filter(id => AI_TOOLS[id].installPackage !== null);

/** 1 回分。始めた道具を返す。どの道具で失敗しても投げない（見張りを止めないため）。 */
export function runUpdateCheck(editorDir: string, deps: AutoUpdateDeps = {}): AiToolId[] {
  const now = deps.now ?? (() => new Date());
  const current = deps.current ?? ((toolId: AiToolId) => readCurrent(editorDir, toolId));
  const lastCheck = deps.lastCheck ?? ((toolId: AiToolId) => readUpdateCheck(editorDir, toolId));
  const markChecked = deps.markChecked ?? ((toolId: AiToolId, at: Date) => writeUpdateCheck(editorDir, toolId, at));
  // 動いている版のフォルダを片付けないよう、AI タブでその道具の端末が生きている間は見送る。
  const busy = deps.busy ?? ((toolId: AiToolId) => ptySessions.state() === 'running' && ptySessions.currentTool() === toolId);
  const start = deps.start ?? ((toolId: AiToolId) => toolInstallJobs.start(toolId, editorDir));

  const started: AiToolId[] = [];
  for (const toolId of TOOL_IDS) {
    try {
      if (current(toolId) === null) continue;
      const at = now();
      const last = lastCheck(toolId);
      // 記録が未来（時計が戻った）なら待たない。待つと時計が追いつくまで何日も確かめなくなる。
      if (last !== null) {
        const elapsed = at.getTime() - last.getTime();
        if (elapsed >= 0 && elapsed < UPDATE_INTERVAL_MS) continue;
      }
      // 端末が動いている時は時刻を書かない: 書くと、閉じた後も 24 時間確かめなくなる。
      if (busy(toolId)) continue;
      // 結果に関わらず「始めた時」に書く。通信できない時に、毎時試し続けないため。
      // 書けない時は始めない（同じ理由。記録が残らないと毎時通信してしまう）。
      try { markChecked(toolId, at); }
      catch (error) {
        console.warn(`[sme] ${AI_TOOLS[toolId].label} の更新の確認の時刻を書けないため、見送ります:`, error);
        continue;
      }
      // 断られる（導入が実行中）のは正常。理由は /api/setup/status の detail に出るので、ここでは何もしない。
      if (start(toolId).ok) started.push(toolId);
    } catch (error) {
      console.warn(`[sme] ${AI_TOOLS[toolId].label} の更新の確認に失敗しました:`, error);
    }
  }
  return started;
}

/** 見張りを始める。止める関数を返す。env.HARNESS_AI_AUTO_UPDATE === '0' なら何もしない。 */
export function startAutoUpdate(
  ctx: { editorDir: string; env: NodeJS.ProcessEnv },
  opts: { firstDelayMs?: number; intervalMs?: number; deps?: AutoUpdateDeps } = {},
): () => void {
  if (ctx.env.HARNESS_AI_AUTO_UPDATE === '0') return () => {};
  const tick = (): void => {
    try { runUpdateCheck(ctx.editorDir, opts.deps); }
    catch (error) { console.warn('[sme] AI の道具の更新の見張りで失敗しました:', error); }
  };
  let interval: ReturnType<typeof setInterval> | null = null;
  // unref: 見張りだけが残っている時に、サーバーのプロセスの終了を妨げない。
  const first = setTimeout(() => {
    tick();
    interval = setInterval(tick, opts.intervalMs ?? DEFAULT_TICK_MS);
    interval.unref?.();
  }, opts.firstDelayMs ?? DEFAULT_FIRST_DELAY_MS);
  first.unref?.();
  return () => {
    clearTimeout(first);
    if (interval !== null) clearInterval(interval);
    interval = null;
  };
}
