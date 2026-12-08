import {useEffect,useRef,useState} from 'react';
import {useFocusTrap} from '../../useFocusTrap';
import {useNativeFileReference} from '../useNativeFileReference';
import {CAPTION_AREA_LABEL,MAX_STYLE_FRAMES,MIN_STYLE_FRAMES,STYLE_FIELD_LABEL,STYLE_FIELDS,type CaptionArea,type StyleField,type StyleSummary} from '../../../shared/referenceStyle';
import {askAiToRead,styleApi,type MeasureView} from './styleApi';
import {EMPTY_MANUAL_FORM,ManualStyleForm,type ManualForm} from './ManualStyleForm';
import {ApiError} from '../../fetchJson';
import {PlainValueView} from './PlainValueView';
import {AI_RETRY_HEAD,fieldValue,LOW_CONFIDENCE,NOT_APPLIED_HEAD,NOT_COPIED,NOT_MEASURED,RESHUFFLE_FAILED,RIGHTS_LABEL,SEND_NOTICE} from './styleCopy';

type Step={kind:'pick'}|{kind:'busy';label:string}|{kind:'choose';view:MeasureView;dropped:ReadonlySet<number>}|{kind:'reshuffle-failed';view:MeasureView}
  |{kind:'waiting';view:MeasureView}|{kind:'ask-failed';view:MeasureView}|{kind:'manual';view:MeasureView}|{kind:'review';view:MeasureView;fields:ReadonlySet<StyleField>;name:string};
const message=(cause:unknown)=>cause instanceof Error?cause.message:String(cause);
const review=(view:MeasureView):Step=>({kind:'review',view,fields:new Set(STYLE_FIELDS.filter(f=>view.observed?.[f]?.adopt)),name:''});

