import { clipEnd, type SequenceClip, type SequenceDocument } from '../../../core/sequence/model';
import type { Span } from './opPlan';
import type { TargetOverrides } from './trackTargets';

const isMedia = (c: SequenceClip) => c.content.kind === 'video' || c.content.kind === 'audio' || c.content.kind === 'image';
/** 対象の段のクリップ。利用者が番号の箱で入れた段（overrides が true）は場面フェード以外の全部、既定で入っている段は映像・音声・画像だけ（第 3 段 a の前と同じ）。 */
export function targetClips(doc: SequenceDocument, targets: ReadonlySet<string>, overrides: TargetOverrides): SequenceClip[] {
  return doc.clips.filter(c => targets.has(c.trackId) && c.content.kind !== 'scene-fade' && (isMedia(c) || overrides.get(c.trackId) === true));
}
/** 対象の段のクリップの頭と終わり（重複なし・昇順。H10-7）。 */
export function editPoints(doc: SequenceDocument, targets: ReadonlySet<string>, overrides: TargetOverrides): number[] {
  return [...new Set(targetClips(doc, targets, overrides).flatMap(c => [c.startFrame, clipEnd(c)]))].sort((x, y) => x - y);
}
export function prevEditPoint(doc: SequenceDocument, frame: number, targets: ReadonlySet<string>, overrides: TargetOverrides): number | null { return editPoints(doc, targets, overrides).filter(p => p < frame).at(-1) ?? null; }
export function nextEditPoint(doc: SequenceDocument, frame: number, targets: ReadonlySet<string>, overrides: TargetOverrides): number | null { return editPoints(doc, targets, overrides).find(p => p > frame) ?? null; }
/** 再生位置にかかる対象の段のクリップ（頭 <= 再生位置 < 終わり）。 */
export function clipsAtPlayhead(doc: SequenceDocument, frame: number, targets: ReadonlySet<string>, overrides: TargetOverrides): SequenceClip[] {
  return targetClips(doc, targets, overrides).filter(c => c.startFrame <= frame && frame < clipEnd(c));
}
/** clips のリンクの相手で、frame をまたぎ、利用者が番号の箱で切にした段（overrides が false）にある物があるか（あれば split に linked:false を付けてその相手を切らない: H10-8。既定で対象でない段の相手は付けず一緒に切る＝前と同じ）。 */
export function partnerOutsideTargets(doc: SequenceDocument, clips: readonly SequenceClip[], frame: number, overrides: TargetOverrides): boolean {
  const groups = new Set(clips.flatMap(c => c.linkGroupId ? [c.linkGroupId] : []));
  return doc.clips.some(c => !!c.linkGroupId && groups.has(c.linkGroupId) && overrides.get(c.trackId) === false && c.content.kind !== 'scene-fade' && c.startFrame < frame && frame < clipEnd(c));
}
/** トラックの frame を含む隙間（左のクリップの終わり〜右のクリップの頭）。クリップの上・最後のクリップより後ろは null。 */
export function gapAt(doc: SequenceDocument, trackId: string, frame: number): Span | null {
  const clips = doc.clips.filter(c => c.trackId === trackId);
  if (clips.some(c => c.startFrame <= frame && frame < clipEnd(c))) return null;
  const later = clips.filter(c => c.startFrame > frame).map(c => c.startFrame);
  if (!later.length) return null;
  const endFrame = Math.min(...later), startFrame = Math.max(0, ...clips.filter(c => clipEnd(c) <= frame).map(clipEnd));
  return endFrame > startFrame ? { startFrame, endFrame } : null;
}

/** Choose the highest targeted visual track, or the nearest audio track if no visual covers the frame. */
export function playheadSelection(doc: SequenceDocument, frame: number, targets: ReadonlySet<string>, overrides: TargetOverrides,
  locks: ReadonlySet<string>, linked: boolean): string[] {
  const enabledTracks = new Set(doc.tracks.filter(track=>track.enabled && !locks.has(track.id)).map(track=>track.id));
  const enabled = (clip: SequenceClip) => enabledTracks.has(clip.trackId) && clip.enabled !== false;
  const active = new Map(clipsAtPlayhead(doc,frame,targets,overrides).filter(enabled).map(clip=>[clip.trackId,clip]));
  let visual: SequenceClip | undefined, audio: SequenceClip | undefined;
  for (const track of doc.tracks) {
    const clip = active.get(track.id);
    if (!clip) continue;
    if (track.kind === 'visual') visual = clip;
    else audio ??= clip;
  }
  const clip = visual ?? audio;
  if (!clip) return [];
  if (!linked || !clip.linkGroupId) return [clip.id];
  return doc.clips.filter(peer=>peer.linkGroupId === clip.linkGroupId && enabled(peer)).map(peer=>peer.id);
}
