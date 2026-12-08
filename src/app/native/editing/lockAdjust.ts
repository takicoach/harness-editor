import type { SequenceCommand } from '../../../core/sequence/commands';
import { clipEnd, type SequenceClip, type SequenceDocument } from '../../../core/sequence/model';
import { hasSceneFade } from '../../../core/sequence/sceneFadeEdits';
import { free } from '../library/placement';
import type { OpPlan } from './opPlan';
import type { TrackLocks } from './trackLock';

/** リンクの相手や列挙したクリップがロック中なら、開いた側だけに組み替える。送信前の共通の検査も通し、追従字幕や速度情報の副作用はそこで止める。 */
export const ALL_LOCKED_NOTICE = 'ロック中の段のクリップしか当たらないので、何も変えていません。';
const names = (list: readonly string[]) => list.join('・');
export const keptSplitNotice = (list: readonly string[]) => `${names(list)}はロック中のため、切らずに残しました。`;
export const keptDeleteNotice = (list: readonly string[]) => `${names(list)}はロック中のため、消さずに残しました。`;
export const keptMoveNotice = (list: readonly string[]) => `${names(list)}はロック中のため動かしていません。リンクした相手とずれています。`;

/** kept はロックのために残した段の名前。空なら command は元と同じ参照。null は実行する側が残らない時。 */
export interface LockAdjusted { command: SequenceCommand | null; kept: string[] }

function adjust(doc: SequenceDocument, command: SequenceCommand, locks: TrackLocks, kept: Set<string>): SequenceCommand | null {
  if (command.type === 'batch') {
    const parts = command.commands.map(part => adjust(doc, part, locks, kept)).filter((part): part is SequenceCommand => part !== null);
    return parts.length ? { ...command, commands: parts } : null;
  }
  if (command.type === 'trim') {
    const clip = doc.clips.find(c => c.id === command.clipId);
    if (!clip || !locks.has(clip.trackId)) return command;
    kept.add(clip.trackId); return null;
  }
  if (command.type !== 'split' && command.type !== 'delete' && command.type !== 'move') return command;
  const byId = new Map(doc.clips.map(c => [c.id, c])), listed = command.clipIds.flatMap(id => byId.get(id) ?? []);
  // 縦だけの移動（時刻を変えない）は相手をずらさないので、相手を数えない（ずれた知らせも linked:false も付けない）。
  const groups = new Set(command.linked === false || (command.type === 'move' && command.deltaFrames === 0) ? [] : listed.flatMap(c => c.linkGroupId ?? []));
  const partners = doc.clips.filter(c => c.linkGroupId !== undefined && groups.has(c.linkGroupId) && !command.clipIds.includes(c.id));
  const touched = (c: SequenceClip) => command.type !== 'split' || (c.startFrame < command.frame && command.frame < clipEnd(c));
  const open = (c: SequenceClip) => !locks.has(c.trackId);
  const hit = [...listed, ...partners].filter(c => !open(c) && touched(c));
  if (!hit.length) return command;
  for (const c of hit) kept.add(c.trackId);
  // ロック中だけを明示した命令を、開いたリンク相手への編集に置き換えない。
  if (!listed.some(c => open(c) && touched(c))) return null;
  // 縦の移動は核が列挙したクリップにだけ段を当てるので、相手を加えない（U24）。
  const vertical = command.type === 'move' && command.trackId !== undefined && listed.some(c => c.trackId !== command.trackId);
  const ids = [...command.clipIds.filter(id => { const c = byId.get(id); return !c || open(c); }), ...(vertical ? [] : partners.filter(open).map(c => c.id))];
  if (command.type === 'move' && !vertical) {
    // 横移動でもマウスは元段を渡す。相手を広げる前に除き、別種の段へ付け替えない。
    const { trackId: _trackId, ...horizontal } = command;
    return { ...horizontal, clipIds: ids, linked: false };
  }
  return { ...command, clipIds: ids, linked: false };
}

/** split・delete・move・batch（中の trim も）を開いた側に組み替える。鍵が空・調整が無い時は元の命令そのもの。 */
export function unlockedSide(doc: SequenceDocument, command: SequenceCommand, locks: TrackLocks): LockAdjusted {
  if (!locks.size) return { command, kept: [] };
  const kept = new Set<string>(), next = adjust(doc, command, locks, kept);
  if (!kept.size) return { command, kept: [] };
  return { command: next, kept: [...kept].map(id => doc.tracks.find(t => t.id === id)?.name ?? id) };
}

const keptNotice = (command: SequenceCommand, kept: readonly string[]) => command.type === 'split' ? keptSplitNotice(kept) : command.type === 'move' ? keptMoveNotice(kept) : keptDeleteNotice(kept);

/** 残した段は成功後の知らせにする。全部ロック中なら送信せず知らせる（U11・U22）。 */
export function lockedPlan(doc: SequenceDocument, plan: OpPlan, locks: TrackLocks): OpPlan {
  if (plan === null || 'notice' in plan || !locks.size) return plan;
  const { command, kept } = unlockedSide(doc, plan.command, locks);
  if (!kept.length) return plan;
  return command ? { ...plan, command, afterNotice: keptNotice(command, kept) } : { notice: ALL_LOCKED_NOTICE };
}

/** 落とした段がロック中なら、同じ種類で後ろにある開いた段のうち、置く範囲 [at, at＋尺) が空いている最初の段（場面フェードを含む段を除く）。無ければ undefined（段選びに任せる。空いた最初の段、無ければ新しい段）。 */
export function redirectLockedDrop(doc: SequenceDocument, trackId: string, locks: TrackLocks, at: number, duration: number): string | undefined {
  if (!locks.has(trackId)) return trackId;
  const index = doc.tracks.findIndex(t => t.id === trackId), kind = doc.tracks[index]?.kind;
  return doc.tracks.slice(index + 1).find(t => t.kind === kind && !locks.has(t.id) && !hasSceneFade(doc, t.id) && free(doc, t.id, at, duration))?.id;
}
