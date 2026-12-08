import {interpolatedProgress} from './keyframeInterpolation';
import {DEFAULT_MAIN_LAYOUT} from '../mainLayout';
import {clampMotionState,interpolatePosition,sampleMotion,type MotionBase} from '../motion';
import {visualPositionPolicy} from './visualPositionPolicy';
import {clipEnd,effectFrameAt,VISUAL_KEYFRAME_PROPERTIES,type ClipVisual,type SequenceClip,type TransformKey,type VisualKeyframeProperty,type VisualKeyframeValue} from './model';
import {SequenceError} from './errors';
import {addTime,compareTime,divideTime,multiplyTime,rational,sampleTimeClock,subtractTime,timeNumber,type Rational} from './time';

/** Position on the retained effect clock, including legacy clocks and cut fragments. */
export function visualKeyframeTime(clip:SequenceClip,frame:number):Rational {
  const clock=clip.visual?.keyframeClock??clip.clock;
  return addTime(clock.offset,multiplyTime(rational(frame-clip.startFrame),clock.rate));
}
export function keyframeTimelineTime(clip:SequenceClip,frame:Rational):Rational {
  const clock=clip.visual?.keyframeClock??clip.clock;
  return addTime(rational(clip.startFrame),divideTime(subtractTime(frame,clock.offset),clock.rate));
}
function keySpan(keys:readonly TransformKey[],frame:ReturnType<typeof sampleTimeClock>){
  const after=keys.findIndex(key=>frame.compare(key.frame)<0);
  const right=after<0?keys.at(-1)!:keys[after]!;
  const left=after<=0?(after===0?keys[0]!:keys.at(-1)!):keys[after-1]!;
  const progress=Math.max(0,Math.min(1,frame.progress(left.frame,right.frame)));
  return {left:left.value,right:right.value,t:interpolatedProgress(progress,left.interpolation??(left.easing==='easeInOut'?'ease-in-out':undefined))};
}
const lerp=(a:number,b:number,t:number)=>a+(b-a)*t;

export function propertyOutside(visual:ClipVisual|undefined,property:VisualKeyframeProperty):'base'|'hold'{
  return visual?.propertyKeyframesOutside?.[property]??visual?.keyframesOutside??'hold';
}

/** Shared by preview/export and the inspector's capture-current-position action. */
export function sampleVisualTransform(clip:SequenceClip,frame:number) {
  const positionPolicy=visualPositionPolicy(clip);
  const effectFrame=timeNumber(effectFrameAt(clip,frame)),effectDuration=timeNumber(clip.clock.duration);
  const base=clip.visual?.layout??DEFAULT_MAIN_LAYOUT,layout=structuredClone(base);
  let opacity=clip.visual?.opacity??1;
  const keys=[...(clip.visual?.keyframes??[])].sort((a,b)=>compareTime(a.frame,b.frame));
  const clock=clip.visual?.keyframeClock??clip.clock,keyFrame=sampleTimeClock(clock.offset,clock.rate,frame-clip.startFrame);
  const outside=(points:readonly TransformKey[])=>
    (keyFrame.compare(points[0]!.frame)<0||keyFrame.compare(points.at(-1)!.frame)>0);
  const keysActive=keys.length>0&&!(clip.visual?.keyframesOutside==='base'&&outside(keys));
  if(keysActive){
    const {left,right,t}=keySpan(keys,keyFrame);
    layout.position.x=interpolatePosition(left.position?.x??layout.position.x,right.position?.x??layout.position.x,t,positionPolicy);
    layout.position.y=interpolatePosition(left.position?.y??layout.position.y,right.position?.y??layout.position.y,t,positionPolicy);
    layout.scale=lerp(left.scale??layout.scale,right.scale??layout.scale,t);
    layout.rotation=lerp(left.rotation??layout.rotation,right.rotation??layout.rotation,t);
    layout.flipH=left.flipH??layout.flipH;layout.flipV=left.flipV??layout.flipV;
    opacity=lerp(left.opacity??opacity,right.opacity??opacity,t);
  }
  let motion=sampleMotion(keysActive?undefined:clip.visual?.motion,{x:layout.position.x,y:layout.position.y,scale:layout.scale,rotation:layout.rotation,opacity},Math.max(0,Math.min(1,effectFrame/Math.max(1,effectDuration))),positionPolicy);
  const propertyKeyframes=clip.visual?.propertyKeyframes;
  if(propertyKeyframes){
    for(const property of VISUAL_KEYFRAME_PROPERTIES){
      const points=propertyKeyframes[property];if(!points?.length)continue;
      // Each independent track owns its property even outside its range.
      if(propertyOutside(clip.visual,property)==='base'&&outside(points)){
        if(property==='position'){motion.x=base.position.x;motion.y=base.position.y;}
        else motion[property]=property==='opacity'?(clip.visual?.opacity??1):base[property];
        continue;
      }
      const {left,right,t}=keySpan(points,keyFrame);
      if(property==='position'){
        motion.x=interpolatePosition(left.position!.x,right.position!.x,t,positionPolicy);
        motion.y=interpolatePosition(left.position!.y,right.position!.y,t,positionPolicy);
      }else motion[property]=lerp(left[property]!,right[property]!,t);
    }
    motion=clampMotionState(motion,positionPolicy);
  }
  if(clip.content.kind==='scene-fade'){
    const p=Math.max(0,Math.min(1,effectFrame/effectDuration));
    motion.opacity*=clip.content.phase==='head'?1-p:clip.content.phase==='tail'?p:1-Math.abs(2*p-1);
  }
  return {...motion,flipH:layout.flipH,flipV:layout.flipV};
}

