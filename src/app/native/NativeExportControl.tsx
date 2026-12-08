import type { SequenceDocument } from '../../core/sequence/model';
import { VIDEO_BITRATES_MBPS, type NativeExportBitrate } from '../../shared/nativeExport';
import { PaidOfferBand, usePaidOfferResult } from '../offer/PaidOfferBand';
import {reportEditorError} from './notificationHistory';
import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import {TaskProgress} from '../components/TaskProgress';
import { nativeRequest, NativeApiError, type NativeSession } from './api';
import type { NativeExportStatus,NativeExportPreflight } from '../../shared/nativeExport';
import {nativeExportSettings,type NativeExportSettings} from '../../shared/nativeExport';
import {RENDER_PRESETS,presetLabel,resolutionLabel,type RenderPresetId,type RenderResolution,type RenderQuality} from '../../shared/renderPreset';
import {loadNamedVideoPresets,loadStoredRenderOptions,saveNamedVideoPreset,saveStoredRenderOptions,VIDEO_PRESET_NAME_LIMIT} from '../../shared/renderPresetStorage';
import { projectExportUi } from './availableProjectExport';
import { isEscape } from './keyboard';
import { markMilestone } from './milestones';

const useProjectFold = projectExportUi?.useProjectFold ?? (() => ({ bodyId:'', expanded:false, busy:false, setExpanded:noProjectFold, setBusy:noProjectFold }));
function noProjectFold(): void {}

const labels: Record<NativeExportStatus['phase'], string> = { queued:'順番待ち',preparing:'素材を確認中',audio:'音声を準備中',rendering:'映像を描画中',finalizing:'動画を仕上げ中',complete:'書き出しが完了しました',cancelled:'書き出しを中止しました',failed:'書き出しできませんでした' };
const active = (job: NativeExportStatus | null) => !!job && !['complete','cancelled','failed'].includes(job.phase);
type StartRequest = {sessionId:string;expectedRevision:number;executionId:string;settings?:NativeExportSettings;queue?:true};
type History = {jobs:NativeExportStatus[];total:number;nextOffset:number|null};
const storageKey=(id:string)=>`harness.native.export.pending:${id}`;
const message=(error:unknown)=>error instanceof Error?error.message:String(error);
function videoFailureAdvice(error: string) {
  if (/空き容量|ENOSPC|No space left on device/i.test(error)) return {
    cause:'保存先の空き容量が足りません。',
    next:'空きを増やすか、解像度や画質を下げて書き出し直してください。',
  };
  // サーバーの文は素材名を挟む（「素材「main.mp4」が変更されています」sequence/assets.ts）。名前の有無どちらでも拾う。
  if (/素材(?:「[^」]*」)?が(?:書き換え|変更)|保存時の素材と内容が一致しません/.test(error)) return {
    cause:'書き出しに使う素材が、保存した時から変わっています。',
    next:'素材を保存した時の状態に戻してから、もう一度書き出してください。',
  };
  if (/素材(?:「[^」]*」)?が見つから|素材を読み取れません/.test(error)) return {
    cause:'書き出しに使う素材を読み取れませんでした。',
    next:'外付けドライブの接続と素材の場所を確認してください。移動した素材は素材欄からリンクし直せます。',
  };
  return {
    cause:'動画の書き出しが途中で止まりました。',
    next:'エラーの詳細を確認し、書き出し設定を見直してからもう一度お試しください。',
  };
}
const qualityLabels={high:'高画質',standard:'標準',light:'軽量'};
const FAST_LABEL='速い方式',OLD_LABEL='今までの方式';
function jobSettingsLabel(job:NativeExportStatus):string {
  // Older records may know only some fields; never infer their encoding settings.
  return [job.settings&&({full:'そのまま','1080p':'1080p','720p':'720p'})[job.settings.resolution],
    job.outputResolution&&`${job.outputResolution.width}×${job.outputResolution.height}`,
    job.settings&&(job.settings.bitrateMbps?`${job.settings.bitrateMbps} Mbps`:qualityLabels[job.settings.quality]),job.settings&&(job.settings.engine==='canvas'?FAST_LABEL:OLD_LABEL)].filter(Boolean).join(' · ');
}
/** 書き出し方式の選択。書き出しを始めた時だけ覚える（解像度・画質の記憶と同じ）。保存先が使えなくても書き出しは止めない。
 * 既定は速い方式: 値が無い（または 'canvas'）= 速い方式、'screenshot' = 今までの方式を選んだ記録。鍵は旧来の切り替えと同じ。 */
