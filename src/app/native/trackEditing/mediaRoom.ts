import { hasMappedMedia, isReverseMedia, mediaSourceBoundaryAt, mediaTimelineBoundaryAt } from '../../../core/sequence/mediaSourceTime';
import { clipEnd, isMediaContent, type SequenceClip, type SequenceDocument } from '../../../core/sequence/model';
import { ceilTime, compareTime, floorTime, timeNumber, ZERO, type Rational } from '../../../core/sequence/time';

/**
 * そのクリップを、頭側・終わり側へあと何コマ延ばせるか（リンクした相手も同じだけ動くので、相手の分も見て小さい方）。
 * 主トラックのクリップは素材の終わりを越えて延ばせる（最後の絵を止めて見せる）が、追加の編集配置の編集タブの
 * 詰めて調整・つなぎ目を動かす は素材の端で止める。素材を持たないものは上限なし（Infinity）。繰り返す音声は終わり側だけ上限なしで、頭側は素材の頭（コマ 0）で止まる。
 */
export function mediaRoom(doc: SequenceDocument, clip: SequenceClip): { before: number; after: number } {
  const group = clip.linkGroupId ? doc.clips.filter(c => c.linkGroupId === clip.linkGroupId) : [clip];
  const rooms = group.map(c => single(doc, c));
  return { before: Math.min(...rooms.map(r => r.before)), after: Math.min(...rooms.map(r => r.after)) };
}

function single(doc: SequenceDocument, clip: SequenceClip): { before: number; after: number } {
  const content = clip.content, open = { before: Infinity, after: Infinity };
  if (!isMediaContent(content)) return open;
  const stream = doc.assets.find(a => a.id === content.assetId)?.streams.find(s => s.index === content.streamIndex && s.kind === content.kind);
  if (!stream?.duration) return open;
  if (hasMappedMedia(clip)) return mappedRoom(clip,doc.fps,stream.duration);
  const fps = timeNumber(doc.fps), rate = timeNumber(content.rate), sourceIn = timeNumber(content.sourceIn), duration = timeNumber(stream.duration);
  if (!(rate > 0) || !(fps > 0)) return open;
  const before = Math.floor((sourceIn * fps) / rate + 1e-9);
  if (content.kind === 'audio' && content.loop) return { before, after: Infinity };
  const framesAfterStart = Math.ceil(((duration - sourceIn) * fps) / rate - 1e-9);
  return { before, after: Math.max(0, framesAfterStart - clip.durationFrames) };
}

function mappedRoom(clip:SequenceClip,fps:Rational,duration:Rational):{before:number;after:number} {
  const reverse=isReverseMedia(clip);
  const head=ceilTime(mediaTimelineBoundaryAt(clip,reverse?duration:ZERO,fps));
  const tail=floorTime(mediaTimelineBoundaryAt(clip,reverse?ZERO:duration,fps));
  const within=(frame:number)=>{
    const at=mediaSourceBoundaryAt(clip,frame,fps);
    return compareTime(at,ZERO)>=0&&compareTime(at,duration)<=0;
  };
  // Check the neighboring integer frames against the same quantized bounds as the trim command.
  const first=within(head-1)?head-1:within(head)?head:head+1;
  const last=within(tail+1)?tail+1:within(tail)?tail:tail-1;
  return {before:Math.max(0,clip.startFrame-first),after:Math.max(0,last-clipEnd(clip))};
}

/** 詰めて調整（B）で端を要求した位置を、素材の端に収まる位置へ寄せる。収まるなら要求のまま。 */
export function clampToMedia(doc: SequenceDocument, clip: SequenceClip, edge: 'start' | 'end', frame: number): number {
  const room = mediaRoom(doc, clip);
  return edge === 'end' ? Math.min(frame, clip.startFrame + clip.durationFrames + room.after) : Math.max(frame, clip.startFrame - room.before);
}
