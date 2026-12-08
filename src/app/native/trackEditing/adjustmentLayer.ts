import type { SequenceCommand } from '../../../core/sequence/commands';
import type { SequenceClip, SequenceDocument } from '../../../core/sequence/model';
import { rational, timeNumber } from '../../../core/sequence/time';
import { neutralAdjustmentLayer } from '../../../core/sequence/adjustmentLayer';

export function planAdjustmentLayer(doc:SequenceDocument,frame:number,newId:()=>string):{command:SequenceCommand;clipId:string}{
  const trackId=newId(),clipId=newId(),startFrame=Math.max(0,Math.min(frame,Math.max(0,doc.sequenceEndFrame-1)));
  const length=Math.max(1,Math.round(5*timeNumber(doc.fps)));
  const durationFrames=doc.sequenceEndFrame>startFrame?Math.min(length,doc.sequenceEndFrame-startFrame):length;
  const clip:SequenceClip={id:clipId,trackId,name:'調整レイヤー',startFrame,durationFrames,
    clock:{offset:rational(0),rate:rational(1),duration:rational(durationFrames)},
    content:neutralAdjustmentLayer()};
  return {clipId,command:{type:'batch',commands:[
    {type:'add-track',track:{id:trackId,name:'調整',kind:'visual',enabled:true}},
    {type:'insert',clips:[clip]},
  ]}};
}
