import {useCallback,useEffect,useLayoutEffect,useRef,useState,type RefObject} from 'react';
import {flushSync} from 'react-dom';
import {clampZoom,MIN_PX_PER_FRAME} from '../timeline/timelineGeometry';
import {edgeScrollFrameScale,edgeScrollVelocity,followScrollLeft,startZoomStretch,stretchZoom,wheelAction,zoomAnchoredScrollLeft,zoomStretchOutOfRange,
  zoomStretchScale,zoomStretchScrollLeft,ZOOM_SETTLE_MS,type ZoomStretch,type ZoomStretchViewport} from '../timeline/timelineScroll';
import type {ZoomStretchHost} from './zoomStretchView';
import {hoverEdgeScrollDelta} from './nativeEdgeScroll';
import {nativeFitZoom,nativeMinZoom} from './nativeFitZoom';
import {timelineMetrics} from './timelineLayout';

/** Harness の見出しの幅。仕上げタブの部品（NativeFinishCutTrack・NativeArchivedMedia）が読む（仕上げは常に Harness の見出し）。 */
export const NATIVE_TIMELINE_GUTTER=timelineMetrics('harness').labelWidth;
interface Options {
  scroller:RefObject<HTMLDivElement>;zoom:number;frame:number;playing:boolean;busy:boolean;
  /**
   * 再生中の今の位置（表示のコマ）。再生中は frame（React の確定の値）が止まったままで、再生ヘッドと追従は playheadDriver.ts が
   * 動かす（タイムラインを滑らかにする 段階 1-3）。拡大縮小の基準・再生を始めた時の追従はこちらを読む。無ければ frame。
   */
  liveFrame?:()=>number;
  projectId:string;documentId:string;mode?:string;
  /** 表示総フレーム（末尾 5 秒の余白を含まない）。fit ズームの分母。 */
  totalFrames:number;
  /** 見出しの幅（時間の領域の左端）。timelineMetrics(chrome).labelWidth（設計 §13-2）。 */
  gutter:number;
  /** true なら再生中の追従の基準を時間の領域（見出しを除いた幅）の 45% にする（追加の編集配置系。設計 §13-3）。既定 false＝Harness の今の基準（窓全体の 45%）。 */
  followTimeArea?:boolean;
  onZoomChange?:(zoom:number)=>void;
  dragging:boolean;
  /** ドラッグしていないときも端ホバーで送るか（再生追従中・ドラッグ中は呼び出し側が false にする）。 */
  hoverEdgeScroll:boolean;
  pointer():{x:number;y:number;moved:boolean}|null;
  onDragScroll():void;cancel():void;
  /**
   * Ctrl＋ホイール（トラックパッドのピンチ）の間、描き直さずに伸び縮みを書く先（zoomStretchView.ts）。ホイールが ZOOM_SETTLE_MS 来なければ
   * 確定する（タイムラインを滑らかにする 段階 1-6）。無い時・再生中は 1 回ごとにすぐズームする。
   */
  stretch?:ZoomStretchHost;
  /**
   * そのズームでの中身の幅（名前欄を含む・NativeTimeline の最小 800px も含む）。伸び縮みの間、確定の後の送れる幅をこれで数える
   * （画面に収まっている短いタイムラインでは要素の scrollWidth が画面の幅になり、倍率で伸ばすと無い送り幅ができて確定で跳ぶ）。
   */
  contentWidthAt?:(zoom:number)=>number;
}
/** 再生中の追従の送り量を書く（この hook の再生中の追従と、再生ヘッドを rAF で動かす playheadDriver.ts の両方が使う）。 */
export function followPlayheadScroll(element:HTMLElement,frame:number,zoom:number,gutter:number,followTimeArea:boolean|undefined):void {
  const next=followTimeArea
    ?followScrollLeft(frame*zoom,element.clientWidth-gutter,element.scrollWidth-gutter)
    :followScrollLeft(gutter+frame*zoom,element.clientWidth,element.scrollWidth);
  if(element.scrollLeft!==next)element.scrollLeft=next;
}
export interface NativeTimelineViewport {fitZoom():void;zoomAt(zoom:number, start:number, destination:number):void;minZoom:number}
const MODIFIER_KEYS=new Set(['Control','Meta','Shift','Alt']);
const viewportOf=(element:HTMLElement,gutter:number,contentWidthAt?:(zoom:number)=>number):ZoomStretchViewport=>({gutter,scrollLeft:element.scrollLeft,clientWidth:element.clientWidth,scrollWidth:element.scrollWidth,...(contentWidthAt?{contentWidthAt}:{})});
/** 伸び縮みの属性（測定・試験が伸び縮みの間を見分ける目印）。 */
const ZOOM_STRETCH_ATTRIBUTE='data-native-zoom-stretch';
const toolZoomScroll = new WeakMap<HTMLElement,{left:number;top:number}>();

