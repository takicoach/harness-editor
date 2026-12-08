import {useEffect,useMemo,useRef,useState} from 'react';
import {useFocusTrap} from '../../useFocusTrap';
import {captionTracks,planCaptionRestyle,RESTYLE_SKIP_LABEL,type RestyleChange} from '../../../core/sequence/captionRestyle';
import {MAX_CLIP_ATTRIBUTE_TARGETS} from '../../../core/sequence/commandTypes';
import type {SequenceCommand} from '../../../core/sequence/commands';
import type {SequenceDocument} from '../../../core/sequence/model';
import type {StyleSummary} from '../../../shared/referenceStyle';
import {styleApi} from './styleApi';
import {PlainValueView} from './PlainValueView';

function Changes({changes}:{changes:RestyleChange[]}){
  return <>{changes.length?changes.map(c=><span key={c.label} className="style-ref-change">{c.label}: <PlainValueView value={c.before}/> → <PlainValueView value={c.after}/>{c.note&&<span className="style-ref-note">{c.note}</span>}</span>)
    :<span className="style-ref-change">変わりません</span>}</>;
}
function HandCheck({name,checked,onChange}:{name:string;checked:boolean;onChange(on:boolean):void}){
  return <label className="style-ref-check"><input type="checkbox" checked={checked} onChange={e=>onChange(e.target.checked)}/><span className="style-ref-name">{name}</span></label>;
}
/** 保存したスタイルを開いている案件に試し当てする。対象・飛ばす物と理由・変わる値を見せ、確定で 1 回の編集（取り消し 1 回）にする。 */
export function RestyleDialog({document,onApply,onClose}:{document:SequenceDocument;onApply(command:SequenceCommand):Promise<boolean>;onClose():void}){
  const root=useRef<HTMLDivElement>(null);useFocusTrap(root);
  const tracks=captionTracks(document);
  const [styles,setStyles]=useState<StyleSummary[]|null>(null),[styleId,setStyleId]=useState(''),[trackId,setTrackId]=useState(tracks[0]?.trackId??'');
  const [busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null);
  useEffect(()=>{void styleApi.list().then(list=>{setStyles(list);setStyleId(list[0]?.id??'');}).catch(cause=>setError(cause instanceof Error?cause.message:String(cause)));},[]);
  const style=styles?.find(s=>s.id===styleId);
  const plan=useMemo(()=>style&&trackId?planCaptionRestyle(document,style.approved,trackId):null,[document,style,trackId]);
  // 「手で直してある」字幕は既定では当てない。利用者が 1 件ずつ、またはまとめて選んだ物だけ足す（部品テロップ・見出しは選べない）。
  const [chosen,setChosen]=useState<ReadonlySet<string>>(new Set());
  const hand=useMemo(()=>plan?.skipped.filter(s=>s.reason==='hand-adjusted')??[],[plan]);
  const ticked=hand.filter(s=>chosen.has(s.clipId)),extra=ticked.map(s=>s.clipId),targetIds=plan?.targets.map(t=>t.clipId)??[];
  const total=targetIds.length+extra.length,rest=plan?plan.skipped.filter(s=>!chosen.has(s.clipId)||s.reason!=='hand-adjusted'):[];
  const tooMany=total>MAX_CLIP_ATTRIBUTE_TARGETS;
  const toggle=(clipId:string,on:boolean)=>setChosen(previous=>{const next=new Set(previous);if(on)next.add(clipId);else next.delete(clipId);return next;});
  async function apply(){
    if(!plan||!style||!total||tooMany||busy)return;
    setBusy(true);setError(null);
    let ok=false;
    // 足した字幕は別の欄で送る。当てる時に計画を作り直し、一覧の後で手直し側に回った字幕は明示が無ければ飛ばす。
    try{ok=await onApply({type:'restyle-captions',clipIds:targetIds,...(extra.length?{includeHandAdjusted:extra}:{}),style:style.approved});}
    catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
    finally{setBusy(false);}
    if(ok)onClose();
  }
  return <div className="native-dialog-backdrop" onClick={onClose}>
    <div ref={root} className="native-dialog style-ref-dialog" role="dialog" aria-modal="true" aria-label="保存したスタイルを当てる" onClick={e=>e.stopPropagation()}>
      <div className="native-dialog-head"><strong>保存したスタイルを当てる</strong></div>
      {error&&<p role="alert" className="style-ref-error">{error}</p>}
      {!styles&&!error&&<p aria-live="polite">保存したスタイルを読んでいます</p>}
      {styles&&!styles.length&&<p>保存したスタイルがありません。先に「お手本から字幕のスタイルを作る」で作ってください。</p>}
      {styles&&!!styles.length&&!tracks.length&&<p>この案件には、当てられる字幕がありません（部品テロップと見出しには当てません）。</p>}
      {!!styles?.length&&!!tracks.length&&<>
        <label className="style-ref-input"><span>スタイル</span><select aria-label="スタイル" value={styleId} onChange={e=>setStyleId(e.target.value)}>
          {styles.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label className="style-ref-input"><span>字幕のトラック</span><select aria-label="字幕のトラック" value={trackId} onChange={e=>setTrackId(e.target.value)}>
          {tracks.map(t=><option key={t.trackId} value={t.trackId}>{t.name}（自由な字幕 {t.freeCount} 件）</option>)}</select></label>
      </>}
      {plan&&<div className="style-ref-plan">
        <h4>当てる字幕 {total} 件{extra.length?`（手で直した字幕 ${extra.length} 件を含む）`:''}</h4>
        <ul>{plan.targets.map(t=><li key={t.clipId}><span className="style-ref-name">{t.name}</span><Changes changes={t.changes}/></li>)}
          {ticked.map(s=><li key={s.clipId}><HandCheck name={s.name} checked onChange={on=>toggle(s.clipId,on)}/>
            <span className="style-ref-change">{RESTYLE_SKIP_LABEL[s.reason]}（選んで足した）</span>{s.changes&&<Changes changes={s.changes}/>}</li>)}</ul>
        {!!hand.length&&<label className="style-ref-check"><input type="checkbox" checked={extra.length===hand.length}
          onChange={e=>setChosen(e.target.checked?new Set(hand.map(s=>s.clipId)):new Set())}/>手で直した字幕もまとめて当てる（{hand.length} 件）</label>}
        {!!rest.length&&<><h4>当てない字幕 {rest.length} 件</h4>
          <ul>{rest.map(s=><li key={s.clipId}>{s.reason==='hand-adjusted'?<HandCheck name={s.name} checked={false} onChange={on=>toggle(s.clipId,on)}/>
            :<span className="style-ref-name">{s.name}</span>}<span className="style-ref-change">{RESTYLE_SKIP_LABEL[s.reason]}</span></li>)}</ul></>}
        <p className="style-ref-hint">当てた後は、取り消し（⌘Z）1 回で元に戻せます。</p>
        {tooMany&&<p role="alert" className="style-ref-error">一度に当てられるのは {MAX_CLIP_ATTRIBUTE_TARGETS} 件までです。字幕のトラックを分けてください。</p>}
      </div>}
      <div className="export-actions"><button type="button" className="export-cancel" onClick={onClose}>やめる</button>
        <button type="button" className="export-start" disabled={!total||busy||tooMany} onClick={()=>void apply()}>{style?`「${style.name}」を当てる`:'当てる'}</button></div>
    </div>
  </div>;
}
