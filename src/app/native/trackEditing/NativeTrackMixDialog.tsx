import type { NativeTrackMixDialogProps } from '../trackPanelProps';
import {useEffect,useRef,useState} from 'react';
import {useFocusTrap} from '../../useFocusTrap';
import {DEFAULT_AUDIO_TRACK_MIX,isAudioTrackMix} from '../../../core/sequence/audioTrackMix';
import {isEscape} from '../keyboard';

export function NativeTrackMixDialog({track,onSave,onClose}:NativeTrackMixDialogProps){
  const form=useRef<HTMLFormElement>(null), first=useRef<HTMLInputElement>(null);
  const initial=track.mix??DEFAULT_AUDIO_TRACK_MIX;
  const [gain,setGain]=useState(String(initial.gainDb)), [pan,setPan]=useState(String(initial.pan*100));
  const [saving,setSaving]=useState(false);
  useFocusTrap(form);
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null;
    first.current?.focus();
    return ()=>previous?.focus({preventScroll:true});
  },[]);
  const value={gainDb:gain.trim()?Number(gain):NaN,pan:pan.trim()?Number(pan)/100:NaN};
  const close=()=>{if(!saving)onClose();};
  return <div className="native-dialog-backdrop" onClick={close}>
    <form ref={form} className="native-dialog" role="dialog" aria-modal="true" aria-label="トラックの音量とパン"
      onClick={event=>event.stopPropagation()} onKeyDown={event=>{
        event.stopPropagation();
        if(isEscape(event.nativeEvent)){event.preventDefault();close();}
      }} onSubmit={event=>{
        event.preventDefault();
        if(saving||!isAudioTrackMix(value))return;
        setSaving(true);
        void onSave(value).then(ok=>{if(ok)onClose();else setSaving(false);},()=>setSaving(false));
      }}>
      <div className="native-dialog-head"><strong>トラックの音量とパン</strong></div>
      <p>{track.name}</p>
      <label className="native-property"><span>音量（dB）</span><input ref={first} type="number" min={-60} max={12} step="any"
        value={gain} disabled={saving} onChange={event=>setGain(event.currentTarget.value)}/></label>
      <label className="native-property"><span>パン（左 −100 ／ 右 100）</span><input type="number" min={-100} max={100} step="any"
        value={pan} disabled={saving} onChange={event=>setPan(event.currentTarget.value)}/></label>
      <div className="export-actions">
        <button type="button" className="export-cancel" disabled={saving} onClick={close}>キャンセル</button>
        <button type="submit" className="export-start" disabled={saving||!isAudioTrackMix(value)}>変更する</button>
      </div>
    </form>
  </div>;
}
