/** コマの画素（rgb24）から字幕の色を直接測り、AI の読みと照らす（設計 §5「色はコマの画素からも直接測り」）。 */
export interface RgbImage{width:number;height:number;data:Uint8Array}
export interface PixelRect{x:number;y:number;width:number;height:number}
export interface ColorCluster{color:string;share:number}
/** RGB の距離でこれより離れていれば、AI の色ではなく画素の色を採る。 */
export const COLOR_TOLERANCE=60;
type Rgb=[number,number,number];
const luma=(c:Rgb)=>0.299*c[0]+0.587*c[1]+0.114*c[2];
const toHex=(c:Rgb)=>'#'+c.map(v=>Math.round(Math.min(255,Math.max(0,v))).toString(16).padStart(2,'0')).join('');
const fromHex=(hex:string):Rgb=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)) as Rgb;
const distance=(a:Rgb,b:Rgb)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
export const colorDistance=(a:string,b:string)=>distance(fromHex(a),fromHex(b));
const nearest=(centers:Rgb[],p:Rgb)=>{let best=0;for(let i=1;i<centers.length;i++)if(distance(centers[i]!,p)<distance(centers[best]!,p))best=i;return best;};

/** 範囲の中の主な色（決まった初期値の k-means・8 回）。2% 未満の色は捨て、多い順に返す。 */
export function dominantColors(image:RgbImage,rect:PixelRect,k=4):ColorCluster[]{
  const x0=Math.max(0,Math.floor(rect.x)),y0=Math.max(0,Math.floor(rect.y));
  const x1=Math.min(image.width,Math.ceil(rect.x+rect.width)),y1=Math.min(image.height,Math.ceil(rect.y+rect.height));
  if(x1<=x0||y1<=y0)return [];
  const step=Math.max(1,Math.floor(Math.sqrt((x1-x0)*(y1-y0)/20000))),pixels:Rgb[]=[];
  for(let y=y0;y<y1;y+=step)for(let x=x0;x<x1;x+=step){const i=(y*image.width+x)*3;pixels.push([image.data[i]!,image.data[i+1]!,image.data[i+2]!]);}
  const sorted=[...pixels].sort((a,b)=>luma(a)-luma(b));
  let centers:Rgb[]=Array.from({length:k},(_,n)=>[...sorted[Math.min(sorted.length-1,Math.floor((n+0.5)*sorted.length/k))]!] as Rgb);
  const labels=new Int32Array(pixels.length);
  for(let round=0;round<8;round++){
    pixels.forEach((p,i)=>{labels[i]=nearest(centers,p);});
    centers=centers.map((c,n)=>{const sum:Rgb=[0,0,0];let count=0;
      pixels.forEach((p,i)=>{if(labels[i]===n){sum[0]+=p[0];sum[1]+=p[1];sum[2]+=p[2];count++;}});
      return count?[sum[0]/count,sum[1]/count,sum[2]/count] as Rgb:c;});
  }
  const counts=new Array<number>(k).fill(0);labels.forEach(label=>{counts[label]!++;});
  return centers.map((c,n)=>({color:toHex(c),share:counts[n]!/pixels.length})).filter(c=>c.share>=0.02).sort((a,b)=>b.share-a.share);
}
/**
 * AI の色に一番近い画素の色をコマごとに取り、その中央値と AI の色が離れていれば画素の色を採る。
 * 半透明（#rrggbbaa の aa が ff 未満）の色は、画素が後ろの絵と混ざっているので照らさずに AI の色を残す（translucent）。
 */
export function crossCheckColor(aiColor:string,perFrame:ColorCluster[][]):{color:string;source:'ai'|'pixels';distance:number;frames:number;translucent?:true}{
  const target=fromHex(aiColor),alpha=aiColor.length===9?aiColor.slice(7):'';
  if(alpha&&alpha.toLowerCase()!=='ff')return {color:aiColor,source:'ai',distance:0,frames:perFrame.filter(list=>list.length).length,translucent:true};
  const picks=perFrame.filter(list=>list.length).map(list=>fromHex(list.reduce((a,b)=>distance(fromHex(a.color),target)<=distance(fromHex(b.color),target)?a:b).color));
  if(!picks.length)return {color:aiColor,source:'ai',distance:0,frames:0};
  const median=[0,1,2].map(ch=>{const v=picks.map(p=>p[ch]!).sort((a,b)=>a-b);return v[Math.floor(v.length/2)]!;}) as Rgb;
  const gap=distance(target,median);
  return gap>COLOR_TOLERANCE?{color:toHex(median)+alpha,source:'pixels',distance:gap,frames:picks.length}:{color:aiColor,source:'ai',distance:gap,frames:picks.length};
}
