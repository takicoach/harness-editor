import type { AiToolId } from '../../shared/aiToolId';
import { AI_TOOL_NAMES, AiMark } from './AiMark';

/** 使用量の窓（5 時間・7 日など）。サーバーの aiUsage が読んだ値。 */
export interface UsageWindow { label: string; usedPercent: number; resetsAt: string }
export interface ToolUsage { windows: UsageWindow[]; updatedAt: string }

/** 数字を太字にする境（%）と、棒を注意の色にする境（%）。束 A O5。 */
export const USAGE_BOLD_PERCENT = 80;
export const USAGE_WARN_PERCENT = 90;

export type UsageLevel = 'normal' | 'high' | 'warn';
/** 使用率の段: 80% 以上は数字が太字（high）、90% 以上は棒も注意の色（warn）。 */
export function usageLevel(percent: number): UsageLevel {
  return percent >= USAGE_WARN_PERCENT ? 'warn' : percent >= USAGE_BOLD_PERCENT ? 'high' : 'normal';
}

/** いちばん使っている窓の % （棒の長さと段に使う）。 */
export function topUsage(usage: ToolUsage): number {
  return Math.max(...usage.windows.map(window => window.usedPercent));
}

const clamp = (percent: number) => Math.max(0, Math.min(100, percent));

/** 帯の数字（例「42 · 18」）。窓の順はサーバーの順（5 時間・7 日）。 */
export function usageNumbers(usage: ToolUsage): string {
  return usage.windows.map(window => String(Math.round(window.usedPercent))).join(' · ');
}

/** 読み上げとツールチップの全文（例「Claude の使用量 5時間 42% · 7日 18%」）。 */
export function usageText(label: string, usage: ToolUsage): string {
  return `${label} の使用量 ${usage.windows.map(window => `${window.label} ${Math.round(window.usedPercent)}%`).join(' · ')}`;
}

/** 48×6px の棒（地 --bg-3、中身は補助色 70%、90% 以上は注意の色）。 */
export function UsageBar({ percent, className }: { percent: number; className?: string }) {
  return <span className={['native-usage-bar', className ?? ''].filter(Boolean).join(' ')} data-level={usageLevel(percent)} aria-hidden="true">
    <span style={{ width: `${clamp(percent)}%` }} />
  </span>;
}

/**
 * 帯の使用率の札（束 A O5。Orca の StatusBarProviderSegment を参考）: AI の丸 8px ＋ 各社名 ＋ 棒 ＋ 窓ごとの数字（tabular-nums）。
 * 80% 以上の窓の数字は太字、いちばん使っている窓が 90% 以上なら棒だけ注意の色（強い緑・赤は使わない）。
 */
export function UsageChip({ tool, usage }: { tool: AiToolId; usage: ToolUsage }) {
  const top = topUsage(usage);
  return <span className="native-usage-chip" data-level={usageLevel(top)}>
    <AiMark tool={tool} size={8} /><span className="native-usage-name">{AI_TOOL_NAMES[tool]}</span>
    <UsageBar percent={top} />
    <span className="native-usage-numbers">
      {usage.windows.map((window, index) => <span key={window.label}>
        {index > 0 && <span className="native-usage-dot"> · </span>}
        <span className="native-usage-number" data-bold={window.usedPercent >= USAGE_BOLD_PERCENT ? 'true' : undefined}>{Math.round(window.usedPercent)}</span>
      </span>)}
    </span>
  </span>;
}
