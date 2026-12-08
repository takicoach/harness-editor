import { DEFAULT_MAIN_LAYOUT } from '../../../core/mainLayout';
import { isIdentityColorGrade } from '../../../core/colorGrade';
import { applySequenceCommand, type ClipAttributeUpdate, type SequenceCommand } from '../../../core/sequence/commands';
import { MAX_CLIP_ATTRIBUTE_TARGETS, MAX_SEQUENCE_COMMAND_LEAVES } from '../../../core/sequence/commandTypes';
import { clipEnd, isMediaContent, type ClipVisual, type SequenceClip, type SequenceDocument, type VisualKeyframeProperty, type VisualKeyframeValue } from '../../../core/sequence/model';
import { editVisualProperty, sampleVisualTransform, visualPropertyValue } from '../../../core/sequence/visualTransform';
import { compareTime } from '../../../core/sequence/time';
import { clipSpeedEdit } from '../NativeClipSpeedDialog';
import { clipColorSettings,isColorClip,pasteColorGrade } from '../clipColorSettings';

export const ATTRIBUTE_LABELS={
  position:'位置',scale:'拡大',rotation:'回転',opacity:'不透明度',crop:'クロップ',colorGrade:'色補正・カーブ',lut:'LUT',gain:'音量',speed:'速度',
} as const;
export type ClipAttribute=keyof typeof ATTRIBUTE_LABELS;
const visualFields=['position','scale','rotation','opacity','crop'] as const;
const picture=(clip:SequenceClip)=>clip.content.kind!=='audio'&&clip.content.kind!=='scene-fade'&&
  !(clip.content.kind==='shape'&&clip.content.adjustment);

export function availableAttributes(source:readonly SequenceClip[],target:readonly SequenceClip[]):ClipAttribute[]{
  const colorSource=source.find(isColorClip), color=colorSource&&clipColorSettings(colorSource);
  const canPasteColor=target.some(isColorClip);
  const grade=color?.colorGrade;
  const hasCurvePoints=Object.values(grade?.curves??{}).some(points=>Boolean(points?.length));
  return [
    ...(source.some(picture)&&target.some(picture)?visualFields.filter(field=>field!=='crop'||target.some(clip=>clip.content.kind==='video')):[]),
    ...(canPasteColor&&(!isIdentityColorGrade(grade)||hasCurvePoints)?['colorGrade' as const]:[]),
    ...(canPasteColor&&color?.lut?['lut' as const]:[]),
    ...(source.some(clip=>clip.content.kind==='audio')&&target.some(clip=>clip.content.kind==='audio')?['gain' as const]:[]),
    ...(source.some(clip=>isMediaContent(clip.content))&&target.some(clip=>isMediaContent(clip.content))?['speed' as const]:[]),
  ];
}

export function planAttributePaste(doc:SequenceDocument,source:readonly SequenceClip[],ids:readonly string[],fields:readonly ClipAttribute[],
  locks:ReadonlySet<string>, frame=NaN, copiedFrame=NaN):SequenceCommand {
  const selected=new Set(ids);
  const targets=doc.clips.filter(clip=>selected.has(clip.id));
  if(!targets.length||targets.length!==ids.length||targets.some(clip=>locks.has(clip.trackId)))throw new Error('貼り付け先のクリップとロックを確認してください。');
  const chosen=new Set(fields),copy=source.find(picture),sound=source.find(clip=>clip.content.kind==='audio')?.content;
  const colorSource=source.find(isColorClip), color=colorSource&&clipColorSettings(colorSource);
  const sample=copy&&copy.visual?.propertyKeyframes&&Number.isSafeInteger(copiedFrame)
    ? sampleVisualTransform(copy,Math.max(copy.startFrame,Math.min(copiedFrame,clipEnd(copy)-1))) : undefined;
  const speedSource=source.find(clip=>isMediaContent(clip.content))?.content;
  const updates=targets.flatMap((target):ClipAttributeUpdate[]=>{
    if(target.content.kind==='audio'){
      if(!chosen.has('gain')||sound?.kind!=='audio')return [];
      return [{clipId:target.id,gainDb:sound.settings.gainDb}];
    }
    if(!copy||!picture(target))return [];
    const grade=isColorClip(target)&&chosen.has('colorGrade')&&color?.colorGrade;
    const lut=isColorClip(target)&&chosen.has('lut')&&color?.lut;
    if(!grade&&!lut&&!visualFields.some(field=>chosen.has(field)&&(field!=='crop'||target.content.kind==='video')))return [];
    let style:ClipVisual=structuredClone(target.visual??{layout:DEFAULT_MAIN_LAYOUT,opacity:1,keyframes:[]});
    const layout=copy.visual?.layout??DEFAULT_MAIN_LAYOUT;
    const value=<P extends VisualKeyframeProperty>(field:P, fallback:VisualKeyframeValue<P>):VisualKeyframeValue<P>=>
      sample&&copy.visual?.propertyKeyframes?.[field]?visualPropertyValue(sample,field):fallback;
    const write=<P extends VisualKeyframeProperty>(field:P, next:VisualKeyframeValue<P>)=>{
      style=editVisualProperty({...target,visual:style},frame,field,()=>next);
    };
    if(chosen.has('position'))write('position',value('position',{...layout.position}));
    if(chosen.has('scale'))write('scale',value('scale',layout.scale));
    if(chosen.has('rotation'))write('rotation',value('rotation',layout.rotation));
    if(chosen.has('opacity'))write('opacity',value('opacity',copy.visual?.opacity??1));
    if(chosen.has('crop')&&target.content.kind==='video'){
      if(copy.visual?.crop)style.crop={...copy.visual.crop};else delete style.crop;
    }
    if(grade)pasteColorGrade(style,target,grade);
    if(lut)style.lut=structuredClone(lut);
    return [{clipId:target.id,visual:style}];
  });
  if(updates.length>MAX_CLIP_ATTRIBUTE_TARGETS)throw new Error('一度に反映するクリップを減らしてください。');
  const attributes:SequenceCommand|null=updates.length?{type:'update-clip-attributes',updates}:null;
  const operations:SequenceCommand[]=attributes?[attributes]:[];
  if(chosen.has('speed')&&speedSource&&isMediaContent(speedSource)){
    let current=attributes?applySequenceCommand(doc,attributes):doc;
    for(const {id} of targets){
      const target=current.clips.find(clip=>clip.id===id)!;
      if(!isMediaContent(target.content)||compareTime(target.content.rate,speedSource.rate)===0)continue;
      const edit=clipSpeedEdit(current,target,locks);
      if(!edit)throw new Error(`「${target.name}」の速度は変更できません。`);
      const operation=edit.operation(speedSource.rate);
      current=applySequenceCommand(current,operation);
      operations.push(...(operation.type==='batch'?operation.commands:[operation]));
    }
  }
  if(operations.length>MAX_SEQUENCE_COMMAND_LEAVES)throw new Error('一度に反映するクリップを減らしてください。');
  if(operations.length===1)return operations[0]!;
  return {type:'batch',commands:operations};
}

