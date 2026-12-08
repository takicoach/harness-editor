import type { SequenceCommand } from '../../../core/sequence/commands';
import { clipEnd, type SequenceDocument } from '../../../core/sequence/model';
import { partnerOutsideTargets, targetClips } from './editPoints';
import type { OpPlan, Span } from './opPlan';
import { NO_TARGETS_NOTICE, type TargetOverrides } from './trackTargets';
import { scopedRipplePlan } from './rippleLockPlan';
import { ALL_LOCKED_NOTICE } from './lockAdjust';

export const NO_MARKS_NOTICE = 'イン点・アウト点を打ってから押してください。';

/** イン〜アウトを全トラックから消して後ろを詰める（Harness の範囲カットと同じ命令）。 */
export function planExtract(range: Span | null): OpPlan {
  if (!range) return { notice: NO_MARKS_NOTICE };
  return { command: { type: 'ripple-delete', startFrame: range.startFrame, endFrame: range.endFrame }, seekTo: range.startFrame, clearMarks: true };
}

export function planTargetedExtract(doc:SequenceDocument,range:Span|null,targets:ReadonlySet<string>,overrides:TargetOverrides,
  locks:ReadonlySet<string>):OpPlan {
  const plan=planExtract(range);
  if(!plan||'notice' in plan||!overrides.size)return scopedRipplePlan(doc,plan,locks);
  if(!targets.size)return {notice:NO_TARGETS_NOTICE};
  if([...targets].every(trackId=>locks.has(trackId)))return {notice:ALL_LOCKED_NOTICE};
  const preserve=doc.tracks.filter(track=>locks.has(track.id)||!targets.has(track.id)).map(track=>track.id);
  const operation=plan.command;
  if(operation.type!=='ripple-delete')return plan;
  return scopedRipplePlan(doc,{...plan,command:{...operation,...(preserve.length?{preserveTrackIds:preserve}:{})}},locks);
}

/**
 * イン〜アウトを対象の段から消して隙間を残す（H10-7）。既存の delete・trim・split を batch 1 件に組む（Undo 1 回）。
 * 順序: 収まるクリップを消す → 終わりだけかかるクリップの終わりを削る → 頭だけかかるクリップの頭を削る → またぐクリップをアウトで切る → 切った左側の終わりを削る。
 * trim・delete は linked:false。split は既定のリンク（右側の片どうしのリンクを保つ）で、利用者が切にした段のリンクの相手がアウトをまたぐ時だけ linked:false（設計 §4(a)）。番号の箱に触るまで（差分が空）は全部の段（第 3 段 a の前と同じ命令）。差分がある時だけ対象の段のみ。差分があって対象が 1 つも無ければ何も変えずに知らせ、印は残す（設計 U19）。
 */
export function planLift(doc: SequenceDocument, range: Span | null, targets: ReadonlySet<string>, overrides: TargetOverrides): OpPlan {
  if (!range) return { notice: NO_MARKS_NOTICE };
  const untouched = overrides.size === 0;
  if (!untouched && !targets.size) return { notice: NO_TARGETS_NOTICE };
  const { startFrame: a, endFrame: b } = range;
  const hit = (untouched ? doc.clips.filter(c => c.content.kind !== 'scene-fade') : targetClips(doc, targets, overrides)).filter(c => c.startFrame < b && a < clipEnd(c));
  if (!hit.length) return null;
  const inside = hit.filter(c => a <= c.startFrame && clipEnd(c) <= b);
  const head = hit.filter(c => c.startFrame < a && clipEnd(c) <= b);
  const tail = hit.filter(c => c.startFrame >= a && clipEnd(c) > b);
  const span = hit.filter(c => c.startFrame < a && clipEnd(c) > b);
  const commands: SequenceCommand[] = [];
  if (inside.length) commands.push({ type: 'delete', clipIds: inside.map(c => c.id), linked: false });
  for (const c of head) commands.push({ type: 'trim', clipId: c.id, edge: 'end', frame: a, linked: false });
  for (const c of tail) commands.push({ type: 'trim', clipId: c.id, edge: 'start', frame: b, linked: false });
  if (span.length) commands.push({ type: 'split', clipIds: span.map(c => c.id), frame: b, ...(!untouched && partnerOutsideTargets(doc, span, b, overrides) ? { linked: false } : {}) });
  for (const c of span) commands.push({ type: 'trim', clipId: c.id, edge: 'end', frame: a, linked: false });
  return { command: { type: 'batch', commands }, seekTo: a, clearMarks: true };
}
