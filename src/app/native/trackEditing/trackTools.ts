import { hasMappedMedia } from '../../../core/sequence/mediaSourceTime';
import type { SequenceCommand } from '../../../core/sequence/commands';
import { clipEnd, isMediaContent, type SequenceClip, type SequenceDocument } from '../../../core/sequence/model';
import { addTime, frameSeconds, multiplyTime } from '../../../core/sequence/time';
import { hasSceneFade } from '../../../core/sequence/sceneFadeEdits';
import { mediaRoom } from './mediaRoom';
import type { OpPlan } from './opPlan';

type Direction = 'forward' | 'backward';
const LOCKED = '鍵のあるトラックを含むため操作できません';
const MATERIAL_LIMIT = '素材の端を越えて調整できません';
const NEIGHBORS = 'スライドには同じ段に接した両隣のクリップが必要です';

export function selectAlongTimeline(doc: SequenceDocument, at: number, direction: Direction, trackId: string | null,
  locked: ReadonlySet<string>): string[] {
  return doc.clips.filter(clip => !locked.has(clip.trackId) && (!trackId || trackId === clip.trackId) &&
    (direction === 'forward' ? clipEnd(clip) > at : clip.startFrame <= at)).map(clip => clip.id);
}

function linked(doc: SequenceDocument, clip: SequenceClip): SequenceClip[] {
  return clip.linkGroupId ? doc.clips.filter(item => item.linkGroupId === clip.linkGroupId) : [clip];
}

export function planMoveToNeighborTrack(doc: SequenceDocument, ids: readonly string[], direction: -1 | 1,
  locked: ReadonlySet<string>): OpPlan {
  const selected = doc.clips.filter(clip => ids.includes(clip.id));
  if (!selected.length) return null;
  if (selected.some(clip => linked(doc,clip).some(peer => locked.has(peer.trackId)))) return {notice:LOCKED};
  const selectedIds = new Set(selected.map(clip => clip.id));
  const linkedVideo = new Set(selected.filter(clip => clip.content.kind === 'video' && clip.linkGroupId).map(clip => clip.linkGroupId));
  const video = doc.tracks.filter(track => track.kind === 'visual').reverse();
  const audio = doc.tracks.filter(track => track.kind === 'audio');
  const moves = new Map<string,SequenceClip[]>();
  const overlaps = (a: SequenceClip,b: SequenceClip) => a.startFrame < clipEnd(b) && b.startFrame < clipEnd(a);
  for (const clip of selected) {
    const isVideoTrack = video.some(track => track.id === clip.trackId);
    const order = isVideoTrack ? video : audio;
    // A selected AV pair moves toward or away from the center together.
    const step = !isVideoTrack && linkedVideo.has(clip.linkGroupId) ? -direction : direction;
    const destination = order[order.findIndex(track => track.id === clip.trackId) + step];
    if (!destination) return {notice:'その方向に移動できる同じ種類のトラックがありません。'};
    if (locked.has(destination.id)) return {notice:LOCKED};
    if (clip.content.kind === 'scene-fade' || hasSceneFade(doc, destination.id)) return {notice:'場面フェード専用のトラックには移動できません。'};
    const list = moves.get(destination.id) ?? [];
    if (list.some(other => overlaps(clip,other))
      || doc.clips.some(other => other.trackId === destination.id && !selectedIds.has(other.id) && overlaps(clip,other)))
      return {notice:`「${destination.name}」の移動先に別のクリップがあります。`};
    list.push(clip);
    moves.set(destination.id, list);
  }
  // Batch children are validated one at a time. Vacate each occupied destination before moving into it.
  const commands: SequenceCommand[] = [];
  while (moves.size) {
    const next = [...moves].find(([trackId,clips]) => !doc.clips.some(other =>
      other.trackId === trackId && selectedIds.has(other.id) && clips.some(clip => overlaps(clip,other))));
    if (!next) return {notice:'移動先を空けられないため、クリップを分けて移動してください。'};
    const [trackId,clips] = next, clipIds = clips.map(clip => clip.id);
    commands.push({type:'move',trackId,clipIds,deltaFrames:0});
    moves.delete(trackId);
    clipIds.forEach(id => selectedIds.delete(id));
  }
  return {command: commands.length === 1 ? commands[0]! : {type:'batch',commands}};
}