export function visualPropertyValue<P extends VisualKeyframeProperty>(motion:MotionBase,property:P):VisualKeyframeValue<P>{
  const values={position:{x:motion.x,y:motion.y},scale:motion.scale,rotation:motion.rotation,opacity:motion.opacity};
  return values[property] as VisualKeyframeValue<P>;
}
function baselineVisual(clip:SequenceClip):ClipVisual{
  return structuredClone(clip.visual??{layout:DEFAULT_MAIN_LAYOUT,opacity:1,keyframes:[]});
}
function editableKeyTime(clip:SequenceClip,frame:number):Rational{
  if(!Number.isSafeInteger(frame)||frame<clip.startFrame||frame>=clipEnd(clip)||clip.content.kind==='audio'||clip.content.kind==='scene-fade')
    throw new SequenceError('INVALID_TIME','選択したクリップの再生位置に移動してください');
  const time=visualKeyframeTime(clip,frame);
  if(time.num<0)throw new SequenceError('INVALID_TIME','この位置にはキーフレームを追加できません');
  return time;
}
function writePropertyKey<P extends VisualKeyframeProperty>(visual:ClipVisual,property:P,frame:Rational,value:VisualKeyframeValue<P>):void{
  const tracks=visual.propertyKeyframes??={};
  const points:TransformKey[]=tracks[property]??[];
  tracks[property]=points;
  const at=points.findIndex(point=>compareTime(point.frame,frame)===0);
  const entry:TransformKey={...points[at],frame,value:{[property]:value}};
  if(at<0){points.push(entry);points.sort((a,b)=>compareTime(a.frame,b.frame));}else points[at]=entry;
}
function setBaseProperty<P extends VisualKeyframeProperty>(visual:ClipVisual,property:P,value:VisualKeyframeValue<P>):void{
  if(property==='opacity')visual.opacity=value as number;
  else Object.assign(visual.layout,{[property]:value});
}
export function togglePropertyKeyframes(clip:SequenceClip,frame:number,property:VisualKeyframeProperty,enabled:boolean):ClipVisual{
  const visual=baselineVisual(clip);
  if(Boolean(visual.propertyKeyframes?.[property])===enabled)return visual;
  if(enabled&&visual.motion)throw new SequenceError('INVALID_RANGE','動きのプリセットを外してから時計印を入れてください');
  const time=enabled?editableKeyTime(clip,frame):undefined;
  const sampledAt=enabled?frame:Math.max(clip.startFrame,Math.min(Number.isFinite(frame)?Math.trunc(frame):clip.startFrame,clipEnd(clip)-1));
  const value=visualPropertyValue(sampleVisualTransform(clip,sampledAt),property);
  for(const key of visual.keyframes)delete key.value[property]; // Other legacy properties keep their original intervals.
  if(visual.keyframes.every(key=>!Object.keys(key.value).length))visual.keyframes=[];
  if(time){
    writePropertyKey(visual,property,time,value);
    if(visual.keyframesOutside==='base')(visual.propertyKeyframesOutside??={})[property]='hold';
  }
  else{
    delete visual.propertyKeyframes![property];
    if(visual.propertyKeyframesOutside){
      delete visual.propertyKeyframesOutside[property];
      if(!Object.keys(visual.propertyKeyframesOutside).length)delete visual.propertyKeyframesOutside;
    }
    if(!Object.keys(visual.propertyKeyframes!).length)delete visual.propertyKeyframes;
    setBaseProperty(visual,property,value);
  }
  return visual;
}
export function editVisualProperty<P extends VisualKeyframeProperty>(clip:SequenceClip,frame:number,property:P,edit:(value:VisualKeyframeValue<P>)=>VisualKeyframeValue<P>):ClipVisual{
  const visual=baselineVisual(clip);
  if(visual.propertyKeyframes?.[property]){
    const at=editableKeyTime(clip,frame);
    writePropertyKey(visual,property,at,edit(visualPropertyValue(sampleVisualTransform(clip,frame),property)));
  }else{
    const base=property==='opacity'?visual.opacity:visual.layout[property as Exclude<VisualKeyframeProperty,'opacity'>];
    setBaseProperty(visual,property,edit(base as VisualKeyframeValue<P>));
  }
  return visual;
}

export function punchVisualKeyframe(clip:SequenceClip,frame:number,includePropertyTracks=true):ClipVisual {
  const time=editableKeyTime(clip,frame),visual=baselineVisual(clip);
  const current=sampleVisualTransform(clip,frame),existingIndex=visual.keyframes.map((key,index)=>compareTime(key.frame,time)===0?index:-1).filter(index=>index>=0).at(-1);
  const existing=existingIndex===undefined?undefined:visual.keyframes[existingIndex];
  const value:TransformKey['value']={position:{x:current.x,y:current.y},scale:current.scale,rotation:current.rotation,flipH:current.flipH,flipV:current.flipV,opacity:current.opacity};
  for(const property of VISUAL_KEYFRAME_PROPERTIES)if(visual.propertyKeyframes?.[property]){
    if(includePropertyTracks)writePropertyKey(visual,property,time,value[property]!);
    delete value[property];
  }
  const recorded={frame:time,value,...(existing?.easing?{easing:existing.easing}:{}),...(existing?.interpolation?{interpolation:existing.interpolation}:{})};
  if(existingIndex===undefined)visual.keyframes.push(recorded);else visual.keyframes[existingIndex]=recorded;
  visual.keyframes.sort((a,b)=>compareTime(a.frame,b.frame));
  return visual;
}
