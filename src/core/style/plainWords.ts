/** 字幕のスタイルの値を、専門用語なしの短い言葉にする（色の名前・太さの 3 段）。数値は detail に添えて、主な表示にしない。 */
export interface PlainPart{text:string;swatch?:string}
export interface PlainValue{parts:PlainPart[];detail?:string}

/** #rrggbb（#rrggbbaa の透明度は見ない）を、よく使う色の名前にする。 */
export function colorName(hex:string):string{
  const m=/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex);
  if(!m)return hex;
  const [r,g,b]=[m[1],m[2],m[3]].map(v=>parseInt(v!,16)/255) as [number,number,number];
  const max=Math.max(r,g,b),min=Math.min(r,g,b),l=(max+min)/2,d=max-min;
  const s=d===0?0:d/(1-Math.abs(2*l-1));
  if(l>=0.92)return '白';
  if(l<=0.12)return '黒';
  if(s<0.15)return '灰色';
  const h=d===0?0:max===r?60*(((g-b)/d+6)%6):max===g?60*((b-r)/d+2):60*((r-g)/d+4);
  if(h<15||h>=345)return l>0.7?'ピンク':'赤';
  if(h<40)return l<0.35?'茶色':'オレンジ';
  if(h<70)return l<0.3?'茶色':'黄色';
  if(h<165)return '緑';
  if(h<200)return '水色';
  if(h<255)return '青';
  if(h<290)return '紫';
  return 'ピンク';
}
/** 縁取り・影の太さ（画面の高さに対する比）を 3 段で。1080 の高さで 2.7px 未満が細い、6px 未満がふつう。 */
export function thicknessWord(ratio:number):'細い'|'ふつう'|'太い'{
  const v=Math.abs(ratio);
  return v<0.0025?'細い':v<0.0055?'ふつう':'太い';
}
/** 色は名前と見本を主に、#rrggbb を添え書きに。 */
export const colorValue=(hex:string):PlainValue=>({parts:[{text:colorName(hex),swatch:hex}],detail:hex});
export const plainString=(value:PlainValue):string=>value.parts.map(p=>p.text).join(' / ')+(value.detail?`（${value.detail}）`:'');