export function isTimelineToolZoomScroll(event:Event):boolean {
  const element = event.target;
  if (event.type !== 'scroll' || !(element instanceof HTMLElement)) return false;
  const position = toolZoomScroll.get(element);
  return !!position && element.scrollLeft === position.left && element.scrollTop === position.top;
}

function setZoomScrollLeft(element:HTMLElement,left:number,toolStart?:number) {
  toolZoomScroll.delete(element);
  element.scrollLeft=left;
  if (toolStart !== undefined && toolStart !== element.scrollLeft) {
    toolZoomScroll.set(element,{left:element.scrollLeft,top:element.scrollTop});
  }
}

/** Only viewport pixels change here. Playback and persisted clip clocks stay owned by their existing APIs. */
export function useNativeTimelineViewport(options:Options):NativeTimelineViewport {
  const live=useRef(options),previous=useRef({zoom:options.zoom,frame:options.frame});
  const pending=useRef<{zoom:number;anchorContentX:number;viewportOffset:number;toolStart?:number}|null>(null);
  const hover=useRef<{x:number;y:number}|null>(null);
  // ループを起動するかどうかは state で決める。ref だけだと枠外へ出ても rAF が回り続け、
  // 毎フレーム getBoundingClientRect() を呼ぶ空転になる。
  const [hovering,setHovering]=useState(false);
  // 伸び縮み（段階 1-6）: stretch は指を動かしている間の値、shown は画面に伸び縮みを書いている先（確定の描き直しまで残る）。
  // scrollWidth は伸び縮みを始めた時の幅。伸び縮みの間は transform で中身の外形が変わり、要素の scrollWidth もその倍率ぶん変わるので読まない。
  const stretch=useRef<{state:ZoomStretch;timer:ReturnType<typeof setTimeout>|null;scrollWidth:number}|null>(null);
  const shown=useRef<ZoomStretchHost|null>(null);
  const unshow=(element:HTMLElement)=>{
    const host=shown.current;if(!host)return;
    shown.current=null;element.removeAttribute(ZOOM_STRETCH_ATTRIBUTE);host.clear(element.scrollLeft);
  };
  const settleOnPointer=useRef(()=>settle.current(true)).current;
  // キーの処理（キーのズーム・コマ送りなど）は伸び縮みを確定した倍率と配置で動かす。修飾キーだけ（Ctrl を押したままのホイール）では確定しない。
  const settleOnKey=useRef((event:KeyboardEvent)=>{if(!MODIFIER_KEYS.has(event.key))settle.current(true);}).current;
  const drop=()=>{
    const active=stretch.current;if(!active)return;
    stretch.current=null;if(active.timer!==null)clearTimeout(active.timer);
    window.removeEventListener('pointerdown',settleOnPointer,true);window.removeEventListener('keydown',settleOnKey,true);
  };
  /**
   * 伸び縮みを確定する: 見た目どおりの位置に並ぶズームと送り量を要求し、描き直し（下のズームの効果）の中で伸び縮みを外す。
   * sync は描き直しをその場で済ませる（次のホイール・押した操作が新しいズームの配置で動くように）。効果の中からは sync にしない。
   */
  const settle=useRef<(sync:boolean)=>void>(()=>{});
  settle.current=sync=>{
    const active=stretch.current;if(!active)return;
    drop();
    const current=live.current,element=current.scroller.current;
    if(!element){shown.current=null;return;}
    const state=active.state,view={...viewportOf(element,current.gutter,current.contentWidthAt),scrollWidth:active.scrollWidth};
    if(state.zoom===current.zoom||!current.onZoomChange){element.scrollLeft=zoomStretchScrollLeft(state,view);unshow(element);return;}
    // 名前欄の右端（時間の領域の左端）にある点を、見えている位置へ戻す（zoomStretchScrollLeft と同じ値になる）。
    const anchorContentX=view.scrollLeft+view.gutter;
    pending.current={zoom:state.zoom,anchorContentX,viewportOffset:zoomStretchScale(state)*anchorContentX+state.shift-view.scrollLeft};
    const change=current.onZoomChange;
    if(!sync){change(state.zoom);return;}
    flushSync(()=>change(state.zoom));
    // 持ち主がズームを受け取らなかった時は、伸び縮みを外して元の見た目へ戻す。
    unshow(element);
  };
  useEffect(()=>()=>{drop();},[]);// eslint-disable-line react-hooks/exhaustive-deps -- 外す時だけ
  useLayoutEffect(()=>{live.current=options;});
  useLayoutEffect(()=>{
    pending.current=null;previous.current={zoom:options.zoom,frame:options.frame};
    drop();const element=options.scroller.current;if(element)unshow(element);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 案件・文書・モードが変わった時だけ
  },[options.projectId,options.documentId,options.mode]);
  useLayoutEffect(()=>{
    const old=previous.current,element=options.scroller.current;
    previous.current={zoom:options.zoom,frame:options.frame};
    if(!element||old.zoom===options.zoom)return;
    // 伸び縮みの確定、またはほかの所（欄・全体表示・窓の大きさ）からのズーム。どちらも伸び縮みはここで終わる。
    const active=stretch.current;
    drop();
    const requested=pending.current;pending.current=null;
    const own=requested?.zoom===options.zoom;
    // 伸び縮みの途中にほかの所からズームが来た時は、先に伸び縮みを確定した（今見えている）倍率と送り量を基準にする。
    // 伸び縮みの前の倍率を基準にすると、見えている位置から伸び縮みの前の位置へ跳ぶ。
    const fromZoom=active&&!own?active.state.zoom:old.zoom;
    const left=active&&!own?zoomStretchScrollLeft(active.state,{...viewportOf(element,options.gutter,options.contentWidthAt),scrollWidth:active.scrollWidth}):element.scrollLeft;
    // 伸び縮みを外してから新しいズームの幅（scrollWidth）を読む。外す前は transform の倍率ぶん違う幅になり、端で止める位置がずれる。
    // 同じ描き直しの中なので見た目は跳ばない。名前欄の下の切り位置は、送り量を書いた後のスクロールの知らせで同じコマのうちに書き直る。
    unshow(element);
    // 再生中は確定の値が止まっているので、今の位置を基準にする（止まっている時は同じ値）。
    const content=options.gutter+(options.liveFrame?.()??old.frame)*fromZoom;
    const visible=content-left;
    const anchor=own?requested:{anchorContentX:content,viewportOffset:visible>=options.gutter&&visible<=element.clientWidth?visible:(element.clientWidth+options.gutter)/2};
    setZoomScrollLeft(element,zoomAnchoredScrollLeft({...anchor,ratio:options.zoom/fromZoom,gutter:options.gutter,clientWidth:element.clientWidth,scrollWidth:element.scrollWidth}),own?requested.toolStart:undefined);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- unshow・drop は ref だけを触る
  },[options.zoom,options.frame,options.scroller,options.gutter]);
  useLayoutEffect(()=>{
    // 再生を始めたら伸び縮みを確定する（再生中の追従は送り量を書くので、伸び縮みの前提＝送り量が止まっている、が崩れる）。
    if(options.playing)settle.current(false);
    const element=options.scroller.current;
    if(!element||!options.playing||options.busy)return;
    followPlayheadScroll(element,options.liveFrame?.()??options.frame,options.zoom,options.gutter,options.followTimeArea);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- liveFrame は描くたびに新しい関数。読むのは効果が走る時の今の値だけ
  },[options.frame,options.playing,options.busy,options.zoom,options.scroller,options.gutter,options.followTimeArea]);
  useEffect(()=>{
    const element=options.scroller.current;if(!element)return;
    const wheel=(event:WheelEvent)=>{
      const current=live.current,action=wheelAction(event);
      if(action.kind==='zoom'&&current.onZoomChange){
        event.preventDefault();if(current.busy||event.deltaY===0)return;
        current.cancel();
        const viewportOffset=event.clientX-element.getBoundingClientRect().left,host=current.stretch;
        if(!host||current.playing){
          // 1 回ごとにすぐズームする（伸び縮みの書き先が無い・再生中）。倍率はホイールの量に比例（wheelZoomFactor）。
          settle.current(true);
          const floor=nativeFitZoom(current.totalFrames,element.clientWidth,current.gutter);
          const next=Math.max(floor===null?0:Math.min(floor,current.zoom),clampZoom(current.zoom*action.factor));if(next===current.zoom)return;
          pending.current={zoom:next,anchorContentX:element.scrollLeft+viewportOffset,viewportOffset};
          current.onZoomChange(next);
          return;
        }
        // 指を動かしている間は描き直さず、伸び縮みだけを書く（ポインターの下の点が動かない）。
        const scrollWidth=stretch.current?.scrollWidth??element.scrollWidth;
        // 全体が収まる倍率（床）より小さくは縮めない（床の下は確定で引き上げられて跳ぶ）。
        const floor=nativeFitZoom(current.totalFrames,element.clientWidth,current.gutter);
        const view={...viewportOf(element,current.gutter,current.contentWidthAt),scrollWidth,...(floor===null?{}:{minZoom:floor})},before=stretch.current?.state??startZoomStretch(current.zoom);
        const state=stretchZoom(before,view.scrollLeft+viewportOffset,action.factor,view);
        if(!stretch.current){
          if(state===before)return;// 上限・下限で動かない
          stretch.current={state,timer:null,scrollWidth};
          window.addEventListener('pointerdown',settleOnPointer,true);window.addEventListener('keydown',settleOnKey,true);
        }else stretch.current.state=state;
        // 大きくなり過ぎたら止まる前でも確定する（次のホイールは新しいズームから伸び縮みする）。
        if(zoomStretchOutOfRange(state)){settle.current(true);return;}
        host.apply(state,view.scrollLeft);shown.current=host;element.setAttribute(ZOOM_STRETCH_ATTRIBUTE,'');
        const active=stretch.current;
        if(active.timer!==null)clearTimeout(active.timer);
        active.timer=setTimeout(()=>settle.current(true),ZOOM_SETTLE_MS);
      }else if(action.kind==='pan'){
        event.preventDefault();element.scrollLeft=Math.max(0,Math.min(element.scrollWidth-element.clientWidth,element.scrollLeft+action.dx));
        current.onDragScroll();
      }
    };
    const scroll=()=>{
      // Capture listeners can read the programmatic position for this notification only.
      toolZoomScroll.delete(element);
      // 伸び縮みの間に送られた（ピンチと同時の横送り）時は、名前欄の打ち消しと切る位置を今の送り量で書き直す。
      const active=stretch.current;if(active&&shown.current)shown.current.apply(active.state,element.scrollLeft);
      live.current.onDragScroll();
    };
    const enter=(event:PointerEvent)=>{hover.current={x:event.clientX,y:event.clientY};setHovering(true);};
    const leave=()=>{hover.current=null;setHovering(false);};
    element.addEventListener('wheel',wheel,{passive:false});element.addEventListener('scroll',scroll,{passive:true});
    element.addEventListener('pointermove',enter,{passive:true});element.addEventListener('pointerleave',leave,{passive:true});
    return()=>{toolZoomScroll.delete(element);element.removeEventListener('wheel',wheel);element.removeEventListener('scroll',scroll);
      element.removeEventListener('pointermove',enter);element.removeEventListener('pointerleave',leave);};
  },[options.scroller]);
  // ドラッグを離した直後は、最後のホバー位置で走り続けないよう捨てる（右端で離して止まらない対策）。
  // 次の pointermove で入り直すまでホバー端は起動しない。
  useEffect(()=>{
    if(!options.dragging)return;
    return()=>{hover.current=null;setHovering(false);};
  },[options.dragging]);
  useEffect(()=>{
    if(!options.dragging&&!(options.hoverEdgeScroll&&hovering))return;
    let handle=0,previousTime:number|null=null;
    const tick=(timestamp:number)=>{
      const current=live.current,element=current.scroller.current;
      if(!element){handle=requestAnimationFrame(tick);return;}
      const dt=previousTime===null?null:timestamp-previousTime;previousTime=timestamp;
      const point=current.pointer(),bounds=element.getBoundingClientRect();
      let speed=0;
      if(current.dragging&&point){
        // ドラッグ中は掴んだ位置を追いかける。枠の上下外でも横は送り続ける（従来どおり）。
        if(point.moved&&!current.playing&&!current.busy&&point.y>=bounds.top&&point.y<=bounds.bottom)
          speed=edgeScrollVelocity(point.x,bounds.left+current.gutter,bounds.right)*edgeScrollFrameScale(dt);
      }else if(current.hoverEdgeScroll&&hover.current&&!current.playing&&!current.busy){
        speed=hoverEdgeScrollDelta({pointerX:hover.current.x,pointerY:hover.current.y,rect:bounds,gutter:current.gutter,dtMs:dt});
      }
      if(speed){
        const next=Math.max(0,Math.min(Math.max(0,element.scrollWidth-element.clientWidth),element.scrollLeft+speed));
        if(next!==element.scrollLeft){element.scrollLeft=next;current.onDragScroll();}
      }
      handle=requestAnimationFrame(tick);
    };
    handle=requestAnimationFrame(tick);
    return()=>cancelAnimationFrame(handle);
  },[options.dragging,options.hoverEdgeScroll,hovering]);
  const [minZoom,setMinZoom]=useState(MIN_PX_PER_FRAME);
  const fitted=useRef('');
  const lastGutter=useRef(options.gutter);
  const fitZoom=useCallback(()=>{
    const current=live.current,element=current.scroller.current;if(!element)return;
    const next=nativeFitZoom(current.totalFrames,element.clientWidth,current.gutter);
    if(next!==null&&next!==current.zoom)current.onZoomChange?.(next);
  },[]);
  // スライダーの床（minZoom の表示）は totalFrames や幅が変わるたびに更新する。ここではズームには
  // 触れない — 触れると、案件を短くする編集（例: 延長ドラッグの undo）のたびにユーザーが選んだズームが
  // 無言で全体表示へ引き戻されてしまう（T9 で発覚: ghost-loop-extension の undo 直後、totalFrames が
  // 縮んだだけで long-loop-scroll のズームが 8→12 へ勝手に戻り、幅の期待値が壊れた）。
  useLayoutEffect(()=>{
    const element=options.scroller.current;if(!element)return;
    const floor=nativeFitZoom(options.totalFrames,element.clientWidth,options.gutter);if(floor===null)return;
    const sliderFloor=nativeMinZoom(options.totalFrames,element.clientWidth,options.gutter)??floor;
    setMinZoom(previous=>previous===sliderFloor?previous:sliderFloor);
  },[options.scroller,options.totalFrames,options.gutter]);
  // ズームを実際に動かすのはここだけ: (1) 案件を開いた直後（プロジェクト/ドキュメント/モードが変わった
  // 直後）に一度だけ全体表示へ合わせる、(2) 本物のビューポートのリサイズで今のズームが床より下がったら
  // 引き上げる。ResizeObserver はプロジェクト/ドキュメント/モードが変わった時だけ張り直す — totalFrames
  // の変化のたびに張り直すと、observe() 直後にブラウザが送る「現在サイズの初回通知」が編集のたびの
  // 偽リサイズ扱いになり、上と同じ問題を resize 経路からも起こしてしまう。
  // 見出しの幅（見た目の種類）が変わった時も張り直す（設計 §13-2）。全体表示へは戻さず、床より下の時だけ引き上げる。scrollLeft は触らない＝左端の時刻を保つ。
  useLayoutEffect(()=>{
    const element=options.scroller.current;if(!element)return;
    // 見出しの幅が変わった実行だけ「配置の切り替え」。最初の evaluate()（同期呼び出し）にだけ効かせる。
    const switched=lastGutter.current!==options.gutter;lastGutter.current=options.gutter;
    const evaluate=(fromSwitch=false)=>{
      const target=options.scroller.current;if(!target)return;
      const current=live.current,floor=nativeFitZoom(current.totalFrames,target.clientWidth,current.gutter);
      if(floor===null)return;
      const sliderFloor=nativeMinZoom(current.totalFrames,target.clientWidth,current.gutter)??floor;
      setMinZoom(previous=>previous===sliderFloor?previous:sliderFloor);
      const key=`${current.projectId}:${current.documentId}:${current.mode??''}`,firstFit=fitted.current!==key;
      if(firstFit)fitted.current=key;
      if((firstFit||current.zoom<floor)&&floor!==current.zoom){
        // 配置の切り替えで床へ引き上げる時は、左端に見えている時刻を保つ（左端＝scrollLeft/zoom フレーム）。
        // 要求元の指定が無いと再生位置基準で scrollLeft が決め直され、表示位置が飛ぶ。
        if(fromSwitch&&!firstFit)pending.current={zoom:floor,anchorContentX:current.gutter+target.scrollLeft,viewportOffset:current.gutter};
        current.onZoomChange?.(floor);
      }
    };
    const observer=new ResizeObserver(()=>evaluate());observer.observe(element);evaluate(switched);
    return()=>observer.disconnect();
  },[options.scroller,options.projectId,options.documentId,options.mode,options.gutter]);
  const zoomAt=useCallback((zoom:number,start:number,destination:number)=>{
    const current=live.current,element=current.scroller.current;
    if(!element||!current.onZoomChange)return;
    const toolStart=element.scrollLeft;
    const anchor={anchorContentX:toolStart+start,viewportOffset:destination};
    if(zoom===current.zoom){
      setZoomScrollLeft(element,zoomAnchoredScrollLeft({...anchor,ratio:1,gutter:current.gutter,clientWidth:element.clientWidth,scrollWidth:element.scrollWidth}),toolStart);
      return;
    }
    pending.current={zoom,...anchor,toolStart};
    current.onZoomChange(zoom);
  },[]);
  return {fitZoom,zoomAt,minZoom};
}
