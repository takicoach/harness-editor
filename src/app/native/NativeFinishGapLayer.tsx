import {Fragment,useEffect,useLayoutEffect,useMemo,useRef,useState,type KeyboardEvent,type PointerEvent} from 'react';
import type {SequenceCommand} from '../../core/sequence/commands';
import {finishCutBands,finishGapTraces,type FinishCutBands,type FinishGap} from '../../core/sequence/finishCutBands';
import type {SequenceDocument} from '../../core/sequence/model';
import type {RunEnd} from './useNativeSession';
import {NATIVE_TIMELINE_GUTTER} from './useNativeTimelineViewport';
import {isEscape} from './keyboard';
import {findFinishGap,finishGapEdgeRange,finishGapKey,planFinishGapClose,planFinishGapTrim,type FinishGapEdge} from './finishGapPlans';

export type FinishCommandSender=(command:SequenceCommand,expected:{documentId:string;revision:number})=>Promise<boolean>;
/** 断り・失敗の知らせの出し先（NativeTimeline の画面に固定された知らせ moveNotice）。show('') は操作の始まりの片付けで、タイムラインの操作と同じく
 * 出ている知らせを消す。drop(text) は、まだ text が出ている時だけそれを消す（ほかの知らせは消さない）。 */
export interface FinishGapNotice {show(text:string):void;drop(text:string):void}
export interface NativeFinishGapLayerProps {
  document:SequenceDocument;bands:FinishCutBands;zoom:number;busy:boolean;
  /** 完成のコマ → 表示のコマ（仕上げの赤い帯で右へずれた分を含む）。NativeTimeline の displayFrame を渡す。 */
  toDisplay(frame:number,bias:'before'|'after'):number;
  onCommand:FinishCommandSender;prepare?():Promise<boolean>;readDocument?():SequenceDocument|null;runEnd?():RunEnd;onWorking?(working:boolean):void;
  /** 層の中には知らせの箱を出さない（クリップと端を覆わず、横に送っても見える所へ）。最終レビュー Important 1。 */
  notice?:FinishGapNotice;
}
type Made=SequenceCommand|{notice:string};
interface Drag {key:string;edge:FinishGapEdge;pointerId:number;capture:HTMLElement;x0:number;at0:number;at:number;min:number;max:number;revision:number;zoom:number}
type EdgeRange=NonNullable<ReturnType<typeof finishGapEdgeRange>>;
/** 端の当たりの最大の幅（px）。赤がこれより狭いと、指では端を掴ませずキーボードだけにする（クリップの端の当たりを奪わない）。 */
const EDGE_HIT=8;
/** 「詰める」ボタンの幅の目安（px。実画面の測り値はレポート）。灰色がこれより狭いと、ボタンは右の赤の端・右のクリップの当たりを覆うので、マウスの当たりから外す（キーボードと読み上げでは届く）。 */
const CLOSE_FIT=56;

/** 設計 §4.2・§4.3・§4.6: 帯の段の空きの中の赤・灰色・端・詰める・詰めた空きの印。送るのは実文書から作り直した
 * trim・ripple-delete・restore-cut だけ（空きの鍵・ゴーストは命令にも画面の状態の保存にも入れない）。 */
