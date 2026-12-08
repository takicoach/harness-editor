/**
 * ズームの伸び縮みを画面に書く（タイムラインを滑らかにする 段階 1-6・timelineScroll.ts の stretchZoom）。
 *
 * 指を動かしている間はクリップの行を作り直さず、中身（.native-timeline-content）を scaleX と移動の 1 つの transform で伸び縮みさせる
 * （波形・コマ絵は今の絵のまま引き伸ばす。取り直さない）。名前欄（.native-track-label。横に送っても左に留まる）だけは打ち消しの
 * transform で元の位置と幅に保ち、背景を透かすの名前欄の下を切る位置（toneScrollClip.ts）も伸び縮みの中の座標で渡す。
 * 線（再生ヘッド・吸着線・素材を置く位置の線・押せる状態のクリップの端のつまみ）は位置だけ伸び縮みに合わせ、幅は scaleX(1/倍率) で
 * 打ち消して今の幅のまま描く（伸ばすと 1px の線が数 px の帯になる）。
 * 止まった時は useNativeTimelineViewport が新しいズームで描き直し、その描き直しの中で clear する（伸び縮みの見た目と同じ位置に並ぶ）。
 * React が持たない style（transform 系）だけを書くので、伸び縮みの間に描き直しが起きても消されない。
 */
import {zoomStretchEdgeScroll,zoomStretchLabelShift,zoomStretchScale,type ZoomStretch} from '../timeline/timelineScroll';

export interface ZoomStretchHost {
  /** 伸び縮みを書く。scrollLeft は今の送り量（伸び縮みの間は変えない）。 */
  apply(stretch:ZoomStretch,scrollLeft:number):void;
  /** 伸び縮みを外す。scrollLeft は外した後の送り量。 */
  clear(scrollLeft:number):void;
}

export interface ZoomStretchTarget {
  content:HTMLElement|null;
  /** 名前欄の幅。 */
  gutter:number;
  /** 名前欄の下を切る位置を、この送り量として書く（toneScrollClip.ts の sync）。 */
  edge(scrollLeft:number):void;
  /** 線の座標が中身の scale 倍になったことを、名前欄の下の切り取りに伝える（toneScrollClip.ts の scaleLeaf。null で戻す）。 */
  lineScale?(element:HTMLElement,scale:number|null):void;
}

const LABELS='.native-track-label';
/** 幅を打ち消す線。つまみは見えている時（ポインターが乗っている・キーボードで選んでいる）だけ線として描かれる。 */
const LINES='.native-playhead,.native-snapline,.native-asset-drop-marker';
/**
 * 大きさを保つ文字（クリップ名・目盛りの数字・▼・印）。伸び縮みのまま描くと文字が横に潰れ・伸び、止まった時に元の大きさへ跳ぶ。
 * 位置だけ伸び縮みに合わせ、scaleX(1/倍率) で文字の大きさを今のまま描く。クリップ名の省略（…）の幅は確定まで今のまま
 * （縮める時はクリップの箱で切れる。幅まで毎コマ合わせると配置の計算が増え、ズームが 1 コマあたり約 0.4ms 重くなった）。
 */
const TEXTS='.native-clip-name,.native-ruler>span,.native-scene-fade-join,.native-scene-fade-edge,.native-sequence-marker:not([data-span])';
type SavedText=Saved&{base:string;name:boolean;
  /** 中身の座標での左端と幅（--tone-x と style の幅。見えているかの判定に使う。分からなければ null＝常に書く）。 */
  x:number|null;span:number};
/** 見えている範囲の外にこの幅（見た目の px）までは書く。 */
const TEXT_MARGIN=64;
const LIVE_HANDLES='.native-trim:hover,.native-trim:focus-visible';
type Saved={transform:string;origin:string};

export class ZoomStretchView implements ZoomStretchHost {
  private content:HTMLElement|null=null;
  private labels:HTMLElement[]=[];
  private stretch:ZoomStretch|null=null;
  /** 打ち消している線と、打ち消す前の transform。 */
  private lines=new Map<HTMLElement,Saved>();
  /** 大きさを保っている文字と、書く前の style。 */
  private texts=new Map<HTMLElement,SavedText>();
  constructor(private readonly target:()=>ZoomStretchTarget) {}

  get active():boolean {return this.stretch!==null;}

  /** 名前欄の下を切る位置に使う送り量（伸び縮みの間は伸び縮みの中の座標、それ以外はそのまま）。 */
  edgeScroll(scrollLeft:number):number {
    return this.stretch?zoomStretchEdgeScroll(scrollLeft,this.target().gutter,this.stretch):scrollLeft;
  }

  apply(stretch:ZoomStretch,scrollLeft:number):void {
    const target=this.target(),content=target.content;
    if(!content)return;
    if(this.content!==content){this.reset();this.content=content;}
    // 名前欄は伸び縮みの始めに 1 回拾う（十数本）。間に新しく現れた欄は次の伸び縮みから。
    if(!this.stretch)this.labels=[...content.querySelectorAll<HTMLElement>(LABELS)];
    this.stretch=stretch;
    // 文字は書く前に拾って測る（線・中身の transform を書いた後に測ると、その場で見た目と配置の計算をやり直させる）。
    const texts=this.captureTexts(content);
    const scale=zoomStretchScale(stretch),clientWidth=content.parentElement?.clientWidth??0;
    // 書くのは見えている文字だけ（中身の層の中の文字を書き換えると、その分だけ中身を毎コマ描き直す。見えない数百の文字まで書くと重い）。
    // 見えていない文字は古い倍率のまま残るが、見えてくれば書き、外す時はすべて戻す。
    const visible=clientWidth>0?{from:(scrollLeft+target.gutter-stretch.shift-TEXT_MARGIN)/scale,to:(scrollLeft+clientWidth-stretch.shift+TEXT_MARGIN)/scale}:null;
    content.style.transformOrigin='0 0';
    content.style.transform=`matrix(${scale}, 0, 0, 1, ${stretch.shift}, 0)`;
    content.style.willChange='transform';
    const label=`translateX(${zoomStretchLabelShift(scrollLeft,stretch)}px) scaleX(${1/scale})`;
    for(const element of this.labels){element.style.transformOrigin='0 0';element.style.transform=label;}
    this.unscaleLines(content,scale,target);
    this.unscaleTexts(visible?texts.filter(element=>{const saved=this.texts.get(element)!;return saved.x===null||(saved.x<visible.to&&saved.x+saved.span>visible.from);}):texts,scale,target);
    target.edge(zoomStretchEdgeScroll(scrollLeft,target.gutter,stretch));
  }

