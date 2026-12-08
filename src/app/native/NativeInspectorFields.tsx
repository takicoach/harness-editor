import { createContext,useContext,useEffect,useId,useRef,useState,type ReactNode } from 'react';
import {isEscape} from './keyboard';

const format=(value:number)=>String(Number(value.toFixed(6)));
type Commit<T>=(value:T)=>void|boolean|Promise<boolean>;
export const TrackNumberFields=createContext(false);
export const InspectorDraftContext=createContext<((id:string,dirty:boolean)=>void)|null>(null);
function useFieldDraft<T>(value:T,onCommit:Commit<T>,display:(value:T)=>string,onEditingChange?:(active:boolean)=>void){
  const report=useContext(InspectorDraftContext),id=useId();
  const [draft,setDraft]=useState(display(value)),confirmed=useRef(value),last=useRef(value),dirty=useRef(false),pending=useRef(0),generation=useRef(0);
  const settled=useRef<{generation:number;ok:boolean;value:T}>();
  confirmed.current=value;
  useEffect(()=>()=>report?.(id,false),[report,id]);
  useEffect(()=>{if(pending.current===0){last.current=value;if(!dirty.current)setDraft(display(value));}},[value]);
  const change=(next:string)=>{dirty.current=true;setDraft(next);report?.(id,true);onEditingChange?.(true);};
  const revert=()=>{dirty.current=false;setDraft(display(confirmed.current));report?.(id,false);onEditingChange?.(pending.current>0);};
  const commit=(next:T)=>{
    if(!dirty.current)return;
    dirty.current=false;setDraft(display(next));report?.(id,false);
    if(pending.current===0&&Object.is(next,last.current)){onEditingChange?.(false);return;}
    last.current=next;pending.current++;const current=++generation.current;
    onEditingChange?.(true);
    const finish=(ok:boolean)=>{
      pending.current--;
      onEditingChange?.(dirty.current||pending.current>0);
      if(current===generation.current)settled.current={generation:current,ok,value:next};
      const result=settled.current;
      if(pending.current!==0||result?.generation!==generation.current)return;
      if(!result.ok)last.current=confirmed.current;
      if(!dirty.current)setDraft(display(result.ok?result.value:confirmed.current));
    };
    try{void Promise.resolve(onCommit(next)).then(ok=>finish(ok!==false),()=>finish(false));}catch{finish(false);}
  };
  return {draft,change,revert,commit};
}
export function normalizeTrackNumber(raw: string): string {
  return raw.trim().replace(/[０-９＋－．]/g, character => character.normalize('NFKC')).replace(/−/g, '-');
}
function parseDecimalNumber(raw: string): number {
  const token = normalizeTrackNumber(raw);
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(token) ? Number(token) : NaN;
}

