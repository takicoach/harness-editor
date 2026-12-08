/** 保存したスタイル（approved）を開いている案件の自由テロップへ当てる計画と書き換え。画面・AI・reducer が同じ関数を使う。 */
import {DEFAULT_MAIN_LAYOUT} from '../mainLayout';
import {fontStack,resolveFontByValue} from '../fonts';
import {textBoxPadding} from '../textDecoration';
import {captionEdges,fontForCategory,fontSizeForGlyphRatio,layoutYForBottomRatio,lengthForRatio} from '../style/captionGeometry';
import {activeTextAppearance} from './textStyle';
import {TEXT_LIMITS} from './renderExtras';
import {visualPositionPolicy} from './visualPositionPolicy';
import {colorName,colorValue,plainString,thicknessWord,type PlainValue} from '../style/plainWords';
import {DEFAULT_TEXT_APPEARANCE,type SequenceClip,type SequenceDocument,type TextAppearance} from './model';
import type {ApprovedCaptionStyle} from '../../shared/referenceStyle';

export type RestyleSkipReason='title'|'component'|'other-track'|'position-keys'|'hand-adjusted';
export const RESTYLE_SKIP_LABEL:Record<RestyleSkipReason,string>={title:'見出し（タイトル）',component:'部品テロップ（スタイル一覧の見た目）',
  'other-track':'字幕のトラックではない','position-keys':'位置や大きさに動きの点がある','hand-adjusted':'この字幕だけ見た目か位置を手で直してある'};
/** 変わる値。before/after は色の名前・太さの言葉が主で、数値は detail。note は「上限に合わせました」等の添え書き。 */
export interface RestyleChange{label:string;before:PlainValue;after:PlainValue;note?:string}
export const RESTYLE_NOTE={limited:'上限に合わせました',unreachable:'この字幕では届かない位置なので、今の位置のままです'} as const;
/** 飛ばした字幕のうち「手で直してある」物だけ changes を持つ（利用者が選べば当てられるので、変わる値を見せる）。 */
export interface RestylePlan{trackId:string|null;targets:Array<{clipId:string;name:string;changes:RestyleChange[]}>;skipped:Array<{clipId:string;name:string;reason:RestyleSkipReason;changes?:RestyleChange[]}>}

const freeAppearance=(clip:SequenceClip):TextAppearance|undefined=>clip.content.kind==='telop'?activeTextAppearance(clip.content):undefined;
const layoutOf=(clip:SequenceClip)=>clip.visual?.layout??DEFAULT_MAIN_LAYOUT;
const moves=(clip:SequenceClip)=>!!clip.visual&&(clip.visual.keyframes.length>0||(['position','scale'] as const).some(p=>(clip.visual!.propertyKeyframes?.[p]?.length??0)>0));
/** キーの順に左右されない JSON。 */
const stable=(value:unknown):unknown=>Array.isArray(value)?value.map(stable)
  :value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable((value as Record<string,unknown>)[key])])):value;
/**
 * 見た目と置き場所の組。トラックで一番多い組と違う字幕は「手で直してある」として当てない。
 * 編集画面で 1 件ずつ変えられる物（見た目の全項目・位置の縦横・大きさ・回転・反転・不透明度）を全部入れる。
 */
