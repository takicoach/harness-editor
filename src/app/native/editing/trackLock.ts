import { applySequenceCommand, type SequenceCommand } from '../../../core/sequence/commands';
import type { SequenceDocument, SequenceTrack } from '../../../core/sequence/model';
/** 段のロック。画面の状態で、文書・保存・取り消しに入れない。 */
export type TrackLocks = ReadonlySet<string>;
export const NO_LOCKS: TrackLocks = new Set();
/** 共通の検査で止めた（送らなかった）印。`run` は quiet に関係なく共有のエラーに出す。 */
export class TrackLockError extends Error {}
export const LOCK_UNVERIFIABLE_NOTICE = 'ロック中の段への影響を確かめられないので止めました。画面が最新になってから、もう一度操作してください。';
export const MAIN_LOCKED_NOTICE = 'メインの段がロック中なので、末尾に追加・取り込みの確定はできません。鍵を外してください。';
/** 欄・プレビューの中に出す短い文。上の帯の知らせと同じ事を言い、入力し直しを促さない（入力し直しても通らない）。 */
export const LOCK_FIELD_NOTICE = 'ロック中の段が関わるため反映できませんでした。鍵を外すと反映できます。';
export const LOCK_NOT_APPLIED_NOTICE = 'ロックは無音カット・台本の構成変更・AI の編集には効きません。';
export const lockedChangeNotice = (names: readonly string[]) => `ロック中の${names.join('・')}が変わるため、この編集は止めました。変えるには鍵を外してください。`;
export const lockedChangedAfterNotice = (names: readonly string[]) => `ロック中の${names.join('・')}が変わりました（取り消し・やり直し・無音カット・AI の編集などにはロックが効きません）。元に戻すには、取り消し（⌘Z）かやり直し（⌘⇧Z）を使ってください。`;
export function toggleLock(locks: TrackLocks, trackId: string): TrackLocks {
  const next = new Set(locks); if (!next.delete(trackId)) next.add(trackId); return next;
}
/** 消えた段を外す。変わらなければ元の物を返す。 */
export function liveLocks(tracks: readonly SequenceTrack[], locks: TrackLocks): TrackLocks {
  const ids = new Set(tracks.map(track => track.id));
  return [...locks].every(id => ids.has(id)) ? locks : new Set([...locks].filter(id => ids.has(id)));
}
/** キーの順をそろえた JSON。古い速度の記録（speed.operationBasis）は比べない（U17）。 */
function stable(value: unknown, key = ''): string {
  if (Array.isArray(value)) return `[${value.map(item => stable(item)).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).filter(k => !(key === 'speed' && k === 'operationBasis')).sort().map(k => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k], k)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
/** ロック中の段ごとの写し: 有無・種類・enabled（名前と並び順は除く）、その段のクリップ全部（id 順）、その段の転換（id 順）。 */
export function lockedSnapshot(doc: SequenceDocument, locks: TrackLocks): Map<string, string> {
  const byId = <T extends { id: string }>(items: T[]) => [...items].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  return new Map([...locks].map(id => {
    const track = doc.tracks.find(t => t.id === id);
    return [id, stable({ track: track ? { kind: track.kind, enabled: track.enabled } : null, clips: byId(doc.clips.filter(c => c.trackId === id)), transitions: byId(doc.transitions.filter(t => t.trackId === id)) })];
  }));
}
/** before→after で変わったロック中の段の名前（before の名前。無ければ after、どちらも無ければ id）。 */
export function changedLockedTracks(before: SequenceDocument, after: SequenceDocument, locks: TrackLocks): string[] {
  if (!locks.size || before === after) return [];
  const a = lockedSnapshot(before, locks), b = lockedSnapshot(after, locks);
  return [...locks].filter(id => a.get(id) !== b.get(id)).map(id => (before.tracks.find(t => t.id === id) ?? after.tracks.find(t => t.id === id))?.name ?? id);
}
/** 手元で作った結果を比べた判定。null なら送ってよい。結果が無い（核が手元で断った）時も送る: サーバーが同じ版に同じ核を当てて断り、今までの理由を知らせる（版がずれていれば版の不一致で断る）。 */
export function lockVerdict(before: SequenceDocument, after: SequenceDocument | null, locks: TrackLocks): string | null {
  if (!locks.size) return null;
  if (!after) return null;
  const names = changedLockedTracks(before, after, locks);
  return names.length ? lockedChangeNotice(names) : null;
}
/** 命令の束を核で順に通して判定する（素材置場の配置など）。鍵が空なら何もしない。途中で核が断ったら束全体を通す（サーバーも束ごと断る）。 */
export function checkLockedCommands(doc: SequenceDocument, commands: readonly SequenceCommand[], locks: TrackLocks): string | null {
  if (!locks.size) return null;
  let after: SequenceDocument | null = doc;
  try { for (const command of commands) after = applySequenceCommand(after, command); } catch { after = null; }
  return lockVerdict(doc, after, locks);
}