const ENGINE_STORAGE_KEY='harness.nativeExport.engine';
function loadStoredFast():boolean {try{return localStorage.getItem(ENGINE_STORAGE_KEY)!=='screenshot';}catch{return true;}}
function saveStoredFast(fast:boolean):void {try{if(fast)localStorage.removeItem(ENGINE_STORAGE_KEY);else localStorage.setItem(ENGINE_STORAGE_KEY,'screenshot');}catch{/* 記憶できなくても書き出しは続ける */}}
/** GET /export/engines の答え。形が違えば使えない扱い（切り替えを出さない）。 */
function canvasOffered(value:unknown):boolean {
  if(!value||typeof value!=='object')return false;
  const canvas=(value as {canvas?:unknown}).canvas;
  return !!canvas&&typeof canvas==='object'&&(canvas as {available?:unknown}).available===true;
}
function readPending(projectId:string):StartRequest|null {
  const raw=sessionStorage.getItem(storageKey(projectId));if(!raw)return null;
  const value=JSON.parse(raw);
  if(typeof value.sessionId!=='string'||typeof value.executionId!=='string'||!Number.isSafeInteger(value.expectedRevision)||value.expectedRevision<0||
    value.queue!==undefined&&value.queue!==true)
    throw new Error('前回の書き出し要求を読み取れません。書き出し履歴を確認してください。');
  if(value.settings!==undefined)value.settings=nativeExportSettings(value.settings);
  return value;
}
export interface NativeExportHandle {queue():void}
interface NativeExportProps { projectId: string; sequence?:SequenceDocument; disabled: boolean; revision: number; resolution:{width:number;height:number};save(): Promise<boolean>;onBusyChange?(busy:boolean):void;
  /** 指定があれば新しい書き出しを始めさせず、理由をボタンの title と見える補足文で示す（試し表示中など）。 */
  disabledReason?:string;
  /** この画面で開始・回収・監視した実行中ジョブが完了した時に、1ジョブにつき1回だけ呼ぶ（履歴で選んだ過去のジョブでは呼ばない）。 */
  onComplete?(job:NativeExportStatus):void; claimPaidOffer?():boolean; onOpenHelp?():void;
}
export const NativeExportControl = forwardRef<NativeExportHandle,NativeExportProps>(function NativeExportControl(
  {projectId,sequence,disabled,disabledReason,revision,resolution,save,onBusyChange,onComplete,claimPaidOffer,onOpenHelp},ref,
) {
  const [job,setJob]=useState<NativeExportStatus|null>(null),[history,setHistory]=useState<History>({jobs:[],total:0,nextOffset:null});
  const qualityHintId=useId();
  const projectFold=useProjectFold(),{setExpanded:foldTrack}=projectFold;
  const [opened,setOpened]=useState(false),[starting,setStarting]=useState(false),[error,setError]=useState<string|null>(null);
  const trigger=useRef<HTMLButtonElement>(null),panel=useRef<HTMLElement>(null),focusOnOpen=useRef(false);
  const revealPanel=()=>{
    if(opened)panel.current?.focus({preventScroll:true});
    else{focusOnOpen.current=true;setOpened(true);}
  };
  const closePanel=()=>{
    setOpened(false);
    trigger.current?.focus({preventScroll:true});
  };
  useLayoutEffect(()=>{
    if(opened&&focusOnOpen.current){focusOnOpen.current=false;panel.current?.focus({preventScroll:true});}
  },[opened]);
  // パネルが閉じたら専用の書き出し欄も畳む。既定は閉じた状態。
  useEffect(()=>{if(!opened)foldTrack(false);},[opened,foldTrack]);
  const [checking,setChecking]=useState(false),[preflight,setPreflight]=useState<NativeExportPreflight|null>(null);
  const warning=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(preflight?.issues.length)warning.current?.focus();},[preflight]);
  useEffect(()=>{const failure=error??job?.error;if(failure)reportEditorError(projectId,'書き出し',failure);},[projectId,error,job?.error]);
  const [configuring,setConfiguring]=useState(false),[settings,setSettings]=useState<NativeExportSettings>(()=>{
    const {resolution,quality}=loadStoredRenderOptions();return {resolution,quality};
  });
  const [videoPresets,setVideoPresets]=useState(loadNamedVideoPresets);
  const [presetName,setPresetName]=useState(''),[presetMessage,setPresetMessage]=useState('');
  function rememberVideoPreset(){
    if(!saveNamedVideoPreset(presetName,settings)){
      setPresetMessage('プリセットを保存できませんでした。未使用の名前と保存先を確認してください。');
      return;
    }
    setVideoPresets(loadNamedVideoPresets());
    setPresetMessage(`「${presetName.trim()}」を保存しました。`);
    setPresetName('');
  }
  // 書き出し方式: この機械で速い方式が使えると分かった時だけ選択を出す。既定は速い方式。解像度が「そのまま」以外の時は、
  // 速い方式の選択のままでも書き出しは今までの方式で行われる（サーバーが決める。止めない）。
  const [canvasAvailable,setCanvasAvailable]=useState(false);
  const [fast,setFast]=useState(loadStoredFast);
  const chooseSettings=(next:NativeExportSettings)=>setSettings(next);
  const [pending,setPending]=useState<StartRequest|null>(null),[loading,setLoading]=useState(true);
  const [storageBroken,setStorageBroken]=useState(false);
  const [verifying,setVerifying]=useState(false);
  const historyRefresh=useRef(0);
  const projectEpoch=useRef(0);
  const {offerJobId, showPaidOfferFor, dismissPaidOffer}=usePaidOfferResult(claimPaidOffer);
  const onCompleteRef=useRef(onComplete);
  // Assign before paint, not during render, so a render that throws or bails out never leaves
  // a stale callback wired in.
  useLayoutEffect(()=>{onCompleteRef.current=onComplete;});
  const completed=useRef(new Set<string>());
  const notifyComplete=(value:NativeExportStatus)=>{
    if(value.phase!=='complete'||completed.current.has(value.id))return;
    completed.current.add(value.id);
    markMilestone('export');
    showPaidOfferFor(value);
    try{onCompleteRef.current?.(value);}
    catch(error){reportEditorError(projectId,'書き出し完了通知',message(error));}
  };
  const record=(value:NativeExportStatus)=>{
    setJob(value);setHistory(previous=>{
      const jobs=[value,...previous.jobs.filter(item=>item.id!==value.id)];
      return {...previous,jobs,total:Math.max(previous.total,jobs.length)};
    });
  };
  const accepted=(value:NativeExportStatus)=>{
    // If browser storage fails, keep the request unresolved; replay is still safe.
    sessionStorage.removeItem(storageKey(projectId));setPending(null);record(value);setError(null);setConfiguring(false);
    // Our own request (including one recovered after a lost response) may already be complete.
    notifyComplete(value);
    // A recovered job outside the loaded page already belongs to the server's total.
    const generation=++historyRefresh.current;
    void nativeRequest<History>(projectId,'/export/list').then(result=>{
      if(generation!==historyRefresh.current)return;
      setHistory(result);
      // The refreshed list can replace our still-running entry with one that already
      // completed between the accept and this refresh, tearing down the poller before
      // it gets a chance to notify. Catch that transition here too.
      // 受付から取り直しまでの間に失敗・完了した時も、表示中の書き出しを一覧の状態へ合わせる。
      // 合わせないと、実行中ではないので状態の取得も始まらず、受付時の「素材を確認中」のまま止まる。
      const refreshed=result.jobs.find(item=>item.id===value.id);
      if(refreshed)setJob(previous=>previous?.id===refreshed.id?refreshed:previous);
      const watched=new Set([value.id,...history.jobs.filter(active).map(item=>item.id)]);
      for(const item of result.jobs)if(watched.has(item.id))notifyComplete(item);
    }).catch(error=>{if(generation===historyRefresh.current)setError(message(error));});
  };
  useEffect(()=>{
    projectEpoch.current++;historyRefresh.current++;setStarting(false);setChecking(false);
    const controller=new AbortController();setLoading(true);setJob(null);setError(null);setPending(null);setPreflight(null);setHistory({jobs:[],total:0,nextOffset:null});
    let saved:StartRequest|null=null;
    try{saved=readPending(projectId);setPending(saved);setStorageBroken(false);if(saved)setOpened(true);}catch(error){setError(message(error));setStorageBroken(true);}
    void nativeRequest<History>(projectId,'/export/list',undefined,controller.signal).then(async result=>{
      setHistory(result);setJob(result.jobs[0]??null);
      if(saved){
        const lookup=await nativeRequest<{job:NativeExportStatus|null}>(projectId,'/export/request',undefined,controller.signal,{executionId:saved.executionId});
        if(lookup.job)accepted(lookup.job);
      }
    }).catch(error=>{if(!controller.signal.aborted)setError(message(error));}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>{projectEpoch.current++;controller.abort();};
  },[projectId]);
  useEffect(()=>{
    // 取得できない時は切り替えを出さない（今の方式だけで書き出せる状態を保つ）。失敗は知らせない。
    const controller=new AbortController();setCanvasAvailable(false);
    void nativeRequest<unknown>(projectId,'/export/engines',undefined,controller.signal)
      .then(result=>{if(!controller.signal.aborted)setCanvasAvailable(canvasOffered(result));}).catch(()=>undefined);
    return ()=>controller.abort();
  },[projectId]);
  const running=history.jobs.find(item=>active(item)&&item.phase!=='queued')??history.jobs.find(active)??null;
  const activeIds=history.jobs.filter(active).map(item=>item.id).sort().join('\0');
  // 理由つきの停止も、通常の disabled と同じく「新しく始める」操作だけを止める（再確認と実行中の表示は残す）。
  const blocked=disabled||!!disabledReason,reason=disabledReason&&!pending&&!running?disabledReason:undefined;
  // 書き出し中は音声の補正を受け付けない（サーバーも 409 で拒否する）。上位へ状態だけ伝える。
  useEffect(()=>{onBusyChange?.(!!running||starting);},[running?.id,running?.phase,starting,onBusyChange]);
  useEffect(()=>{
    if(!activeIds)return;
    const controller=new AbortController();let busy=false;
    const timer=setInterval(()=>{
      if(busy)return;busy=true;
      void Promise.all(activeIds.split('\0').map(async id=>{
        try{
          const value=await nativeRequest<NativeExportStatus>(projectId,'/export/status',undefined,controller.signal,{job:id});
          if(controller.signal.aborted)return;
          setHistory(previous=>({...previous,jobs:previous.jobs.map(item=>item.id===value.id&&active(item)?value:item)}));
          setJob(previous=>previous?.id===value.id&&active(previous)?value:previous);
          notifyComplete(value);
        }catch(error){if(!controller.signal.aborted)setError(message(error));}
      })).finally(()=>{busy=false;});
    },500);
    return ()=>{controller.abort();clearInterval(timer);};
  },[projectId,activeIds]);
  const submit=async(request:StartRequest)=>{
    const generation=projectEpoch.current;
    try{const value=await nativeRequest<NativeExportStatus>(projectId,'/export',request);if(generation===projectEpoch.current)accepted(value);}
    catch(error){
      if(generation!==projectEpoch.current)return;
      // A successful absence lookup alone cannot prove a delayed POST will never arrive.
      // Always retain and replay the exact request until the server returns a job or rejects it.
      if(error instanceof NativeApiError&&[400,409,422,429].includes(error.status)){
        sessionStorage.removeItem(storageKey(projectId));setPending(null);throw error;
      }
      const result=await nativeRequest<{job:NativeExportStatus|null}>(projectId,'/export/request',undefined,undefined,{executionId:request.executionId}).catch(()=>null);
      if(generation!==projectEpoch.current)return;
      if(result?.job)accepted(result.job);else throw error;
    }
  };
  const start=async(queue=false)=>{
    if(!opened)revealPanel();
    if(starting||loading||storageBroken)return;
    if(running&&!pending&&!queue){setJob(running);return;}
    if(blocked&&!pending)return;
    const generation=projectEpoch.current,owns=()=>generation===projectEpoch.current;
    setStarting(true);setPreflight(null);if(!pending)setError(null);
    try {
      if(pending){await submit(pending);return;}
      // 速い方式は名指しせず既定に任せる（使えない条件ではサーバーが今までの方式にする）。今までの方式を選んだ時だけ名指しする。
      const useOld=canvasAvailable&&!fast;
      const selectedSettings=nativeExportSettings({...settings,...(useOld?{engine:'screenshot'}:{})});
      // Match the old dialog's start-time memory without making it authoritative
      // for pending retries. Only resolution and quality go to the dialog's shared preset.
      saveStoredRenderOptions({...loadStoredRenderOptions(),resolution:selectedSettings.resolution,quality:selectedSettings.quality});
      if(canvasAvailable)saveStoredFast(fast);
      if(!await save()||!owns())return;
      const state=await nativeRequest<NativeSession>(projectId,'/session',{});
      if(!owns())return;
      setChecking(true);
      const checked=await nativeRequest<NativeExportPreflight>(projectId,'/export/preflight',{sessionId:state.sessionId,expectedRevision:state.document.revision});
      if(!owns())return;setPreflight(checked);if(checked.issues.length)return;
      const request:StartRequest={sessionId:state.sessionId,expectedRevision:state.document.revision,executionId:crypto.randomUUID(),settings:selectedSettings,...(queue?{queue:true}:{})};
      sessionStorage.setItem(storageKey(projectId),JSON.stringify(request));setPending(request);
      await submit(request);
    }catch(error){if(owns())setError(message(error));}finally{if(owns()){setStarting(false);setChecking(false);}}
  };
  useImperativeHandle(ref,()=>({queue:()=>void start(true)}));
  const older=async()=>{
    if(history.nextOffset===null||loading)return;setLoading(true);
    try{
      const result=await nativeRequest<History>(projectId,'/export/list',undefined,undefined,{offset:String(history.nextOffset)});
      setHistory(previous=>({...result,jobs:[...previous.jobs,...result.jobs.filter(item=>!previous.jobs.some(existing=>existing.id===item.id))]}));
    }catch(error){setError(message(error));}finally{setLoading(false);}
  };
  const settingsFieldset=useRef<HTMLFieldSetElement>(null), focusSettings=useRef(false);
  useLayoutEffect(()=>{
    if(configuring&&!pending&&focusSettings.current){
      focusSettings.current=false;
      settingsFieldset.current?.focus();
    }
  },[configuring,pending]);
  const failure=job?.phase==='failed'?videoFailureAdvice(job.error??''):null;
  const download=async(value:NativeExportStatus)=>{
    if(verifying||!value.downloadUrl)return;setVerifying(true);setError(null);
    try {
      await nativeRequest(projectId,'/export/verify',undefined,undefined,{job:value.id});
      const anchor=document.createElement('a');anchor.href=value.downloadUrl;anchor.download='';document.body.append(anchor);anchor.click();anchor.remove();
    }catch(error){setError(message(error));}finally{setVerifying(false);}
  };
  return <div className="native-export">
    <button ref={trigger} className="btn-primary" data-tutorial="export" data-native-script-flush disabled={starting||loading||storageBroken||(blocked&&!pending&&!running)} title={reason} onClick={()=>{if(pending||running)void start();else{revealPanel();setConfiguring(true);setJob(null);setError(null);dismissPaidOffer();}}}>{pending?'開始状況を再確認':running?'書き出し中…':starting?checking?'素材を確認中…':'保存中…':'書き出し'}</button>
    {reason&&<span className="native-export-reason">{reason}</span>}
    {(history.jobs.length>0||error||!!preflight?.issues.length)&&!opened&&<button aria-label="書き出し結果を表示" onClick={revealPanel}>↓</button>}
    {opened&&<section ref={panel} className="native-export-panel" role="region" aria-label="動画の書き出し" tabIndex={-1}
      onKeyDown={event=>{
        if(event.defaultPrevented||!isEscape(event.nativeEvent)||event.nativeEvent.keyCode===229||!(event.target instanceof Node)||!event.currentTarget.contains(event.target))return;
        if(event.target instanceof HTMLSelectElement){
          try{if(event.target.matches(':open'))return;}
          catch{return;} // Older browsers cannot distinguish an open native picker.
        }
        event.preventDefault();event.stopPropagation();closePanel();
      }}>
      <div className="native-export-heading"><strong role="heading" aria-level={3}>{pending?'開始状況を確認してください':starting?checking?'素材と接続を確認しています':'書き出しを準備しています':job?labels[job.phase]:'動画の書き出し'}</strong>{projectExportUi&&<projectExportUi.ProjectExportToggle fold={projectFold}/>}<button aria-label="書き出しパネルを閉じる" onClick={closePanel}>×</button></div>
      {starting&&<TaskProgress compact label={checking?'素材と接続を確認しています':'編集を保存して書き出しを準備しています'}/>}
      {loading&&<TaskProgress compact label="書き出し履歴を確認しています"/>}
      {verifying&&<TaskProgress compact label="動画を確認しています"/>}
      {!!preflight?.issues.length&&<div ref={warning} tabIndex={-1} className="native-export-preflight" role="alert"><strong>素材を確認できないため、書き出しを開始していません</strong>
        <ul>{preflight.issues.map(issue=><li key={issue.assetId}><b>{issue.name}</b><span>{issue.message}</span></li>)}</ul>
        <p>接続を確認し、場所を変更した素材は素材欄の「リンクし直す」で指定してから、もう一度開始してください。</p>
      </div>}
      {running&&!configuring&&!pending&&<button type="button" disabled={blocked||loading||storageBroken}
        onClick={()=>setConfiguring(true)}>追加の書き出し設定</button>}
      {configuring&&!pending&&<fieldset ref={settingsFieldset} tabIndex={-1} className="native-export-settings" disabled={starting||blocked||loading||storageBroken}>
        <legend>書き出し設定</legend>
        {videoPresets.length>0&&<label>保存したプリセット<select value="" onChange={event=>{
          const preset=videoPresets.find(item=>item.name===event.target.value);
          if(preset)chooseSettings(preset.settings);
        }}>
          <option value="" disabled>選択してください</option>
          {videoPresets.map(preset=><option key={preset.name} value={preset.name}>{preset.name}</option>)}
        </select></label>}
        <div className="native-export-presets">{(Object.keys(RENDER_PRESETS) as RenderPresetId[]).map(id=><button key={id} aria-pressed={settings.resolution===RENDER_PRESETS[id].resolution&&settings.quality===RENDER_PRESETS[id].quality} onClick={()=>chooseSettings({...settings,resolution:RENDER_PRESETS[id].resolution,quality:RENDER_PRESETS[id].quality})}>{presetLabel(id,resolution.width===resolution.height?'square':resolution.width>resolution.height?'landscape':'portrait')}</button>)}</div>
        <label>形式<select aria-label="書き出し形式" value={settings.container??'mp4'}
          onChange={event=>chooseSettings({...settings,container:event.target.value==='mov'?'mov':undefined})}>
          <option value="mp4">MP4</option><option value="mov">MOV</option>
        </select></label>
        <label>映像ビットレートの目安<select aria-label="映像ビットレートの目安" value={settings.bitrateMbps??''}
          onChange={event=>chooseSettings({...settings,bitrateMbps:event.target.value?Number(event.target.value) as NativeExportBitrate:undefined})}>
          <option value="">自動（画質に合わせる）</option>
          {VIDEO_BITRATES_MBPS.map(value=><option key={value} value={value}>{value} Mbps</option>)}
        </select></label>
        <label>解像度<select aria-label="書き出し解像度" value={settings.resolution} onChange={event=>chooseSettings({...settings,resolution:event.target.value as RenderResolution})}>
          <option value="full">そのまま（{resolutionLabel(resolution.width,resolution.height,'full')}）</option>
          <option value="1080p">1080p（{resolutionLabel(resolution.width,resolution.height,'1080p')}）</option>
          <option value="720p">720p・軽量（{resolutionLabel(resolution.width,resolution.height,'720p')}）</option>
        </select></label>
        <label>画質<select aria-label="書き出し画質" aria-describedby={settings.bitrateMbps?qualityHintId:undefined} disabled={!!settings.bitrateMbps} value={settings.quality} onChange={event=>setSettings(previous=>({...previous,quality:event.target.value as RenderQuality}))}>
          <option value="high">高画質</option><option value="standard">標準</option><option value="light">軽量</option>
        </select></label>
        {settings.bitrateMbps&&<p id={qualityHintId} className="native-subtle">画質を選ぶには、映像ビットレートの目安を「自動」に戻してください。</p>}
        <details>
          <summary>プリセットに名前を付けて保存</summary>
          <label>プリセット名<input maxLength={VIDEO_PRESET_NAME_LIMIT} value={presetName} onChange={event=>{
            setPresetName(event.target.value);setPresetMessage('');
          }}/></label>
          <button type="button" disabled={!presetName.trim()} onClick={rememberVideoPreset}>書き出しプリセットを保存</button>
          {presetMessage&&<p className="native-subtle" role="status">{presetMessage}</p>}
        </details>
        {(settings.container||settings.bitrateMbps)&&<p className="native-subtle">この形式・ビットレートでは今までの方式で書き出します。</p>}
        {canvasAvailable&&!settings.container&&!settings.bitrateMbps&&<div>
          <span className="native-subtle">書き出しの方式</span>
          <label className="native-check"><input type="radio" name="native-export-engine" checked={fast} onChange={()=>setFast(true)}/>{FAST_LABEL}（おすすめ）</label>
          <label className="native-check"><input type="radio" name="native-export-engine" checked={!fast} onChange={()=>setFast(false)}/>{OLD_LABEL}</label>
          <p className="native-subtle">{fast&&settings.resolution!=='full'?'速い方式は解像度「そのまま」の時だけ使えます。今の解像度では今までの方式で書き出します。'
            :'速い方式は Mac の圧縮回路を使い、約2倍速く書き出します。ファイルは大きくなります。'}</p>
          {onOpenHelp&&<button type="button" className="help-nav-btn" aria-label="書き出しの方式の使い方を見る" onClick={onOpenHelp}>使い方を見る</button>}
        </div>}
        <p className="native-subtle">{resolutionLabel(resolution.width,resolution.height,settings.resolution)} · 編集を保存して、この設定で書き出します。</p>
        <p className="native-subtle">1080p は拡大せず、720p は元の寸法の2/3に縮小します。</p>
        <p className="native-subtle">開始前に素材と接続を確認します。外付けの素材は完了まで接続を保ち、移動・変更しないでください。</p>
        {/* F13: 開始ボタンはパネルの下端に固定し、設定の部分だけが送られる（窓の高さ 760px でも送らずに見える）。 */}
        {!running&&<div className="native-export-start"><button type="button" data-steel-primary data-native-script-flush onClick={()=>void start()}>書き出し開始</button></div>}
        <button type="button" data-native-script-flush onClick={()=>void start(true)}>キューに追加</button>
      </fieldset>}
      {pending&&<p className="native-subtle">前回の開始要求を確認できていません。「開始状況を再確認」で同じ要求を確認できます。</p>}
      {job?.historical&&<p className="native-subtle">以前の書き出しです。動画を保存するときにファイルを確認します。</p>}
      {job?.settings&&job.outputResolution&&<p className="native-subtle">{jobSettingsLabel(job)}</p>}
      {(job?.phase==='complete'||job?.phase==='queued')&&job.notice&&<p className="native-subtle" role="status">{job.notice}</p>}
      {job&&<><p className="native-subtle">{new Date(job.createdAt).toLocaleString('ja-JP')} 開始{revision!==job.revision?' · 開始時の編集内容を書き出します':''}</p>
        {active(job)&&<><TaskProgress label={labels[job.phase]} value={job.phase==='rendering'&&job.totalFrames?job.completedFrames/job.totalFrames:job.phase==='audio'?job.audioProgress:undefined} detail={job.phase==='rendering'?`${job.completedFrames} / ${job.totalFrames} フレーム`:undefined}/>
          <button onClick={()=>{void nativeRequest<NativeExportStatus>(projectId,'/export/cancel',{},undefined,{job:job.id}).then(record).catch(error=>setError(message(error)));}}>中止</button></>}
        {job.phase==='complete'&&job.downloadUrl&&<a className="native-export-download" href={job.downloadUrl} download aria-disabled={verifying} onClick={event=>{event.preventDefault();void download(job);}}>{verifying?'動画を確認中…':'動画を保存'}</a>}
      </>}
      {job?.phase==='complete'&&job.id===offerJobId&&<PaidOfferBand onDismiss={dismissPaidOffer}/>}
      {failure&&<>
        <div role="alert" className="native-export-error">
          <strong>{failure.cause}</strong>
          <p>{failure.next}</p>
          {job?.error&&<details><summary>エラーの詳細</summary><p>{job.error}</p></details>}
        </div>
        {!configuring&&!pending&&<button type="button" disabled={blocked||loading||storageBroken||starting}
          onClick={()=>{focusSettings.current=true;setConfiguring(true);}}>書き出し設定を見直す</button>}
      </>}
      {(error||(!failure&&job?.error))&&<p role="alert" className="native-export-error">{error??job?.error}</p>}
      {history.jobs.length>0&&<details className="native-export-history"><summary>書き出し履歴（{history.total}件）</summary>
        <ul aria-label="書き出し履歴">{history.jobs.map(item=><li key={item.id}><button aria-pressed={item.id===job?.id} onClick={()=>{setJob(item);setError(null);dismissPaidOffer();}}>
          <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString('ja-JP')}</time><span>{labels[item.phase]}</span>
          {jobSettingsLabel(item)&&<span className="native-subtle">{jobSettingsLabel(item)}</span>}
        </button></li>)}</ul>
        {history.nextOffset!==null&&<button disabled={loading} onClick={()=>void older()}>以前の履歴を表示</button>}
      </details>}
      {projectExportUi&&<projectExportUi.NativeProjectExportControl projectId={projectId} sequence={sequence} disabled={disabled} save={save} fold={projectFold} claimPaidOffer={claimPaidOffer} />}
    </section>}
  </div>;
});
