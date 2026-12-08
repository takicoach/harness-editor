import { ALL_LOCKED_NOTICE } from './lockAdjust';
import { scopedRipplePlan } from './rippleLockPlan';
import { NO_LOCKS, type TrackLocks } from './trackLock';
import { clipEnd, type SequenceDocument } from '../../../core/sequence/model';
import { clipsAtPlayhead } from './editPoints';
import type { OpPlan } from './opPlan';
import { NO_TARGETS_NOTICE, type TargetOverrides } from './trackTargets';

/** Q（追加の編集配置）: 再生位置にかかる対象の段のクリップの頭（複数ならいちばん後ろの頭）から再生位置までを、全トラックから詰める。再生位置はその頭へ。 */
export function planTrimPrevToPlayhead(doc: SequenceDocument, frame: number, targets: ReadonlySet<string>, overrides: TargetOverrides, locks: TrackLocks = NO_LOCKS): OpPlan {
  if (!targets.size && overrides.size) return { notice: NO_TARGETS_NOTICE };
  const candidates = clipsAtPlayhead(doc, frame, targets, overrides);
  const under = candidates.filter(c => !locks.has(c.trackId));
  if (candidates.length && !under.length) return { notice: ALL_LOCKED_NOTICE };
  if (!under.length) return null;
  const from = Math.max(...under.map(c => c.startFrame));
  return from < frame ? scopedRipplePlan(doc, { command: { type: 'ripple-delete', startFrame: from, endFrame: frame }, seekTo: from }, locks) : null;
}

/** W: 再生位置から、かかる対象の段のクリップの終わり（複数ならいちばん手前の終わり）までを全トラックから詰める。再生位置は動かさない。再生位置がかかるクリップの頭ちょうど（つなぎ目ちょうど）では、追加の編集配置と同じく何もしない。 */
export function planTrimNextToPlayhead(doc: SequenceDocument, frame: number, targets: ReadonlySet<string>, overrides: TargetOverrides, locks: TrackLocks = NO_LOCKS): OpPlan {
  if (!targets.size && overrides.size) return { notice: NO_TARGETS_NOTICE };
  const candidates = clipsAtPlayhead(doc, frame, targets, overrides);
  const under = candidates.filter(c => !locks.has(c.trackId));
  if (candidates.length && !under.length) return { notice: ALL_LOCKED_NOTICE };
  if (!under.length) return null;
  if (under.some(c => c.startFrame === frame)) return null;
  const to = Math.min(...under.map(clipEnd));
  return to > frame ? scopedRipplePlan(doc, { command: { type: 'ripple-delete', startFrame: frame, endFrame: to } }, locks) : null;
}
