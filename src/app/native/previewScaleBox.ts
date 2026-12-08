import {effectFrameAt,type SequenceClip,type SequenceDocument} from '../../core/sequence/model';
import {activeTextAppearance} from '../../core/sequence/textStyle';
import {sampleVisualTransform} from '../../core/sequence/visualTransform';
import {timeNumber} from '../../core/sequence/time';
import {unplaceBorderBox,type LocalVisualBounds,type RenderedSceneGeometry,type RenderedVisualGeometry} from '../../preview/native/renderGeometry';
import type {PreviewHitItem,PreviewHitSnapshot} from '../../preview/native/hitMeasurement';
import type {PreviewPlacement} from './previewManipulation';

export type PreviewScaleGeometry={kind:'measured';item:RenderedVisualGeometry}|{kind:'derived';item:RenderedVisualGeometry}|{kind:'refused';reason:'rotated'|'no-box'};
export const ROTATED_SCALE_NOTICE='回転・反転を設定した物は、プロパティで調整してください。';

/** 登場・退場の窓の中か（core/elementAnim.ts の animStyleAt と同じ境界。効果の時刻で見る）。 */
export function enterExitActive(clip:SequenceClip,frame:number):boolean {
  const enter=clip.visual?.enter,exit=clip.visual?.exit;
  const at=timeNumber(effectFrameAt(clip,frame)),duration=timeNumber(clip.clock.duration);
  if(enter&&enter.kind!=='none'&&enter.frames>0&&at<enter.frames)return true;
  return !!exit&&exit.kind!=='none'&&exit.frames>0&&at>duration-exit.frames;
}

/** 設計書 §4.3: ① 今の精密な実測があり登場・退場の最中でない → そのまま。② それ以外 → 描かれた箱をレイヤー配置で逆算（回転 0・反転なしの時だけ）。 */
export function previewScaleGeometry(input:{clip:SequenceClip;frame:number;geometry:RenderedSceneGeometry;hit:PreviewHitItem|undefined;placement:PreviewPlacement}):PreviewScaleGeometry {
  const {clip,frame,geometry,hit,placement}=input,moving=enterExitActive(clip,frame);
  const list=clip.content.kind==='image'?geometry.images:clip.content.kind==='video'?geometry.videos:geometry.elements;
  const measured=list?.find(item=>item.clipId===clip.id);
  if(measured&&!moving)return {kind:'measured',item:measured};
  if(!hit)return {kind:'refused',reason:'no-box'};
  if(Math.abs(placement.rotation)>1e-6||placement.flipH||placement.flipV)return {kind:'refused',reason:'rotated'};
  const box=hit.scaleBox,transform={...placement,opacity:1};
  const localBounds=unplaceBorderBox({x:box.x+box.width/2,y:box.y+box.height/2},{width:box.width/placement.scale,height:box.height/placement.scale},geometry.resolution,transform);
  if(!localBounds)return {kind:'refused',reason:'no-box'};
  return {kind:'derived',item:{clipId:clip.id,source:{displayWidth:geometry.resolution.width,displayHeight:geometry.resolution.height,sampleAspectRatio:1,rotation:0},
    fittedSize:{width:localBounds.width,height:localBounds.height},localBounds,transform,
    bounds:{x:box.x,y:box.y,width:box.width,height:box.height,rotation:0},transition:false,animated:moving}};
}

/** 毎コマの実測を持たず、当たり判定の読み口の箱から枠を逆算する物（設計書 §4.3 ②。2026-11-29 案 1）。
 * 動きの無い部品の字幕（スタイルを当てた字幕）と、持ち込み部品（InsertImage）で描く見せ方「そのまま」の画像。
 * 動きのある字幕は、動きの途中の姿と枠が合わないので含めない（clipRestriction が理由を案内する）。 */
export function needsDerivedScaleBox(document:SequenceDocument,clip:SequenceClip):boolean {
  const content=clip.content,still=![clip.visual?.enter,clip.visual?.exit].some(item=>item&&item.kind!=='none');
  if(content.kind==='telop')return still&&!activeTextAppearance(content)&&movingTextIssue(content)===undefined;
  if(content.kind==='image')return !!document.rendering?.imageComponentAssetId&&!clip.visual?.frameFill&&(content.style??'plain')==='plain';
  return false;
}

