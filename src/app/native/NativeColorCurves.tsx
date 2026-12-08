import {useRef, useState, type PointerEvent} from 'react';
import {CURVE_CHANNELS, IDENTITY_CURVE, MAX_CURVE_POINTS, curvePointAt, type ColorCurves, type CurveChannel, type CurvePoint} from '../../core/colorCurves';
import {NumberField} from './NativeInspectorFields';
import {NativeSegmented} from './NativeSegmented';

const LABELS: Record<CurveChannel, string> = {luma:'明るさ',red:'赤',green:'緑',blue:'青'};
const CHANNEL_ORDER = [CURVE_CHANNELS[3], ...CURVE_CHANNELS.slice(0,3)];
const CHANNEL_ITEMS = CHANNEL_ORDER.map(value=>({value,label:LABELS[value]}));
const roundWithin = (value:number, min:number, max:number) => Math.max(min,Math.min(max,Math.round(value)));
const pointsWithMove = (points:readonly CurvePoint[], index:number, point:CurvePoint) =>
  points.map((value,i) => i === index ? {
    x:i === 0 || i === points.length-1 ? value.x : roundWithin(point.x,points[i-1]!.x+1,points[i+1]!.x-1),
    y:roundWithin(point.y,0,100),
  } : value);

export function NativeColorCurves({curves, disabled, inline = false, onEdit}: {
  curves?: ColorCurves;
  disabled: boolean;
  inline?: boolean;
  onEdit(channel:CurveChannel, points:readonly CurvePoint[]): Promise<boolean>;
}) {
  const [channel,setChannel] = useState<CurveChannel>('luma');
  const [selected,setSelected] = useState(0);
  const [copied,setCopied]=useState<{channel:CurveChannel;points:readonly CurvePoint[]}|null>(null);
  const [draft,setDraft] = useState<readonly CurvePoint[] | null>(null);
  const drag = useRef<{pointer:number,index:number,points:readonly CurvePoint[]} | null>(null);
  const points = curves?.[channel] ?? IDENTITY_CURVE;
  const index = Math.min(selected,points.length-1);
  const openEnd = index > 0 && index < points.length-1;
  const display = draft ?? points;
  const pasteReason=!copied?'先にカーブをコピーしてください。':copied.channel===channel?'別のチャンネルを選んでください。':undefined;
  const path = Array.from({length:101},(_, x) => x + ',' + (100-curvePointAt(display,x))).join(' ');
  const commit = (next:readonly CurvePoint[]) => onEdit(channel,next);
  const chooseChannel = (next:CurveChannel) => {
    drag.current=null;
    setDraft(null);
    setChannel(next);
    setSelected(0);
  };
  const coordinates = (event:PointerEvent<SVGSVGElement>):CurvePoint => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {x:(event.clientX-bounds.left)*100/bounds.width,y:100-(event.clientY-bounds.top)*100/bounds.height};
  };
  const add = (point:CurvePoint) => {
    const x = roundWithin(point.x,1,99);
    const existing = points.findIndex(value=>value.x === x);
    if (existing >= 0) { setSelected(existing); return; }
    if (points.length >= MAX_CURVE_POINTS) return;
    const next = [...points,{x,y:roundWithin(point.y,0,100)}].sort((a,b)=>a.x-b.x);
    setSelected(next.findIndex(value=>value.x === x));
    void commit(next);
  };
  const addInterior = () => {
    let end = 1;
    for (let at=2;at<points.length;at++) if (points[at]!.x-points[at-1]!.x > points[end]!.x-points[end-1]!.x) end=at;
    const x = Math.round((points[end]!.x+points[end-1]!.x)/2);
    add({x,y:curvePointAt(points,x)});
  };
  const editor = <fieldset disabled={disabled} aria-label="色のカーブ">
      {inline?<NativeSegmented className="native-curve-channels" label="カーブのチャンネル" items={CHANNEL_ITEMS} value={channel} onChange={chooseChannel} disabled={disabled}/>
        :<label>チャンネル <select value={channel} onChange={event=>chooseChannel(event.target.value as CurveChannel)}>
        {CHANNEL_ORDER.map(value=><option key={value} value={value}>{LABELS[value]}</option>)}
      </select></label>}
      <svg className="native-color-curve-graph" viewBox="0 0 100 100" preserveAspectRatio={inline?'none':undefined}
        role="img" aria-label={LABELS[channel]+'のカーブ'}
        onPointerDown={event=>{
          if (disabled || event.button !== 0) return;
          const point = (event.target as Element).getAttribute('data-curve-point');
          if (point === null) { add(coordinates(event)); return; }
          const next = Number(point);
          setSelected(next);
          drag.current = {pointer:event.pointerId,index:next,points};
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event=>{
          const current = drag.current;
          if (current?.pointer === event.pointerId) setDraft(pointsWithMove(current.points,current.index,coordinates(event)));
        }}
        onPointerUp={event=>{
          if (drag.current?.pointer !== event.pointerId) return;
          const next = draft;
          drag.current = null;
          setDraft(null);
          if (next && !disabled) void commit(next);
        }}
        onLostPointerCapture={()=>{drag.current=null;setDraft(null);}}>
        <path d="M 25 0 V 100 M 50 0 V 100 M 75 0 V 100 M 0 25 H 100 M 0 50 H 100 M 0 75 H 100 M 0 100 L 100 0" />
        <polyline points={path} />
        {display.map((point,at)=>inline
          ? <rect key={at} x={point.x-1.5} y={97.5-point.y} width="3" height="5" data-curve-point={at} data-selected={at===index||undefined}/>
          : <circle key={at} cx={point.x} cy={100-point.y} r="3" data-curve-point={at} data-selected={at===index||undefined}/>)}
      </svg>
      {inline?<details className="native-curve-point-settings"><summary>点の設定</summary>{pointControls()}</details>:pointControls()}
    </fieldset>;
  function pointControls() {
    return <>
      <label>調整する点 <select value={index} onChange={event=>setSelected(Number(event.target.value))}>
        {points.map((point,at)=><option key={at} value={at}>{point.x} → {point.y}</option>)}
      </select></label>
      {openEnd && <NumberField key={channel+':x:'+index} label="入力（%）" value={points[index]!.x} min={points[index-1]!.x+1}
        max={points[index+1]!.x-1} onCommit={x=>commit(pointsWithMove(points,index,{...points[index]!,x}))}/>}
      <NumberField key={channel+':y:'+index} label="出力（%）" value={points[index]!.y} min={0} max={100}
        onCommit={y=>commit(pointsWithMove(points,index,{...points[index]!,y}))}/>
      <div className="native-property-actions">
        <button type="button" disabled={points.length>=MAX_CURVE_POINTS} onClick={addInterior}>点を足す</button>
        <button type="button" disabled={!openEnd} onClick={()=>{setSelected(index-1);void commit(points.filter((_,at)=>at!==index));}}>点を消す</button>
        <button type="button" onClick={()=>setCopied({channel,points:structuredClone(points)})}>カーブをコピー</button>
        <button type="button" disabled={!!pasteReason} aria-description={pasteReason} title={pasteReason??(copied?LABELS[copied.channel]+'のカーブを貼り付け':undefined)}
          onClick={()=>{if(copied&&!pasteReason)void commit(structuredClone(copied.points));}}>カーブを貼り付け</button>
      </div>
    </>;
  }
  return inline
    ? <section className="native-color-curves" data-setting="color" data-inline-curves><h3>カーブ</h3>{editor}</section>
    : <details className="native-color-curves"><summary>カーブ</summary>{editor}</details>;
}
