import {CLIP_EQ_LIMIT_DB,CLIP_LIMITER_MIN_DB,DEFAULT_CLIP_LIMITER_DB,ROLE_TARGET_LUFS,type ClipAudioEffects,type ClipAudioRole} from '../../core/sequence/clipAudioEffects';
import {useEffect,useRef,useState} from 'react';
import {NumberField} from './NativeInspectorFields';

export interface ClipAudioEffectChange {
  bassDb?:number;
  trebleDb?:number;
  ceilingDb?:number|null;
  treatmentRole?:ClipAudioRole;
  enhanceSpeech?:boolean;
  clearNormalization?:boolean;
}

type Measurement={targetLufs:number;measuredLufs:number;gainDb:number};
const roleNames={speech:'会話',music:'音楽',effect:'効果音'} as const;

export function NativeClipAudioEffects({effects,sourceRole,ducking,disabled,onEdit,onMeasure,onDucking}:{
  effects?:ClipAudioEffects;
  sourceRole:ClipAudioRole;
  ducking:boolean;
  disabled:boolean;
  onMeasure(signal:AbortSignal):Promise<Measurement|null>;
  onDucking(enabled:boolean):Promise<boolean>;
  onEdit(change:ClipAudioEffectChange):Promise<boolean>;
}) {
  const ceiling=effects?.ceilingDb, role=effects?.treatmentRole??sourceRole;
  const work=useRef<AbortController|null>(null);
  const [message,setMessage]=useState('');
  useEffect(()=>()=>work.current?.abort(),[]);
  async function measure(){
    if(work.current)return;
    const controller=new AbortController();
    work.current=controller;
    setMessage('ラウドネスを測定中…');
    try{
      const result=await onMeasure(controller.signal);
      if(!controller.signal.aborted)setMessage(result
        ?`素材 ${result.measuredLufs} LUFS · 目標 ${result.targetLufs} LUFS · 補正 ${result.gainDb} dB`
        :'編集内容が変わりました。もう一度測定してください。');
    }catch(error){if(!controller.signal.aborted)setMessage(error instanceof Error?error.message:'音量を測れませんでした。');}
    finally{work.current=null;}
  }
  return <details className="native-clip-audio-effects">
    <summary>音の効果</summary>
    <fieldset disabled={disabled} aria-label="音を整える" data-audio-treatment>
      <legend>音を整える</legend>
      <label>音の種類<select aria-label="音の種類" value={effects?.treatmentRole??''} onChange={event=>{
        const next=event.currentTarget.value as ClipAudioRole;
        if(next){setMessage('');void onEdit({treatmentRole:next});}
      }}>
        <option value="" disabled>{roleNames[sourceRole]}（自動）</option>
        {Object.entries(roleNames).map(([value,label])=><option key={value} value={value}>{label}</option>)}
      </select></label>
      <button type="button" onClick={()=>void measure()}>音の大きさを揃える（{ROLE_TARGET_LUFS[role]} LUFS）</button>
      {effects?.normalizationDb!==undefined&&<button type="button" onClick={()=>{
        setMessage('');void onEdit({clearNormalization:true});
      }}>音量の補正を外す（{effects.normalizationDb} dB）</button>}
      {message&&<p className="native-subtle" role="status">{message}</p>}
      {role==='speech'&&<label className="native-check"><input type="checkbox" checked={effects?.enhanceSpeech===true}
        onChange={event=>void onEdit({enhanceSpeech:event.currentTarget.checked})}/>会話を聞きやすくする</label>}
      <label className="native-check"><input type="checkbox" checked={ducking}
        onChange={event=>void onDucking(event.currentTarget.checked)}/>会話の間に音楽を下げる（案件全体）</label>
    </fieldset>
    <fieldset disabled={disabled} aria-label="クリップの音の効果">
      <NumberField label="低音（dB）" value={effects?.eq?.bassDb??0} min={-CLIP_EQ_LIMIT_DB} max={CLIP_EQ_LIMIT_DB}
        onCommit={bassDb=>onEdit({bassDb})}/>
      <NumberField label="高音（dB）" value={effects?.eq?.trebleDb??0} min={-CLIP_EQ_LIMIT_DB} max={CLIP_EQ_LIMIT_DB}
        onCommit={trebleDb=>onEdit({trebleDb})}/>
      <label className="native-check"><input type="checkbox" checked={ceiling!==undefined}
        onChange={event=>void onEdit({ceilingDb:event.currentTarget.checked?DEFAULT_CLIP_LIMITER_DB:null})}/>
        音量の上限を抑える
      </label>
      {ceiling!==undefined&&<NumberField label="上限（dB）" value={ceiling} min={CLIP_LIMITER_MIN_DB} max={0}
        onCommit={ceilingDb=>onEdit({ceilingDb})}/>}
      <button type="button" disabled={!effects?.eq && ceiling===undefined}
        onClick={()=>void onEdit({bassDb:0,trebleDb:0,ceilingDb:null})}>低音・高音と上限を初期化</button>
    </fieldset>
  </details>;
}
