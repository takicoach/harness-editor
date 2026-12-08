/**
 * お手本の字幕の値（画面の高さに対する比）と、案件の字幕の値（px）の変換。変換はこのファイルだけに置く。
 * 描画（NativeText.tsx）は変えない。描画の決まりを写した定数は captionGeometry.test.ts が描画の元と照らす。
 */
import {fontById,type FontDef} from '../fonts';
import {textBoxPadding} from '../textDecoration';
import type {TextAppearance} from '../sequence/model';
import type {ApprovedCaptionStyle,CropRect,FontCategory} from '../../shared/referenceStyle';

/** 全角の漢字 1 字の高さ ÷ font-size（日本語の書体の目安。実案件の診断で確かめる）。 */
export const CJK_GLYPH_EM=0.9;
export interface FrameSize{width:number;height:number}
/** anchor は文字枠（appearance.box）の寄せ。無い時は下寄せ（NativeText.tsx の place と同じ）。lines は行数（無い時は 1 行として見積もる）。 */
export interface BoxMetrics{fontSize:number;lineHeight:number;padY:number;scale:number;anchor?:'bottom'|'center'|'top';lines?:number}
const tenth=(value:number)=>Math.round(value*10)/10;

export function cropYToFrameRatio(y:number,image:FrameSize,crop:CropRect):number{return crop.top+y/image.height*crop.height;}
export function cropLengthToFrameRatio(length:number,image:FrameSize,crop:CropRect):number{return length/image.height*crop.height;}
/** NativeText.tsx:56 と同じ。下揃えの字幕の層の下端の高さ（px）。 */
export function defaultCaptionBottomPx(frame:FrameSize):number{return frame.height*(frame.width>frame.height?100/1080:200/1920);}
export function fontSizeForGlyphRatio(ratio:number,frame:FrameSize,scale:number):number{return tenth(ratio*frame.height/CJK_GLYPH_EM/scale);}
export function lengthForRatio(ratio:number,frame:FrameSize,scale:number):number{return tenth(ratio*frame.height/scale);}
/**
 * 拡大する前の、画面の中心から字の下端までの距離（px・下が正）。層の下端の余白と、余白・行の高さのうち字の下の分を引く。
 * 置き場の層は画面いっぱいで、中心を起点に拡大される（sceneRenderer.tsx の fill と transform）。
 */
function glyphBelowCenter(frame:FrameSize,m:BoxMetrics):number{
  const below=m.padY+(m.lineHeight-CJK_GLYPH_EM)*m.fontSize/2;
  // 真ん中・上寄せは文字枠が画面の中心（top:50%）から始まる。枠の高さは行数（無い時は 1 行）で見積もる。
  const block=(m.lines??1)*m.lineHeight*m.fontSize+2*m.padY;
  if(m.anchor==='top')return block-below;
  if(m.anchor==='center')return block/2-below;
  return frame.height/2-defaultCaptionBottomPx(frame)-below;
}
/**
 * 字の下端を「下から bottomRatio」に置く layout.position.y（+1 で高さの半分だけ下へ）。値は切り詰めない:
 * 自由テロップの外側の配置は有限なら置ける（visualPositionPolicy の finite）ので、上の字幕も中ほどへ寄せずに届く。
 * limit を渡すと、その範囲（|y| ≤ limit）で届かない時に null を返す（呼ぶ側は「この欄は当てない」と見せる）。
 */
export function layoutYForBottomRatio(bottomRatio:number,frame:FrameSize,m:BoxMetrics):number;
export function layoutYForBottomRatio(bottomRatio:number,frame:FrameSize,m:BoxMetrics,limit:number):number|null;
export function layoutYForBottomRatio(bottomRatio:number,frame:FrameSize,m:BoxMetrics,limit=Infinity):number|null{
  const h=frame.height,y=(h/2-m.scale*glyphBelowCenter(frame,m)-bottomRatio*h)*2/h;
  return Number.isFinite(y)&&Math.abs(y)<=limit?y:null;
}
export function bottomRatioForLayoutY(y:number,frame:FrameSize,m:BoxMetrics):number{
  const h=frame.height;
  return (h/2-m.scale*glyphBelowCenter(frame,m)-y*h/2)/h;
}
/**
 * 字の塊の下端・真ん中・上端（画面の下からの比）。下端は最後の行の字の下端、上端は最初の行の字の上端。
 * 「手で直してあるか」の判定で、行数の違う字幕の置き場所を同じ物差しで比べるのに使う。
 */
export function captionEdges(y:number,frame:FrameSize,m:BoxMetrics):{bottom:number;center:number;top:number}{
  const bottom=bottomRatioForLayoutY(y,frame,m),height=((m.lines??1)-1)*m.lineHeight*m.fontSize*m.scale/frame.height+CJK_GLYPH_EM*m.fontSize*m.scale/frame.height;
  return {bottom,center:bottom+height/2,top:bottom+height};
}
export const FONT_CATEGORY_FONT:Record<FontCategory,string>={gothic:'noto-sans-jp','gothic-heavy':'noto-sans-jp-black',rounded:'m-plus-rounded-1c',
  mincho:'noto-serif-jp',handwritten:'yusei-magic',pop:'mochiy-pop-one',display:'dela-gothic-one'};
export function fontForCategory(category:FontCategory):FontDef{return fontById(FONT_CATEGORY_FONT[category])!;}
/** 案件に記録された字幕の値を比にする（実案件の診断と「変わる前」の表示に使う）。 */
export function recordedCaptionStyle(frame:FrameSize,a:TextAppearance,layout:{position:{y:number};scale:number}):
  Required<Pick<ApprovedCaptionStyle,'bottomRatio'|'glyphHeightRatio'|'color'|'outlines'>>&{band:NonNullable<ApprovedCaptionStyle['band']>|null}{
  const s=layout.scale,h=frame.height;
  const outlines=a.outlines?.length?a.outlines.map(o=>({color:o.color,widthRatio:o.width*s/h}))
    :a.strokeWidth>0?[{color:a.strokeColor,widthRatio:a.strokeWidth/2*s/h}]:[];
  return {bottomRatio:bottomRatioForLayoutY(layout.position.y,frame,{fontSize:a.fontSize,lineHeight:a.lineHeight,padY:textBoxPadding(a).y,scale:s,anchor:a.box?.anchor??'bottom'}),
    glyphHeightRatio:a.fontSize*CJK_GLYPH_EM*s/h,color:a.color,outlines,
    band:a.band?{color:a.band.color,padXRatio:a.band.padX*s/h,padYRatio:a.band.padY*s/h,radiusRatio:a.band.radius*s/h}:null};
}
