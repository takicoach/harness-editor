import {DEFAULT_MAIN_LAYOUT} from '../../../core/mainLayout';
import type {SequenceCommand} from '../../../core/sequence/commands';
import type {SequenceDocument,VisualMask} from '../../../core/sequence/model';
import {activeVisualMasks,isVisualMask,setVisualMasks} from '../../../core/sequence/visualMask';

export function planShapeMask(doc:SequenceDocument,clipId:string,shape:{kind:'rect'|'ellipse';x1:number;y1:number;x2:number;y2:number}):SequenceCommand {
  const clip=doc.clips.find(item=>item.id===clipId);
  if(!clip||(clip.content.kind!=='video'&&clip.content.kind!=='image'))throw new Error('切り抜く映像か画像を選んでください。');
  const mask:VisualMask={kind:shape.kind,x:Math.min(shape.x1,shape.x2),y:Math.min(shape.y1,shape.y2),
    width:Math.abs(shape.x2-shape.x1),height:Math.abs(shape.y2-shape.y1),feather:clip.visual?.mask?.feather??0};
  if(!isVisualMask(mask))throw new Error('画面の中で切り抜く範囲を描いてください。');
  const visual=clip.visual??{layout:DEFAULT_MAIN_LAYOUT,opacity:1,keyframes:[]};
  const next={...visual};
  delete next.maskInverted;
  setVisualMasks(next,[mask,...activeVisualMasks(visual).slice(1)]);
  return {type:'update-clip',clipId,patch:{visual:next}};
}
