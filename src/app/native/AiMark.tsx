/**
 * AI の印（Claude・Codex・Antigravity）。各社のロゴは使わず、色分けした丸と各社名で見分ける（2026-12-01 持ち主の決定。配布前の権利の課題への対応）。
 * 各社のロゴに似せた独自の印も作らない（OpenAI と Google のガイドラインが類似ロゴを禁じている）。
 * 丸の色は各社のブランド色をまねない落ち着いた色で、ダーク・ライトそれぞれの地と 3:1 以上（native-mg.css の --ai-dot-*）。
 * 名前の文字を横に出せない狭い所では label で読み上げ名とツールチップを付ける。
 */
import type { AiToolId } from '../../shared/aiToolId';

/** 各社名（画面に出す今の表示名）。 */
export const AI_TOOL_NAMES: Record<AiToolId, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };

/** 丸の直径（px）。16px 以上の箱（縦タブ・AI タブの切替・初回の案内）では少し大きく。 */
const DOT = 8, DOT_LARGE = 10, LARGE_FROM = 16;

export interface AiMarkProps {
  tool: AiToolId;
  /** 箱の一辺の px（既定 14）。丸は箱の真ん中。丸より小さい箱は丸の大きさに広げる。 */
  size?: number;
  /** 読み上げ名とツールチップ。true は各社名。無ければ飾り（aria-hidden）。 */
  label?: string | true;
  className?: string;
}

export function AiMark({ tool, size = 14, label, className }: AiMarkProps) {
  const diameter = size >= LARGE_FROM ? DOT_LARGE : DOT;
  const box = Math.max(size, diameter);
  const name = label === true ? AI_TOOL_NAMES[tool] : label;
  const a11y = name ? { role: 'img', 'aria-label': name, 'data-tooltip': name } : { 'aria-hidden': true as const };
  return (
    <svg className={['ai-mark', className ?? ''].filter(Boolean).join(' ')} data-tool={tool}
      width={box} height={box} viewBox={`0 0 ${box} ${box}`} focusable="false" {...a11y}>
      <circle cx={box / 2} cy={box / 2} r={diameter / 2} fill="currentColor" />
    </svg>
  );
}
