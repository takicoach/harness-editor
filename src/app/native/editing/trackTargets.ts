import type { SequenceDocument, SequenceTrack } from '../../../core/sequence/model';
/** 対象トラック。編集タブの画面の状態で、文書にも保存にも入れない。既定からの差分だけ（trackId → 入 true／切 false）を持ち、押した結果が既定と同じなら差分を消す。 */
export type TargetOverrides = ReadonlyMap<string, boolean>;
export const NO_TARGET_OVERRIDES: TargetOverrides = new Map();
export const NO_TARGETS: ReadonlySet<string> = new Set();
/** 対象が 1 つも無い時の Q・W・リフトの知らせ（設計 §4(a)・U5・U19）。 */
export const NO_TARGETS_NOTICE = '対象のトラックがありません。左の番号（V1・A1 など）を押して対象にしてください。';
/** 既定で対象の段（第 3 段 a の前の決まりと同じ）: 主の記録があれば主の映像と主の原音。無ければ映像・音声・画像のクリップが載っている全部の段（動画から作った案件は主の記録を持たない）。足した段は、主の記録がある文書では切。 */
function defaults(doc: SequenceDocument): ReadonlySet<string> {
  if (doc.main) return new Set([doc.main.videoTrackId, ...(doc.main.audioTrackId ? [doc.main.audioTrackId] : [])]);
  return new Set(doc.tracks.filter(t => doc.clips.some(c => c.trackId === t.id && (c.content.kind === 'video' || c.content.kind === 'audio' || c.content.kind === 'image'))).map(t => t.id));
}
/** 文書に今ある段のうち対象の物（差分があればその値、無ければ既定）。 */
export function resolveTargets(doc: SequenceDocument, overrides: TargetOverrides): ReadonlySet<string> {
  const base = defaults(doc);
  return new Set(doc.tracks.filter(track => overrides.get(track.id) ?? base.has(track.id)).map(track => track.id));
}
/** 段ごとの入／切を当て、既定と同じになった段の差分は消す。何も変わらなければ元の物を返す。 */
function settle(doc: SequenceDocument, overrides: TargetOverrides, changes: readonly (readonly [string, boolean])[]): TargetOverrides {
  const base = defaults(doc), next = new Map(overrides);
  for (const [id, value] of changes) { if (value === base.has(id)) next.delete(id); else next.set(id, value); }
  return next.size === overrides.size && [...next].every(([id, value]) => overrides.get(id) === value) ? overrides : next;
}
/** 番号の箱を押した時: その段の入／切を反転する。文書に無い段は何もしない。 */
export function toggleTarget(doc: SequenceDocument, overrides: TargetOverrides, trackId: string): TargetOverrides {
  if (!doc.tracks.some(track => track.id === trackId)) return overrides;
  return settle(doc, overrides, [[trackId, !resolveTargets(doc, overrides).has(trackId)]]);
}
/** その種類の段を全部入、全部入なら全部切（設計 §4(a)(c)）。その種類の段が無ければ何もしない。 */
export function toggleKindTargets(doc: SequenceDocument, overrides: TargetOverrides, kind: SequenceTrack['kind']): TargetOverrides {
  const ids = doc.tracks.filter(track => track.kind === kind).map(track => track.id);
  if (!ids.length) return overrides;
  const current = resolveTargets(doc, overrides), value = !ids.every(id => current.has(id));
  return settle(doc, overrides, ids.map(id => [id, value] as const));
}
/** 消えた段の差分を外す（段の削除を ⌘Z で戻すと既定から）。変わらなければ元の物を返す。 */
export function liveTargetOverrides(tracks: readonly SequenceTrack[], overrides: TargetOverrides): TargetOverrides {
  const ids = new Set(tracks.map(track => track.id));
  return [...overrides.keys()].every(id => ids.has(id)) ? overrides : new Map([...overrides].filter(([id]) => ids.has(id)));
}
