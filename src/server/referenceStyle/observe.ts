/** AI の読み（コマ画像の px）を、元の画面の比・確かさ・採否・証拠にする。値はここで測り、当てるかは利用者が決める。 */
import {cropLengthToFrameRatio,cropYToFrameRatio} from '../../core/style/captionGeometry';
import {approvedCaptionStyleSchema,STYLE_FIELDS,type ApprovedCaptionStyle,type CaptionArea,type CropRect,type ObservedCaptionStyle,type ObservedField,type StyleEvidence,type StyleField,type StyleObservation} from '../../shared/referenceStyle';
import {StyleMeasureError} from './errors';
import {crossCheckColor,dominantColors,type PixelRect,type RgbImage} from './pixelColors';

export const ADOPT={positionFrames:6,positionSpread:0.03,sizeFrames:6,sizeVariation:0.15,color:0.6,shape:0.6,font:0.5,none:0.7} as const;
const TRANSLUCENT_REASON='半透明の色なので AI の読みを使います（画素は後ろの絵と混ざるため）';
export interface FrameMeta{index:number;seconds:number;width:number;height:number;image?:RgbImage}
const median=(values:number[])=>{const v=[...values].sort((a,b)=>a-b);return v[Math.floor(v.length/2)]!;};
const round=(value:number)=>Math.round(value*1e6)/1e6;
const grow=(box:PixelRect,x:number,y:number):PixelRect=>({x:box.x-x,y:box.y-y,width:box.width+x*2,height:box.height+y*2});

