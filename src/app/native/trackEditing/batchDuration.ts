import type {SequenceCommand} from '../../../core/sequence/commands';
import {MAX_SEQUENCE_COMMAND_LEAVES} from '../../../core/sequence/commandTypes';
import {clipEnd,type SequenceDocument} from '../../../core/sequence/model';
import {resolveSceneFade,sceneFadeJoins} from '../../../core/sequence/sceneFadeEdits';
import {timeNumber} from '../../../core/sequence/time';
import type {TrimCommand} from '../../../core/sequence/rippleTrim';

export function planBatchDuration(doc: SequenceDocument, ids: readonly string[], frames: number, locks: ReadonlySet<string>): SequenceCommand | null {
  if (!Number.isSafeInteger(frames) || frames < 1) throw new Error('長さは1コマ以上で入力してください。');
  const selected = new Set(ids);
  const clips = doc.clips.filter(clip => selected.has(clip.id));
  if (clips.length !== selected.size || clips.length < 2) throw new Error('長さを変えるクリップを2つ以上選んでください。');
  const groups = new Map<string, typeof clips>();
  for (const clip of doc.clips) {
    if (!clip.linkGroupId) continue;
    const group = groups.get(clip.linkGroupId);
    if (group) group.push(clip);
    else groups.set(clip.linkGroupId, [clip]);
  }

  const outgoing=new Set(doc.transitions.filter(item=>item.inClipId!==undefined||item.edge==='out').map(item=>item.outClipId));
  const fadeJoins=new Set<number>();
  let hasTailFade=false;
  for (const clip of doc.clips) {
    if (clip.content.kind!=='scene-fade') continue;
    const {phase,frame}=resolveSceneFade(doc,{kind:'clip',clipId:clip.id});
    if (phase==='join') fadeJoins.add(timeNumber(frame));
    if (phase==='tail' && timeNumber(frame)===doc.sequenceEndFrame) hasTailFade=true;
  }
  const joinedEnds=new Set(fadeJoins.size ? sceneFadeJoins(doc).filter(join=>fadeJoins.has(join.frame)).map(join=>join.target.outClipId) : []);

  const handled = new Set<string>();
  const commands: TrimCommand[] = [];
  for (const clip of clips) {
    if (handled.has(clip.id)) continue;
    const peers = groups.get(clip.linkGroupId ?? '') ?? [clip];
    if (peers.some(peer => locks.has(peer.trackId))) throw new Error('トラックのロックを外してから長さを変更してください。');
    if (peers.some(peer => peer.content.kind === 'scene-fade' || peer.durationFrames !== clip.durationFrames))
      throw new Error('シーン間フェードや、長さの異なるリンクの組は一括で変更できません。');
    for (const peer of peers) handled.add(peer.id);
    if (clip.durationFrames === frames) continue;
    if (peers.some(peer=>outgoing.has(peer.id))) throw new Error('終了点の転換を解除してから長さを変更してください。');
    if (peers.some(peer=>joinedEnds.has(peer.id) || hasTailFade &&
      (clipEnd(peer)===doc.sequenceEndFrame || peer.startFrame+frames>doc.sequenceEndFrame)))
      throw new Error('長さを変える位置に場面フェードがあります。場面フェードを解除してから変更してください。');
    commands.push({type:'trim', clipId:clip.id, edge:'end', frame:clip.startFrame + frames});
  }
  if (commands.length > MAX_SEQUENCE_COMMAND_LEAVES) throw new Error(`一度に変更できるのは ${MAX_SEQUENCE_COMMAND_LEAVES} 組までです。`);
  return commands.length ? {type:'batch', commands} : null;
}
