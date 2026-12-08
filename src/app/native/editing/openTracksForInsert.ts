import { applySequenceCommand, type SequenceCommand } from '../../../core/sequence/commands';
import { clipEnd, type SequenceDocument } from '../../../core/sequence/model';

/** Source insertion and insert-paste both open space on the unlocked tracks. */
export function pushOpenTracksForInsert(doc: SequenceDocument, at: number, duration: number, locked: ReadonlySet<string>, stationary?:ReadonlySet<string>) {
  const commands: SequenceCommand[] = [];
  let current = doc;
  const run = (operation: SequenceCommand) => {
    const ids = new Set(operation.type === 'split' || operation.type === 'move' ? operation.clipIds : []);
    const groups = new Set(current.clips.filter(clip => ids.has(clip.id) && clip.linkGroupId).map(clip => clip.linkGroupId));
    if (current.clips.some(clip => locked.has(clip.trackId) && groups.has(clip.linkGroupId))) {
      throw new Error('リンクしたトラックのロックを外してから挿入してください');
    }
    if (stationary && current.clips.some(clip=>stationary.has(clip.trackId)&&groups.has(clip.linkGroupId))) {
      throw new Error('リンクしたトラックの追従を入れてから挿入してください');
    }
    current = applySequenceCommand(current, operation);
    commands.push(operation);
  };
  const moves=(trackId:string)=>!locked.has(trackId)&&!stationary?.has(trackId);
  const toSplit = current.clips.filter(clip => moves(clip.trackId) && clip.startFrame < at && at < clipEnd(clip)).map(clip => clip.id);
  if (toSplit.length) run({type:'split',frame:at,clipIds:toSplit});
  const toMove = current.clips.filter(clip => moves(clip.trackId) && clip.startFrame >= at).map(clip => clip.id);
  if (toMove.length) run({type:'move',clipIds:toMove,deltaFrames:duration});
  return {document:current,commands};
}
