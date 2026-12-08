import type {CSSProperties} from 'react';
import type {VisualMask} from '../../core/sequence/model';
import type {NativeCompositor} from './compositor';

const percent=(value:number)=>`${value*100}%`;

export function shapeMaskStyle(mask:VisualMask):CSSProperties {
  const {x,y,width:w,height:h}=mask;
  if(mask.kind==='ellipse')return {clipPath:`ellipse(${percent(w/2)} ${percent(h/2)} at ${percent(x+w/2)} ${percent(y+h/2)})`};
  return {clipPath:`inset(${percent(y)} ${percent(1-x-w)} ${percent(1-y-h)} ${percent(x)})`};
}

/** Generate alpha with the video shader while keeping the image's DOM rendering. */
export async function featheredMaskStyle(compositor:NativeCompositor,mask:VisualMask,maskFeatherScale:number,maskInverted?:boolean,extraMasks?:readonly VisualMask[]):Promise<CSSProperties> {
  const {width,height}=compositor.canvas;
  const ink=document.createElement('canvas');
  ink.width=ink.height=1;
  const context=ink.getContext('2d');
  if(!context)throw new Error('切り抜きの表示面を作れません');
  context.fillRect(0,0,1,1);
  compositor.render([{id:'image-mask',source:ink,x:0,y:0,width,height,mask,maskFeatherScale,maskInverted,extraMasks}],[0,0,0],0);
  const image=new Image();
  image.src=compositor.canvas.toDataURL();
  await image.decode();
  return {maskImage:`url("${image.src}")`,maskSize:'100% 100%'};
}
