import type { Span } from './opPlan';

/** 追加の編集配置のイン点・アウト点。文書には保存しない画面の状態（案件・文書が替わると消える）。 */
export interface InOutMarks { inFrame: number | null; outFrame: number | null }
export const NO_MARKS: InOutMarks = { inFrame: null, outFrame: null };
/** アウト点は再生ヘッドのコマを含む（範囲の終わり = アウト + 1）。実機 XML（OP01）で確かめ、違えばここだけ直す。 */
export const OUT_INCLUDES_PLAYHEAD_FRAME = true;

export function markIn(marks: InOutMarks, frame: number): InOutMarks {
  return { inFrame: frame, outFrame: marks.outFrame !== null && marks.outFrame < frame ? null : marks.outFrame };
}
export function markOut(marks: InOutMarks, frame: number): InOutMarks {
  return { inFrame: marks.inFrame !== null && marks.inFrame > frame ? null : marks.inFrame, outFrame: frame };
}
/** イン点だけを消す（アウト点は残る）。 */
export const clearIn = (marks: InOutMarks): InOutMarks => ({ inFrame: null, outFrame: marks.outFrame });
/** アウト点だけを消す（イン点は残る）。 */
export const clearOut = (marks: InOutMarks): InOutMarks => ({ inFrame: marks.inFrame, outFrame: null });
/** 印の範囲。片方だけなら先頭 / 末尾まで。印が無い・空の範囲は null。 */
export function markedRange(marks: InOutMarks, sequenceEndFrame: number): Span | null {
  if (marks.inFrame === null && marks.outFrame === null) return null;
  const startFrame = Math.max(0, Math.min(marks.inFrame ?? 0, sequenceEndFrame));
  const last = marks.outFrame === null ? sequenceEndFrame : marks.outFrame + (OUT_INCLUDES_PLAYHEAD_FRAME ? 1 : 0);
  const endFrame = Math.min(sequenceEndFrame, last);
  return endFrame > startFrame ? { startFrame, endFrame } : null;
}
