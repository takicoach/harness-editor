import type { NativeWorkspacePresetsDialogProps } from '../trackPanelProps';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {useFocusTrap} from '../../useFocusTrap';
import {isEscape} from '../keyboard';
import {DEFAULT_NATIVE_ARRANGEMENT,deleteNativeWorkspacePreset,readNativeWorkspacePresetState,saveNativeWorkspacePreset,type NativeWorkspaceArrangement} from '../viewState';

export function NativeWorkspacePresetsDialog({arrangement,onApply,onClose}:NativeWorkspacePresetsDialogProps){
  const dialog=useRef<HTMLDivElement>(null),input=useRef<HTMLInputElement>(null);
  const presetPicker=useRef<HTMLSelectElement>(null);
  const focusAfterWait=useRef<'name'|'picker'|null>(null);
  const [{presets,readable,fingerprints,raw},setPresetState]=useState(readNativeWorkspacePresetState),[picked,setPicked]=useState(''),[name,setName]=useState('');
  const [message,setMessage]=useState(''),[applying,setApplying]=useState(false);
  useFocusTrap(dialog);
  useLayoutEffect(()=>{
    if(applying||!focusAfterWait.current)return;
    const target=focusAfterWait.current==='picker'?presetPicker:input;
    focusAfterWait.current=null;
    target.current?.focus({preventScroll:true});
  },[applying]);
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null;
    input.current?.focus();
    return ()=>previous?.focus({preventScroll:true});
  },[]);
  const normalized=name.trim().normalize('NFC'), existing=presets.some(item=>item.name===normalized);
  const selected=presets.find(item=>item.name===picked);
  const close=()=>{if(!applying)onClose();};
  const startWaiting=(target:'name'|'picker')=>{
    focusAfterWait.current=target;
    dialog.current?.focus({preventScroll:true});
    setApplying(true);
  };
  const save=async(discardUnreadable=false)=>{
    if(applying||!normalized)return;
    startWaiting('name');
    const saved=await saveNativeWorkspacePreset(name,arrangement,{
      discardUnreadable,expectedFingerprint:fingerprints.get(normalized)??null,expectedUnreadableRaw:raw??undefined,
    });
    setApplying(false);
    const next=readNativeWorkspacePresetState();
    setPresetState(next);
    if(saved!==true){
      if(next.fingerprints.get(picked)!==fingerprints.get(picked))setPicked('');
      setMessage(saved==='unreadable'?'保存済みの作業画面を読み取れませんでした。保存済みデータは保持しています。'
        :saved==='changed'?'保存した作業画面が別の画面で変更されました。内容を確認してください。'
        :saved==='limit'?'作業画面の保存上限に達しました。保存済みの配置を整理してください。'
        :'作業画面を保存できませんでした。');
      return;
    }
    setPicked(normalized);setMessage('作業画面を保存しました。');
  };
  const remove=async()=>{
    const fingerprint=fingerprints.get(picked);
    if(applying||!readable||!selected||fingerprint===undefined)return;
    if(!window.confirm(`保存した作業画面「${selected.name}」を削除しますか？`))return;
    startWaiting('picker');
    const removed=await deleteNativeWorkspacePreset(selected.name,fingerprint);
    setApplying(false);
    const next=readNativeWorkspacePresetState();
    setPresetState(next);
    if(removed==='changed'||next.fingerprints.get(picked)!==fingerprint){
      setPicked('');
    }
    setMessage(removed===true?'作業画面を削除しました。'
      :removed==='unreadable'?'保存済みの作業画面を読み取れませんでした。保存済みデータは保持しています。'
      :removed==='changed'?'保存した作業画面が別の画面で変更されました。選び直してください。'
      :removed==='unavailable'?'このブラウザ環境では保存した作業画面を個別に削除できません。保存と切り替えは引き続き使えます。'
      :'作業画面を削除できませんでした。');
  };
  const apply=async(value:NativeWorkspaceArrangement)=>{
    startWaiting('picker');
    try{if(await onApply(value)){onClose();return;}}
    catch{/* Show the application error next to the inputs. */}
    setMessage('作業画面を切り替えられませんでした。入力や処理が終わってからもう一度操作してください。');
    setApplying(false);
  };
  return <div className="native-dialog-backdrop" onClick={close}>
    <div ref={dialog} className="native-dialog" role="dialog" aria-modal="true" aria-label="作業画面" tabIndex={-1}
      onClick={event=>event.stopPropagation()} onKeyDown={event=>{
        event.stopPropagation();
        if(isEscape(event.nativeEvent)){event.preventDefault();close();}
      }}>
      <div className="native-dialog-head"><strong>作業画面</strong></div>
      <form onSubmit={event=>{
        event.preventDefault();
        void save();
      }}>
        <label className="native-property"><span>現在の配置に付ける名前</span>
          <input ref={input} value={name} maxLength={64} disabled={applying} onChange={event=>setName(event.currentTarget.value)}/></label>
        <button type="submit" className="btn-tonal" disabled={!normalized||applying}>{existing?'この名前で上書き保存':'名前を付けて保存'}</button>
        {!readable&&<button type="button" className="btn-tonal" disabled={!normalized||applying||raw===undefined} onClick={()=>void save(true)}>読めない保存を消して保存し直す</button>}
      </form>
      <label className="native-property"><span>保存した作業画面</span>
        <select ref={presetPicker} value={picked} disabled={applying} onChange={event=>setPicked(event.currentTarget.value)}>
          <option value="">選択してください</option>
          {presets.map(preset=><option key={preset.name} value={preset.name}>{preset.name}</option>)}
        </select></label>
      {message&&<p className="native-subtle" role="status">{message}</p>}
      <div className="export-actions">
        <button className="btn-danger" type="button" disabled={!selected||!readable||applying} onClick={remove}>選んだ配置を削除</button>
        <button className="btn-tonal" type="button" disabled={applying} onClick={()=>void apply(DEFAULT_NATIVE_ARRANGEMENT)}>初期の配置に戻す</button>
        <button className="export-start" type="button" disabled={!selected||applying} onClick={()=>selected&&void apply(selected.arrangement)}>切り替える</button>
        <button className="export-cancel" type="button" disabled={applying} onClick={close}>閉じる</button>
      </div>
    </div>
  </div>;
}
