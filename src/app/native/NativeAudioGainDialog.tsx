import { useEffect, useRef, useState } from 'react';
import { useFocusTrap } from '../useFocusTrap';
import { normalizeTrackNumber } from './NativeInspectorFields';
import { isEscape } from './keyboard';

export function NativeAudioGainDialog({count,onClose,onSave}:{
  count:number; onClose():void; onSave(value:number,relative:boolean):Promise<boolean>;
}) {
  const form=useRef<HTMLFormElement>(null), field=useRef<HTMLInputElement>(null);
  const [relative,setRelative]=useState(true), [draft,setDraft]=useState('0'), [saving,setSaving]=useState(false);
  useFocusTrap(form);
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement | null;
    field.current?.focus(); field.current?.select();
    return ()=>previous?.focus({preventScroll:true});
  },[]);
  const text=normalizeTrackNumber(draft), db=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) ? Number(text) : NaN;
  const close=()=>{if(!saving)onClose();};
  return <div className="native-dialog-backdrop" onClick={close}>
    <form ref={form} className="native-dialog native-clip-edit-dialog" role="dialog" aria-modal="true" aria-label="クリップのゲイン"
      onClick={event=>event.stopPropagation()} onKeyDown={event=>{
        event.stopPropagation();
        if(isEscape(event.nativeEvent)){event.preventDefault();close();}
      }} onSubmit={event=>{
        event.preventDefault();
        if (!Number.isFinite(db) || saving) return;
        setSaving(true);
        void onSave(db,relative).then(ok=>{if(ok)onClose();else setSaving(false);},()=>setSaving(false));
      }}>
      <div className="native-dialog-head"><strong>クリップのゲイン</strong></div>
      <p className="native-subtle">{count} 件の音声クリップ</p>
      <label className="native-property"><span>変更方法</span><select aria-label="変更方法" disabled={saving}
        value={relative?'add':'set'} onChange={event=>setRelative(event.currentTarget.value==='add')}>
        <option value="add">現在の値に足す</option><option value="set">指定の値にそろえる</option>
      </select></label>
      <label className="native-property"><span>ゲイン（dB）</span><input ref={field} inputMode="decimal" disabled={saving}
        aria-describedby="native-clip-gain-range"
        value={draft} onChange={event=>setDraft(event.currentTarget.value)}/></label>
      <p className="native-subtle" id="native-clip-gain-range">クリップのゲインは −60〜+12 dB の範囲で設定されます。{relative?'マイナスで小さく、プラスで大きくします。':'0 dB なら、この設定で素材の音量を変えません。'}</p>
      <div className="export-actions"><button type="button" className="export-cancel" disabled={saving} onClick={close}>キャンセル</button>
        <button type="submit" className="export-start" disabled={saving||!Number.isFinite(db)}>変更する</button></div>
    </form>
  </div>;
}
