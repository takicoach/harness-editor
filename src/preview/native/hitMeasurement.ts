import type {PlannedVisual} from '../../core/sequence/scenePlan';
import {isPaintedBox,quantize} from '../../app/preview/measureBox';
import type {RenderedSceneGeometry} from './renderGeometry';

/** 設計書 §4.3 の当たり領域・拡縮の箱。合成の px で、画面に平行な四角。 */
export interface PreviewHitRect {x:number;y:number;width:number;height:number}
export type PreviewHitKind='telop'|'title'|'shape'|'image'|'video';
export interface PreviewHitItem {clipId:string;kind:PreviewHitKind;hit:PreviewHitRect;
  /** 拡縮の箱。当たり領域と同じ四角（影・光彩の広がりは入れない。枠の外へ出てよい）。 */
  scaleBox:PreviewHitRect}
/** 描画の世代（drawSerial）まで一致した時だけ読む。仮の描画かどうかは親（NativePreview）が見分ける。 */
export interface PreviewHitRequest {documentId:string;revision:number;frame:number;drawSerial:number}
export interface PreviewHitSnapshot extends PreviewHitRequest {resolution:{width:number;height:number};
  /** 奥 → 手前（描画順＝段の並び → 開始の順）。 */
  items:PreviewHitItem[]}
export interface PreviewHitDisplaySnapshot extends PreviewHitSnapshot {
  /** iframe の表示位置（親の client 座標）。箱と同時に読む。 */
  viewport:{left:number;top:number;width:number;height:number}}

/** 線・矢印・分度器の当たりの幅（画面の px。設計書 §5 の固定値）。 */
export const LINE_HIT_PX=8;
const PICKABLE=new Set<string>(['telop','title','shape','image','video']);
const SVG_SHAPES=new Set(['path','rect','circle','ellipse','line','polyline','polygon','text','image','use']);
const FULL_FRAME_EPS=.5;
interface Edges {left:number;top:number;right:number;bottom:number}
const edges=(r:{left:number;top:number;width:number;height:number}):Edges=>({left:r.left,top:r.top,right:r.left+r.width,bottom:r.top+r.height});
const intersect=(a:Edges,b:Edges|null):Edges|null=>{
  if(!b)return a;
  const out={left:Math.max(a.left,b.left),top:Math.max(a.top,b.top),right:Math.min(a.right,b.right),bottom:Math.min(a.bottom,b.bottom)};
  return out.right>out.left&&out.bottom>out.top?out:null;
};
const opacityOf=(style:CSSStyleDeclaration)=>{const value=Number.parseFloat(style.opacity);return Number.isFinite(value)?value:1;};

/** 映像の描画の箱（復号した絵の矩形に、canvas の登場・退場の行列を掛けた外接矩形）。旧画面の読み口と同じ式。 */
export function canvasVideoRect(canvas:HTMLCanvasElement,bounds:RenderedSceneGeometry['videos'][number]['bounds']):{x:number;y:number;w:number;h:number}|null {
  const style=canvas.ownerDocument.defaultView!.getComputedStyle(canvas);
  const matrix=new DOMMatrixReadOnly(style.transform==='none'||!style.transform?undefined:style.transform);
  if(!matrix.is2D)return null;
  const [ox,oy]=style.transformOrigin.split(' ').map(Number.parseFloat);
  if(!Number.isFinite(ox)||!Number.isFinite(oy))return null;
  const b=bounds,angle=b.rotation*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle);
  const cx=b.x+b.width/2,cy=b.y+b.height/2;
  const points=[[-1,-1],[1,-1],[-1,1],[1,1]].map(([sx,sy])=>{
    const dx=sx!*b.width/2,dy=sy!*b.height/2,x=cx+c*dx-s*dy-ox!,y=cy+s*dx+c*dy-oy!;
    return {x:matrix.a*x+matrix.c*y+matrix.e+ox!,y:matrix.b*x+matrix.d*y+matrix.f+oy!};
  });
  const x=quantize(Math.min(...points.map(p=>p.x))),y=quantize(Math.min(...points.map(p=>p.y)));
  return {x,y,w:quantize(Math.max(...points.map(p=>p.x)))-x,h:quantize(Math.max(...points.map(p=>p.y)))-y};
}

