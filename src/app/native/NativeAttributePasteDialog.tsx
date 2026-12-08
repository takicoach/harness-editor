import { useEffect, useRef, useState } from 'react';
import { useFocusTrap } from '../useFocusTrap';
import { isEscape } from './keyboard';
import { ATTRIBUTE_LABELS, type ClipAttribute } from './trackEditing/attributePaste';

export function NativeAttributePasteDialog({available,remove=false,onClose,onApply}:{
  available:readonly ClipAttribute[];remove?:boolean;onClose():void;onApply(fields:ClipAttribute[]):Promise<boolean>;
}){
  const label=remove?'クリップ属性を削除する':'クリップ属性を貼り付ける';
  const form=useRef<HTMLFormElement>(null);
  const [fields,setFields]=useState<ClipAttribute[]>([]),[busy,setBusy]=useState(false);
  useFocusTrap(form);
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null;
    form.current?.querySelector('input')?.focus();
    return ()=>previous?.focus({preventScroll:true});
  },[]);
  const close=()=>{if(!busy)onClose();};
  return <div className="native-dialog-backdrop" onClick={close}>
    <form ref={form} className="native-dialog" role="dialog" aria-modal="true" aria-label={label}
      onClick={event=>event.stopPropagation()} onKeyDown={event=>{
        event.stopPropagation();if(isEscape(event.nativeEvent)){event.preventDefault();close();}
      }} onSubmit={event=>{
        event.preventDefault();if(!fields.length||busy)return;setBusy(true);
        void onApply(fields).then(ok=>{if(ok)onClose();else setBusy(false);},()=>setBusy(false));
      }}>
      <div className="native-dialog-head"><strong>{label}</strong></div>
      {available.map(field=><label key={field} className="native-property">
        <span>{ATTRIBUTE_LABELS[field]}</span><input type="checkbox" checked={fields.includes(field)} disabled={busy}
          onChange={event=>setFields(event.currentTarget.checked?[...fields,field]:fields.filter(value=>value!==field))}/>
      </label>)}
      <div className="export-actions"><button type="button" className="export-cancel" onClick={close} disabled={busy}>キャンセル</button>
        <button type="submit" className="export-start" disabled={busy||!fields.length}>{remove?'削除する':'貼り付ける'}</button></div>
    </form>
  </div>;
}
