/** @vitest-environment jsdom */
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {PlannedVisual} from '../../core/sequence/scenePlan';
import type {RenderedSceneGeometry} from './renderGeometry';
import {measureHitRegions} from './hitMeasurement';

/** 文字のノード → 文字の箱（client 座標）。jsdom は Range.getClientRects を持たないので差し替える。
 * 登録の無い文字は、親の要素の箱いっぱいに描かれる扱い（実物の inline の span と同じ）。 */
const glyphRects=new Map<Node,Array<{left:number;top:number;width:number;height:number}>>();
beforeEach(()=>{
  Object.defineProperty(Range.prototype,'getClientRects',{configurable:true,value(this:Range){
    const node=this.startContainer,own=glyphRects.get(node);
    return own??(node.parentElement?[node.parentElement.getBoundingClientRect()]:[]);
  }});
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();document.body.replaceChildren();glyphRects.clear();delete (Range.prototype as {getClientRects?:unknown}).getClientRects;});
const geometry:RenderedSceneGeometry={documentId:'doc',revision:4,frame:20,resolution:{width:640,height:360},videos:[]};
const request={documentId:'doc',revision:4,frame:20,drawSerial:7};
/** 表示は 320×180（合成の半分）、左上 20,40。 */
function mountWith(html:string){
  const mount=document.createElement('div');document.body.append(mount);const root=mount.attachShadow({mode:'open'});root.innerHTML=html;
  vi.spyOn(mount,'getBoundingClientRect').mockReturnValue({left:20,top:40,width:320,height:180} as DOMRect);
  return {mount,root};
}
const box=(el:Element,left:number,top:number,width:number,height:number)=>vi.spyOn(el,'getBoundingClientRect').mockReturnValue({left,top,width,height,right:left+width,bottom:top+height} as DOMRect);
/** el の最初の文字のノードに、行ごとの文字の箱を登録する。 */
const glyphs=(el:Element,...rects:Array<[number,number,number,number]>)=>{glyphRects.set(el.firstChild!,rects.map(([left,top,width,height])=>({left,top,width,height})));};
const visual=(id:string,kind:'telop'|'title'|'shape'|'image'|'video'='telop')=>({clip:{id,content:{kind}}} as unknown as PlannedVisual);

it('returns clips back to front in composition pixels, ignores unknown clips, and rejects another draw',()=>{
  const {mount,root}=mountWith('<div data-native-clip="a"><span>A</span></div><div data-native-clip="foreign"><span>X</span></div><div data-native-clip="b"><span>B</span></div>');
  const [a,x,b]=root.querySelectorAll('span');box(a!,30,140,100,20);box(x!,0,0,10,10);box(b!,100,145,100,20);
  const snapshot=measureHitRegions(root,mount,geometry,[visual('a'),visual('b')],7,request)!;
  expect(snapshot.items.map(item=>item.clipId)).toEqual(['a','b']);
  expect(snapshot.items[0]).toEqual({clipId:'a',kind:'telop',hit:{x:20,y:200,width:200,height:40},scaleBox:{x:20,y:200,width:200,height:40}});
  for(const stale of [{frame:21},{revision:5},{documentId:'other'},{drawSerial:6}])
    expect(measureHitRegions(root,mount,geometry,[visual('a')],7,{...request,...stale})).toBeNull();
});

it('leaves out children whose ancestors multiply to zero opacity, but keeps half transparent ones',()=>{
  const {mount,root}=mountWith('<div data-native-clip="a"><div style="opacity:0"><span>hidden</span></div><div style="opacity:0.5"><span>shown</span></div></div>');
  const [hidden,shown]=root.querySelectorAll('span');box(hidden!,20,40,320,180);box(shown!,120,140,40,10);
  expect(measureHitRegions(root,mount,geometry,[visual('a')],7,request)!.items[0]!.hit).toEqual({x:200,y:200,width:80,height:20});
});

it('does not count a full composition SVG or canvas, but counts the shapes inside the SVG',()=>{
  const {mount,root}=mountWith('<div data-native-clip="a"><svg><path d="M0 0"/></svg><canvas></canvas><canvas class="small"></canvas></div>');
  box(root.querySelector('svg')!,20,40,320,180);box(root.querySelector('path')!,40,60,20,10);
  const [full,small]=root.querySelectorAll('canvas');box(full!,20,40,320,180);box(small!,200,150,10,10);
  expect(measureHitRegions(root,mount,geometry,[visual('a')],7,request)!.items[0]!.hit).toEqual({x:40,y:40,width:340,height:200});
});