/** 字幕の内側の動き（アニメーション・動き）。自由書式・部品のどちらでも同じ。 */
export function movingTextIssue(content:Extract<SequenceClip['content'],{kind:'telop'}>):'animation'|'motion'|undefined {
  if(content.data.animation&&content.data.animation!=='none')return 'animation';
  return content.data.motion?'motion':undefined;
}

const placementAt=(clip:SequenceClip,frame:number):PreviewPlacement=>{const {x,y,scale,rotation,flipH,flipV}=sampleVisualTransform(clip,frame);return {x,y,scale,rotation,flipH,flipV};};

export interface DerivedScaleBoxes {documentId:string;revision:number;frame:number;boxes:Record<string,LocalVisualBounds>}

/** 読み口の箱を、同じ版の配置で逆算した中身の箱（配置に依らない）。版・コマが読み口と合わない時は null。回転・反転の物は入れない。 */
export function derivedScaleBoxes(input:{document:SequenceDocument;frame:number;geometry:RenderedSceneGeometry;hits:PreviewHitSnapshot;selected:readonly string[]}):DerivedScaleBoxes|null {
  const {document,frame,geometry,hits}=input;
  if(hits.documentId!==document.id||hits.revision!==document.revision||hits.frame!==frame)return null;
  const boxes:Record<string,LocalVisualBounds>={};
  for(const id of input.selected){
    const clip=document.clips.find(item=>item.id===id);
    if(!clip||!needsDerivedScaleBox(document,clip))continue;
    const result=previewScaleGeometry({clip,frame,geometry,hit:hits.items.find(item=>item.clipId===id),placement:placementAt(clip,frame)});
    if(result.kind==='derived'&&result.item.localBounds)boxes[id]=result.item.localBounds;
  }
  return {documentId:document.id,revision:document.revision,frame,boxes};
}

/** 逆算した中身の箱を今の配置で置き、枠の層が読む一覧（字幕は elements・画像は images）へ足す。ドラッグ中は版を上げずに別の配置を描くので、箱は読み直さない。 */
export function withDerivedScaleBoxes(input:{document:SequenceDocument;frame:number;geometry:RenderedSceneGeometry;derived:DerivedScaleBoxes|null;selected:readonly string[]}):RenderedSceneGeometry {
  const {document,frame,geometry,derived}=input;
  if(!derived||derived.documentId!==geometry.documentId||derived.revision!==geometry.revision||derived.frame!==geometry.frame||frame!==geometry.frame)return geometry;
  const images=[...(geometry.images??[])],elements=[...(geometry.elements??[])],{width,height}=geometry.resolution;
  for(const id of input.selected){
    const box=derived.boxes[id],clip=document.clips.find(item=>item.id===id);
    if(!box||!clip||!needsDerivedScaleBox(document,clip))continue;
    const list=clip.content.kind==='image'?images:elements;
    if(list.some(item=>item.clipId===id))continue;
    const transform={...sampleVisualTransform(clip,frame)},angle=transform.rotation*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle);
    const lx=(box.x+box.width/2-width/2)*transform.scale*(transform.flipH?-1:1),ly=(box.y+box.height/2-height/2)*transform.scale*(transform.flipV?-1:1);
    const w=box.width*transform.scale,h=box.height*transform.scale;
    list.push({clipId:id,source:{displayWidth:width,displayHeight:height,sampleAspectRatio:1,rotation:0},fittedSize:{width:box.width,height:box.height},localBounds:box,transform,
      bounds:{x:width/2+transform.x*width/2+c*lx-s*ly-w/2,y:height/2+transform.y*height/2+s*lx+c*ly-h/2,width:w,height:h,rotation:transform.rotation},
      transition:document.transitions.some(item=>(item.outClipId===id||item.inClipId===id)&&item.startFrame<=frame&&frame<item.startFrame+item.durationFrames),
      animated:enterExitActive(clip,frame)});
  }
  return {...geometry,images,elements};
}
