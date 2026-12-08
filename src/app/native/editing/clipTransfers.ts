import { applySequenceCommand, type SequenceCommand } from '../../../core/sequence/commands';
import { activeEditGroupIds, clipEnd, type SequenceClip, type SequenceDocument } from '../../../core/sequence/model';
import { hasSceneFade } from '../../../core/sequence/sceneFadeEdits';
import { free } from '../library/placement';
import type { OpPlan } from './opPlan';
import { pushOpenTracksForInsert } from './openTracksForInsert';
import { compoundGroupId, compoundMembers, isCompoundGroupId, ungroupAfterOverwrite } from './editGroups';

export function expandEditGroups(doc: SequenceDocument, ids: readonly string[], expandCompounds = true): string[] {
  const selected = new Set(ids);
  const groups = new Set(doc.clips.filter(clip => selected.has(clip.id) && (expandCompounds || !isCompoundGroupId(clip.editGroupId)))
    .flatMap(clip => clip.editGroupId ?? []));
  if (groups.size) {
    const active=activeEditGroupIds(doc.clips);
    for (const group of groups) if(!active.has(group))groups.delete(group);
  }
  if (!groups.size) return [...ids];
  return doc.clips.filter(clip => selected.has(clip.id) || (clip.editGroupId && groups.has(clip.editGroupId))).map(clip => clip.id);
}

export function selectedTransferClips(doc: SequenceDocument, ids: readonly string[]): SequenceClip[] {
  const selected = new Set(ids);
  return doc.clips.filter(clip => selected.has(clip.id) && clip.content.kind !== 'scene-fade');
}

export function clipMenuSelection(doc:SequenceDocument,target:SequenceClip,selected:readonly string[],linkedIds:readonly string[]) {
  const explicit=selected.includes(target.id)?selected:[target.id];
  const compound=compoundMembers(doc,selectedTransferClips(doc,explicit));
  const ids=selectedTransferClips(doc,expandEditGroups(doc,[...explicit,...linkedIds],false)).map(clip=>clip.id);
  return {ids,compound:compound.length===explicit.length?compound:[]};
}

/** Copy the placed media and its clocks without inheriting the original clip's
 * ownership of a source, continuation, or speed registration. */
export function planClipCopies(doc: SequenceDocument, sources: readonly SequenceClip[], at: number,
  locks: ReadonlySet<string>, newId: () => string, track?: string, allowOccupied = false):
  { command: Extract<SequenceCommand, { type: 'insert' }>; ids: string[] } | { notice: string } {
  if (at < 0) return { notice: '先頭より前には配置できません。先頭以降の位置を選んでください。' };
  const start = Math.min(...sources.map(clip => clip.startFrame));
  const ids = new Map(sources.map(clip => [clip.id, newId()]));
  const linkSizes = new Map<string, number>();
  for (const { linkGroupId } of sources) if (linkGroupId) linkSizes.set(linkGroupId, (linkSizes.get(linkGroupId) ?? 0) + 1);
  const links = new Map([...linkSizes].filter(([, size]) => size > 1).map(([id]) => [id, newId()]));
  const editGroupSizes = new Map<string,number>();
  for (const {editGroupId} of sources) if (editGroupId) editGroupSizes.set(editGroupId,(editGroupSizes.get(editGroupId) ?? 0)+1);
  const editGroups = new Map([...editGroupSizes].filter(([,size])=>size>1)
    .map(([id])=>[id,isCompoundGroupId(id)?compoundGroupId(newId()):newId()]));
  const clips = sources.map((clip): SequenceClip => {
    const { name, content, clock, visual, durationFrames, enabled, labelColor } = clip;
    const provider = clip.anchor?.kind === 'source' && ids.get(clip.anchor.clipOccurrenceId);
    const anchor = provider && clip.anchor?.kind === 'source' ? { ...clip.anchor, clipOccurrenceId: provider } : { kind: 'timeline' as const };
    const linkGroupId = clip.linkGroupId && links.get(clip.linkGroupId);
    const editGroupId = clip.editGroupId && editGroups.get(clip.editGroupId);
    return { id: ids.get(clip.id)!, name, content, clock, visual, durationFrames, ...(enabled === false ? {enabled} : {}), ...(labelColor ? {labelColor} : {}), anchor, trackId: track ?? clip.trackId,
      startFrame: at + (clip.startFrame - start), ...(linkGroupId ? { linkGroupId } : {}), ...(editGroupId ? {editGroupId} : {}) };
  });
  if (clips.some(clip => !doc.tracks.some(item => item.id === clip.trackId) || locks.has(clip.trackId) || hasSceneFade(doc, clip.trackId))) {
    return { notice: '配置先に使えるトラックを選んでください。' };
  }
  if (clips.some((clip, index) => (!allowOccupied && !free(doc, clip.trackId, clip.startFrame, clip.durationFrames)) ||
    clips.slice(0, index).some(other => other.trackId === clip.trackId && other.startFrame < clipEnd(clip) && clip.startFrame < clipEnd(other)))) {
    return { notice: '配置先に別のクリップがあります。空いている位置を選んでください。' };
  }
  return { command: { type: 'insert', clips }, ids: clips.map(clip => clip.id) };
}

