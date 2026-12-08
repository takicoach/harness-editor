/** お手本のスタイルの画面の文言（平易な言葉）と、測った値を短い言葉にする関数。 */
import {fontForCategory} from '../../../core/style/captionGeometry';
import {colorName,colorValue,thicknessWord,type PlainValue} from '../../../core/style/plainWords';
import type {FontCategory,StyleField} from '../../../shared/referenceStyle';
export const RIGHTS_LABEL='自分の動画か、使う許可をもらっている動画です';
export const SEND_NOTICE='「AI に読ませる」を押すと、選んだコマ（字幕のあたりだけ）を、あなたの Claude か Codex に渡します。コマはそのサービス側で処理され、あなたの利用枠を使います。Harness Editor の利用料はかかりません。';
export const NOT_COPIED='お手本の動画はコピーしません。切り出したコマは、読み終わったら消します。';
export const LOW_CONFIDENCE='確かさが低いので、はじめは当てない設定にしています';
export const NOT_APPLIED_HEAD='決めのデザイン（ロゴ・独自の飾りなど）は当てません';
export const NOT_MEASURED='測れませんでした';
export const RESHUFFLE_FAILED='別のコマを探す途中で止まりました。もう一度探すか、やめてください。';
export const AI_RETRY_HEAD='コマは選び終わっています。AI への依頼だけが届きませんでした。';
const pct=(value:number)=>`${(value*100).toFixed(1)}%`;
const text=(value:string):PlainValue=>({parts:[{text:value}]});
/** 測った値を、画面に出す短い言葉にする。色は名前と見本、太さは 細い／ふつう／太い が主で、数値は detail（控えめな添え書き）。 */
export function fieldValue(field:StyleField,value:unknown):PlainValue{
  if(value===null)return text('なし');
  switch(field){
    case 'bottomRatio':return text(`下から 画面の高さの ${pct(value as number)}`);
    case 'glyphHeightRatio':return text(`画面の高さの ${pct(value as number)}`);
    case 'color':case 'emphasisColor':return colorValue(String(value));
    case 'outlines':{const list=value as Array<{color:string;widthRatio:number}>;
      return list.length?{parts:list.map(o=>({text:`${colorName(o.color)}・${thicknessWord(o.widthRatio)}`,swatch:o.color})),detail:list.map(o=>`${o.color} 画面の高さの ${pct(o.widthRatio)}`).join(' / ')}:text('なし');}
    case 'shadow':{const s=value as {color:string;xRatio:number;yRatio:number;blurRatio:number};
      return {parts:[{text:`${colorName(s.color)}・${thicknessWord(Math.max(Math.abs(s.xRatio),Math.abs(s.yRatio)))}`,swatch:s.color}],detail:`${s.color} ずれ ${pct(s.xRatio)} ${pct(s.yRatio)} ぼかし ${pct(s.blurRatio)}`};}
    case 'band':{const b=value as {color:string;padXRatio:number;padYRatio:number;radiusRatio:number};
      return {parts:[{text:`${colorName(b.color)}の帯`,swatch:b.color}],detail:`${b.color} 余白 ${pct(b.padXRatio)} ${pct(b.padYRatio)} 角丸 ${pct(b.radiusRatio)}`};}
    case 'font':{const f=value as {category:FontCategory;weight:number};return text(`${fontForCategory(f.category).label}・太さ ${f.weight}`);}
  }
}
