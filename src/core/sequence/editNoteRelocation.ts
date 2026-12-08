/**
 * 指示点の位置の付け替え（設計「指示点の位置の付け替え」）。applySequenceCommand の出口で、命令の前と後の文書から求める。
 * 1. anchor がある指示: 後の文書のメインの映像で、同じ使用箇所（分割で ID が変わった片を含む。既存の SourceAnchor の付け替えと
 *    同じく続きの印 continuationGroupId でたどる）が sourceTime を映しているコマを探す。1 つなら exact、複数なら前の frame に
 *    いちばん近いものを ambiguous、無ければ lost（frame は同じ使用箇所の残った片の端。片が残っていなければ、命令から対応が分かれば
 *    それで、分からなければ下の「中身の動き」で動かす）。
 * 2. anchor が無い指示は、命令が完成の時刻をずらす時だけ動かす（shift）。前後の時刻の対応が命令から分かるもの（詰める削除・
 *    カットを戻す挿入・詰めるトリムの押し出し・並べ替え）はその対応で動かし、速度の変更（'content'）は、指示の時刻を映していた
 *    メインの映像の中身、無ければ指示より前でいちばん近いメインの映像の端（最初のコマ・終わりの境目のうち残っているもの。無ければ
 *    後ろでいちばん近い端）が動いた量だけ動かす。shift が無い命令（スリップ・移動・素材の差し替えなど）では動かさない。
 * 入力の文書は変えない。
 */
import { lastNoteFrame } from './editNotes';
import { mainTracks } from './mainTrack';
import { hasRateRamp, isReverseMedia, mediaSourceBoundaryAt, mediaSourceSampleAt, mediaTimelineBoundaryAt, mirrorMediaSample } from './mediaSourceTime';
import { clipEnd, sourceTimeAt, type EditNote, type EditNoteAnchor, type SequenceClip, type SequenceDocument } from './model';
import { ceilTime, compareTime, divideTime, floorTime, multiplyTime, subtractTime, timeNumber, ZERO, type Rational } from './time';

export type VideoClip = SequenceClip & { content: Extract<SequenceClip['content'], { kind: 'video' }> };
export type LocatedAnchor = { kind: 'exact' | 'ambiguous'; frame: number; occurrenceId: string } | { kind: 'lost' };
/** 命令による完成の時刻のずれ。関数は前の時刻から後の時刻への対応、'content' は中身の動きから測る（速度の変更）。無ければずらさない。 */
export type TimelineShift = ((frame: number) => number) | 'content';

export function mainVideoClips(doc: SequenceDocument): VideoClip[] {
  const trackId = mainTracks(doc).videoTrackId;
  return trackId === undefined ? [] : doc.clips.filter((clip): clip is VideoClip => clip.trackId === trackId && clip.content.kind === 'video');
}