/** 書いていない欄と、既定の値を書いた欄（傾き 0・幅 85% の下寄せの枠など）を同じに扱う。描画が同じなら同じ見た目。 */
function normalAppearance(a:TextAppearance):Record<string,unknown>{
  const n:Record<string,unknown>={...DEFAULT_TEXT_APPEARANCE,...a};
  if(n.skewDeg===0)delete n.skewDeg;
  if(a.box&&a.box.width===0.85&&a.box.anchor==='bottom')delete n.box;
  for(const key of Object.keys(n))if(n[key]===undefined)delete n[key];
  return n;
}
/** 縦の位置（layout.position.y）を除いた組。縦の位置は行数で変わる事があるので、字の塊の端で別に比べる（placementCheck）。 */
function signature(clip:SequenceClip):string{
  const a=freeAppearance(clip)!,l=layoutOf(clip);
  return JSON.stringify(stable([normalAppearance(a),{x:l.position.x,scale:l.scale,rotation:l.rotation,flipH:l.flipH,flipV:l.flipV},clip.visual?.opacity??1]));
}
/** 本文の明示の改行で数えた行数（枠の幅での折り返しは数えない）。 */
const lineCount=(clip:SequenceClip)=>clip.content.kind==='telop'?String(clip.content.data.text??'').split('\n').length:1;
function edgesOf(doc:SequenceDocument,clip:SequenceClip,a:TextAppearance=freeAppearance(clip)!){
  const l=layoutOf(clip);
  return captionEdges(l.position.y,doc.resolution,{fontSize:a.fontSize,lineHeight:a.lineHeight,padY:textBoxPadding(a).y,scale:l.scale,anchor:a.box?.anchor??'bottom',lines:lineCount(clip)});
}
/**
 * 縦の置き場所が「いつもの」か。1 px 以内を同じとみなす。
 * 基準: 字の塊の下端・真ん中・上端のどれかがそろう字幕を行数に関係なく 1 つの組にまとめ、一番大きい組の置き場所（下寄せの 1 行と 2 行、真ん中寄せの取り込み等）。
 * 基準の端のどれかがそろえば手直しではない。基準とそろう字幕が 1 件も無い行数に限り、その行数の中で 2 件以上・過半数がそろう位置も認める（行数ごとに位置を決めた作り）。
 */
