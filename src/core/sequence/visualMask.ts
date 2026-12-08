import type {ClipVisual,VisualMask} from './model';

export const MAX_MASK_FEATHER=250;
export const MAX_VISUAL_MASKS=4;

function sameGeometry(mask:VisualMask,other:VisualMask):boolean {
  return mask.kind===other.kind&&mask.x===other.x&&mask.y===other.y&&mask.width===other.width&&mask.height===other.height;
}

export function activeVisualMasks(visual:ClipVisual|undefined):VisualMask[] {
  const mask=visual?.mask, extra=visual?.extraMasks;
  if(!mask)return [];
  return extra&&sameGeometry(mask,extra.anchor)?[mask,...extra.shapes]:[mask];
}

export function setVisualMasks(visual:ClipVisual,masks:readonly VisualMask[]):void {
  const [primary,...shapes]=structuredClone(masks);
  const inverted=isMaskInverted(visual);
  if(primary)visual.mask=primary;
  else delete visual.mask;
  if(primary&&shapes.length)visual.extraMasks={anchor:{...primary},shapes};
  else delete visual.extraMasks;
  if(primary&&inverted)visual.maskInverted={...primary};
  else delete visual.maskInverted;
}

export function isExtraVisualMasks(value:unknown):value is NonNullable<ClipVisual['extraMasks']> {
  if(typeof value!=='object'||value===null||Array.isArray(value))return false;
  const {anchor,shapes}=value as Record<string,unknown>;
  return Object.keys(value).length===2&&isVisualMask(anchor)&&Array.isArray(shapes)
    &&shapes.length>0&&shapes.length<MAX_VISUAL_MASKS&&shapes.every(isVisualMask);
}

export function isMaskInverted(visual:ClipVisual|undefined):boolean {
  const mask=visual?.mask, inverted=visual?.maskInverted;
  // Older editors retain unknown fields even after deleting or replacing the mask.
  return !!(mask&&inverted&&sameGeometry(mask,inverted));
}

export function isVisualMask(value:unknown):value is VisualMask {
  if(typeof value!=='object'||value===null||Array.isArray(value))return false;
  const mask=value as Record<string,unknown>;
  const {x,y,width,height,feather}=mask;
  return Object.keys(mask).length===6&&(mask.kind==='rect'||mask.kind==='ellipse')
    && typeof x==='number'&&x>=0&&typeof y==='number'&&y>=0
    && typeof width==='number'&&width>0&&x+width<=1
    && typeof height==='number'&&height>0&&y+height<=1
    && typeof feather==='number'&&feather>=0&&feather<=MAX_MASK_FEATHER;
}