export function NativeFinishGapLayer(props:NativeFinishGapLayerProps){
  const latest=useRef(props);latest.current=props;
  const pending=useRef<Promise<boolean>|null>(null),owner=useRef({}),mounted=useRef(true),drag=useRef<Drag|null>(null);
  const [ghost,setGhost]=useState<{key:string;edge:FinishGapEdge;at:number}|null>(null),[working,setWorking]=useState(false);
  /** 層が出した知らせ（まだ出ていれば）と、層の操作自身が起こした版（準備の書き込み）。 */
  const shown=useRef(''),ownRevision=useRef<number|null>(null);
  const say=(text:string)=>{shown.current=text;latest.current.notice?.show(text);};
  /** 操作の始まり: タイムラインの操作と同じく、出ている知らせを片付ける。 */
  const hush=()=>{shown.current='';latest.current.notice?.show('');};
  /** 自分の知らせだけを片付ける（ほかの知らせは残す）。 */
  const dropOwn=()=>{const text=shown.current;if(!text)return;shown.current='';latest.current.notice?.drop(text);};
  // 層が消える時（仕上げタブを離れる）は、自分の知らせを残さない
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;dropOwn();};},[]);
  // 文書・倍率・忙しさが変わったらドラッグをやめる（古い位置で送らない）
  useLayoutEffect(()=>{drag.current=null;setGhost(null);},[props.document.id,props.document.revision,props.zoom,props.busy]);
  useLayoutEffect(()=>{const was=!!pending.current;owner.current={};pending.current=null;setWorking(false);dropOwn();if(was)latest.current.onWorking?.(false);},[props.document.id]);
  // 断られた時の知らせは、文書がほかから変わったら消す（次の操作でも消す。begin・keyDown・send）。送り中と、準備の書き込みが進めた版では消さない（最終レビュー Minor 1）
  useLayoutEffect(()=>{if(!pending.current&&props.document.revision!==ownRevision.current)dropOwn();},[props.document.revision]);
  // 引いている最中の Esc・窓を離れる事は、焦点がどこにあっても受ける（NativeFinishCutTrack の端引きと同じく window で。変換中の Esc は isEscape で除く）
  useEffect(()=>{
    const key=(e:globalThis.KeyboardEvent)=>{if(drag.current&&isEscape(e)){e.preventDefault();e.stopPropagation();handlers.current.cancelDrag();}};
    const blur=()=>handlers.current.cancelDrag();
    window.addEventListener('keydown',key,true);window.addEventListener('blur',blur);
    return()=>{window.removeEventListener('keydown',key,true);window.removeEventListener('blur',blur);};
  },[]);
  // 端の範囲は文書と帯が同じなら使い回す（再生中はコマごとに描き直されるが、そのたびに計算しない）
  const ranges=useMemo(()=>new Map(props.bands.gaps.map(gap=>[finishGapKey(gap),{left:finishGapEdgeRange(props.document,gap,'left'),right:finishGapEdgeRange(props.document,gap,'right')}] as const)),[props.document,props.bands]);
  const disabled=props.busy||working;
  const x=(frame:number,bias:'before'|'after'='after')=>NATIVE_TIMELINE_GUTTER+props.toDisplay(frame,bias)*props.zoom;
  const span=(start:number,end:number)=>({left:x(start,'after'),width:Math.max(1,(props.toDisplay(end,'before')-props.toDisplay(start,'after'))*props.zoom)});

  /** 命令づくり（Error を投げる事がある）は、操作のハンドラから呼ぶここだけで行い、投げた文はタイムラインの知らせに出す。描画中には呼ばない。 */
  function send(make:(doc:SequenceDocument,bands:FinishCutBands)=>Made):Promise<boolean>{
    const p=latest.current;if(p.busy||pending.current)return Promise.resolve(false);
    const documentId=p.document.id,token=owner.current;
    let first:Made;
    try{first=make(p.document,p.bands);}catch(cause){say(cause instanceof Error?cause.message:String(cause));return Promise.resolve(false);}
    if('notice' in first){say(first.notice);return Promise.resolve(false);}
    setWorking(true);hush();p.onWorking?.(true);
    let said=false;
    const tell=(text:string)=>{if(mounted.current&&owner.current===token){said=true;say(text);}};
    const operation=Promise.resolve().then(async()=>{
      if(p.prepare&&!await p.prepare())return false;
      const current=latest.current,doc=current.readDocument?current.readDocument():current.document;
      if(!mounted.current||owner.current!==token||!doc||doc.id!==documentId)return false;
      // 準備の書き込み（入力中の字幕・数値）で版が進んでいても、命令はこの文書から作り直すので、この版で送る（黙って戻らない。最終レビュー Minor 1）
      ownRevision.current=doc.revision;
      const again=make(doc,finishCutBands(doc,current.bands.trackId));
      if('notice' in again){tell(again.notice);return false;}
      return await current.onCommand(again,{documentId,revision:doc.revision});
    }).catch(cause=>{tell(cause instanceof Error?cause.message:String(cause));return false;})
      .then(ok=>{if(!ok&&!said&&!latest.current.runEnd?.())tell('空きを直せませんでした。範囲を確かめてもう一度お試しください。');return ok;})
      .finally(()=>{if(pending.current===operation)pending.current=null;if(mounted.current&&owner.current===token){setWorking(false);latest.current.onWorking?.(false);}});
    pending.current=operation;return operation;
  }
  const gapIn=(bands:FinishCutBands,key:string):FinishGap=>{const gap=findFinishGap(bands,key);if(!gap)throw new Error('空きが変わりました。選び直してください');return gap;};
  const trim=(key:string,edge:FinishGapEdge,frame:number)=>send((doc,bands)=>planFinishGapTrim(doc,gapIn(bands,key),edge,frame));
  const close=(key:string)=>send((doc,bands)=>{const plan=planFinishGapClose(doc,gapIn(bands,key));return 'notice' in plan?plan:plan.command;});
  const reopen=(entryId:string)=>send(doc=>{
    if(!finishGapTraces(doc).some(trace=>trace.entryId===entryId&&trace.frame!==null))throw new Error('詰めた空きの位置が変わりました。選び直してください');
    return {type:'restore-cut',entryId};
  });
  const cancelDrag=()=>{const d=drag.current;drag.current=null;setGhost(null);if(d)try{if(d.capture.hasPointerCapture(d.pointerId))d.capture.releasePointerCapture(d.pointerId);}catch{/* 外れた要素 */}};
  const handlers=useRef({cancelDrag});handlers.current={cancelDrag};

  function keyDown(e:KeyboardEvent<HTMLDivElement>,key:string,edge:FinishGapEdge){
    if(isEscape(e.nativeEvent)){if(drag.current){e.preventDefault();e.stopPropagation();cancelDrag();}return;}
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
    e.preventDefault();e.stopPropagation();
    const p=latest.current,gap=findFinishGap(p.bands,key),range=gap&&finishGapEdgeRange(p.document,gap,edge);
    if(!range||p.busy||pending.current)return;
    hush();
    // Home／End は赤の端のうち引ける範囲に収まる所（隣のクリップの手前まで）へ飛ぶ
    const target=e.key==='Home'?Math.max(range.min,range.redStart):e.key==='End'?Math.min(range.max,range.redEnd):range.at+(e.key==='ArrowLeft'?-1:1);
    if(target===range.at||target<range.min||target>range.max)return;
    void trim(key,edge,target);
  }
  function begin(e:PointerEvent<HTMLDivElement>,key:string,edge:FinishGapEdge){
    const p=latest.current,gap=findFinishGap(p.bands,key),range=gap&&finishGapEdgeRange(p.document,gap,edge);
    if(e.button!==0||p.busy||pending.current||!range)return;
    e.preventDefault();e.stopPropagation();hush();
    try{e.currentTarget.setPointerCapture(e.pointerId);}catch{/* 押し続けの間はこの要素が受ける */}
    drag.current={key,edge,pointerId:e.pointerId,capture:e.currentTarget,x0:e.clientX,at0:range.at,at:range.at,min:range.min,max:range.max,revision:p.document.revision,zoom:p.zoom};
  }
  function move(e:PointerEvent<HTMLDivElement>){
    const d=drag.current;if(!d||e.pointerId!==d.pointerId)return;
    // 空きとクリップの中には帯が無いので、表示のコマの差＝完成のコマの差
    d.at=Math.max(d.min,Math.min(d.max,d.at0+Math.round((e.clientX-d.x0)/d.zoom)));
    setGhost(d.at===d.at0?null:{key:d.key,edge:d.edge,at:d.at});
  }
  function end(e:PointerEvent<HTMLDivElement>){
    const d=drag.current;if(!d||e.pointerId!==d.pointerId)return;
    move(e);cancelDrag();
    if(d.revision!==latest.current.document.revision||d.at===d.at0)return;
    void trim(d.key,d.edge,d.at);
  }

  const several=props.bands.gaps.length>1,severalTraces=props.bands.traces.filter(trace=>trace.frame!==null).length>1;
  const px=(start:number,end:number)=>(props.toDisplay(end,'before')-props.toDisplay(start,'after'))*props.zoom;
  /** 段 2 では詰めても残りの素材は出ない（差し込む赤は段 3）ので、入りきらない事だけを言う（最終レビュー Minor 2）。 */
  const fits=(frames:number)=>`ほか ${frames} コマの素材は、この空きに入りきりません`;
  return <div className="native-finish-gap-layer" aria-label="空きと使われなかった素材" aria-busy={disabled}>
    {props.bands.gaps.map((gap,index)=>{const key=finishGapKey(gap),edges=ranges.get(key)??{left:null,right:null},nth=several?`（${index+1} か所目の空き）`:'';
      const moving=ghost&&ghost.key===key?ghost:null,movingRange=moving&&edges[moving.edge];
      /** 引いている最中、動かしている端の赤はその端までに伸び縮みする（帯の端引きと同じ見せ方）。 */
      const shown=(red:{start:number;end:number}):{start:number;end:number}=>!moving||!movingRange||movingRange.redStart!==red.start||movingRange.redEnd!==red.end?red
        :moving.edge==='left'?{start:moving.at,end:red.end}:{start:red.start,end:moving.at};
      /** 1 つの赤を何個の端が分けるか（同じ流れの空き全体の赤は、左右の端が 1 つの赤を分ける）。 */
      const sharing=(range:EdgeRange)=>(['left','right'] as const).filter(e=>edges[e]?.redStart===range.redStart&&edges[e]?.redEnd===range.redEnd).length;
      return <Fragment key={key}>
      {gap.reds.map(red=>{const at=shown(red);if(at.end<=at.start)return null;
        return <div key={`red-${red.start}`} className={`native-finish-gap-red${at!==red?' is-preview':''}`} data-gap-red={key} style={span(at.start,at.end)}
          title={`使われなかった素材 ${red.end-red.start} コマ（端を引いて戻せます）${gap.hiddenFrames?`。${fits(gap.hiddenFrames)}`:''}`}>
          {gap.hiddenFrames>0&&<span>{fits(gap.hiddenFrames)}</span>}</div>;})}
      {/* クリップが赤の中へ伸びる分（離すとこうなる）。縮める時は上の赤がクリップの尻へ広がる */}
      {moving&&movingRange&&(moving.edge==='left'?moving.at>movingRange.at:moving.at<movingRange.at)&&<div className={`native-finish-gap-preview is-${moving.edge}`} aria-hidden="true"
        style={moving.edge==='left'?span(movingRange.at,moving.at):span(moving.at,movingRange.at)}/>}
      {gap.grays.map(gray=><div key={`gray-${gray.start}`} className="native-finish-gap-empty" data-gap-empty={key} style={span(gray.start,gray.end)} title="空き（書き出すと黒い画面）"><span>空き（書き出すと黒い画面）</span></div>)}
      {gap.grays.length>0&&<button type="button" className={`native-finish-gap-close${px(gap.grays[0]!.start,gap.grays[0]!.end)<CLOSE_FIT?' is-keyboard-only':''}`} data-gap-close={key} disabled={disabled} style={{left:x(gap.grays[0]!.start)}}
        aria-label={several?`詰める${nth}`:undefined} onClick={()=>void close(key)}>詰める</button>}
      {(['left','right'] as const).map(edge=>{
        const range=edges[edge];if(!range)return null;
        const at=moving&&moving.edge===edge?moving.at:range.at;
        // 当たりは赤の側だけに置く（左の端は端から右へ、右の端は端から左へ）。クリップの端の当たり .native-trim と重ねない。
        const red=px(range.redStart,range.redEnd),width=Math.min(EDGE_HIT,red/sharing(range)),pointer=red>=EDGE_HIT;
        return <div key={edge} role="slider" tabIndex={disabled?-1:0} aria-disabled={disabled} aria-label={`${edge==='left'?'空きの左の端':'空きの右の端'}${nth}`}
          aria-valuemin={range.min} aria-valuemax={range.max} aria-valuenow={at} data-gap-handle={key}
          className={`native-finish-gap-handle is-${edge}${pointer?'':' is-keyboard-only'}${moving&&moving.edge===edge?' is-dragging':''}`}
          style={{left:edge==='left'?x(at):x(at)-width,width}} onPointerDown={e=>begin(e,key,edge)} onPointerMove={move} onPointerUp={end} onPointerCancel={cancelDrag}
          onLostPointerCapture={e=>{if(e.pointerId===drag.current?.pointerId)cancelDrag();}} onKeyDown={e=>keyDown(e,key,edge)}/>;
      })}
    </Fragment>;})}
    {/* 設計 §4.3: 詰めた跡は幅 0 の印。境目に立つ細い線（当たりなし）と、段の下端（クリップの下の余白 5px）の小さなつまみ。押せるのはつまみと、焦点を当てて Enter */}
    {props.bands.traces.filter(trace=>trace.frame!==null).map((trace,index)=>{
      const name=`詰めた空き ${trace.durationFrames} コマ（${severalTraces?`${index+1} か所目・`:''}押すと開け直す）`,left=x(trace.frame!,'before');
      return <Fragment key={trace.entryId}>
        <button type="button" className="native-finish-gap-trace" data-gap-trace={trace.entryId} disabled={disabled} style={{left}} aria-label={name} title={name} onClick={()=>void reopen(trace.entryId)}/>
        <span className="native-finish-gap-trace-line" aria-hidden="true" style={{left}}/>
      </Fragment>;})}
  </div>;
}