interface Reference { before: number; after: number }
/** 1 回の付け替えで共有する索引（指示ごとに文書を走査し直さない）。 */
interface Context {
  before: SequenceDocument; after: SequenceDocument; shift?: TimelineShift;
  originOf: Map<string, SequenceClip>; ownPiece: Map<string, VideoClip>; groupPieces: Map<string, VideoClip[]>;
  spans: Map<VideoClip, [number, number]>; beforeMain?: VideoClip[]; references?: Reference[];
}
function context(before: SequenceDocument, after: SequenceDocument, afterClips: readonly VideoClip[], shift?: TimelineShift): Context {
  const ownPiece = new Map<string, VideoClip>(), groupPieces = new Map<string, VideoClip[]>();
  for (const clip of afterClips) {
    ownPiece.set(clip.id, clip);
    const key = clip.continuationGroupId, group = key === undefined ? undefined : groupPieces.get(key);
    if (group) group.push(clip); else if (key !== undefined) groupPieces.set(key, [clip]);
  }
  return { before, after, ...(shift ? { shift } : {}), originOf: new Map(before.clips.map(clip => [clip.id, clip])), ownPiece, groupPieces, spans: new Map() };
}
/** この使用箇所の今の片。同じ素材のものだけ（素材を差し替えた片は lost になる）。 */
function occurrencePieces(ctx: Context, occurrenceId: string, assetId: string): VideoClip[] {
  const group = ctx.originOf.get(occurrenceId)?.continuationGroupId ?? occurrenceId;
  const own = ctx.ownPiece.get(occurrenceId), pieces = ctx.groupPieces.get(group) ?? [];
  return (own && own.continuationGroupId !== group ? [own, ...pieces] : pieces).filter(clip => clip.content.assetId === assetId);
}
/** 素材の時刻を映すこの片の中のコマ。映していなければ null（丸めは sourceTimeAt の逆＝切り捨て）。 */
export function frameShowingSource(clip: VideoClip, sourceTime: Rational, fps: Rational): number | null {
  if (compareTime(clip.content.rate, ZERO) <= 0) return null;
  const offset = subtractTime(sourceTime, clip.content.sourceIn);
  if (compareTime(offset, ZERO) < 0) return null;
  if(hasRateRamp(clip)){
    const boundary=mediaTimelineBoundaryAt(clip,sourceTime,fps);
    const frame=isReverseMedia(clip)?ceilTime(boundary)-1:floorTime(boundary);
    return frame>=clip.startFrame&&frame<clipEnd(clip)?frame:null;
  }
  const local = floorTime(divideTime(multiplyTime(offset, fps), clip.content.rate));
  if (local >= clip.durationFrames) return null;
  const frame = clip.startFrame + local;
  return isReverseMedia(clip) ? mirrorMediaSample(frame, clip.startFrame, clipEnd(clip)) : frame;
}
/** 素材の時刻の直前までを映すこの片の、その時刻の境目（コマの切れ目へ切り上げ）。映していなければ null。 */
function edgeEndingSource(clip: VideoClip, sourceTime: Rational, fps: Rational): number | null {
  if (compareTime(clip.content.rate, ZERO) <= 0) return null;
  const offset = subtractTime(sourceTime, clip.content.sourceIn);
  if (compareTime(offset, ZERO) < 0 || (compareTime(offset, ZERO) === 0 && !isReverseMedia(clip))) return null;
  if(hasRateRamp(clip)){
    const frame=ceilTime(mediaTimelineBoundaryAt(clip,sourceTime,fps));
    return frame>=clip.startFrame&&frame<=clipEnd(clip)?frame:null;
  }
  const local = ceilTime(divideTime(multiplyTime(offset, fps), clip.content.rate));
  return local <= clip.durationFrames ? (isReverseMedia(clip) ? clipEnd(clip) - local : clip.startFrame + local) : null;
}
const closer = (previous: number) => (a: { frame: number }, b: { frame: number }) => Math.abs(a.frame - previous) - Math.abs(b.frame - previous) || a.frame - b.frame;

/** 素材の時刻が片の範囲（両端を含む）に入りうるか。秒の概算で余裕をもって絞り、無音カットで片が数千になっても有理数の計算は候補だけにする。 */
function mayShow(ctx: Context, clip: VideoClip, seconds: number): boolean {
  let span = ctx.spans.get(clip);
  if (!span) ctx.spans.set(clip, span = [timeNumber(clip.content.sourceIn), timeNumber(sourceTimeAt(clip, clipEnd(clip), ctx.after.fps))]);
  return seconds >= span[0] - 1e-6 && seconds <= span[1] + 1e-6;
}
function locate(ctx: Context, anchor: EditNoteAnchor, previousFrame: number): LocatedAnchor {
  const seconds = timeNumber(anchor.sourceTime);
  const hits = occurrencePieces(ctx, anchor.clipOccurrenceId, anchor.sourceAssetId).flatMap(clip => {
    const frame = mayShow(ctx, clip, seconds) ? frameShowingSource(clip, anchor.sourceTime, ctx.after.fps) : null;
    return frame === null ? [] : [{ frame, occurrenceId: clip.id }];
  }).sort(closer(previousFrame));
  return hits.length ? { kind: hits.length === 1 ? 'exact' : 'ambiguous', ...hits[0]! } : { kind: 'lost' };
}
export function locateAnchor(before: SequenceDocument, after: SequenceDocument, anchor: EditNoteAnchor, previousFrame: number,
  afterClips: readonly VideoClip[] = mainVideoClips(after)): LocatedAnchor {
  return locate(context(before, after, afterClips), anchor, previousFrame);
}
/** 映す片が無くなった指示の置き場: 同じ使用箇所の残った片の端のうち、素材の時刻がいちばん近いもの。 */
function nearestEdge(ctx: Context, anchor: EditNoteAnchor, previousFrame: number): number | null {
  const edges = occurrencePieces(ctx, anchor.clipOccurrenceId, anchor.sourceAssetId).map(clip => {
    const start = clip.content.sourceIn, end = sourceTimeAt(clip, clipEnd(clip), ctx.after.fps);
    return compareTime(anchor.sourceTime, start) < 0
      ? { distance: subtractTime(start, anchor.sourceTime), frame: isReverseMedia(clip) ? clipEnd(clip) - 1 : clip.startFrame }
      : { distance: subtractTime(anchor.sourceTime, end), frame: isReverseMedia(clip) ? clip.startFrame : clipEnd(clip) - 1 };
  }).sort((a, b) => compareTime(a.distance, b.distance) || closer(previousFrame)(a, b));
  return edges[0]?.frame ?? null;
}
const beforeMain = (ctx: Context) => ctx.beforeMain ??= mainVideoClips(ctx.before);
const nearestTo = (frames: Array<number | null>, previous: number) =>
  frames.flatMap(frame => frame === null ? [] : [{ frame }]).sort(closer(previous))[0]?.frame ?? null;
