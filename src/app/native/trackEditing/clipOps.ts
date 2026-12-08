import { clipEnd, type SequenceClip, type SequenceDocument } from '../../../core/sequence/model';
import { partnerOutsideTargets, targetClips } from './editPoints';
import type { OpPlan } from './opPlan';
import type { TargetOverrides } from './trackTargets';

const crosses = (clip: SequenceClip, frame: number) => clip.content.kind !== 'scene-fade' && clip.startFrame < frame && frame < clipEnd(clip);

/**
 * ⌘K は再生位置にかかる選んだクリップを、リンクの相手ごと切る。段の対象にはよらない。
 * かかる選択が無ければ対象の段のかかるクリップを切り、利用者が切にした段のリンクの相手は切らない（H10-8）。対象が 1 つも無ければ全段（H13-R3）。
 */
export function planAddEdit(doc: SequenceDocument, frame: number, selected: readonly string[], targets: ReadonlySet<string>, overrides: TargetOverrides): OpPlan {
  const chosen = doc.clips.filter(c => selected.includes(c.id) && crosses(c, frame));
  if (chosen.length) return { command: { type: 'split', clipIds: chosen.map(c => c.id), frame } };
  if (!targets.size && overrides.size) return planAddEditAll(doc, frame);
  const hit = targetClips(doc, targets, overrides).filter(c => crosses(c, frame));
  if (!hit.length) return null;
  return { command: { type: 'split', clipIds: hit.map(c => c.id), frame, ...(partnerOutsideTargets(doc, hit, frame, overrides) ? { linked: false } : {}) } };
}

/** ⌘⇧K: 再生位置にかかる全トラックのクリップを切る（場面フェードを除く）。 */
export function planAddEditAll(doc: SequenceDocument, frame: number): OpPlan {
  const ids = doc.clips.filter(c => crosses(c, frame)).map(c => c.id);
  return ids.length ? { command: { type: 'split', clipIds: ids, frame } } : null;
}