function placementCheck(doc:SequenceDocument,clips:SequenceClip[]):(clip:SequenceClip)=>boolean{
  if(!clips.length)return ()=>true;
  const h=doc.resolution.height,px=(ratio:number)=>Math.round(ratio*h),near=(a:number,b:number)=>Math.abs(a-b)*h<=1;
  type Edges=ReturnType<typeof edgesOf>;
  const edges=new Map(clips.map(c=>[c.id,edgesOf(doc,c)])),aligned=(x:Edges,y:Edges)=>near(x.bottom,y.bottom)||near(x.center,y.center)||near(x.top,y.top);
  let reference=edges.get(clips[0]!.id)!,best=-1;
  for(const c of clips){const e=edges.get(c.id)!;let n=0;for(const other of clips)if(aligned(e,edges.get(other.id)!))n++;if(n>best){best=n;reference=e;}}
  const groupRule=new Map<number,number>();
  for(const lines of new Set(clips.map(lineCount))){
    const group=clips.filter(c=>lineCount(c)===lines);
    if(group.some(c=>aligned(edges.get(c.id)!,reference)))continue;
    const counts=new Map<number,number>();for(const c of group){const k=px(edges.get(c.id)!.bottom);counts.set(k,(counts.get(k)??0)+1);}
    const [value,count]=[...counts].sort((x,y)=>y[1]-x[1])[0]!;
    if(count>=2&&count*2>group.length)groupRule.set(lines,value);
  }
  return clip=>{
    const e=edges.get(clip.id)??edgesOf(doc,clip),rule=groupRule.get(lineCount(clip));
    return aligned(e,reference)||(rule!==undefined&&Math.abs(px(e.bottom)-rule)<=1);
  };
}
export function captionTracks(doc:SequenceDocument):Array<{trackId:string;name:string;freeCount:number}>{
  return doc.tracks.filter(t=>t.kind==='visual').map(t=>({trackId:t.id,name:t.name,freeCount:doc.clips.filter(c=>c.trackId===t.id&&freeAppearance(c)).length}))
    .filter(t=>t.freeCount>0).sort((a,b)=>b.freeCount-a.freeCount);
}
export function planCaptionRestyle(doc:SequenceDocument,style:ApprovedCaptionStyle,trackId?:string):RestylePlan{
  const chosen=trackId??captionTracks(doc)[0]?.trackId??null;
  const text=doc.clips.filter(c=>c.content.kind==='telop'||c.content.kind==='title').sort((a,b)=>a.startFrame-b.startFrame||a.id.localeCompare(b.id));
  const counts=new Map<string,number>();let usual:string|undefined,best=0;
  const still=text.filter(c=>c.trackId===chosen&&freeAppearance(c)&&!moves(c));
  for(const c of still){const key=signature(c),n=(counts.get(key)??0)+1;counts.set(key,n);if(n>best){best=n;usual=key;}}
  const placed=placementCheck(doc,still.filter(c=>signature(c)===usual));
  const plan:RestylePlan={trackId:chosen,targets:[],skipped:[]};
  for(const clip of text){
    const reason:RestyleSkipReason|null=clip.content.kind==='title'?'title':!freeAppearance(clip)?'component':clip.trackId!==chosen?'other-track'
      :moves(clip)?'position-keys':signature(clip)!==usual||!placed(clip)?'hand-adjusted':null;
    if(reason&&reason!=='hand-adjusted'){plan.skipped.push({clipId:clip.id,name:clip.name,reason});continue;}
    const result=restyle(doc,clip,style),entry={clipId:clip.id,name:clip.name,changes:describeChanges(doc,clip,result.clip,result.notes)};
    if(reason)plan.skipped.push({...entry,reason});else plan.targets.push(entry);
  }
  return plan;
}
/** 利用者が選んで足せる「手で直してある」字幕の ID。部品テロップ・見出し・別トラック・動きのある物は入らない。 */
export function restyleHandAdjustedIds(plan:RestylePlan):Set<string>{
  return new Set(plan.skipped.filter(s=>s.reason==='hand-adjusted').map(s=>s.clipId));
}
/** 1 件の書き換え。測っていない欄（undefined）は今の値を残す。null は「無い」と測れた欄で、消す。 */
export function restyledClip(doc:SequenceDocument,clip:SequenceClip,style:ApprovedCaptionStyle):SequenceClip{return restyle(doc,clip,style).clip;}
/** 書き換えと、表に出す添え書き（上限に合わせた欄・届かなかった位置）。値は文書の上限（TEXT_LIMITS）に合わせて保存で断られないようにする。 */
function restyle(doc:SequenceDocument,clip:SequenceClip,style:ApprovedCaptionStyle):{clip:SequenceClip;notes:Map<string,string>}{
  const notes=new Map<string,string>();
  if(clip.content.kind!=='telop')return {clip,notes};
  const frame=doc.resolution,scale=layoutOf(clip).scale,next:TextAppearance=structuredClone(freeAppearance(clip)!);
  const fit=(label:string,value:number,low:number,high:number)=>{
    if(value>high||value<low){notes.set(label,RESTYLE_NOTE.limited);return Math.min(high,Math.max(low,value));}
    return value;
  };
  const L=TEXT_LIMITS,length=(ratio:number)=>lengthForRatio(ratio,frame,scale);
  if(style.glyphHeightRatio!==undefined)next.fontSize=fit('文字の大きさ',fontSizeForGlyphRatio(style.glyphHeightRatio,frame,scale),1,L.fontSize);
  if(style.color!==undefined)next.color=style.color;
  if(style.outlines!==undefined){
    if(style.outlines.length)next.outlines=style.outlines.map(o=>({color:o.color,width:fit('縁取り',length(o.widthRatio),0,L.outlineWidth)}));
    else{delete next.outlines;next.strokeWidth=0;}
  }
  if(style.shadow===null)delete next.shadow;
  else if(style.shadow)next.shadow={color:style.shadow.color,x:fit('影',length(style.shadow.xRatio),-L.shadowOffset,L.shadowOffset),
    y:fit('影',length(style.shadow.yRatio),-L.shadowOffset,L.shadowOffset),blur:fit('影',length(style.shadow.blurRatio),0,L.shadowBlur)};
  if(style.band===null){delete next.band;next.background='transparent';}
  else if(style.band)next.band={color:style.band.color,padX:fit('帯',length(style.band.padXRatio),0,L.bandLength),padY:fit('帯',length(style.band.padYRatio),0,L.bandLength),
    radius:fit('帯',length(style.band.radiusRatio),0,L.bandLength)};
  if(style.emphasisColor===null)delete next.emphasis;
  else if(style.emphasisColor)next.emphasis={color:style.emphasisColor};
  if(style.font){next.fontFamily=fontStack(fontForCategory(style.font.category));next.fontWeight=style.font.weight;}
  let visual=clip.visual;
  if(style.bottomRatio!==undefined){
    // 自由テロップの外側の配置は有限なら置ける。それ以外（今は来ない）は動きと同じ ±1.5 まで。
    const limit=visualPositionPolicy(clip)==='finite'?Infinity:1.5;
    const box=next.box&&next.box.anchor!=='bottom'?{...next.box,anchor:'bottom' as const}:next.box;
    const y=layoutYForBottomRatio(style.bottomRatio,frame,{fontSize:next.fontSize,lineHeight:next.lineHeight,padY:textBoxPadding({...next,...(box?{box}:{})}).y,scale},limit);
    if(y===null)notes.set('位置',RESTYLE_NOTE.unreachable);
    else{
      if(box)next.box=box;
      const base=structuredClone(clip.visual??{layout:structuredClone(DEFAULT_MAIN_LAYOUT),opacity:1,keyframes:[]});
      visual={...base,layout:{...base.layout,position:{x:base.layout.position.x,y:Math.round(y*1e5)/1e5}}};
    }
  }
  return {clip:{...clip,content:{...clip.content,textMode:'free',appearance:next},...(visual?{visual}:{})},notes};
}
const px=(value:number)=>`${Math.round(value*10)/10}px`;
const text=(value:string):PlainValue=>({parts:[{text:value}]});
const NONE=text('なし');
function outlineValue(a:TextAppearance,ratio:(v:number)=>number):PlainValue{
  const layers=a.outlines?.length?a.outlines:a.strokeWidth>0?[{color:a.strokeColor,width:a.strokeWidth/2}]:[];
  if(!layers.length)return NONE;
  return {parts:layers.map(o=>({text:`${colorName(o.color)}・${thicknessWord(ratio(o.width))}`,swatch:o.color})),detail:layers.map(o=>`${o.color} ${px(o.width)}`).join(' / ')};
}
function shadowValue(a:TextAppearance,ratio:(v:number)=>number):PlainValue{
  const s=a.shadow;if(!s)return NONE;
  return {parts:[{text:`${colorName(s.color)}・${thicknessWord(ratio(Math.max(Math.abs(s.x),Math.abs(s.y))))}`,swatch:s.color}],detail:`${s.color} ずれ ${px(s.x)}・${px(s.y)} ぼかし ${px(s.blur)}`};
}
function bandValue(a:TextAppearance):PlainValue{
  if(a.band)return {parts:[{text:`${colorName(a.band.color)}の帯`,swatch:a.band.color}],detail:`${a.band.color} 余白 ${px(a.band.padX)}・${px(a.band.padY)} 角丸 ${px(a.band.radius)}`};
  return a.background!=='transparent'?{parts:[{text:`${colorName(a.background)}の背景`,swatch:a.background}],detail:a.background}:NONE;
}
const fontText=(a:TextAppearance)=>`${resolveFontByValue(a.fontFamily)?.label??a.fontFamily}・太さ ${a.fontWeight}`;
function positionText(doc:SequenceDocument,clip:SequenceClip,a:TextAppearance):string{
  return `下から ${(edgesOf(doc,clip,a).bottom*100).toFixed(1)}%`;
}
const ANCHOR_TEXT={bottom:'画面の下から',center:'画面の真ん中',top:'画面の真ん中から下へ'} as const;
export function describeChanges(doc:SequenceDocument,before:SequenceClip,after:SequenceClip,notes:ReadonlyMap<string,string>=new Map()):RestyleChange[]{
  const a=freeAppearance(before)!,b=freeAppearance(after)!,h=doc.resolution.height;
  const ratioOf=(clip:SequenceClip)=>(v:number)=>v*layoutOf(clip).scale/h;
  const rows:Array<[string,PlainValue,PlainValue]>=[['文字の大きさ',text(px(a.fontSize*layoutOf(before).scale)),text(px(b.fontSize*layoutOf(after).scale))],['文字色',colorValue(a.color),colorValue(b.color)],
    ['縁取り',outlineValue(a,ratioOf(before)),outlineValue(b,ratioOf(after))],['影',shadowValue(a,ratioOf(before)),shadowValue(b,ratioOf(after))],['帯',bandValue(a),bandValue(b)],
    ['強調の色',a.emphasis?colorValue(a.emphasis.color):NONE,b.emphasis?colorValue(b.emphasis.color):NONE],
    ['書体',text(fontText(a)),text(fontText(b))],['位置',text(positionText(doc,before,a)),text(positionText(doc,after,b))],
    ['位置の基準',text(ANCHOR_TEXT[a.box?.anchor??'bottom']),text(ANCHOR_TEXT[b.box?.anchor??'bottom'])]];
  return rows.filter(([label,x,y])=>notes.has(label)||plainString(x)!==plainString(y))
    .map(([label,beforeValue,afterValue])=>({label,before:beforeValue,after:afterValue,...(notes.has(label)?{note:notes.get(label)!}:{})}));
}