it('cuts the parts hidden by an overflow ancestor and by the composition edge',()=>{
  const {mount,root}=mountWith('<div data-native-clip="a"><div style="overflow:hidden"><span>long</span></div></div><div data-native-clip="b"><span>edge</span></div>');
  box(root.querySelector('[style]')!,60,60,50,20);
  const [long,edge]=root.querySelectorAll('span');box(long!,40,60,200,20);box(edge!,300,200,100,40);
  const items=measureHitRegions(root,mount,geometry,[visual('a'),visual('b')],7,request)!.items;
  expect(items[0]!.hit).toEqual({x:80,y:40,width:100,height:40});
  expect(items[1]!.hit).toEqual({x:560,y:320,width:80,height:40});
});

it('has no candidate for a clip that is wholly transparent in this frame',()=>{
  const {mount,root}=mountWith('<div data-native-clip="a"><div data-native-placement style="opacity:0"><span>A</span></div></div>');
  box(root.querySelector('span')!,30,140,100,20);
  expect(measureHitRegions(root,mount,geometry,[visual('a')],7,request)!.items).toEqual([]);
});

it('measures a rectangle shape by its shape box and half its stroke, like the current element measure',()=>{
  const {mount,root}=mountWith('<div data-native-clip="s"><svg><rect data-native-shape-box/></svg></div>');
  box(root.querySelector('svg')!,20,40,320,180);
  const shape=root.querySelector('rect')!;box(shape,60,80,100,50);
  Object.defineProperty(shape,'getBBox',{value:()=>({x:80,y:80,width:200,height:100})});
  // jsdom は SVG の stroke-width を計算しないので、この 1 要素だけ計算後の値を差し替える。
  const real=window.getComputedStyle.bind(window);
  vi.spyOn(window,'getComputedStyle').mockImplementation(el=>el===shape?({strokeWidth:'8px',opacity:'1',display:'inline',visibility:'visible'} as CSSStyleDeclaration):real(el));
  // 表示上 100px＝合成上 200px。合成の幅 200 の箱に線 8 → 片側 4（表示 2px）ずつ広げる。
  expect(measureHitRegions(root,mount,geometry,[visual('s','shape')],7,request)!.items[0]!.hit).toEqual({x:76,y:76,width:208,height:108});
});

it('gives a horizontal line a hit box of LINE_HIT_PX screen pixels around it',()=>{
  const {mount,root}=mountWith('<div data-native-clip="l"><svg><line/></svg></div>');
  box(root.querySelector('svg')!,20,40,320,180);box(root.querySelector('line')!,40,60,100,0);
  // 表示 40..140 × 60..60 を 8px 広げて 32..148 × 52..68 → 合成は 2 倍。
  expect(measureHitRegions(root,mount,geometry,[visual('l','shape')],7,request)!.items[0]!.hit).toEqual({x:24,y:24,width:232,height:32});
});

it('measures a video by its decoded bounds and the canvas matrix',()=>{
  vi.stubGlobal('DOMMatrixReadOnly',class {is2D=true;a=1;b=0;c=0;d=1;e=0;f=0;});
  const {mount,root}=mountWith('<div data-native-clip="v"><canvas></canvas></div>');
  const canvas=root.querySelector('canvas')!;box(canvas,20,40,320,180);
  const real=window.getComputedStyle.bind(window);
  vi.spyOn(window,'getComputedStyle').mockImplementation(el=>el===canvas?({transform:'none',transformOrigin:'320px 180px',opacity:'1',display:'block',visibility:'visible'} as CSSStyleDeclaration):real(el));
  const withVideo:RenderedSceneGeometry={...geometry,videos:[{clipId:'v',source:{displayWidth:640,displayHeight:360,sampleAspectRatio:1,rotation:0},fittedSize:{width:640,height:360},
    transform:{x:0,y:0,scale:.5,rotation:0,flipH:false,flipV:false,opacity:1},bounds:{x:160,y:90,width:320,height:180,rotation:0},transition:false,animated:false}]};
  expect(measureHitRegions(root,mount,withVideo,[visual('v','video')],7,request)!.items[0]!.hit).toEqual({x:160,y:90,width:320,height:180});
});