const resettableFields = [...visualFields, 'gain'] as const;
type ResettableField = typeof resettableFields[number];
export const NO_ATTRIBUTES_TO_RESET = '選択したクリップの属性は既定値です。';

function hasAttributeToRemove(clip: SequenceClip, field: ResettableField): boolean {
  if(field==='gain')return clip.content.kind==='audio'&&(clip.content.settings.gainDb!==0||!!clip.content.volumeCurve?.length);
  const visual=clip.visual;
  if(!visual||!picture(clip))return false;
  if(field==='crop')return clip.content.kind==='video'&&!!visual.crop&&Object.values(visual.crop).some(value=>value!==0);
  if(visual.propertyKeyframes?.[field]?.length||visual.propertyKeyframesOutside?.[field]||
     visual.keyframes.some(key=>key.value[field]!==undefined))return true;
  if(field==='opacity')return visual.opacity!==1;
  if(field==='position')return visual.layout.position.x!==DEFAULT_MAIN_LAYOUT.position.x||visual.layout.position.y!==DEFAULT_MAIN_LAYOUT.position.y;
  return visual.layout[field]!==DEFAULT_MAIN_LAYOUT[field];
}

export function availableAttributeRemoval(clips:readonly SequenceClip[]):ClipAttribute[]{
  return resettableFields.filter(field=>clips.some(clip=>hasAttributeToRemove(clip,field)));
}

export function planAttributeRemoval(doc:SequenceDocument,ids:readonly string[],fields:readonly ClipAttribute[],
  locks:ReadonlySet<string>):SequenceCommand | null {
  const selected=new Set(ids),targets=doc.clips.filter(clip=>selected.has(clip.id));
  if(!targets.length||targets.length!==ids.length||targets.some(clip=>locks.has(clip.trackId)))
    throw new Error('属性を削除するクリップとトラックのロックを確認してください。');
  const chosen=new Set(fields),updates:ClipAttributeUpdate[]=[];
  for(const clip of targets){
    if(clip.content.kind==='audio'){
      if(chosen.has('gain')&&hasAttributeToRemove(clip,'gain'))updates.push({clipId:clip.id,gainDb:0});
      continue;
    }
    if(!clip.visual||!picture(clip))continue;
    const visual=structuredClone(clip.visual);
    const transforms=visualFields.filter((field):field is VisualKeyframeProperty=>field!=='crop'&&chosen.has(field)&&hasAttributeToRemove(clip,field));
    if(transforms.length&&visual.motion)throw new Error(`「${clip.name}」の動きのプリセットを先に解除してください。`);
    for(const field of transforms){
      if(field==='opacity')visual.opacity=1;
      else Object.assign(visual.layout,{[field]:structuredClone(DEFAULT_MAIN_LAYOUT[field])});
      for(const key of visual.keyframes)delete key.value[field];
      if(visual.propertyKeyframes)delete visual.propertyKeyframes[field];
      if(visual.propertyKeyframesOutside)delete visual.propertyKeyframesOutside[field];
    }
    if(transforms.length&&visual.keyframes.every(key=>!Object.keys(key.value).length))visual.keyframes=[];
    if(visual.propertyKeyframes&&!Object.keys(visual.propertyKeyframes).length)delete visual.propertyKeyframes;
    if(visual.propertyKeyframesOutside&&!Object.keys(visual.propertyKeyframesOutside).length)delete visual.propertyKeyframesOutside;
    const removeCrop=chosen.has('crop')&&hasAttributeToRemove(clip,'crop');
    if(removeCrop)delete visual.crop;
    if(transforms.length||removeCrop)updates.push({clipId:clip.id,visual});
  }
  if(updates.length>MAX_CLIP_ATTRIBUTE_TARGETS)throw new Error('一度に属性を削除するクリップを減らしてください。');
  return updates.length?{type:'update-clip-attributes',intent:'reset',updates}:null;
}
