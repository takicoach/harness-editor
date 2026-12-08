/**
 * FPS メーター。
 * - 計測は requestAnimationFrame の間隔（測定スクリプト scripts/timeline-frame-perf.ts と同じ物差し）。
 * - 直近 1 秒の平均 fps・p95・最悪のコマの時間（ms）を、画面の部品（NativeFpsMeter）が 4 回/秒に書く。
 * - 出す・出さないの設定はこの Mac の localStorage（windowGlass と同じ形）。既定は切。
 */
import { useSyncExternalStore } from 'react';

export interface FrameStats {
  /** コマ数 ÷ 合計時間。 */
  fps: number;
  /** 小さい順で floor(件数×0.95) 番目の間隔（ms）。 */
  p95Ms: number;
  /** いちばん長い間隔（ms）。 */
  worstMs: number;
  frames: number;
}

/** rAF の間隔（ms）から平均 fps・p95・最悪を出す。間隔が無ければ null。渡した配列は変えない。 */
export function frameStats(deltas: readonly number[]): FrameStats | null {
  if (deltas.length === 0) return null;
  const sorted = [...deltas].sort((a, b) => a - b);
  let sum = 0;
  for (const delta of deltas) sum += delta;
  return {
    fps: sum > 0 ? deltas.length / (sum / 1000) : 0,
    p95Ms: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!,
    worstMs: sorted[sorted.length - 1]!,
    frames: deltas.length,
  };
}

/**
 * 直近 windowMs に終わった rAF の間隔だけを持つ入れ物。毎コマの push は配列の末尾に足すだけ（数えるのは表示の時だけ）。
 * 間隔は終わりの時刻で窓に入れる（1 秒より長い固まりも、描き始めた直後の最悪に出る）。タブを隠した等の止まりは reset で前の時刻を忘れる。
 */
export class FrameWindow {
  private ends: number[] = [];
  private gaps: number[] = [];
  private start = 0;
  private prev = Number.NaN;
  constructor(private readonly windowMs = 1000) {}

  push(time: number): void {
    if (Number.isFinite(this.prev)) { this.ends.push(time); this.gaps.push(time - this.prev); }
    this.prev = time;
    this.prune(time);
  }

  /** 次の push を最初の時刻として扱う（止まっていた間を間隔に数えない）。窓に入っている間隔は残す。 */
  reset(): void { this.prev = Number.NaN; }

  /** now の時点で、終わりが窓（now - windowMs 〜 now）の中にある間隔。 */
  deltas(now: number): number[] {
    this.prune(now);
    return this.gaps.slice(this.start);
  }

  get size(): number { return this.ends.length - this.start; }

  private prune(now: number): void {
    const from = now - this.windowMs;
    while (this.start < this.ends.length && this.ends[this.start]! < from) this.start++;
    // 捨てた分が溜まったら詰める（配列が増え続けないように）。
    if (this.start > 256) { this.ends = this.ends.slice(this.start); this.gaps = this.gaps.slice(this.start); this.start = 0; }
  }
}

export interface FrameStatsText { fps: string; p95: string; worst: string }

export function formatFrameStats(stats: FrameStats | null): FrameStatsText {
  if (!stats) return { fps: '–', p95: '–', worst: '–' };
  return { fps: stats.fps.toFixed(1), p95: stats.p95Ms.toFixed(1), worst: stats.worstMs.toFixed(1) };
}

// ── 出す・出さないの設定 ───────────────────────────────────────────────────────
export const FPS_METER_KEY = 'sme-fps-meter';
const CHANGED = 'sme-fps-meter-changed';

export function loadFpsMeter(): boolean {
  try { return localStorage.getItem(FPS_METER_KEY) === '1'; } catch { return false; }
}

export function saveFpsMeter(on: boolean): void {
  try { localStorage.setItem(FPS_METER_KEY, on ? '1' : '0'); } catch { /* 保存できなくても今の画面では切り替わる */ }
  window.dispatchEvent(new Event(CHANGED));
}

function subscribe(changed: () => void): () => void {
  window.addEventListener(CHANGED, changed);
  window.addEventListener('storage', changed);
  return () => { window.removeEventListener(CHANGED, changed); window.removeEventListener('storage', changed); };
}

export function useFpsMeter(): boolean {
  return useSyncExternalStore(subscribe, loadFpsMeter, () => false);
}
