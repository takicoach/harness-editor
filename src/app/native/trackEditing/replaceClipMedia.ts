import type { SequenceCommand } from '../../../core/sequence/commands';
import { clipEnd, isMediaContent, sourceTimeAt, type SequenceDocument } from '../../../core/sequence/model';
import { mediaSourceRange } from '../../../core/sequence/mediaSourceTime';
import { addTime, compareTime, subtractTime, ZERO, type Rational } from '../../../core/sequence/time';

export function planReplaceClipMedia(doc:SequenceDocument,ids:readonly string[],assetId:string,locks:ReadonlySet<string>,sourceIn?:Rational):SequenceCommand {
  const asset=doc.assets.find(item=>item.id===assetId),targets=doc.clips.filter(clip=>ids.includes(clip.id));
  if(!asset||!targets.length||targets.length!==ids.length||targets.length>50)
    throw new Error('差し替える素材とクリップを選んでください。');
  const commands=targets.map((clip):SequenceCommand=>{
    if(locks.has(clip.trackId))throw new Error('選択したトラックのロックを外してください。');
    if(clip.speed||clip.insertOwnSpeed||clip.legacyAudioContinuity||clip.legacyMainRole||
      doc.clips.some(item=>item.anchor?.kind==='source'&&item.anchor.clipOccurrenceId===clip.id))
      throw new Error(`「${clip.name}」は速度や字幕が素材に結び付いているため差し替えられません。`);
    const content=clip.content;
    if(!sourceIn&&content.kind==='image'&&asset.kind==='image')
      return {type:'update-clip',clipId:clip.id,patch:{content:{...content,assetId}}};
    if(!isMediaContent(content)||asset.kind!=='media')throw new Error('置き換え先と同じ種類の素材を選んでください。');
    const streams=asset.streams.filter(stream=>stream.kind===content.kind);
    const stream=streams.find(item=>item.index===content.streamIndex)??streams[0];
    if(!stream)throw new Error('素材に必要な映像または音声がありません。');
    const replacement={...content,assetId,streamIndex:stream.index,sourceIn:sourceIn??content.sourceIn};
    if(sourceIn&&replacement.kind==='video'&&replacement.heldSourceTime)
      replacement.heldSourceTime=addTime(replacement.heldSourceTime,subtractTime(sourceIn,content.sourceIn));
    const loop=content.kind==='audio'&&content.loop;
    const endFits=sourceIn
      ?compareTime(sourceIn,ZERO)>=0&&compareTime(sourceIn,stream.duration)<0
        &&(loop||compareTime(mediaSourceRange({...clip,content:replacement},clip.startFrame,clipEnd(clip),doc.fps).end,stream.duration)<=0)
      :loop||compareTime(sourceTimeAt(clip,clipEnd(clip)-1,doc.fps),stream.duration)<0;
    const held=replacement.kind==='video'?replacement.heldSourceTime:undefined;
    if(!endFits||(held&&(compareTime(held,ZERO)<0||compareTime(held,stream.duration)>=0)))
      throw new Error('素材の長さが足りません。今の範囲に収まる素材を選んでください。');
    return {type:'update-clip',clipId:clip.id,patch:{content:replacement}};
  });
  return {type:'batch',commands};
}
