import type { ReactNode } from 'react';
import { clipEnd, type SequenceClip, type VolumePoint } from '../../../core/sequence/model';
import { volumeClockAt, volumeMultiplier, volumePointFrame } from '../../../core/sequence/audioVolumeCurve';
import type { ClipRowHandlers, NativeTimelineClipRowProps } from '../NativeTimelineClipRow';
import type { TrackVolumeProps } from '../availableTrackTimelineDecorations';
import { changeVolumeCurve, formatVolumeDb, VOLUME_LINE_GRAB, volumeTopInClip } from '../volumeLine';

export function renderTrackTimelineNotice({ labelWidth, editNotice }: { labelWidth: number; editNotice: string }) {
  return <span role="status" className="native-ptl-notice" style={{display:'inline-block',verticalAlign:'top',marginLeft:labelWidth,maxWidth:`calc(100% - ${labelWidth}px)`,boxSizing:'border-box',whiteSpace:'normal'}}>{editNotice}</span>;
}

export function renderTrackRulerTimecode({ text }: { text: ReactNode }) {
  // data-live-timecode: 再生中に描き直すのはこの文字だけ（測定 scripts/timeline-frame-perf.ts が確定の内訳で見分ける）。
  return <div className="native-track-label native-ruler-label native-ptl-corner" onPointerDown={event=>event.stopPropagation()}><div className="native-ptl-timecode" aria-hidden="true" data-live-timecode="">{text}</div></div>;
}

export function renderTrackKindGap({ height }: { height: number }) {
  return <div key="native-ptl-kind-gap" className="native-ptl-kind-gap" aria-hidden="true" style={{height}}/>;
}

export function renderTrackLockStripes({ labelWidth }: { labelWidth: number }) {
  return <i className="native-ptl-lock-stripes" aria-hidden="true" style={{left:labelWidth}}/>;
}

export function renderTrackInOutRow({ trackId, top, height }: { trackId: string; top?: number; height?: number }) {
  return <i key={trackId} className="native-inout-row" data-native-inout-track={trackId} style={{top,height}}/>;
}

const volumeStroke = <i />;

/** 音量線は帯の中央にあり、読み上げはインスペクターの「音量（dB）」で行う。 */
export function renderTrackVolume(p: TrackVolumeProps) {
  const { clip, handlers } = p;
  const audio = clip.content.kind === 'audio' ? clip.content : null;
  const curve=p.volumePoint&&audio?changeVolumeCurve(audio.volumeCurve??[],p.volumePoint.removeAt,p.volumePoint.value):audio?.volumeCurve;
  return curve?.length&&audio&&p.volumeRowHeight!==undefined
      ? <VolumeEnvelope clip={clip} points={curve} base={audio.settings.gainDb} rowHeight={p.volumeRowHeight} pixels={p.pixels}
          canEdit={!!p.volumeGrab} handlers={handlers} dragged={p.volumePoint}/>
      : p.volumeTop !== undefined && <div className="native-ptl-volume" aria-hidden="true" data-volume-grab={p.volumeGrab ? 'true' : undefined} style={{ top: p.volumeTop - VOLUME_LINE_GRAB }}
      onPointerDown={p.volumeGrab ? event => { event.stopPropagation(); handlers.volumeDown(event, clip); } : undefined}>{volumeStroke}</div>;
}

function VolumeEnvelope({clip,points,base,rowHeight,pixels,canEdit,handlers,dragged}:{
  clip:SequenceClip;points:readonly VolumePoint[];base:number;rowHeight:number;pixels:number;canEdit:boolean;handlers:ClipRowHandlers;
  dragged?:NativeTimelineClipRowProps['volumePoint'];
}){
  const height=(db:number)=>volumeTopInClip(db,rowHeight)??0;
  const db=(level:number)=>base+20*Math.log10(level);
  const visible=points.map(point=>({...point,x:(volumePointFrame(clip,point.at)-clip.startFrame)*pixels,y:height(db(point.level))}))
    .filter(point=>point.x>=0&&point.x<clip.durationFrames*pixels);
  const coordinates=[{x:0,y:height(db(volumeMultiplier(points,volumeClockAt(clip,clip.startFrame))))},...visible,
    {x:clip.durationFrames*pixels,y:height(db(volumeMultiplier(points,volumeClockAt(clip,clipEnd(clip)-1))))}];
  const samples=coordinates.flatMap((point,index)=>{
    const next=coordinates[index+1], mode='interpolation' in point?point.interpolation:undefined;
    if(!next||!mode||mode==='linear')return [point];
    if(mode==='hold')return [point,{x:next.x,y:point.y}];
    const steps=Math.min(8,Math.max(1,Math.ceil((next.x-point.x)/6)));
    return [point,...Array.from({length:steps-1},(_,i)=>{
      const x=point.x+(i+1)*(next.x-point.x)/steps;
      return {x,y:height(db(volumeMultiplier(points,volumeClockAt(clip,clip.startFrame+x/pixels))))};
    })];
  });
  return <>
    {samples.slice(1).map((end,i)=>{
      const start=samples[i]!,dx=end.x-start.x,dy=end.y-start.y;
      if(dx===0&&dy===0)return null;
      return <div key={i} className="native-ptl-volume-segment" aria-hidden="true" data-volume-grab={canEdit?'true':undefined}
        style={{left:start.x,top:start.y-VOLUME_LINE_GRAB,width:Math.hypot(dx,dy),transform:`rotate(${Math.atan2(dy,dx)}rad)`}}
        onPointerDown={canEdit?event=>{event.stopPropagation();handlers.volumeDown(event,clip);}:undefined}><i/></div>;
    })}
    {visible.map(point=><button key={point.at===dragged?.value.at?(dragged.removeAt??point.at):point.at} type="button" className="native-ptl-volume-point"
      data-native-volume-point={point.at} aria-haspopup="menu" aria-label={`音量の点 ${formatVolumeDb(db(point.level))}`} title="ドラッグで移動。右クリックで補間を変更。Delete または Option＋クリックで削除"
      disabled={!canEdit} style={{left:point.x,top:point.y}}
      onPointerDown={event=>{event.stopPropagation();handlers.volumeDown(event,clip,point.at);}}
      onKeyDown={event=>{event.stopPropagation();if(event.key==='Delete'||event.key==='Backspace'){event.preventDefault();handlers.removeVolumePoint?.(clip,point.at);}}}/>)}
  </>;
}
