import { ALL_LOCKED_NOTICE } from './lockAdjust';
import { scopedRipplePlan } from './rippleLockPlan';
import { NO_LOCKS, type TrackLocks } from './trackLock';
import { clipEnd, type SequenceDocument } from '../../../core/sequence/model';
import type { NativeRange } from '../NativeTimeline';
import type { OpCommand, OpPlan, Span } from './opPlan';

export const GAP_BLOCKED_NOTICE = 'ほかのトラックのクリップがこの隙間にかかっているので詰められません。';
export const RIPPLE_BLOCKED_NOTICE = '選んでいないクリップが同じ時間にかかっているので詰められません。';
const LINKED_RIPPLE_BLOCKED_NOTICE = 'リンクした映像と音声の同期を保つため、この範囲は詰められません。リンク先のロックまたは追従設定を確認してください。';

const overlaps = (doc: SequenceDocument, span: Span, skip: ReadonlySet<string>, locks: TrackLocks) =>
  doc.clips.some(c => !locks.has(c.trackId) && !skip.has(c.id) && c.startFrame < span.endFrame && span.startFrame < clipEnd(c));

function scopedDelete(doc: SequenceDocument, plan: OpCommand & { seekTo: number }, locks: TrackLocks, noFollow: TrackLocks): OpPlan {
  // 追従を切って新しく保護した段では、リンク相手との同期も保つ。従来のロック専用編集は核の保護規則に従う。
  if (noFollow.size) {
    const affectedGroups = new Set(doc.clips.filter(clip =>
      clip.linkGroupId && !locks.has(clip.trackId) && clipEnd(clip) > plan.seekTo
    ).map(clip => clip.linkGroupId));
    if (doc.clips.some(clip => noFollow.has(clip.trackId) && affectedGroups.has(clip.linkGroupId))) {
      return { notice: LINKED_RIPPLE_BLOCKED_NOTICE };
    }
  }
  return scopedRipplePlan(doc, plan, locks);
}

/** 選んだ範囲を全トラックから詰めて消す。隙間は全トラックがその時間空いている時だけ。 */
function closeRange(doc: SequenceDocument, range: NativeRange, locks: TrackLocks, noFollow: TrackLocks = NO_LOCKS): OpPlan {
  if (range.gap && overlaps(doc, range, new Set(), locks)) return { notice: GAP_BLOCKED_NOTICE };
  return scopedDelete(doc, { command: { type: 'ripple-delete', startFrame: range.startFrame, endFrame: range.endFrame }, seekTo: range.startFrame }, locks, noFollow);
}

/** ⌫・⌦（追加の編集配置）: 範囲・隙間を選んでいれば詰めて消す。クリップを選んでいれば隙間を残して消す（リンクした相手も消える）。 */
export function planClear(doc: SequenceDocument, selected: readonly string[], range: NativeRange | null, locks: TrackLocks = NO_LOCKS): OpPlan {
  if (range) return closeRange(doc, range, locks);
  const ids = selected.filter(id => doc.clips.some(c => c.id === id));
  return ids.length ? { command: { type: 'delete', clipIds: ids } } : null;
}

/** ⌥⌫・⇧⌦・⇧⌫: 選んだクリップ（リンクした相手を含む）を消して全トラックを詰める。離れた塊は後ろから順に詰める（batch 1 件）。 */
export function planRippleDelete(doc: SequenceDocument, selected: readonly string[], range: NativeRange | null, locks: TrackLocks = NO_LOCKS, noFollow:TrackLocks=NO_LOCKS): OpPlan {
  if(noFollow.size){
    const groups=new Set(doc.clips.filter(clip=>selected.includes(clip.id)&&clip.linkGroupId).map(clip=>clip.linkGroupId));
    if((range?.trackId&&noFollow.has(range.trackId))||doc.clips.some(clip=>noFollow.has(clip.trackId)&&
      (selected.includes(clip.id)||(clip.linkGroupId!==undefined&&groups.has(clip.linkGroupId))))){
      return {notice:'選んだクリップやリンク先のトラックを詰めるには、追従を入れてください。'};
    }
    const plan=planProtectedRippleDelete(doc, selected, range, new Set([...locks,...noFollow]), noFollow);
    const describe=(notice:string)=>notice.replaceAll('ロック中','保護中（ロックまたは追従切）');
    if(plan&&'notice' in plan)return {notice:plan.notice !== LINKED_RIPPLE_BLOCKED_NOTICE && /ロック|鍵/.test(plan.notice)
      ?'トラックのロックまたは追従設定により、この範囲を詰められません。設定か範囲を確認してください。'
      :plan.notice};
    return plan?.afterNotice?{...plan,afterNotice:describe(plan.afterNotice)}:plan;
  }
  return planProtectedRippleDelete(doc, selected, range, locks, noFollow);
}

function planProtectedRippleDelete(doc: SequenceDocument, selected: readonly string[], range: NativeRange | null, locks: TrackLocks, noFollow: TrackLocks): OpPlan {
  if (range) return closeRange(doc, range, locks, noFollow);
  const listed = doc.clips.filter(c => selected.includes(c.id));
  if (listed.length && listed.every(c => locks.has(c.trackId))) return { notice: ALL_LOCKED_NOTICE };
  const groups = new Set(listed.filter(c => !locks.has(c.trackId) && c.linkGroupId).map(c => c.linkGroupId!));
  const chosen = doc.clips.filter(c => !locks.has(c.trackId) && (selected.includes(c.id) || (c.linkGroupId !== undefined && groups.has(c.linkGroupId))));
  if (!chosen.length) return null;
  const spans: Span[] = [];
  for (const c of [...chosen].sort((x, y) => x.startFrame - y.startFrame)) {
    const last = spans.at(-1);
    if (last && c.startFrame <= last.endFrame) last.endFrame = Math.max(last.endFrame, clipEnd(c));
    else spans.push({ startFrame: c.startFrame, endFrame: clipEnd(c) });
  }
  const ids = new Set(chosen.map(c => c.id));
  if (spans.some(span => overlaps(doc, span, ids, locks))) return { notice: RIPPLE_BLOCKED_NOTICE };
  const commands = [...spans].reverse().map(span => ({ type: 'ripple-delete' as const, startFrame: span.startFrame, endFrame: span.endFrame }));
  return scopedDelete(doc, { command: commands.length === 1 ? commands[0]! : { type: 'batch', commands }, seekTo: spans[0]!.startFrame }, locks, noFollow);
}
