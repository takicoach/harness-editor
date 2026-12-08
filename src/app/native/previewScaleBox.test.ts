import {expect,it} from 'vitest';
import {derivedScaleBoxes,enterExitActive,needsDerivedScaleBox,previewScaleGeometry,withDerivedScaleBoxes} from './previewScaleBox';
import type {SequenceDocument} from '../../core/sequence/model';
import type {SequenceClip} from '../../core/sequence/model';
import type {RenderedSceneGeometry} from '../../preview/native/renderGeometry';
import {rational as r} from '../../core/sequence/time';
import {DEFAULT_MAIN_LAYOUT} from '../../core/mainLayout';

const clip=(visual:Partial<NonNullable<SequenceClip['visual']>>={}):SequenceClip=>({id:'t',name:'字幕',trackId:'v',startFrame:100,durationFrames:60,
  clock:{offset:r(0),rate:r(1),duration:r(60)},content:{kind:'telop',textMode:'component',componentAssetId:'pack',data:{text:'字幕'}},
  visual:{layout:{...DEFAULT_MAIN_LAYOUT},opacity:1,keyframes:[],...visual}} as SequenceClip);
const geometry:RenderedSceneGeometry={documentId:'d',revision:1,frame:130,resolution:{width:640,height:360},videos:[],elements:[]};
const placement={x:0,y:0,scale:2,rotation:0,flipH:false,flipV:false};
const hit={clipId:'t',kind:'telop' as const,hit:{x:220,y:280,width:200,height:40},scaleBox:{x:220,y:280,width:200,height:40}};

it('knows the entry and exit windows with the same bounds as animStyleAt',()=>{
  const fade=clip({enter:{kind:'fade',frames:8},exit:{kind:'fade',frames:8}});
  expect([100,107,108,151,152,153,159].map(frame=>enterExitActive(fade,frame))).toEqual([true,true,false,false,false,true,true]);
  expect(enterExitActive(clip(),100)).toBe(false);
});

it('uses the precise measured box when it exists outside entry and exit',()=>{
  const measured={...geometry,elements:[{clipId:'t',source:{displayWidth:640,displayHeight:360,sampleAspectRatio:1,rotation:0},fittedSize:{width:10,height:10},
    transform:{...placement,opacity:1},bounds:{x:0,y:0,width:20,height:20,rotation:0},transition:false,animated:false}]};
  expect(previewScaleGeometry({clip:clip(),frame:130,geometry:measured,hit,placement}).kind).toBe('measured');
  expect(previewScaleGeometry({clip:clip({enter:{kind:'slideIn',frames:20,direction:'left'}}),frame:105,geometry:measured,hit,placement}).kind).toBe('derived');
});

it('derives a local box from the drawn box and the layer placement, and refuses rotation and flips',()=>{
  const derived=previewScaleGeometry({clip:clip(),frame:130,geometry,hit,placement});
  if(derived.kind!=='derived')throw new Error(derived.kind);
  // 中心 (320,300)・大きさ 200×40 を倍率 2 で割る → 100×20。位置 0 なので中心は画面中心からの距離を半分にした (320,240)。
  expect(derived.item.localBounds).toEqual({x:270,y:230,width:100,height:20});
  expect(derived.item.bounds).toEqual({x:220,y:280,width:200,height:40,rotation:0});
  expect(previewScaleGeometry({clip:clip(),frame:130,geometry,hit,placement:{...placement,rotation:5}})).toEqual({kind:'refused',reason:'rotated'});
  expect(previewScaleGeometry({clip:clip(),frame:130,geometry,hit,placement:{...placement,flipH:true}})).toEqual({kind:'refused',reason:'rotated'});
  expect(previewScaleGeometry({clip:clip(),frame:130,geometry,hit:undefined,placement})).toEqual({kind:'refused',reason:'no-box'});
});