it('takes a block of text by the boxes of its letters, not by the block that spans its parent',()=>{
  // 字幕の行の要素は親の幅いっぱい（表示 20..340）。文字は 2 行で、表示 100..260 × 150..160 と 120..240 × 160..170。
  const {mount,root}=mountWith('<div data-native-clip="a"><div class="line">見本の字幕 Sample 123</div></div>');
  const line=root.querySelector('.line')!;box(line,20,140,320,40);glyphs(line,[100,150,160,10],[120,160,120,10]);
  expect(measureHitRegions(root,mount,geometry,[visual('a')],7,request)!.items[0]).toEqual({clipId:'a',kind:'telop',hit:{x:160,y:220,width:320,height:40},scaleBox:{x:160,y:220,width:320,height:40}});
});

it('keeps the whole box of a block painted with a background, and adds the letters of a block that also holds other elements',()=>{
  const {mount,root}=mountWith('<div data-native-clip="a"><div class="band" style="background-color:rgb(0,0,0)">帯</div></div>'
    +'<div data-native-clip="b"><div class="mixed">前<span>中</span></div></div>');
  const band=root.querySelector('.band')!;box(band,20,140,320,40);glyphs(band,[170,150,20,10]);
  const mixed=root.querySelector('.mixed')!,inner=root.querySelector('.mixed span')!;box(mixed,20,40,320,40);glyphs(mixed,[100,50,20,10]);box(inner,120,50,20,10);
  const items=measureHitRegions(root,mount,geometry,[visual('a'),visual('b')],7,request)!.items;
  expect(items[0]!.hit).toEqual({x:0,y:200,width:640,height:80});
  expect(items[1]!.hit).toEqual({x:160,y:20,width:80,height:20});
});

it('leaves out letters that are see-through or hidden, and blank text between elements',()=>{
  const {mount,root}=mountWith('<div data-native-clip="a"><div class="wrap"><div class="clear" style="opacity:0">消</div><div class="hidden" style="visibility:hidden">隠</div>\n  <div class="shown">見</div></div></div>');
  const clear=root.querySelector('.clear')!,hidden=root.querySelector('.hidden')!,shown=root.querySelector('.shown')!;
  box(clear,20,40,320,180);glyphs(clear,[20,40,320,180]);box(hidden,20,40,320,180);glyphs(hidden,[20,40,320,180]);
  box(shown,20,140,320,20);glyphs(shown,[150,140,20,20]);
  const wrap=root.querySelector('.wrap')!;box(wrap,20,40,320,180);glyphRects.set(wrap.childNodes[2]!,[{left:20,top:40,width:320,height:180}]);
  expect(measureHitRegions(root,mount,geometry,[visual('a')],7,request)!.items[0]!.hit).toEqual({x:260,y:200,width:40,height:40});
});

it('keeps the box cut by the composition edge for picking, but gives the whole drawn box for scaling (an overflow ancestor still cuts both)',()=>{
  const {mount,root}=mountWith('<div data-native-clip="a"><div style="overflow:hidden"><span>long</span></div></div><div data-native-clip="b"><span>edge</span></div>');
  box(root.querySelector('[style]')!,60,60,50,20);
  const [long,edge]=root.querySelectorAll('span');box(long!,40,60,200,20);box(edge!,300,20,100,40);
  const items=measureHitRegions(root,mount,geometry,[visual('a'),visual('b')],7,request)!.items;
  expect(items[0]!.scaleBox).toEqual(items[0]!.hit);
  // 右上へはみ出した字幕: 当たりは画面の内側だけ、拡縮の箱は切る前の大きさ（逆算の基準点がずれないように）。
  expect(items[1]!.hit).toEqual({x:560,y:0,width:80,height:40});
  expect(items[1]!.scaleBox).toEqual({x:560,y:-40,width:200,height:80});
});

it('measures the shapes and text inside a smaller SVG, not the SVG box a style sized by guess (it can be wider than its letters)',()=>{
  const {mount,root}=mountWith('<div data-native-clip="a"><svg style="overflow:visible"><text>Ab1</text></svg></div><div data-native-clip="b"><svg style="overflow:hidden"><rect/></svg></div>');
  box(root.querySelector('svg')!,60,100,200,40);box(root.querySelector('text')!,120,105,80,30);
  // 中の四角は SVG の箱の右半分だけに掛かる（SVG の箱ごと数えると左半分まで入る）。
  const clipped=root.querySelectorAll('svg')[1]!;box(clipped,100,60,40,20);box(root.querySelector('rect')!,120,50,100,100);
  const items=measureHitRegions(root,mount,geometry,[visual('a'),visual('b')],7,request)!.items;
  expect(items[0]!.hit).toEqual({x:200,y:130,width:160,height:60});
  // overflow で隠れる SVG は、自分の箱で中身を切る。
  expect(items[1]!.hit).toEqual({x:200,y:40,width:40,height:40});
});

