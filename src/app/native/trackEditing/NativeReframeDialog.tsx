import type { NativeReframeDialogProps } from '../trackPanelProps';
import {useEffect,useRef,useState} from 'react';
import {useFocusTrap} from '../../useFocusTrap';
import {REFRAME_FORMATS,type ReframeRatio} from '../../../core/sequence/reframe';
import {isEscape} from '../keyboard';

export function NativeReframeDialog({projectName,onClose,onCopy,onOpen}:NativeReframeDialogProps){
  const dialog=useRef<HTMLFormElement>(null),controller=useRef<AbortController|null>(null),input=useRef<HTMLInputElement>(null);
  const [name,setName]=useState(`${projectName.slice(0,74)}・縦用`),[ratio,setRatio]=useState<ReframeRatio>('9:16');
  const [result,setResult]=useState<{id:string;warnings:string[]}|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  useFocusTrap(dialog);
  useEffect(()=>{
    const focus=document.activeElement as HTMLElement|null;
    input.current?.select();
    return ()=>{controller.current?.abort();focus?.focus({preventScroll:true});};
  },[]);
  function submit(){
    if(controller.current||result||!name.trim())return;
    const copy=new AbortController();
    controller.current=copy;setBusy(true);setError('');
    void onCopy(name.trim(),ratio,copy.signal).then(value=>{
      if(!copy.signal.aborted)setResult(value);
    },failure=>{
      if(!copy.signal.aborted)setError(failure instanceof Error?failure.message:'案件を複製できませんでした。');
    }).finally(()=>{controller.current=null;if(!copy.signal.aborted)setBusy(false);});
  }
  return <div className="native-dialog-backdrop" onClick={()=>{if(!busy)onClose();}}>
    <form ref={dialog} className="native-dialog" role="dialog" aria-modal="true" aria-label="縦・正方形に作り替え"
      onClick={event=>event.stopPropagation()} onKeyDown={event=>{
        event.stopPropagation();
        if(isEscape(event.nativeEvent)&&!busy){event.preventDefault();onClose();}
      }} onSubmit={event=>{event.preventDefault();submit();}}>
      <div className="native-dialog-head"><strong>縦・正方形に作り替え</strong></div>
      {result?<div>
        <p role="status">「{result.id}」を作りました。</p>
        {result.warnings.length>0&&<ul>{result.warnings.map((warning,index)=><li key={index}>{warning}</li>)}</ul>}
      </div>:<>
        <label>複製先の案件名<input ref={input} value={name} onChange={event=>setName(event.target.value)} maxLength={80} disabled={busy}/></label>
        <label>縦横比<select aria-label="縦横比" value={ratio} onChange={event=>setRatio(event.target.value as ReframeRatio)} disabled={busy}>
          {(Object.entries(REFRAME_FORMATS)).map(([value,size])=><option key={value} value={value}>{value}（{size.width}×{size.height}）</option>)}
        </select></label>
      </>}
      {error&&<p role="alert">{error}</p>}
      <div className="export-actions">
        <button type="button" className="export-cancel" disabled={busy} onClick={onClose}>{result?'閉じる':'キャンセル'}</button>
        {result?<button type="button" className="export-start" onClick={()=>onOpen(result.id)}>複製した案件を開く</button>
          :<button type="submit" className="export-start" disabled={busy||!name.trim()}>{busy?'複製中…':'別の案件として作成'}</button>}
      </div>
    </form>
  </div>;
}