const doc=(clips:SequenceClip[],rendering?:SequenceDocument['rendering']):SequenceDocument=>({schemaVersion:2,id:'d',name:'test',revision:1,fps:r(30),resolution:{width:640,height:360},
  sequenceEndFrame:300,background:'#000000',assets:[],tracks:[{id:'v',name:'映像',kind:'visual',enabled:true}],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'},clips,...(rendering?{rendering}:{})} as SequenceDocument);
const snapshot=(items:typeof hit[])=>({documentId:'d',revision:1,frame:130,drawSerial:1,resolution:{width:640,height:360},viewport:{left:0,top:0,width:640,height:360},items});
const scaled=(value:number)=>clip({layout:{...DEFAULT_MAIN_LAYOUT,scale:value}});
const image=(extra:Partial<Extract<SequenceClip['content'],{kind:'image'}>>={},visual:Partial<NonNullable<SequenceClip['visual']>>={}):SequenceClip=>({...clip(visual),id:'i',content:{kind:'image',assetId:'a',style:'plain',...extra}} as SequenceClip);

it('derives a box only for still component text and component images (not free text, moving text or framed images)',()=>{
  const component=doc([]),withImages=doc([],{imageComponentAssetId:'insert',telopBottomOffset:null,telopFontSize:null});
  const text=(change:(content:Extract<SequenceClip['content'],{kind:'telop'}>)=>void,visual:Partial<NonNullable<SequenceClip['visual']>>={})=>{
    const value=clip(visual);if(value.content.kind!=='telop')throw new Error('fixture');change(value.content);return value;};
  expect(needsDerivedScaleBox(component,clip())).toBe(true);
  expect(needsDerivedScaleBox(component,text(content=>{content.textMode='free';}))).toBe(false);
  expect(needsDerivedScaleBox(component,text(content=>{content.data.animation='slideIn';}))).toBe(false);
  expect(needsDerivedScaleBox(component,text(content=>{content.data.animation='none';}))).toBe(true);
  expect(needsDerivedScaleBox(component,text(content=>{content.data.motion={preset:'custom',from:{x:0},to:{x:1}};}))).toBe(false);
  expect(needsDerivedScaleBox(component,text(()=>{},{enter:{kind:'fade',frames:8}}))).toBe(false);
  expect(needsDerivedScaleBox(withImages,image())).toBe(true);
  expect(needsDerivedScaleBox(component,image())).toBe(false);
  expect(needsDerivedScaleBox(withImages,image({style:'frame'} as never))).toBe(false);
  expect(needsDerivedScaleBox(withImages,image({},{frameFill:true} as never))).toBe(false);
});

it('keeps the local box measured with the placement of the same revision and places it with the current placement',()=>{
  const measuredAt=doc([scaled(2)]),boxes=derivedScaleBoxes({document:measuredAt,frame:130,geometry,hits:snapshot([hit]),selected:['t']});
  expect(boxes).toEqual({documentId:'d',revision:1,frame:130,boxes:{t:{x:270,y:230,width:100,height:20}}});
  // ドラッグ中は版を上げずに別の配置を描く。箱は読み直さず、今の配置（倍率 3）で置き直す。
  const now=withDerivedScaleBoxes({document:doc([scaled(3)]),frame:130,geometry,derived:boxes,selected:['t']});
  expect(now.elements).toEqual([expect.objectContaining({clipId:'t',localBounds:{x:270,y:230,width:100,height:20},
    transform:expect.objectContaining({scale:3}),bounds:{x:170,y:330,width:300,height:60,rotation:0},transition:false,animated:false})]);
  expect(derivedScaleBoxes({document:{...measuredAt,revision:2},frame:130,geometry,hits:snapshot([hit]),selected:['t']})).toBeNull();
  expect(withDerivedScaleBoxes({document:doc([scaled(3)]),frame:131,geometry:{...geometry,frame:131},derived:boxes,selected:['t']}).elements).toEqual([]);
  expect(derivedScaleBoxes({document:doc([clip({layout:{...DEFAULT_MAIN_LAYOUT,scale:2,rotation:10}})]),frame:130,geometry,hits:snapshot([hit]),selected:['t']})?.boxes).toEqual({});
});

it('adds a derived component image box to the images list, which the image manipulation reads',()=>{
  const document=doc([image({},{layout:{...DEFAULT_MAIN_LAYOUT,scale:2}})],{imageComponentAssetId:'insert',telopBottomOffset:null,telopFontSize:null});
  const boxes=derivedScaleBoxes({document,frame:130,geometry,hits:snapshot([{...hit,clipId:'i',kind:'image' as never}]),selected:['i']});
  const placed=withDerivedScaleBoxes({document,frame:130,geometry,derived:boxes,selected:['i']});
  expect(placed.images).toEqual([expect.objectContaining({clipId:'i',bounds:{x:220,y:280,width:200,height:40,rotation:0}})]);
  expect(placed.elements).toEqual([]);
});