const SVG_UNRENDERED=new Set(['defs','mask','clippath','pattern','symbol','marker','lineargradient','radialgradient','filter']);
const mapEdges=(box:{x:number;y:number;width:number;height:number},matrix:Pick<DOMMatrix,'a'|'b'|'c'|'d'|'e'|'f'>):Edges|undefined=>{
  const points=[[box.x,box.y],[box.x+box.width,box.y],[box.x,box.y+box.height],[box.x+box.width,box.y+box.height]].map(([x,y])=>({x:matrix.a*x!+matrix.c*y!+matrix.e,y:matrix.b*x!+matrix.d*y!+matrix.f}));
  const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
  return [...xs,...ys].every(Number.isFinite)?{left:Math.min(...xs),top:Math.min(...ys),right:Math.max(...xs),bottom:Math.max(...ys)}:undefined;
};
/** マスクを掛けた SVG の図形の、マスクの中身の箱（client 座標）。マスクが無い・測れない時は undefined、中身が空なら null。
 * マスクの中身は利用者の座標（maskContentUnits の既定）なので、掛けた図形の画面への写しで写す。 */
function maskContentEdges(el:Element):Edges|null|undefined {
  const reference=(el.getAttribute('mask')??el.ownerDocument.defaultView!.getComputedStyle(el).getPropertyValue('mask')??'').match(/url\(\s*["']?#([^"')\s]+)["']?\s*\)/)?.[1];
  if(!reference||typeof (el as SVGGraphicsElement).getScreenCTM!=='function')return undefined;
  // ブラウザは url(#id) を描画の根（同じ木）全体で最初に見つかった id へ結ぶ。スタイルの多くは id が固定なので、同じスタイルの字幕が並ぶと別の字幕のマスクを使う。描画と同じ物を測る。
  const mask=Array.from((el.getRootNode() as ParentNode).querySelectorAll('mask')).find(item=>item.id===reference);
  if(!mask||mask.getAttribute('maskContentUnits')==='objectBoundingBox')return undefined;
  let matrix:DOMMatrix|null;try{matrix=(el as SVGGraphicsElement).getScreenCTM();}catch{return undefined;}
  if(!matrix)return undefined;
  let union:Edges|null=null;
  for(const shape of Array.from(mask.querySelectorAll<SVGGraphicsElement>('text,path,rect,circle,ellipse,line,polyline,polygon,image,use'))){
    if(typeof shape.getBBox!=='function')return undefined;
    let box:{x:number;y:number;width:number;height:number};try{box=shape.getBBox();}catch{return undefined;}
    if(!(box.width>0||box.height>0))continue;
    const mapped=mapEdges(box,matrix);if(!mapped)return undefined;
    union=union?{left:Math.min(union.left,mapped.left),top:Math.min(union.top,mapped.top),right:Math.max(union.right,mapped.right),bottom:Math.max(union.bottom,mapped.bottom)}:mapped;
  }
  return union;
}

/** SVG の文字の形（getBBox）を画面の座標へ写した箱。Chrome の client の箱は、文字や祖先に掛けたフィルター（光彩など）の範囲まで広がる（2026-11-29）。取れない時は undefined。 */
function svgGlyphEdges(text:SVGTextElement):Edges|undefined {
  if(typeof text.getBBox!=='function'||typeof text.getScreenCTM!=='function')return undefined;
  let box:{x:number;y:number;width:number;height:number},matrix:DOMMatrix|null;
  try{box=text.getBBox();matrix=text.getScreenCTM();}catch{return undefined;}
  if(!matrix||!(box.width>0||box.height>0))return undefined;
  return mapEdges(box,matrix);
}

/** 塗られた子孫の合併（client 座標）。祖先まで掛けた不透明度 0 の子、画面同寸の Canvas は入れず、SVG は中の図形・文字で測り、overflow で隠れた部分は削る。
 * 文字は要素の箱ではなく文字そのものの箱（文字のノードごとの Range の行の箱）で取る。字幕の行の要素は親の幅いっぱいの
 * ブロックなので、要素の箱では字幕の横の何も無い所まで当たりになる。文字の影・縁のはみ出しは入れない。 */