  clear(scrollLeft:number):void {
    const had=this.stretch!==null;
    this.reset();
    if(had)this.target().edge(scrollLeft);
  }

  /** 線を拾い直し（つまみはポインターの下が変わる）、新しく入った線は元の transform を残して打ち消し、外れた線は元へ戻す。 */
  private unscaleLines(content:HTMLElement,scale:number,target:ZoomStretchTarget):void {
    const now=new Set(content.querySelectorAll<HTMLElement>(LINES));
    try{for(const element of content.querySelectorAll<HTMLElement>(LIVE_HANDLES))now.add(element);}catch{/* 疑似クラスを読めない環境（試験の DOM）では線だけ */}
    for(const [element,saved] of this.lines)if(!now.has(element)){this.restore(element,saved,target);this.lines.delete(element);}
    for(const element of now){
      let saved=this.lines.get(element);
      if(!saved){saved={transform:element.style.transform,origin:element.style.transformOrigin};this.lines.set(element,saved);}
      // 終わりのつまみはクリップの右端に付いているので、右端を基準に縮める。
      element.style.transformOrigin=element.classList.contains('native-trim-end')?'100% 0':'0 0';
      element.style.transform=`${saved.transform?`${saved.transform} `:''}scaleX(${1/scale})`;
      target.lineScale?.(element,scale);
    }
  }

  /**
   * 文字を拾い直し（描き直しで新しく現れる）、大きさを打ち消す。新しい文字は書く前にまとめて測る（書いた後に測ると、要素ごとに配置の計算を前倒しで強いる）。
   * CSS の transform（▼・印の translateX(-50%)）は計算値を残し、その外側で縮めるので、文字の中心・左端は元の位置に留まる。
   */
  private captureTexts(content:HTMLElement):HTMLElement[] {
    const now=[...content.querySelectorAll<HTMLElement>(TEXTS)],present=new Set(now);
    const target=this.target();
    for(const [element,saved] of this.texts)if(!present.has(element)){this.restoreText(element,saved,target);this.texts.delete(element);}
    for(const element of now){
      if(this.texts.has(element))continue;
      const name=element.classList.contains('native-clip-name'),computed=name?'':getComputedStyle(element).transform;
      this.texts.set(element,{transform:element.style.transform,origin:element.style.transformOrigin,name,
        base:element.style.transform||(computed&&computed!=='none'?computed:''),
        ...textBox(element)});
    }
    return now;
  }

  /** 文字の大きさを打ち消す。CSS の transform（▼・印の translateX(-50%)）は計算値を残し、その外側で縮めるので、文字の中心・左端は元の位置に留まる。 */
  private unscaleTexts(now:HTMLElement[],scale:number,target:ZoomStretchTarget):void {
    const unscale=`scaleX(${1/scale})`;
    for(const element of now){
      const saved=this.texts.get(element)!;
      element.style.transformOrigin='0 0';
      element.style.transform=saved.base?`${unscale} ${saved.base}`:unscale;
      // クリップ名は名前欄の下の切り取りの対象ではない（クリップの箱が切られる）。
      if(!saved.name)target.lineScale?.(element,scale);
    }
  }

  private restoreText(element:HTMLElement,saved:SavedText,target:ZoomStretchTarget):void {
    element.style.transform=saved.transform;element.style.transformOrigin=saved.origin;
    if(!saved.name)target.lineScale?.(element,null);
  }

  private restore(element:HTMLElement,saved:Saved,target:ZoomStretchTarget):void {
    element.style.transform=saved.transform;element.style.transformOrigin=saved.origin;
    target.lineScale?.(element,null);
  }

  private reset():void {
    this.stretch=null;
    if(this.lines.size||this.texts.size){
      const target=this.target();
      for(const [element,saved] of this.lines)this.restore(element,saved,target);this.lines.clear();
      for(const [element,saved] of this.texts)this.restoreText(element,saved,target);this.texts.clear();
    }
    if(this.content)for(const name of ['transform','transform-origin','will-change'])this.content.style.removeProperty(name);
    for(const element of this.labels){element.style.removeProperty('transform');element.style.removeProperty('transform-origin');}
    this.labels=[];
  }
}

/** 文字の中身の座標での左端と幅。クリップ名はクリップの箱（--tone-x・style の幅）、目盛り・▼は自分の --tone-x で数える。 */
function textBox(element:HTMLElement):{x:number|null;span:number} {
  const box=element.closest<HTMLElement>('[style*="--tone-x"]');
  const x=box?Number.parseFloat(box.style.getPropertyValue('--tone-x')):Number.NaN;
  if(!box||!Number.isFinite(x))return {x:null,span:0};
  const width=Number.parseFloat(box.style.width);
  return {x,span:Number.isFinite(width)&&box!==element?width:element.offsetWidth};
}
