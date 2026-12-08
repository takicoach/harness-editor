import type { MutableRefObject } from 'react';

/**
 * 描画の理由の記録（計測用）。`window.__harnessRenderTrace` が真の時だけ、部品が描かれるたびに
 * 「前の描画から変わった props・状態の名前」と時刻を残す。1 操作で画面が何回・なぜ描かれるかを計測スクリプトが読む。
 * 既定では切れていて、呼び出しは前回値の差し替えだけ（製品の動作は変えない）。
 */
export interface RenderTrace { at: number; name: string; changed: string[] }
const LIMIT = 400;
const traces: RenderTrace[] = [];
declare global { interface Window { __harnessRenderTrace?: boolean; __harnessRenderTraces?: () => RenderTrace[]; __harnessRenderTracesReset?: () => void } }

export function traceRender(name: string, values: Record<string, unknown>, previous: MutableRefObject<Record<string, unknown> | null>): void {
  const before = previous.current; previous.current = values;
  if (typeof window === 'undefined' || !window.__harnessRenderTrace) return;
  const changed = before ? Object.keys(values).filter(key => values[key] !== before[key]) : ['(mount)'];
  traces.push({ at: performance.now(), name, changed });
  if (traces.length > LIMIT) traces.shift();
}
export function renderTraces(): RenderTrace[] { return traces.map(trace => ({ ...trace, changed: [...trace.changed] })); }
export function resetRenderTraces(): void { traces.length = 0; }
if (typeof window !== 'undefined') { window.__harnessRenderTraces = renderTraces; window.__harnessRenderTracesReset = resetRenderTraces; }

/** hook の戻り値（毎描画で新しいオブジェクト）を、関数以外の項目に展開して記録に載せる（原因の項目だけが「変わった」に出る）。 */
export function traceFields(prefix: string, value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (value && typeof value === 'object') for (const [key, item] of Object.entries(value as Record<string, unknown>)) if (typeof item !== 'function') out[`${prefix}.${key}`] = item;
  return out;
}