function paintedUnion(container:HTMLElement,frame:Edges,svgBoxes=false):Edges|null {
  const view=container.ownerDocument.defaultView!,width=frame.right-frame.left,height=frame.bottom-frame.top;
  let union:Edges|null=null;
  const add=(value:Edges|null)=>{if(!value)return;union=union?{left:Math.min(union.left,value.left),top:Math.min(union.top,value.top),right:Math.max(union.right,value.right),bottom:Math.max(union.bottom,value.bottom)}:value;};
  const range=container.ownerDocument.createRange();
  const addLetters=(el:Element,clip:Edges|null)=>{
    for(const node of Array.from(el.childNodes)){
      if(node.nodeType!==Node.TEXT_NODE||(node.textContent??'').trim()==='')continue;
      range.selectNodeContents(node);
      for(const line of Array.from(range.getClientRects()))if(line.width>0&&line.height>0)add(intersect(edges(line),clip));
    }
  };
  const visit=(el:Element,opacity:number,clip:Edges|null)=>{
    const style=view.getComputedStyle(el);if(style.display==='none')return;
    const alpha=opacity*opacityOf(style);if(alpha<=0)return;
    const tag=el.tagName.toLowerCase(),r=el.getBoundingClientRect(),sized=r.width>0&&r.height>0;
    const fullFrame=Math.abs(r.width-width)<=FULL_FRAME_EPS&&Math.abs(r.height-height)<=FULL_FRAME_EPS;
    const svgChild=el.namespaceURI==='http://www.w3.org/2000/svg'&&tag!=='svg';
    let own=false;
    if(svgChild)own=style.visibility!=='hidden'&&SVG_SHAPES.has(tag)&&(r.width>0||r.height>0); // 水平・垂直の線は高さ・幅が 0
    else if(sized&&style.visibility!=='hidden'){
      // SVG は中の図形・文字で測る（スタイルが文字数から見積もった SVG の幅は、細い文字では文字より広い。2026-11-29）。SVG 自身が塗られている時だけ箱ごと。
      // 図形（svgBoxes）は前のまま、画面同寸でない SVG を箱ごと数える（回転・縮小・登場の途中の線・矢印で、矢じりの marker まで当たりに入る）。
      if(tag==='svg')own=svgBoxes?!fullFrame:isPaintedBox(el)&&!fullFrame;
      else if(tag==='canvas')own=!fullFrame;
      else if(tag==='img'||tag==='video')own=true;
      else own=isPaintedBox(el)&&!fullFrame; // 背景・枠・影で塗られた箱は、箱ごと
    }
    if(svgChild&&SVG_UNRENDERED.has(tag))return; // マスク・定義の中身は描かれない（マスクは使う側で見る）
    if(own){
      let painted:Edges|null=tag==='text'?svgGlyphEdges(el as SVGTextElement)??edges(r):edges(r);
      // マスクを掛けた図形は、マスクの中身がある所だけ見える（文字の形でくり抜いた、SVG いっぱいのグラデーションの四角など）。
      const masked=svgChild?maskContentEdges(el):undefined;
      if(masked!==undefined)painted=masked&&intersect(painted,masked);
      if(painted)add(intersect(painted,clip));
    }
    if(tag==='canvas'||tag==='img'||tag==='video'||(svgBoxes&&tag==='svg'&&!fullFrame))return;
    // overflow で隠れる SVG は、自分の箱で中の図形を切る（画面同寸の SVG は描画の根と同じ箱なので切っても変わらない）。
    const clips=!svgChild&&style.overflow!==''&&style.overflow!=='visible';
    const next=clips?(sized?intersect(edges(r),clip):null):clip;
    if(clips&&!next)return;
    // 自分の overflow は自分の文字も削るので、文字は next で切る。
    if(!svgChild&&tag!=='svg'&&style.visibility!=='hidden')addLetters(el,next);
    for(const child of Array.from(el.children))visit(child,alpha,next);
  };
  for(const child of Array.from(container.children))visit(child,1,null);
  return union;
}

/** 図形（四角・楕円・三角）は今の data-native-shape-box の測り方（線の幅の半分を足す）。 */
function shapeEdges(shape:SVGGraphicsElement,container:HTMLElement):Edges|null {
  const view=container.ownerDocument.defaultView!;
  let alpha=1;for(let el:Element|null=shape;el&&el!==container;el=el.parentElement)alpha*=opacityOf(view.getComputedStyle(el));
  if(alpha<=0)return null;
  const r=shape.getBoundingClientRect(),local=shape.getBBox(),stroke=Number.parseFloat(view.getComputedStyle(shape).strokeWidth)||0;
  if(!(r.width>0&&r.height>0&&local.width>0))return null;
  const half=stroke/2*r.width/local.width;
  return {left:r.left-half,top:r.top-half,right:r.left+r.width+half,bottom:r.top+r.height+half};
}

