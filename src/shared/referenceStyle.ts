/** お手本の字幕スタイルの型。 */
import {z} from 'zod';

export const STYLE_SCHEMA_VERSION='harness-style/1' as const;
export const OBSERVATION_SCHEMA_VERSION='harness-style-observation/1' as const;
export const MIN_STYLE_FRAMES=8,MAX_STYLE_FRAMES=16;
export const STYLE_ID_PATTERN=/^s-\d{8}-[0-9a-f]{6}$/;
export const MEASURE_ID_PATTERN=/^[0-9a-f]{32}$/;
export const FONT_CATEGORIES=['gothic','gothic-heavy','rounded','mincho','handwritten','pop','display'] as const;
export type FontCategory=typeof FONT_CATEGORIES[number];
export const STYLE_FIELDS=['bottomRatio','glyphHeightRatio','color','outlines','shadow','band','emphasisColor','font'] as const;
export type StyleField=typeof STYLE_FIELDS[number];
export const STYLE_FIELD_LABEL:Record<StyleField,string>={bottomRatio:'位置（下からの距離）',glyphHeightRatio:'文字の大きさ',color:'文字色',outlines:'縁取り',shadow:'影',band:'帯',emphasisColor:'強調の色',font:'書体'};
/** 字幕のあたりの切り出し（元の画面の高さに対する比）。横幅は全部使う。 */
export const CAPTION_AREAS={bottom:{top:0.6,height:0.4},middle:{top:0.3,height:0.4},top:{top:0,height:0.4}} as const;
export type CaptionArea=keyof typeof CAPTION_AREAS;
export interface CropRect{top:number;height:number}
export const CAPTION_AREA_LABEL:Record<CaptionArea,string>={bottom:'下',middle:'まん中',top:'上'};

const hex=z.string().regex(/^#[0-9a-f]{6}([0-9a-f]{2})?$/i,'色は #rrggbb で書いてください');
const share=(max:number)=>z.number().finite().min(0).max(max);
const signed=z.number().finite().min(-0.05).max(0.05);
/** 当てる値。すべて元の画面の高さに対する比。null は「無い」と測れた（当てると消す）、undefined は測っていない（当てる時は今の値を残す）。 */
export const approvedCaptionStyleSchema=z.object({
  bottomRatio:share(0.95).optional(),
  glyphHeightRatio:z.number().finite().min(0.01).max(0.3).optional(),
  color:hex.optional(),
  outlines:z.array(z.object({color:hex,widthRatio:share(0.05)}).strict()).max(2).optional(),
  shadow:z.object({color:hex,xRatio:signed,yRatio:signed,blurRatio:share(0.05)}).strict().nullable().optional(),
  band:z.object({color:hex,padXRatio:share(0.1),padYRatio:share(0.1),radiusRatio:share(0.1)}).strict().nullable().optional(),
  emphasisColor:hex.nullable().optional(),
  font:z.object({category:z.enum(FONT_CATEGORIES),weight:z.number().int().min(100).max(900)}).strict().optional(),
}).strict().refine(value=>Object.values(value).some(item=>item!==undefined),'当てる値がありません');
export type ApprovedCaptionStyle=z.infer<typeof approvedCaptionStyleSchema>;

const px=z.number().finite().min(0).max(10000),confidence=z.number().finite().min(0).max(1),frameIndex=z.number().int().min(0).max(63);
/** AI が返す読み（コマ画像の px）。サーバーが比へ直して照らす。 */
export const styleObservationSchema=z.object({
  schemaVersion:z.literal(OBSERVATION_SCHEMA_VERSION),
  frames:z.array(z.object({index:frameIndex,hasCaption:z.boolean(),
    textBox:z.object({x:px,y:px,width:px.min(1),height:px.min(1)}).strict().optional(),glyphHeight:px.min(1).optional()}).strict()).min(1).max(MAX_STYLE_FRAMES),
  fill:z.object({color:hex,confidence}).strict().optional(),
  outlines:z.array(z.object({color:hex,width:px,confidence}).strict()).max(2).optional(),
  shadow:z.object({color:hex,x:z.number().finite().min(-500).max(500),y:z.number().finite().min(-500).max(500),blur:px,confidence}).strict().nullable().optional(),
  band:z.object({color:hex,padX:px,padY:px,radius:px,confidence}).strict().nullable().optional(),
  emphasis:z.object({color:hex,confidence}).strict().nullable().optional(),
  font:z.object({category:z.enum(FONT_CATEGORIES),weight:z.number().int().min(100).max(900),confidence}).strict().optional(),
  brandElements:z.array(z.object({description:z.string().min(1).max(200),frames:z.array(frameIndex).max(MAX_STYLE_FRAMES)}).strict()).max(20).default([]),
  unreadable:z.array(z.enum(STYLE_FIELDS)).max(STYLE_FIELDS.length).default([]),
}).strict();
export type StyleObservation=z.infer<typeof styleObservationSchema>;
export const OBSERVATION_EXAMPLE:StyleObservation={schemaVersion:OBSERVATION_SCHEMA_VERSION,
  frames:[{index:0,hasCaption:true,textBox:{x:170,y:84,width:300,height:30},glyphHeight:28},{index:1,hasCaption:false}],
  fill:{color:'#ffffff',confidence:0.9},outlines:[{color:'#000000',width:3,confidence:0.8}],shadow:null,band:null,emphasis:null,
  font:{category:'gothic-heavy',weight:900,confidence:0.7},brandElements:[{description:'右上のロゴ',frames:[0]}],unreadable:[]};

export type ObservedSource='ai'|'pixels'|'boxes'|'manual';
export interface ObservedField<T>{value:T;confidence:number;source:ObservedSource;frames:number;adopt:boolean;reason:string}
export type ObservedCaptionStyle={[K in StyleField]?:ObservedField<Exclude<ApprovedCaptionStyle[K],undefined>>};
/** 利用者が選んだ欄のうち、測れた物だけを approved にする（測れていない欄は入れない）。 */
export function approvedFrom(observed:ObservedCaptionStyle,fields:readonly StyleField[]):ApprovedCaptionStyle{
  const out:Record<string,unknown>={};
  for(const field of fields){const item=observed[field];if(item)out[field]=item.value;}
  return approvedCaptionStyleSchema.parse(out);
}
export interface StyleManifest{schemaVersion:typeof STYLE_SCHEMA_VERSION;id:string;name:string;createdAt:string;rightsConfirmedAt:string;
  source:{fileName:string;durationSeconds:number;sha256:string};files:{'style.json':string;'evidence.json':string}}
export interface StyleFile{schemaVersion:typeof STYLE_SCHEMA_VERSION;observed:ObservedCaptionStyle;approved:ApprovedCaptionStyle}
export interface StyleEvidence{method:'ai'|'manual';area:CaptionArea;
  frames:Array<{index:number;seconds:number;hasCaption:boolean;textBox?:{top:number;bottom:number;left:number;right:number}}>;
  fields:Partial<Record<StyleField,Omit<ObservedField<unknown>,'value'>>>;unreadable:StyleField[];
  /** unreadable の欄ごとの短い理由（画面に出す）。古い保存には無い。 */
  unreadableReasons?:Partial<Record<StyleField,string>>;notApplied:Array<{description:string;frames:number[]}>}
export interface StyleSummary{id:string;name:string;createdAt:string;approved:ApprovedCaptionStyle}