/** お手本の動画 → 字幕のコマを選ぶ → AI か手入力で読む → 当てる欄を選んで保存。閉じるとコマは消える。 */
export function ReferenceStyleImportDialog({projectId,onClose,onSaved}:{projectId:string;onClose():void;onSaved(style:StyleSummary):void}){
  const root=useRef<HTMLDivElement>(null),files=useNativeFileReference(),measure=useRef<string|null>(null),alive=useRef(true);
  const [step,setStep]=useState<Step>({kind:'pick'}),[file,setFile]=useState<File|null>(null),[rights,setRights]=useState(false);
  const [area,setArea]=useState<CaptionArea>('bottom'),[error,setError]=useState<string|null>(null),[manualForm,setManualForm]=useState<ManualForm>(EMPTY_MANUAL_FORM);
  useFocusTrap(root);
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;const id=measure.current;measure.current=null;if(id)void styleApi.cancel(id).catch(()=>undefined);};},[]);
  useEffect(()=>{
    if(step.kind!=='waiting')return;
    const timer=window.setInterval(()=>{void styleApi.status(step.view.measureId).then(view=>{if(view.phase==='observed')setStep(review(view));}).catch(()=>undefined);},2000);
    return ()=>window.clearInterval(timer);
  },[step]);
  const run=async(label:string,work:()=>Promise<Step>,back:Step|((cause:unknown)=>Step))=>{
    setError(null);setStep({kind:'busy',label});
    try{setStep(await work());}catch(cause){setError(message(cause));setStep(typeof back==='function'?back(cause):back);}
  };
  const start=()=>file&&rights&&run('お手本を確かめて、字幕のコマを探しています',async()=>{
    const ref=await files.resolve(file);const view=await styleApi.start({projectId,path:ref.path,expectedSha256:ref.expectedFingerprint,rightsConfirmed:true,area});
    // 探している間に閉じられた時は、届いた計測をすぐ取り消す（コマを案件に残さない）。
    if(!alive.current){void styleApi.cancel(view.measureId).catch(()=>undefined);return {kind:'pick'};}
    measure.current=view.measureId;return {kind:'choose',view,dropped:new Set<number>()};},{kind:'pick'});
  // 入れ替えが途中で止まると、サーバーは半端なコマを消している。前のコマには戻らず「選び直す」か「やめる」だけを出す。
  // お手本の動画が差し替わっていた（410）・計測が片付いていた（404）時は、動画を選ぶところへ戻す。
  const reshuffle=(view:MeasureView)=>run('別のコマを探しています',async()=>({kind:'choose',view:await styleApi.reshuffle(view.measureId),dropped:new Set<number>()}),
    cause=>{if(cause instanceof ApiError&&(cause.status===410||cause.status===404)){measure.current=null;return {kind:'pick'};}return {kind:'reshuffle-failed',view};});
  // 依頼だけを送り直す（コマは選び終わり、サーバーは AI を待っている）。
  // 閉じた後は依頼を送らない（閉じる時に計測は取り消している）。
  const request=async(view:MeasureView):Promise<Step>=>{if(alive.current)await askAiToRead(projectId,view.measureId,view.frames.length);return {kind:'waiting',view};};
  // 送り直す前に様子を見る。AI がもう読み終えていれば、そのまま確かめの画面へ。
  const askAi=(view:MeasureView)=>run('AI に頼んでいます',async()=>{
    const now=await styleApi.status(view.measureId).catch(()=>null);
    return now?.phase==='observed'?review(now):request(view);},{kind:'ask-failed',view});
  const sendToAi=(s:Extract<Step,{kind:'choose'}>)=>{
    let chosen:MeasureView|null=null;
    return run('AI に頼んでいます',async()=>{chosen=await styleApi.select(s.view.measureId,kept(s));return request(chosen);},
      ()=>chosen?{kind:'ask-failed',view:chosen}:s);
  };
  const kept=(s:Extract<Step,{kind:'choose'}>)=>s.view.frames.map(f=>f.index).filter(i=>!s.dropped.has(i));
  const close=()=>{onClose();};
  return <div className="native-dialog-backdrop" onClick={close}>
    <div ref={root} className="native-dialog style-ref-dialog" role="dialog" aria-modal="true" aria-label="お手本から字幕のスタイルを作る" onClick={e=>e.stopPropagation()}>
      <div className="native-dialog-head"><strong>お手本から字幕のスタイルを作る</strong></div>
      {error&&<p role="alert" className="style-ref-error">{error}</p>}
      {step.kind==='pick'&&<>
        <label className="style-ref-input"><span>お手本の動画</span><input type="file" accept="video/*" data-testid="style-ref-file" onChange={e=>{setFile(e.target.files?.[0]??null);setRights(false);}}/></label>
        <label className="style-ref-check"><input type="checkbox" checked={rights} onChange={e=>setRights(e.target.checked)}/>{RIGHTS_LABEL}</label>
        <fieldset className="style-ref-area"><legend>字幕が出ているあたり</legend>
          {(Object.keys(CAPTION_AREA_LABEL) as CaptionArea[]).map(key=><label key={key}><input type="radio" name="style-ref-area" checked={area===key} onChange={()=>setArea(key)}/>{CAPTION_AREA_LABEL[key]}</label>)}</fieldset>
        <p className="style-ref-hint">{NOT_COPIED}</p>
        <div className="export-actions"><button type="button" className="export-cancel" onClick={close}>やめる</button>
          <button type="button" className="export-start" disabled={!file||!rights} onClick={()=>void start()}>字幕のコマを探す</button></div>
      </>}
      {step.kind==='busy'&&<p aria-live="polite">{step.label}</p>}
      {step.kind==='choose'&&<>
        <p>字幕が映っていないコマ・人の顔が大きく映ったコマは、押して外してください（{MIN_STYLE_FRAMES}〜{MAX_STYLE_FRAMES} 枚）。いま {kept(step).length} 枚を使います。</p>
        <div className="style-ref-grid">{step.view.frames.map(f=>{const off=step.dropped.has(f.index);
          return <button key={f.index} type="button" className={`style-ref-frame${off?' is-dropped':''}`} aria-pressed={!off}
            onClick={()=>{const next=new Set(step.dropped);if(off)next.delete(f.index);else next.add(f.index);setStep({...step,dropped:next});}}>
            <img src={styleApi.frameUrl(step.view.measureId,f.index)} alt={`${f.seconds.toFixed(1)} 秒のコマ`}/><span>{off?'外しました':`${f.seconds.toFixed(1)} 秒`}</span></button>;})}</div>
        <p className="style-ref-notice">{SEND_NOTICE}</p>
        <div className="export-actions style-ref-actions">
          <button type="button" className="export-cancel" onClick={()=>void reshuffle(step.view)}>別のコマにする</button>
          <button type="button" className="export-cancel" onClick={()=>setStep({kind:'manual',view:step.view})}>AI を使わずに手で入れる</button>
          <button type="button" className="export-start" disabled={kept(step).length<MIN_STYLE_FRAMES||kept(step).length>MAX_STYLE_FRAMES}
            onClick={()=>void sendToAi(step)}>AI に読ませる</button>
        </div>
      </>}
      {step.kind==='reshuffle-failed'&&<>
        <p>{RESHUFFLE_FAILED}</p>
        <div className="export-actions"><button type="button" className="export-cancel" onClick={close}>やめる</button>
          <button type="button" className="export-start" onClick={()=>void reshuffle(step.view)}>選び直す</button></div>
      </>}
      {step.kind==='ask-failed'&&<>
        <p>{AI_RETRY_HEAD}</p>
        <div className="export-actions style-ref-actions"><button type="button" className="export-cancel" onClick={close}>やめる</button>
          <button type="button" className="export-cancel" onClick={()=>setStep({kind:'manual',view:step.view})}>AI を使わずに手で入れる</button>
          <button type="button" className="export-start" onClick={()=>void askAi(step.view)}>AI にもう一度頼む</button></div>
      </>}
      {step.kind==='waiting'&&<>
        <p aria-live="polite">AI がコマを読んでいます。進み具合は AI タブで見られます。</p>
        <div className="export-actions"><button type="button" className="export-cancel" onClick={close}>やめる</button>
          <button type="button" className="export-cancel" onClick={()=>setStep({kind:'manual',view:step.view})}>AI を使わずに手で入れる</button></div>
      </>}
      {step.kind==='manual'&&<ManualStyleForm form={manualForm} onChange={setManualForm} onCancel={close} onSubmit={values=>void run('値を確かめています',async()=>review(await styleApi.manual(step.view.measureId,values)),step)}/>}
      {step.kind==='review'&&<>
        <p>当てる欄に印を付けてください。印の無い欄は、当てる時に今の字幕のままにします。</p>
        <table className="style-ref-fields"><tbody>{STYLE_FIELDS.map(field=>{const item=step.view.observed?.[field],why=step.view.unreadableReasons?.[field];
          return <tr key={field} className={item?undefined:'is-missing'}>
            <td><label className="style-ref-check"><input type="checkbox" disabled={!item} checked={step.fields.has(field)}
              onChange={e=>{const next=new Set(step.fields);if(e.target.checked)next.add(field);else next.delete(field);setStep({...step,fields:next});}}/>{STYLE_FIELD_LABEL[field]}</label></td>
            <td>{item?<PlainValueView value={fieldValue(field,item.value)}/>
              :why?`${NOT_MEASURED}（${why}）`:NOT_MEASURED}</td>
            <td className="style-ref-reason">{item&&(item.adopt?item.reason:`${LOW_CONFIDENCE}（${item.reason}）`)}</td></tr>;})}</tbody></table>
        {!!step.view.notApplied?.length&&<div className="style-ref-notice"><strong>{NOT_APPLIED_HEAD}</strong><ul>{step.view.notApplied.map((item,i)=><li key={i}>{item.description}</li>)}</ul></div>}
        <label className="style-ref-input"><span>スタイルの名前</span><input aria-label="スタイルの名前" maxLength={40} placeholder="例 Aさん風" value={step.name} onChange={e=>setStep({...step,name:e.target.value})}/></label>
        <div className="export-actions"><button type="button" className="export-cancel" onClick={close}>やめる</button>
          <button type="button" className="export-start" disabled={!step.name.trim()||!step.fields.size}
            onClick={()=>void run('保存しています',async()=>{const saved=await styleApi.save(step.view.measureId,step.name.trim(),STYLE_FIELDS.filter(f=>step.fields.has(f)));
              measure.current=null;onSaved(saved);return {kind:'pick'};},step)}>保存する</button></div>
      </>}
      {files.picker}
    </div>
  </div>;
}