export function measureHitRegions(root:ShadowRoot,mount:HTMLElement,geometry:RenderedSceneGeometry,visuals:readonly PlannedVisual[],drawSerial:number,request:PreviewHitRequest):PreviewHitSnapshot|null {
  if(geometry.documentId!==request.documentId||geometry.revision!==request.revision||geometry.frame!==request.frame||drawSerial!==request.drawSerial)return null;
  const frame=mount.getBoundingClientRect(),{width,height}=geometry.resolution;
  if(![frame.width,frame.height,width,height].every(n=>Number.isFinite(n)&&n>0))return null;
  const sx=width/frame.width,sy=height/frame.height,view=edges(frame);
  /** 合成の外（描画の根の overflow で隠れる所）を削る。 */
  const clamp=(left:number,top:number,right:number,bottom:number):PreviewHitRect|null=>{
    const x=quantize(Math.max(0,left)),y=quantize(Math.max(0,top)),r=quantize(Math.min(width,right)),b=quantize(Math.min(height,bottom));
    return r>x&&b>y?{x,y,width:r-x,height:b-y}:null;
  };
  const toComposition=(e:Edges)=>clamp((e.left-frame.left)*sx,(e.top-frame.top)*sy,(e.right-frame.left)*sx,(e.bottom-frame.top)*sy);
  /** 拡縮の箱は画面の端で切らない（はみ出した字幕の大きさを、切れた箱から逆算すると枠が小さく出て基準点がずれる）。overflow の祖先による切り取りは描画そのものなので残る。 */
  const unclamped=(left:number,top:number,right:number,bottom:number):PreviewHitRect|null=>{
    const x=quantize(left),y=quantize(top),r=quantize(right),b=quantize(bottom);
    return r>x&&b>y?{x,y,width:r-x,height:b-y}:null;
  };
  const items:PreviewHitItem[]=[];
  for(const container of Array.from(root.querySelectorAll<HTMLElement>('[data-native-clip]'))){
    const visual=visuals.find(value=>value.clip.id===container.dataset.nativeClip);
    if(!visual||!PICKABLE.has(visual.clip.content.kind))continue;
    const kind=visual.clip.content.kind as PreviewHitKind;
    let hit:PreviewHitRect|null=null,scaleBox:PreviewHitRect|null=null;
    if(kind==='video'){
      const video=geometry.videos.find(value=>value.clipId===visual.clip.id),canvas=container.querySelector('canvas');
      const style=canvas?canvas.ownerDocument.defaultView!.getComputedStyle(canvas):null;
      const rect=video&&canvas&&style&&opacityOf(style)>0?canvasVideoRect(canvas,video.bounds):null;
      hit=rect?clamp(rect.x,rect.y,rect.x+rect.w,rect.y+rect.h):null;
      scaleBox=rect?unclamped(rect.x,rect.y,rect.x+rect.w,rect.y+rect.h):null;
    }else{
      const shape=kind==='shape'?container.querySelector<SVGGraphicsElement>('[data-native-shape-box]'):null;
      const union=shape?shapeEdges(shape,container):paintedUnion(container,view,kind==='shape');
      // 線・矢印・分度器（箱を持たない図形）は、線から画面の LINE_HIT_PX 以内を当たりにする（設計書 §4.2。
      // 線との距離で判定できない回転・反転・登場退場の最中は、この箱で判定する）。
      const reach=kind==='shape'&&!shape?LINE_HIT_PX:0;
      hit=union?toComposition({left:union.left-reach,top:union.top-reach,right:union.right+reach,bottom:union.bottom+reach}):null;
      scaleBox=union?unclamped((union.left-reach-frame.left)*sx,(union.top-reach-frame.top)*sy,(union.right+reach-frame.left)*sx,(union.bottom+reach-frame.top)*sy):null;
    }
    if(hit)items.push({clipId:visual.clip.id,kind,hit,scaleBox:scaleBox??{...hit}});
  }
  return {documentId:geometry.documentId,revision:geometry.revision,frame:geometry.frame,drawSerial,resolution:{width,height},items};
}