export function NumberField({label,caption=label,value,onCommit,min,max,step=1,onEditingChange,readOnly=false}:{label:string;caption?:string;value:number;onCommit:Commit<number>;min?:number;max?:number;step?:number;onEditingChange?:(active:boolean)=>void;readOnly?:boolean}){
  // Includes pending commits, so callers can preserve the draft's display unit
  // until a newer draft and every earlier save have both settled.
  const {draft,change,revert,commit}=useFieldDraft(value,onCommit,format,onEditingChange);
  const canScrub=useContext(TrackNumberFields);
  const drag=useRef<{pointerId:number;x:number;start:number;next:number|null}|null>(null);
  const limit=(number:number)=>Math.min(max??Infinity,Math.max(min??-Infinity,number));
  const read=canScrub?parseDecimalNumber:Number;
  const sliderMin=min??Math.min(-100,value),sliderMax=max??Math.max(100,value*2),parsed=read(draft);
  const commitSlider=()=>{if(readOnly)return;if(Number.isFinite(parsed))commit(Math.min(sliderMax,Math.max(sliderMin,parsed)));else revert();};
  const finishDrag=(input:HTMLInputElement,action:'commit'|'hold'|'discard')=>{
    const active=drag.current;
    if(!active)return false;
    drag.current=null;
    delete input.dataset.scrubbing;
    if(input.hasPointerCapture(active.pointerId))input.releasePointerCapture(active.pointerId);
    if(active.next===null)return false;
    if(action==='commit')commit(active.next);
    if(action==='discard')revert();
    return true;
  };
  return <div className="native-number-field"><label className="native-property"><span>{caption}</span><input aria-label={label}
    type={canScrub?'text':'number'} inputMode={canScrub?'decimal':undefined} role={canScrub?'spinbutton':undefined}
    data-track-number={canScrub?'':undefined}
    aria-valuemin={canScrub?min:undefined} aria-valuemax={canScrub?max:undefined}
    aria-valuenow={canScrub?(Number.isFinite(parsed)?limit(parsed):value):undefined}
    min={min} max={max} step={step} value={draft} readOnly={readOnly}
    onChange={event=>{if(!readOnly)change(event.target.value);}}
    onPointerDown={canScrub?event=>{
      const input=event.currentTarget;
      if(readOnly||event.button!==0||event.pointerType==='touch'||drag.current||document.activeElement===input)return;
      event.preventDefault();
      input.focus();
      const shown=read(input.value);
      drag.current={pointerId:event.pointerId,x:event.clientX,start:Number.isFinite(shown)?shown:value,next:null};
      input.setPointerCapture(event.pointerId);
    }:undefined}
    onPointerMove={canScrub?event=>{
      const active=drag.current;
      if(readOnly||!active||active.pointerId!==event.pointerId)return;
      const steps=Math.trunc((event.clientX-active.x)/4);
      if(steps===0&&active.next===null)return;
      const next=Number(format(limit(active.start+steps*step)));
      if(active.next===next)return;
      active.next=next;
      event.currentTarget.dataset.scrubbing='';
      change(format(next));
    }:undefined}
    onPointerUp={canScrub?event=>{
      if(!drag.current||drag.current.pointerId!==event.pointerId)return;
      const input=event.currentTarget;
      if(finishDrag(input,readOnly?'hold':'commit')&&!readOnly)input.blur();else input.select();
    }:undefined}
    onLostPointerCapture={canScrub?event=>{if(drag.current?.pointerId===event.pointerId)finishDrag(event.currentTarget,readOnly?'hold':'discard');}:undefined}
    onBlur={event=>{
      if(drag.current){finishDrag(event.currentTarget,readOnly?'hold':'discard');return;}
      if(readOnly)return;
      const raw=event.currentTarget.value.trim(),number=read(raw);
      if(!raw||!Number.isFinite(number)){revert();return;}
      commit(limit(number));
    }}
    onKeyDown={event=>{
      // M-5': 変換中の Esc は IME のもの（下書きを巻き戻さない）。Enter も変換の確定なので手を出さない。
      if(event.nativeEvent.isComposing)return;
      if(readOnly&&!isEscape(event.nativeEvent)){
        if(event.key==='Enter'||event.key==='ArrowUp'||event.key==='ArrowDown'){event.preventDefault();event.stopPropagation();}
        return;
      }
      if(canScrub&&!drag.current&&(event.key==='ArrowUp'||event.key==='ArrowDown')){
        event.preventDefault();event.stopPropagation();
        const next=Number(format(limit((Number.isFinite(parsed)?parsed:value)+(event.key==='ArrowUp'?step:-step))));
        change(format(next));commit(next);return;
      }
      if(event.key!=='Enter'&&!isEscape(event.nativeEvent))return;
      event.preventDefault();event.stopPropagation();
      if(isEscape(event.nativeEvent)){finishDrag(event.currentTarget,'discard');event.currentTarget.value=format(value);revert();}
      event.currentTarget.blur();
    }}/></label><input className="native-property-slider" type="range" aria-label={`${label}を調整`} aria-disabled={readOnly||undefined} min={sliderMin} max={sliderMax} step={step} value={Number.isFinite(parsed)?Math.min(sliderMax,Math.max(sliderMin,parsed)):value}
      onPointerDown={event=>{if(readOnly)event.preventDefault();}}
      onChange={event=>{if(!readOnly)change(event.target.value);}} onPointerUp={commitSlider} onBlur={commitSlider}
      onKeyUp={event=>{if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(event.key))commitSlider();}}
      onKeyDown={event=>{event.stopPropagation();if(event.nativeEvent.isComposing)return;if(isEscape(event.nativeEvent)){event.preventDefault();revert();}else if(readOnly&&event.key!=='Tab'){event.preventDefault();}else if(event.key==='Enter'){event.preventDefault();commitSlider();}}}/></div>;
}
export function TextField({value,onCommit}:{value:string;onCommit:Commit<string>}){
  const {draft,change,revert,commit}=useFieldDraft(value,onCommit,String);
  const hintId=useId();
  return <label className="native-text-field">テキスト<textarea aria-label="テキスト" aria-describedby={hintId} rows={4} value={draft}
    onChange={event=>change(event.target.value)}
    onBlur={event=>commit(event.currentTarget.value)}
    onKeyDown={event=>{if(isEscape(event.nativeEvent)){event.preventDefault();event.stopPropagation();event.currentTarget.value=value;revert();event.currentTarget.blur();}}}/>
    <small id={hintId} className="native-subtle">入力欄の外をクリックすると反映します。</small>
  </label>;
}
export function ColorField({label,value,onCommit}:{label:string;value:string;onCommit:Commit<string>}){
  const {draft,change,revert,commit}=useFieldDraft(value,onCommit,String);
  return <label className="native-property"><span>{label}</span><input type="color" aria-label={label} value={draft}
    onChange={event=>change(event.target.value)} onBlur={event=>commit(event.currentTarget.value)}
    onKeyDown={event=>{if(isEscape(event.nativeEvent)){event.preventDefault();event.stopPropagation();revert();event.currentTarget.blur();}}}/></label>;
}
export function SelectField({label,value,onCommit,children}:{label:string;value:string;onCommit:Commit<string>;children:ReactNode}){
  const {draft,change,commit}=useFieldDraft(value,onCommit,String);
  return <label className="native-property"><span>{label}</span><select aria-label={label} value={draft} onChange={event=>{const next=event.target.value;change(next);commit(next);}}>{children}</select></label>;
}
export function CheckField({label,value,onCommit,readOnly=false}:{label:string;value:boolean;onCommit:Commit<boolean>;readOnly?:boolean}){
  const {draft,change,commit}=useFieldDraft(value,onCommit,String);
  return <label className="native-check"><input type="checkbox" checked={draft==='true'} aria-disabled={readOnly||undefined}
    onClick={event=>{if(readOnly)event.preventDefault();}}
    onChange={event=>{if(readOnly)return;const next=event.target.checked;change(String(next));commit(next);}}/>{label}</label>;
}

