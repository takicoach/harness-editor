import { applySequenceCommandDetailed, type AppliedSequenceCommand, type SequenceCommand } from '../../../core/sequence/commands';
import { rippleTrimPlan, type RippleTrimPlan, type TrimCommand } from '../../../core/sequence/rippleTrim';
import { SequenceError } from '../../../core/sequence/errors';
import { clipEnd, type SequenceDocument } from '../../../core/sequence/model';
import { ALL_LOCKED_NOTICE } from './lockAdjust';
import type { OpPlan } from './opPlan';
import type { TrackLocks } from './trackLock';

/** 文書にある段だけを、段の順序で命令に付ける。鍵なしでは元の参照を返す。 */
export const rippleScopeKey = (doc: SequenceDocument, locks: TrackLocks): string => JSON.stringify(doc.tracks.filter(t => locks.has(t.id)).map(t => t.id));
/** 詰める編集の編集点（これより後ろの時間が動く）。詰める編集でなければ undefined。 */
function rippleEditFrame(doc: SequenceDocument, command: SequenceCommand): number | undefined {
  if (command.type === 'ripple-delete') return command.startFrame;
  if (command.type !== 'trim' || !command.ripple) return undefined;
  const clip = doc.clips.find(c => c.id === command.clipId);
  return clip ? Math.min(command.frame, command.edge === 'start' ? clip.startFrame : clipEnd(clip)) : command.frame;
}
/** 詰める編集を含むか（束の中も見る）。 */
export function isRippleCommand(command: SequenceCommand): boolean {
  return command.type === 'batch' ? command.commands.some(isRippleCommand) : command.type === 'ripple-delete' || (command.type === 'trim' && !!command.ripple);
}
/** 詰める編集で、クリップのある段が全部ロック中か（何も置いていない段は数えない）。 */
export function everyClipTrackLocked(doc: SequenceDocument, command: SequenceCommand, locks: TrackLocks): boolean {
  if (!locks.size || !isRippleCommand(command) || !doc.tracks.some(t => locks.has(t.id))) return false;
  const withClips = doc.tracks.filter(t => doc.clips.some(c => c.trackId === t.id));
  return withClips.length > 0 && withClips.every(t => locks.has(t.id));
}
export function scopedRippleCommand<T extends SequenceCommand>(doc: SequenceDocument, command: T, locks: TrackLocks): T {
  if (!locks.size) return command;
  if (command.type === 'batch') {
    const commands = command.commands.map(part => scopedRippleCommand(doc, part, locks));
    return commands.every((part, i) => part === command.commands[i]) ? command : { ...command, commands };
  }
  // 送る命令には、鍵のある段の全部を載せる（空の段・編集点より前で終わる段も。保存される帯の参加段と完成尺の記録が変わらないように）。知らせに載せる名前だけを rippleSuccessNotice が関係した段に絞る
  const ids = doc.tracks.filter(t => locks.has(t.id)).map(t => t.id);
  if (!ids.length) return command;
  // 既に計画した scope は送信待ちの鍵変更で広げない。最新鍵は共通検査が調べる。
  if ((command.type === 'ripple-delete' || (command.type === 'trim' && command.ripple)) && !command.preserveTrackIds?.length) return { ...command, preserveTrackIds: ids };
  return command;
}
export function ripplePreservedIds(command: SequenceCommand): string[] {
  if (command.type === 'batch') return [...new Set(command.commands.flatMap(ripplePreservedIds))];
  return command.type === 'ripple-delete' || (command.type === 'trim' && command.ripple) ? command.preserveTrackIds ?? [] : [];
}
/** 詰める編集が実際に動かす（編集点より後ろに続く）、残す段だけ。知らせの名前に使う。 */
function movedPreservedIds(doc: SequenceDocument, command: SequenceCommand): string[] {
  if (command.type === 'batch') return [...new Set(command.commands.flatMap(part => movedPreservedIds(doc, part)))];
  const point = rippleEditFrame(doc, command);
  if (point === undefined) return [];
  return ripplePreservedIds(command).filter(id => doc.clips.some(c => c.trackId === id && clipEnd(c) > point));
}
export const keptRippleNotice = (names: readonly string[]) => `ロック中の${names.join('・')}を残して編集しました。段どうしの位置がずれることがあります。`;
export function rippleSuccessNotice(doc: SequenceDocument, command: SequenceCommand, locks:TrackLocks=new Set(ripplePreservedIds(command))): string | undefined {
  const ids = movedPreservedIds(doc, command);
  const names=(filter:(id:string)=>boolean)=>ids.filter(filter).map(id=>doc.tracks.find(t=>t.id===id)?.name??id);
  const locked=names(id=>locks.has(id)),untargeted=names(id=>!locks.has(id));
  return [locked.length?keptRippleNotice(locked):'',untargeted.length?`対象外の${untargeted.join('・')}を残して編集しました。`:''].filter(Boolean).join(' ')||undefined;
}
/** 名前は 3 件まで。それより多い時は「ほか」を付ける。 */
const quoted = (names: readonly string[]) => { const unique = [...new Set(names)]; return unique.slice(0, 3).map(name => `「${name}」`).join('') + (unique.length > 3 ? 'ほか' : ''); };
/** 断られた理由が今のロックと関係ない時の、次にする事（つながりで断るかどうかは、編集する位置と範囲で決まる）。 */
const RETRY_ELSEWHERE = '位置か範囲を変えて、もう一度操作してください。';
/** ロック中の段とのつながりで詰められない時の文（キー・範囲・Delete・ドラッグ・端のキーで共通）。つながる相手の名前と、ロックを外す案内を入れる。 */
export function dependencyRefusalNotice(doc: SequenceDocument, locks: TrackLocks, targets: readonly string[]): string {
  const clips = targets.map(id => doc.clips.find(c => c.id === id)).filter((clip): clip is NonNullable<typeof clip> => !!clip);
  const heldClips = clips.filter(c => locks.has(c.trackId)), otherClips = clips.filter(c => !locks.has(c.trackId));
  const tracks = [...new Set(heldClips.map(c => doc.tracks.find(t => t.id === c.trackId)?.name ?? c.trackId))];
  if (!heldClips.length) {
    // 断られた理由が今のロックと関係ない（つながる先がロック中の段に無い・鍵が無い）時は、ロックを外す案内を出さない。どのクリップか分からない時だけ、ロック中なら従来の案内
    if (clips.length) return `クリップ${quoted(clips.map(c => c.name))}がつながっているため、この編集はできません。${RETRY_ELSEWHERE}`;
    if (!locks.size) return `つながっているクリップがあるため、この編集はできません。${RETRY_ELSEWHERE}`;
    return 'ロック中の段とつながっているクリップがあるため、この編集はできません。その段のロックを外してから、もう一度操作してください。';
  }
  const partner = otherClips.length ? `とつながっているクリップ${quoted(otherClips.map(c => c.name))}があるため` : 'とつながっているクリップがあるため';
  return `ロック中の${tracks.join('・')}のクリップ${quoted(heldClips.map(c => c.name))}${partner}、この編集はできません。${tracks.join('・')}のロックを外してから、もう一度操作してください。`;
}
/** 依存の確かめの結果。applied は核を当てた結果（当てられなければ null）、error は止める理由（依存の衝突だけ）。 */
export interface RippleDependencyCheck { applied: AppliedSequenceCommand | null; error: SequenceError | null }
/** 同じ文書へ同じ命令を当てるのは 1 回だけ（画面の確かめ・送信の直前・照合で使い回す）。文書ごとに直近の数件を覚える。 */
const dependencyChecks = new WeakMap<SequenceDocument, Map<string, RippleDependencyCheck>>();
const DEPENDENCY_CHECK_LIMIT = 8;
function runDependencyCheck(doc: SequenceDocument, command: SequenceCommand): RippleDependencyCheck {
  const key = JSON.stringify(command);
  let checks = dependencyChecks.get(doc);
  if (!checks) {
    checks = new Map();
    dependencyChecks.set(doc, checks);
  }
  const known = checks.get(key);
  if (known) return known;
  let check: RippleDependencyCheck;
  try {
    check = { applied: applySequenceCommandDetailed(doc, command), error: null };
  } catch (error) {
    const stops = error instanceof SequenceError && (error.code === 'PROTECTED_DEPENDENCY' || error.code === 'COMPLETION_OWNERSHIP_UNKNOWN');
    check = { applied: null, error: stops ? error : null };
  }
  checks.set(key, check);
  if (checks.size > DEPENDENCY_CHECK_LIMIT) checks.delete(checks.keys().next().value!);
  return check;
}
/** 手元適用の null が既存エラーをサーバーへ渡す契約は保ち、新しい依存衝突だけ型付きで止める。記録もロックの計画も無ければ核を当てない。 */
export function checkRippleDependency(doc: SequenceDocument, command: SequenceCommand): void {
  if (!doc.rippleCompletion && !ripplePreservedIds(command).length) return;
  const { error } = runDependencyCheck(doc, command);
  if (error) throw error;
}
/** 確かめ済みの結果（送信の直前と照合で、同じ命令を当て直さないため）。まだ確かめていなければ undefined。 */
export function checkedRippleApplication(doc: SequenceDocument, command: SequenceCommand): RippleDependencyCheck | undefined {
  return dependencyChecks.get(doc)?.get(JSON.stringify(command));
}
export function scopedRipplePlan(doc: SequenceDocument, plan: OpPlan, locks: TrackLocks): OpPlan {
  if (!plan || 'notice' in plan) return plan;
  const command = scopedRippleCommand(doc, plan.command, locks), notice = rippleSuccessNotice(doc, command,locks);
  if (everyClipTrackLocked(doc, plan.command, locks)) return { notice: ALL_LOCKED_NOTICE };
  try { checkRippleDependency(doc, command); }
  catch (error) { return { notice: (error as SequenceError).code === 'PROTECTED_DEPENDENCY' ? dependencyRefusalNotice(doc, locks, (error as SequenceError).targets) : (error as Error).message }; }
  if (notice) return { ...plan, command, afterNotice: notice };
  return command === plan.command ? plan : { ...plan, command };
}

/** 下見でも依存衝突を保持する。通常trimへ落とす旧rejectとは分ける。 */
export function scopedTrimPlan(doc: SequenceDocument, command: TrimCommand, locks: TrackLocks): RippleTrimPlan {
  const planned = scopedRippleCommand(doc, command, locks), plan = rippleTrimPlan(doc, planned);
  if (plan.kind === 'reject' && (plan.reason === 'dependency' || plan.reason === 'ownership')) return plan;
  try {
    if (plan.kind === 'reject') { const { preserveTrackIds: _preserved, ...fallback } = planned; checkRippleDependency(doc, { ...fallback, ripple: false }); }
    else checkRippleDependency(doc, planned);
  }
  catch (error) { return { kind: 'reject', reason: (error as SequenceError).code === 'COMPLETION_OWNERSHIP_UNKNOWN' ? 'ownership' : 'dependency', targets: [...(error as SequenceError).targets] }; }
  return plan;
}