export function planInsertClipCopies(doc: SequenceDocument, sources: readonly SequenceClip[], at: number,
  locks: ReadonlySet<string>, newId: () => string): {command: SequenceCommand; ids: string[]} | {notice: string} {
  if (!Number.isSafeInteger(at) || at < 0 || at > doc.sequenceEndFrame || !sources.length) return {notice:'挿入する位置とクリップを確認してください。'};
  if (sources.some(clip => locks.has(clip.trackId))) return {notice:'貼り付け先のトラックのロックを外してください。'};
  const duration = Math.max(...sources.map(clipEnd)) - Math.min(...sources.map(clip => clip.startFrame));
  try {
    const pushed = pushOpenTracksForInsert(doc, at, duration, locks);
    const copies = planClipCopies(pushed.document, sources, at, locks, newId);
    if ('notice' in copies) return copies;
    return {ids:copies.ids,command:{type:'batch',commands:[...pushed.commands,copies.command]}};
  } catch (error) {
    return {notice:error instanceof Error ? error.message : 'クリップを挿入できません。'};
  }
}


type Placement = Pick<SequenceClip,'trackId'|'startFrame'|'durationFrames'>;

function prepareOverwrite(doc: SequenceDocument, incoming: readonly Placement[], moving: ReadonlySet<string>, locks: ReadonlySet<string>) {
  const occupied = (clip: SequenceClip, placement: Placement) => clip.trackId === placement.trackId
    && clip.startFrame < placement.startFrame + placement.durationFrames && placement.startFrame < clipEnd(clip);
  const hits = doc.clips.filter(clip => !moving.has(clip.id) && incoming.some(placement => occupied(clip,placement)));
  if (!hits.length) return [];
  const hitLinks = new Set(hits.flatMap(clip => clip.linkGroupId ?? []));
  if (incoming.some(clip => locks.has(clip.trackId)) || doc.clips.some(clip => locks.has(clip.trackId)
    && (moving.has(clip.id) || hits.includes(clip) || (clip.linkGroupId && hitLinks.has(clip.linkGroupId))))) {
    throw new Error('上書きする前に関係するトラックのロックを外してください。');
  }
  if (hits.some(clip => clip.content.kind === 'scene-fade' ||
    doc.transitions.some(transition => transition.outClipId === clip.id || transition.inClipId === clip.id))) {
    throw new Error('上書きする前に重なるクリップの転換・フェードを外してください。');
  }
  let current = doc;
  const commands: SequenceCommand[] = [];
  for (const frame of [...new Set(incoming.flatMap(clip => [clip.startFrame,clip.startFrame+clip.durationFrames]))].sort((a,b)=>a-b)) {
    const clipIds = current.clips.filter(clip => !moving.has(clip.id) && clip.startFrame < frame && frame < clipEnd(clip) &&
      incoming.some(placement => occupied(clip,placement) && (frame === placement.startFrame || frame === placement.startFrame+placement.durationFrames))).map(clip => clip.id);
    if (!clipIds.length) continue;
    const split = {type:'split',frame,clipIds,linked:false} as const;
    current = applySequenceCommand(current,split);
    commands.push(split);
  }
  const removed = current.clips.filter(clip => !moving.has(clip.id) && incoming.some(placement => clip.trackId === placement.trackId
    && clip.startFrame >= placement.startFrame && clipEnd(clip) <= placement.startFrame+placement.durationFrames)).map(clip => clip.id);
  if (removed.length) commands.push({type:'delete', clipIds:removed,linked:false},...ungroupAfterOverwrite(current,removed,locks));
  if (commands.length >= 50) throw new Error('一度に上書きする範囲を少なくしてください。');
  return commands;
}

export function planOverwriteClipCopies(doc: SequenceDocument, sources: readonly SequenceClip[], at: number,
  locks: ReadonlySet<string>, newId: () => string): {command:SequenceCommand;ids:string[]} | {notice:string} {
  const copy = planClipCopies(doc,sources,at,locks,newId,undefined,true);
  if ('notice' in copy) return copy;
  try {
    const edits = prepareOverwrite(doc,copy.command.clips,new Set(),locks);
    return edits.length ? {ids:copy.ids,command:{type:'batch',commands:[...edits,copy.command]}} : copy;
  } catch(error) {
    return {notice:error instanceof Error ? error.message : '貼り付け先に上書きできません。'};
  }
}

export function planOverwriteMove(doc: SequenceDocument, move: Extract<SequenceCommand,{type:'move'}>, locks: ReadonlySet<string>): OpPlan {
  const explicit = new Set(move.clipIds), links = new Set(doc.clips.filter(clip => explicit.has(clip.id)).flatMap(clip => clip.linkGroupId ?? []));
  const moved = doc.clips.filter(clip => explicit.has(clip.id) || (move.linked !== false && clip.linkGroupId && links.has(clip.linkGroupId)));
  const incoming = moved.map(clip => ({...clip,trackId:explicit.has(clip.id) ? move.trackId ?? clip.trackId : clip.trackId,
    startFrame:clip.startFrame+move.deltaFrames}));
  try {
    const edits = prepareOverwrite(doc,incoming,new Set(moved.map(clip=>clip.id)),locks);
    return edits.length ? {command:{type:'batch',commands:[...edits,move]}} : null;
  } catch (error) {
    return {notice:error instanceof Error ? error.message : '移動先に上書きできません。'};
  }
}