/** Exact textual values with local validation. Invalid drafts remain dirty, so
 * the existing Inspector flush blocks a save/view transition until corrected. */
export function ValidatedTextField({label,value,onCommit,validate,hint}:{label:string;value:string;onCommit:Commit<string>;validate(value:string):void;hint?:string}){
  const {draft,change,revert,commit}=useFieldDraft(value,onCommit,String),[error,setError]=useState(''),id=useId();
  return <div className="native-validated-field"><label className="native-property"><span>{label}</span><input aria-label={label} type="text" inputMode="decimal" value={draft} aria-invalid={!!error} aria-describedby={hint||error?id:undefined}
    onChange={event=>{setError('');change(event.target.value);}}
    onBlur={event=>{try{validate(event.currentTarget.value);setError('');commit(event.currentTarget.value);}catch(cause){setError(cause instanceof Error?cause.message:'入力内容を確認してください。');}}}
    onKeyDown={event=>{event.stopPropagation();if(event.nativeEvent.isComposing)return;if(event.key!=='Enter'&&!isEscape(event.nativeEvent))return;event.preventDefault();if(isEscape(event.nativeEvent)){event.currentTarget.value=value;setError('');revert();}event.currentTarget.blur();}}/></label>
    {(hint||error)&&<p id={id} className="native-subtle" role={error?'alert':undefined}>{error||hint}</p>}
  </div>;
}