/** 前の文書のメインの映像の各クリップの端（最初のコマ・終わりの境目）が後の文書でどこへ行ったか。残っているものだけ、前の位置の順。 */
function references(ctx: Context): Reference[] {
  if (ctx.references) return ctx.references;
  const found: Reference[] = [];
  for (const clip of beforeMain(ctx)) {
    const pieces = occurrencePieces(ctx, clip.id, clip.content.assetId), end = mediaSourceBoundaryAt(clip, clipEnd(clip), ctx.before.fps);
    const firstSource = mediaSourceSampleAt(clip, clip.startFrame, ctx.before.fps);
    const first = timeNumber(firstSource), last = timeNumber(end);
    const start = nearestTo(pieces.map(piece => mayShow(ctx, piece, first) ? frameShowingSource(piece, firstSource, ctx.after.fps) : null), clip.startFrame);
    const finish = nearestTo(pieces.map(piece => mayShow(ctx, piece, last) ? edgeEndingSource(piece, end, ctx.after.fps) : null), clipEnd(clip));
    if (start !== null) found.push({ before: clip.startFrame, after: start });
    if (finish !== null) found.push({ before: clipEnd(clip), after: finish });
  }
  return ctx.references = found.sort((a, b) => a.before - b.before || a.after - b.after);
}
/** ずれを中身から測る時の行き先（速度の変更、と結び付けのある lost の指示）。 */
function followContent(ctx: Context, frame: number): number {
  const covering = beforeMain(ctx).find(clip => clip.startFrame <= frame && frame < clipEnd(clip));
  if (covering) {
    const found = locate(ctx, { clipOccurrenceId: covering.id, sourceAssetId: covering.content.assetId, sourceTime: mediaSourceSampleAt(covering, frame, ctx.before.fps) }, frame);
    if (found.kind !== 'lost') return found.frame;
  }
  let prev: Reference | undefined, next: Reference | undefined;
  for (const reference of references(ctx)) {
    if (reference.before <= frame) prev = reference;
    else { next = reference; break; }
  }
  let moved = prev ? frame + prev.after - prev.before : next ? frame + next.after - next.before : frame;
  if (prev && next) moved = Math.min(Math.max(moved, prev.after), Math.max(prev.after, next.after - 1));
  return moved;
}
/** 結び付けの無い指示: 時刻をずらす命令の時だけ動かす。 */
const follow = (ctx: Context, frame: number) => ctx.shift === 'content' ? followContent(ctx, frame) : ctx.shift ? ctx.shift(frame) : frame;
/** 映す片も残った片も無い lost の指示（結び付けあり）: 従来どおり、対応が分かればそれで、無ければ中身の動きから測る。 */
const followLost = (ctx: Context, frame: number) => typeof ctx.shift === 'function' ? ctx.shift(frame) : followContent(ctx, frame);

function relocate(ctx: Context, note: EditNote): EditNote {
  const clamp = (frame: number) => Math.min(Math.max(0, frame), lastNoteFrame(ctx.after));
  if (!note.anchor) return { ...note, frame: clamp(follow(ctx, note.frame)) };
  const located = locate(ctx, note.anchor, note.frame);
  if (located.kind !== 'lost')
    return { ...note, frame: clamp(located.frame), resolution: located.kind, anchor: { ...note.anchor, clipOccurrenceId: located.occurrenceId } };
  // 結び付けは残す（カットを戻す restore-cut で元の ID の片が戻れば、また見つかる）。前から lost なら端を探し直さず、ずれだけ追う。
  const edge = note.resolution === 'lost' ? null : nearestEdge(ctx, note.anchor, note.frame);
  return { ...note, frame: clamp(edge ?? followLost(ctx, note.frame)), resolution: 'lost' };
}
export function relocateEditNote(before: SequenceDocument, after: SequenceDocument, note: EditNote,
  afterClips: readonly VideoClip[] = mainVideoClips(after), shift?: TimelineShift): EditNote {
  return relocate(context(before, after, afterClips, shift), note);
}
export function relocateEditNotes(before: SequenceDocument, after: SequenceDocument, shift?: TimelineShift): SequenceDocument {
  if (!before.editNotes?.length) return after;
  const ctx = context(before, after, mainVideoClips(after), shift);
  return { ...after, editNotes: before.editNotes.map(note => relocate(ctx, note)) };
}
