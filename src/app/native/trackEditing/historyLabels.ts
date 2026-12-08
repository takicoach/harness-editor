import type { SequenceHistory } from '../../../core/sequence/session';

/** 命令の種類（履歴に残る）を、ヒストリーの行に出す短い日本語へ直す対応表。 */
const LABELS: Record<string, string> = {
  'trim-visible-tail-gap': '末尾の余白を詰める',
  'add-track': 'トラックを追加', 'remove-track': 'トラックを削除', 'move-track': 'トラックの並べ替え', 'set-track-enabled': 'トラックの有効・無効',
  'set-media-ramp': '途中の速度を設定',
  'set-media-direction': 'クリップの再生方向・速度を変更',
  'rename-track': 'トラック名を変更',
  'set-track-mix': 'トラックの音量・パンを変更',
  'create-camera-group': 'アングルの組を作成', 'switch-camera-angle': 'アングルを切り替え', split: 'クリップを分割', delete: 'クリップを削除', 'ripple-delete': '削除して詰める', move: 'クリップを移動', trim: 'クリップをトリム', unlink: '映像と音声の連動を解除',
  insert: '素材を配置', 'register-assets': '素材を取り込み', 'remove-asset': '素材を外す', 'update-clip': 'クリップを調整',
  'update-clip-attributes': '属性を貼り付け',
  'update-clip-attributes:gain': 'クリップのゲインを調整',
  'update-clip-attributes:reset': '属性を初期化',
  'set-material-folder': '素材フォルダを設定', 'move-material-to-folder': '素材のフォルダを変更',
  'set-transition': 'つなぎ効果を設定', 'set-ducking': '音量の自動調整', 'set-script': '台本を変更', 'set-transcript': '字幕を取り込み',
  'apply-text-style-all': 'テロップの見た目を一括変更', 'replace-text-style-asset': 'テロップの見た目を差し替え', 'set-text-style-hidden': 'テロップの見た目の表示切り替え', 'restyle-captions': '字幕の見た目をスタイルで変更',
  'replace-audio-source': '音声を差し替え', 'swap-usage-content': '内容を入れ替え', 'apply-silence-cut': '無音をカット',
  'add-edit-note': 'マーカーを追加', 'update-edit-note': 'マーカーを編集', 'remove-edit-note': 'マーカーを削除', 'set-edit-note-status': 'マーカーの状態を変更',
  'set-sequence-format': 'シーケンスの設定', 'set-main-tracks': '並びの記録', 'set-scene-fades': 'シーンの出入りを設定',
  'resize-cut-boundary': 'カットの境目を調整', 'restore-cut': 'カットを戻す', 'fill-cut-captions': 'カットの字幕を補う', 'split-caption': '字幕を分割', 'merge-captions': '字幕を結合',
  'reorder-ranges': '台本どおりに並べ替え', 'adopt-source-gap': '素材の隙間を取り込み', 'adopt-legacy-cut-history': '以前のカットを引き継ぎ',
  // 版の履歴の「この版に戻す」（命令ではなく session.replace の取り消しの 1 段）。
  'restore-version': '以前の版に戻す',
  'set-native-global-speed': '速度を変更', 'set-native-main-speed': '速度を変更', 'reset-native-main-speed': '速度を元に戻す', 'set-native-insert-own-speed': '速度を変更',
};
/** 一括の操作の中で、名前に使わない補助の種類（ほかの種類が一緒にあればそちらを名前にする）。 */
const SUPPORT = new Set(['register-assets', 'set-main-tracks', 'set-sequence-format', 'update-archived-clip']);
export const HISTORY_FALLBACK_LABEL = '編集';
export const HISTORY_INITIAL_LABEL = '最初の状態';

export function historyLabel(kind: string | null | undefined): string {
  if (!kind) return HISTORY_FALLBACK_LABEL;
  if (kind === 'batch' || kind.startsWith('batch:')) {
    const kinds = kind.slice(6).split(',').filter(Boolean);
    const main = kinds.find(item => !SUPPORT.has(item) && LABELS[item]) ?? kinds.find(item => LABELS[item]);
    return main ? LABELS[main]! : HISTORY_FALLBACK_LABEL;
  }
  return LABELS[kind] ?? HISTORY_FALLBACK_LABEL;
}
export const knownHistoryKinds = (): string[] => Object.keys(LABELS);

/** 次に「元に戻す」で戻る操作の名前（適用済みの最後の操作）。無ければ undefined。ヘッダーの元に戻すボタンに添える。 */
export function nextUndoLabel(history: SequenceHistory | undefined): string | undefined {
  const cursor = Math.min(history?.cursor ?? 0, history?.entries.length ?? 0);
  return cursor > 0 ? historyLabel(history!.entries[cursor - 1]) : undefined;
}

export interface HistoryRow { index: number; label: string; state: 'past' | 'current' | 'future' }
/** 行は 0＝最初の状態、k＝k 番目の操作を適用した直後。cursor の行が現在。 */
export function historyRows(history: SequenceHistory | undefined): HistoryRow[] {
  const entries = history?.entries ?? [];
  const cursor = Math.max(0, Math.min(history?.cursor ?? 0, entries.length));
  return [{ index: 0, label: HISTORY_INITIAL_LABEL }, ...entries.map((kind, i) => ({ index: i + 1, label: historyLabel(kind) }))]
    .map(row => ({ ...row, state: row.index < cursor ? 'past' as const : row.index === cursor ? 'current' as const : 'future' as const }));
}

/**
 * 行 target へ移る。undo / redo を 1 回ずつ送る。各回の前に最新の状態（sessionId と cursor）を読み直し、
 * セッションが替わった・cursor が自分の送った結果と違う（Cmd+Z や AI の編集の割り込み）時は中断する。
 * guard が進行中なら何もしない（二重押し）。送った回数を返す。
 */
export async function jumpHistory(run: (command: { type: 'undo' } | { type: 'redo' }) => Promise<boolean>,
  read: () => { sessionId: string; cursor: number } | null, target: number, guard: { current: boolean } = { current: false }): Promise<number> {
  if (guard.current) return 0;
  const first = read();
  if (!first) return 0;
  const steps = target - first.cursor;
  let done = 0;
  guard.current = true;
  try {
    for (let i = 0; i < Math.abs(steps); i++) {
      const now = read();
      if (!now || now.sessionId !== first.sessionId || now.cursor !== first.cursor + Math.sign(steps) * i) break;
      if (!await run({ type: steps < 0 ? 'undo' : 'redo' })) break;
      done++;
    }
  } finally { guard.current = false; }
  return done;
}
