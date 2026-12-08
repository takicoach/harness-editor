import { useEffect, useRef, useState } from 'react';
import { isMediaContent, type SequenceClip } from '../../core/sequence/model';
import { nativeSpeedRate } from '../../core/sequence/speedCommandValidation';
import type { SetMediaRamp } from '../../core/sequence/mediaPlaybackEdit';
import { divideTime, rational, rationalFromDecimal, timeNumber } from '../../core/sequence/time';
import { useFocusTrap } from '../useFocusTrap';
import { isEscape } from './keyboard';
import { normalizeTrackNumber } from './NativeInspectorFields';

function initialPoints(clip:SequenceClip) {
  if(!isMediaContent(clip.content))throw new Error('映像か音声が必要です');
  const ramp=clip.content.rateRamp,reverse=clip.content.direction==='reverse';
  const start=ramp?(reverse?ramp.end:ramp.start):clip.content.rate;
  const end=ramp?(reverse?ramp.start:ramp.end):clip.content.rate;
  const first=ramp?(reverse?clip.durationFrames+ramp.offsetFrames-ramp.lengthFrames:-ramp.offsetFrames):0;
  const last=ramp?(reverse?clip.durationFrames+ramp.offsetFrames:ramp.lengthFrames-ramp.offsetFrames):clip.durationFrames;
  const valid=first>=0&&last<=clip.durationFrames&&first<last;
  const percent=(rate:typeof start)=>String(Number((timeNumber(rate)*100).toFixed(6)));
  return {start:percent(start),end:percent(end),first:String(valid?first:0),last:String(valid?last:clip.durationFrames)};
}

export function NativeSpeedRampDialog({clip,onClose,onSave}:{
  clip:SequenceClip;onClose():void;onSave(rates:SetMediaRamp['rates']):Promise<boolean>;
}) {
  const root=useRef<HTMLFormElement>(null),initial=useRef<HTMLInputElement>(null);
  const [original]=useState(()=>initialPoints(clip));
  const [draft,setDraft]=useState(original),[saving,setSaving]=useState(false);
  const unchanged=(Object.keys(original) as Array<keyof typeof original>).every(key=>draft[key]===original[key]);
  useFocusTrap(root);
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null;
    initial.current?.focus();
    return ()=>previous?.focus({preventScroll:true});
  },[]);
  const close=()=>{if(!saving)onClose();};
  const apply=(rates:SetMediaRamp['rates'])=>{
    if(saving)return;
    setSaving(true);
    void onSave(rates).then(ok=>{if(ok)onClose();else setSaving(false);});
  };
  let rates:SetMediaRamp['rates']=null;
  try{
    const parseRate=(value:string)=>nativeSpeedRate(divideTime(rationalFromDecimal(normalizeTrackNumber(value)),rational(100)));
    const firstFrame=Number(draft.first),lastFrame=Number(draft.last);
    if(/^\d+$/.test(draft.first)&&/^\d+$/.test(draft.last)&&Number.isSafeInteger(firstFrame)&&Number.isSafeInteger(lastFrame)
      &&firstFrame>=0&&firstFrame<lastFrame&&lastFrame<=clip.durationFrames)
      rates={start:parseRate(draft.start),end:parseRate(draft.end),firstFrame,lastFrame};
  }catch{/* Show validation alongside the fields. */}
  const field=(label:string,key:keyof typeof draft,first=false)=><label className="native-property"><span>{label}</span>
    <input ref={first?initial:undefined} inputMode={key==='start'||key==='end'?'decimal':'numeric'} disabled={saving}
      value={draft[key]} onChange={event=>setDraft({...draft,[key]:event.target.value})}/></label>;
  return <div className="native-dialog-backdrop" onClick={close}>
    <form ref={root} className="native-dialog native-clip-speed-dialog" role="dialog" aria-modal="true" aria-label="途中の速度を変更"
      onClick={event=>event.stopPropagation()} onKeyDown={event=>{
        event.stopPropagation();if(isEscape(event.nativeEvent)){event.preventDefault();close();}
      }} onSubmit={event=>{
        event.preventDefault();
        if(unchanged&&isMediaContent(clip.content)&&clip.content.rateRamp)close();
        else if(rates)apply(rates);
      }}>
      <div className="native-dialog-head"><strong>途中の速度を変更</strong></div>
      <p>{clip.name}</p>
      {field('開始点の位置（クリップ先頭からのコマ）','first',true)}
      {field('開始点の速度（%）','start')}
      {field('終了点の位置（クリップ先頭からのコマ）','last')}
      {field('終了点の速度（%）','end')}
      <p className="native-subtle" role={rates?undefined:'status'}>{rates?'2点の間をなだらかに変えます。音程も速度に合わせて変わります。'
        :`2点を0〜${clip.durationFrames}コマに、速度を10〜1600%に収めてください。`}</p>
      <div className="export-actions">
        {isMediaContent(clip.content)&&clip.content.rateRamp&&<button type="button" className="export-cancel" disabled={saving} onClick={()=>apply(null)}>一定の速度に戻す</button>}
        <button type="button" className="export-cancel" disabled={saving} onClick={close}>キャンセル</button>
        <button type="submit" className="export-start" disabled={saving||!rates}>変更する</button>
      </div>
    </form>
  </div>;
}