export function buildObservedStyle(o:StyleObservation,frames:FrameMeta[],crop:CropRect,area:CaptionArea):{observed:ObservedCaptionStyle;evidence:StyleEvidence}{
  const byIndex=new Map(frames.map(f=>[f.index,f]));
  for(const f of o.frames)if(!byIndex.has(f.index))
    throw new StyleMeasureError('UNKNOWN_FRAME',`コマ ${f.index} は選ばれていません`,'harness-editor style frames が返した index だけを使ってください');
  // 同じコマを 2 回数えると、枚数の条件と確かさが水増しされる。
  const seen=new Set<number>();
  for(const f of o.frames){
    if(seen.has(f.index))throw new StyleMeasureError('DUPLICATE_FRAME',`コマ ${f.index} が 2 回入っています`,'frames には同じ index を 1 回だけ書いて、もう一度 style observe を実行してください');
    seen.add(f.index);
  }
  const skip=new Set<StyleField>(o.unreadable),observed:ObservedCaptionStyle={},first=byIndex.get(o.frames[0]!.index)!;
  const reasons:Partial<Record<StyleField,string>>=Object.fromEntries(o.unreadable.map(field=>[field,'AI が読めなかった']));
  const boxed=o.frames.filter(f=>f.hasCaption&&f.textBox).map(f=>({box:f.textBox!,meta:byIndex.get(f.index)!}));
  const toRatio=(px:number)=>round(cropLengthToFrameRatio(px,first,crop));
  const colorsIn=(rect:(box:PixelRect)=>PixelRect)=>boxed.map(({box,meta})=>meta.image?dominantColors(meta.image,rect(box)):[]);
  // 当てられる範囲の外の値（例: 影のずれが画面の 5% を超える）は測れなかった扱いにする。保存の時に断られないように。
  const set=<K extends StyleField>(field:K,item:ObservedCaptionStyle[K])=>{
    if(skip.has(field))return;
    if(!approvedCaptionStyleSchema.shape[field].safeParse(item?.value).success){skip.add(field);reasons[field]='当てられる範囲の外の値だった';return;}
    observed[field]=item;
  };
  const shaped=(confidence:number,frames=boxed.length)=>({confidence,frames,adopt:confidence>=ADOPT.shape,reason:confidence>=ADOPT.shape?'AI の読み':'確かさが低い'});
  const none={confidence:ADOPT.none,source:'ai' as const,frames:boxed.length,adopt:true,reason:'無いと読めた'};
  if(boxed.length){
    const bottoms=boxed.map(({box,meta})=>1-cropYToFrameRatio(box.y+box.height,meta,crop)),spread=Math.max(...bottoms)-Math.min(...bottoms);
    const ok=boxed.length>=ADOPT.positionFrames&&spread<=ADOPT.positionSpread;
    set('bottomRatio',{value:round(median(bottoms)),confidence:ok?0.9:0.4,source:'boxes',frames:boxed.length,adopt:ok,
      reason:boxed.length<ADOPT.positionFrames?`字幕の映ったコマが少ない（${boxed.length} 枚）`:ok?`${boxed.length} 枚でほぼ同じ位置`:'コマによって位置がずれていた'});
  }
  const glyphs=o.frames.filter(f=>f.hasCaption&&f.glyphHeight).map(f=>cropLengthToFrameRatio(f.glyphHeight!,byIndex.get(f.index)!,crop));
  if(glyphs.length){
    const mean=glyphs.reduce((a,b)=>a+b,0)/glyphs.length,variation=Math.sqrt(glyphs.reduce((a,b)=>a+(b-mean)**2,0)/glyphs.length)/mean;
    const ok=glyphs.length>=ADOPT.sizeFrames&&variation<=ADOPT.sizeVariation;
    set('glyphHeightRatio',{value:round(median(glyphs)),confidence:ok?0.85:0.4,source:'boxes',frames:glyphs.length,adopt:ok,
      reason:glyphs.length<ADOPT.sizeFrames?`字幕の映ったコマが少ない（${glyphs.length} 枚）`:ok?`${glyphs.length} 枚でほぼ同じ大きさ`:'大きさがそろわない'});
  }
  if(o.fill){
    const check=crossCheckColor(o.fill.color,colorsIn(box=>box)),adopt=check.source==='pixels'||o.fill.confidence>=ADOPT.color;
    set('color',{value:check.color,confidence:check.source==='pixels'?0.8:o.fill.confidence,source:check.source,frames:check.frames,adopt,
      reason:check.translucent?(adopt?TRANSLUCENT_REASON:'確かさが低い'):check.source==='pixels'?'AI の読みと画素の色が違ったので、画素の色を使います':adopt?'AI の読みと画素の色が近い':'確かさが低い'});
  }
  if(o.outlines){
    if(!o.outlines.length)set('outlines',{value:[],...none});
    else{let reach=0;const value=o.outlines.map(item=>{reach+=item.width;const r=reach;
        return {color:crossCheckColor(item.color,colorsIn(box=>grow(box,r,r))).color,widthRatio:toRatio(item.width)};});
      set('outlines',{value,source:'ai',...shaped(Math.min(...o.outlines.map(item=>item.confidence)))});}
  }
  if(o.shadow!==undefined)set('shadow',o.shadow===null?{value:null,...none}
    :{value:{color:o.shadow.color,xRatio:toRatio(Math.abs(o.shadow.x))*Math.sign(o.shadow.x),yRatio:toRatio(Math.abs(o.shadow.y))*Math.sign(o.shadow.y),blurRatio:toRatio(o.shadow.blur)},source:'ai',...shaped(o.shadow.confidence)});
  if(o.band!==undefined){
    if(o.band===null)set('band',{value:null,...none});
    else{const band=o.band,color=crossCheckColor(band.color,colorsIn(box=>grow(box,band.padX,band.padY)));
      set('band',{value:{color:color.color,padXRatio:toRatio(band.padX),padYRatio:toRatio(band.padY),radiusRatio:toRatio(band.radius)},source:color.source==='pixels'?'pixels':'ai',...shaped(band.confidence)});}
  }
  if(o.emphasis!==undefined)set('emphasisColor',o.emphasis===null?{value:null,...none}
    :{value:o.emphasis.color,source:'ai',confidence:o.emphasis.confidence,frames:boxed.length,adopt:o.emphasis.confidence>=ADOPT.color,reason:o.emphasis.confidence>=ADOPT.color?'AI の読み':'確かさが低い'});
  if(o.font)set('font',{value:{category:o.font.category,weight:Math.round(o.font.weight/100)*100},source:'ai',confidence:o.font.confidence,frames:o.frames.length,
    adopt:o.font.confidence>=ADOPT.font,reason:o.font.confidence>=ADOPT.font?'近い同梱の書体に置き換える':'確かさが低い'});
  return {observed,evidence:{method:'ai',area,
    frames:o.frames.map(f=>{const meta=byIndex.get(f.index)!,box=f.textBox;return {index:f.index,seconds:meta.seconds,hasCaption:f.hasCaption,
      ...(box?{textBox:{top:cropYToFrameRatio(box.y,meta,crop),bottom:cropYToFrameRatio(box.y+box.height,meta,crop),left:box.x/meta.width,right:(box.x+box.width)/meta.width}}:{})};}),
    fields:fieldsOf(observed),unreadable:[...skip],unreadableReasons:reasons,notApplied:o.brandElements}};
}
function fieldsOf(observed:ObservedCaptionStyle):StyleEvidence['fields']{
  const out:StyleEvidence['fields']={};
  for(const field of STYLE_FIELDS){const item=observed[field] as ObservedField<unknown>|undefined;if(item){const {value:_value,...rest}=item;out[field]=rest;}}
  return out;
}
/** AI を使わずに利用者が入れた値。入れた欄はすべて採用にする。 */
export function manualObserved(values:ApprovedCaptionStyle,area:CaptionArea):{observed:ObservedCaptionStyle;evidence:StyleEvidence}{
  const observed:Record<string,unknown>={};
  for(const field of STYLE_FIELDS)if(values[field]!==undefined)observed[field]={value:values[field],confidence:1,source:'manual',frames:0,adopt:true,reason:'手で入れた値'};
  const typed=observed as ObservedCaptionStyle;
  return {observed:typed,evidence:{method:'manual',area,frames:[],fields:fieldsOf(typed),unreadable:[],notApplied:[]}};
}