export function planSlip(doc: SequenceDocument, clipId: string, delta: number, locked: ReadonlySet<string>): OpPlan {
  const clip = doc.clips.find(item => item.id === clipId);
  if (!clip || !delta) return null;
  const group = linked(doc, clip);
  if (group.some(item => locked.has(item.trackId))) return {notice:LOCKED};
  if (group.some(hasMappedMedia)) return {notice:'逆再生・途中の速度変更を使うクリップにはスリップを使えません'};
  const room = mediaRoom(doc, clip);
  if (delta < -room.before || delta > room.after) return {notice:MATERIAL_LIMIT};
  const commands: SequenceCommand[] = [];
  for (const item of group) {
    const content = item.content;
    if (!isMediaContent(content) || item.speed || item.insertOwnSpeed)
      return {notice:'速度を編集したクリップや静止画にはスリップを使えません'};
    if (doc.clips.some(dependent => dependent.anchor?.kind === 'source' && dependent.anchor.clipOccurrenceId === item.id))
      return {notice:'素材の時刻に結び付いた字幕や図形があるためスリップできません'};
    const sourceIn = addTime(content.sourceIn, multiplyTime(frameSeconds(delta,doc.fps),content.rate));
    commands.push({type:'update-clip', clipId:item.id, patch:{content:{...content,sourceIn}}});
  }
  return {command:{type:'batch',commands}};
}

export function planSlide(doc: SequenceDocument, clipId: string, delta: number, locked: ReadonlySet<string>): OpPlan {
  const clip = doc.clips.find(item => item.id === clipId);
  if (!clip || !delta) return null;
  const moving = linked(doc, clip);
  if (moving.some(item => locked.has(item.trackId))) return {notice:LOCKED};
  const left = new Map<string, SequenceClip>(), right = new Map<string, SequenceClip>();
  const ids = new Set(moving.map(item => item.id));
  for (const item of moving) {
    const row = doc.clips.filter(other => other.trackId === item.trackId && !ids.has(other.id));
    const before = row.find(other => clipEnd(other) === item.startFrame);
    const after = row.find(other => other.startFrame === clipEnd(item));
    if (!before || !after) return {notice:NEIGHBORS};
    left.set(before.id, before);
    right.set(after.id, after);
  }
  const shrink: SequenceCommand[] = [], grow: SequenceCommand[] = [];
  for (const [neighbors, edge] of [[left,'end'],[right,'start']] as const) {
    const handled = new Set<string>();
    for (const neighbor of neighbors.values()) {
      if (handled.has(neighbor.id)) continue;
      const group = linked(doc,neighbor);
      if (group.some(item => locked.has(item.trackId))) return {notice:LOCKED};
      if (!group.every(item => neighbors.has(item.id))) return {notice:'両隣の映像と音声のリンクを保てないためスライドできません'};
      group.forEach(item => handled.add(item.id));
      const grows = edge === 'end' ? delta > 0 : delta < 0;
      const room = mediaRoom(doc,neighbor);
      if (grows && Math.abs(delta) > (edge === 'end' ? room.after : room.before)) return {notice:MATERIAL_LIMIT};
      if (!grows && group.some(item => item.durationFrames <= Math.abs(delta))) return {notice:NEIGHBORS};
      (grows ? grow : shrink).push({type:'trim',clipId:neighbor.id,edge,
        frame:(edge === 'end' ? clipEnd(neighbor) : neighbor.startFrame) + delta});
    }
  }
  return {command:{type:'batch',commands:[...shrink,{type:'move',clipIds:[...ids],deltaFrames:delta},...grow]}};
}