it('measures SVG text by its glyph geometry, not the filter region Chrome adds to its client box',()=>{
  const {mount,root}=mountWith('<div data-native-clip="a"><svg style="overflow:visible"><g><text>Ab1</text></g></svg></div>');
  const text=root.querySelector('text')!;box(root.querySelector('svg')!,60,100,200,40);
  // 光らせるフィルター（x -30%・幅 160%）の範囲まで広がった client の箱。
  box(text,96,105,128,30);
  // 文字そのものの形は (10,5) から 80×30。画面への写しは 平行移動 (110,100)。
  Object.assign(text,{getBBox:()=>({x:10,y:5,width:80,height:30}),getScreenCTM:()=>({a:1,b:0,c:0,d:1,e:110,f:100})});
  expect(measureHitRegions(root,mount,geometry,[visual('a')],7,request)!.items[0]!.hit).toEqual({x:200,y:130,width:160,height:60});
});

it('counts a masked SVG shape only where its mask has content (a style fills a whole-SVG gradient rect through a text-shaped mask)',()=>{
  const {mount,root}=mountWith('<div data-native-clip="a"><svg style="overflow:visible"><mask id="m"><text>Ab1</text></mask><rect mask="url(#m)"/></svg></div>');
  box(root.querySelector('svg')!,60,100,200,40);box(root.querySelector('rect')!,60,100,200,40);
  const inner=root.querySelector('mask text')!;box(inner,0,0,0,0);
  // マスクの文字は利用者の座標で (60,5) から 80×30。四角の画面への写しは 平行移動 (60,100)。
  Object.assign(inner,{getBBox:()=>({x:60,y:5,width:80,height:30})});
  Object.assign(root.querySelector('rect')!,{getScreenCTM:()=>({a:1,b:0,c:0,d:1,e:60,f:100})});
  expect(measureHitRegions(root,mount,geometry,[visual('a')],7,request)!.items[0]!.hit).toEqual({x:200,y:130,width:160,height:60});
});

it('keeps the whole SVG box (plus the line reach) for a line or arrow shape whose SVG is not composition sized (rotated, scaled or entering), so arrowheads stay pickable',()=>{
  // 図形は画面同寸の SVG で描く。縮小・回転・登場の途中は SVG が画面と同寸でなくなる。中の線だけで測ると矢じり（marker）が外れる。
  const {mount,root}=mountWith('<div data-native-clip="arrow"><svg><defs><marker><polygon/></marker></defs><line marker-end="url(#a)"/></svg></div>');
  box(root.querySelector('svg')!,100,80,160,90);box(root.querySelector('line')!,120,120,100,1);box(root.querySelector('marker polygon')!,0,0,0,0);
  const item=measureHitRegions(root,mount,geometry,[visual('arrow','shape')],7,request)!.items[0]!;
  // SVG の箱 (80..240, 40..130 の合成) に線の当たり 8px を足し、画面の内側で切る。
  expect(item.hit).toEqual({x:144,y:64,width:352,height:212});
});

it('resolves a mask id the way the browser does: the first one in the whole drawing root, even from another clip (styles use fixed ids)',()=>{
  const html=(id:string)=>`<div data-native-clip="${id}"><svg style="overflow:visible"><mask id="m"><text>Ab1</text></mask><rect mask="url(#m)"/></svg></div>`;
  const {mount,root}=mountWith(html('a')+html('b'));
  const [first,second]=Array.from(root.querySelectorAll('mask text'));const rects=Array.from(root.querySelectorAll('rect'));
  for(const svg of Array.from(root.querySelectorAll('svg')))box(svg,20,40,320,180);
  for(const rect of rects){box(rect,20,40,320,180);Object.assign(rect,{getScreenCTM:()=>({a:1,b:0,c:0,d:1,e:20,f:40})});}
  box(first!,0,0,0,0);box(second!,0,0,0,0);
  Object.assign(first!,{getBBox:()=>({x:10,y:10,width:40,height:20})});Object.assign(second!,{getBBox:()=>({x:200,y:100,width:40,height:20})});
  const items=measureHitRegions(root,mount,geometry,[visual('a'),visual('b')],7,request)!.items;
  // 2 本目の四角も、描画では 1 本目のマスク（最初の id）でくり抜かれる。
  expect(items.map(item=>item.hit)).toEqual([{x:20,y:20,width:80,height:40},{x:20,y:20,width:80,height:40}]);
});
