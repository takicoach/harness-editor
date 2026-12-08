import type { SequenceCommand } from '../../../core/sequence/commands';
import { clipEnd, type SequenceClip, type SequenceDocument } from '../../../core/sequence/model';
import { mediaRoom } from './mediaRoom';
import type { OpPlan } from './opPlan';

export const ROLL_LIMIT_NOTICE = '隣のクリップを越えてつなぎ目は動かせません。';
export const ROLL_MEDIA_NOTICE = '素材の端を越えてつなぎ目は動かせません。';

/**
 * つなぎ目を動かす（追加の編集配置の N）。つかんだ端と同じトラックの隣のクリップを同じだけ動かし、尺は変えない。
 * 縮む側を先に送るので、途中で重なりが起きない（batch 1 件・Undo 1 回）。リンクした相手は trim の既定どおり一緒に動く。
 * 隣が無い（隙間に面する）端はふつうの端の調整。延びる側の素材に余白が足りなければ、送らずに知らせる（文書は変わらない。素材の外へは動かさない）。
 */
export function planRoll(doc: SequenceDocument, clipId: string, edge: 'start' | 'end', frame: number): OpPlan {
  const clip = doc.clips.find(c => c.id === clipId);
  if (!clip) return null;
  const boundary = edge === 'end' ? clipEnd(clip) : clip.startFrame;
  if (frame === boundary) return null;
  // 延びる側（終わりを後ろへ / 頭を前へ動かすクリップ）が素材の端を越えるなら動かさない。
  const lacksRoom = (target: SequenceClip, side: 'before' | 'after', amount: number) => amount > mediaRoom(doc, target)[side];
  const neighbour = doc.clips.find(c => c.trackId === clip.trackId && c.id !== clip.id && (edge === 'end' ? c.startFrame === boundary : clipEnd(c) === boundary));
  if (!neighbour) {
    const growing = edge === 'end' ? frame > boundary : frame < boundary;
    const outOfMedia = growing && lacksRoom(clip, edge === 'end' ? 'after' : 'before', Math.abs(frame - boundary));
    return outOfMedia ? { notice: ROLL_MEDIA_NOTICE } : { command: { type: 'trim', clipId, edge, frame } };
  }
  const left = edge === 'end' ? clip : neighbour, right = edge === 'end' ? neighbour : clip;
  if (frame <= left.startFrame || frame >= clipEnd(right)) return { notice: ROLL_LIMIT_NOTICE };
  if (frame > boundary ? lacksRoom(left, 'after', frame - boundary) : lacksRoom(right, 'before', boundary - frame)) return { notice: ROLL_MEDIA_NOTICE };
  const shrinkRight: SequenceCommand = { type: 'trim', clipId: right.id, edge: 'start', frame };
  const moveLeft: SequenceCommand = { type: 'trim', clipId: left.id, edge: 'end', frame };
  return { command: { type: 'batch', commands: frame > boundary ? [shrinkRight, moveLeft] : [moveLeft, shrinkRight] } };
}
