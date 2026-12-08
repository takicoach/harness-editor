import { mediaSourceSampleAt } from '../../../core/sequence/mediaSourceTime';
import { applySequenceCommand, type SequenceCommand } from '../../../core/sequence/commands';
import { clipEnd, type SequenceDocument } from '../../../core/sequence/model';
import { compareTime, frameSeconds, rational, subtractTime } from '../../../core/sequence/time';

/** Keep source/effect clocks intact. Only the renderer's selected image is held. */
export type FrameHoldPoint=number|'in'|'out'|null;
export function planFrameHold(document:SequenceDocument,clipId:string,point:FrameHoldPoint,split:boolean):SequenceCommand {
  const clip=document.clips.find(item=>item.id===clipId);
  const frame=clip?(point==='in'?clip.startFrame:point==='out'?clipEnd(clip)-1:point):null;
  if(clip?.content.kind!=='video'||(frame!==null&&(!Number.isSafeInteger(frame)||frame<clip.startFrame||frame>=clipEnd(clip))))
    throw new Error('再生位置が重なる映像クリップを選んでください。');
  const {heldSourceTime:existing,...content}=clip.content;
  if(frame===null)return {type:'update-clip',clipId,patch:{content}};
  const stream=document.assets.find(asset=>asset.id===content.assetId)?.streams.find(item=>item.kind==='video'&&item.index===content.streamIndex);
  if(!stream)throw new Error('映像素材が見つかりません。');
  const requested=(typeof point==='number'?existing:undefined)??mediaSourceSampleAt(clip,frame,document.fps);
  const lastFrame=subtractTime(stream.duration,frameSeconds(1,stream.frameRate??document.fps));
  const heldSourceTime=compareTime(requested,stream.duration)<0?requested:compareTime(lastFrame,rational(0))>0?lastFrame:rational(0);
  if(!split||typeof point!=='number'||frame===clip.startFrame)return {type:'update-clip',clipId,patch:{content:{...content,heldSourceTime}}};
  const divide:Extract<SequenceCommand,{type:'split'}>={type:'split',clipIds:[clipId],frame,linked:false};
  const after=applySequenceCommand(document,divide);
  const tail=after.clips.find(item=>item.trackId===clip.trackId&&item.startFrame===frame&&clipEnd(item)===clipEnd(clip));
  if(tail?.content.kind!=='video')throw new Error('映像をこの位置で分けられません。');
  return {type:'batch',commands:[divide,{type:'update-clip',clipId:tail.id,patch:{content:{...tail.content,heldSourceTime}}}]};
}
