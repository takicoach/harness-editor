import { randomUUID } from 'node:crypto';
import { readdir,readFile,rename,unlink,writeFile } from 'node:fs/promises';
import { realpathSync,unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { ScenePlan } from '../../core/sequence/scenePlan';
import { trackMatteExportNotice } from '../../core/sequence/trackMatte';
import { sequenceContentHash } from './store';
import type { SequenceSessionState } from './service';
import type { SequenceDocument } from '../../core/sequence/model';
import { assertLegacySequenceAuthority } from './authority';
import { HttpError } from '../http';
import type { NativeExportSettings,NativeExportStatus } from '../../shared/nativeExport';
import {nativeExportOutputName,nativeExportSettings} from '../../shared/nativeExport';
import { avcCodec,canvasExportUnavailable,resolveExportEngine } from './exportCanvasSupport';
import {targetResolution} from '../../shared/renderPreset';
import { runSequenceExport,type ExportRunInput } from './exportRunner';
import { isExportFailure } from './exportParallel';
import { acquireExportAdmission,activeExportAdmission } from './exportAdmission';
import { prepareLegacyExport } from './legacyExports';
import { assertQueuedExportSpace,assertVerifiedSettings,createExportRecord,digest,exportActive,exportDirectory,exportDownloadUrl,exportIds,exportScratchFiles,exportJobId,exportRequestSchema,legacySnapshotRequestSchema,hasFrozenSettings,hashExportFile,ownerAlive,persistExport,processRegistry,readExportInput,readExportRecord,verifiedExportOutput,type ExportRecord,type ExportRequest,type LegacySnapshotExportRequest } from './exportRecords';

type PreparedExportRequest=(ExportRequest&{settings:NativeExportSettings})|LegacySnapshotExportRequest;

interface ExportJob {record:ExportRecord;readonly status:NativeExportStatus;readonly plan:ScenePlan;
  /** The plan this process started rendering, shared with the runner while it runs. Every
   * /export/input and /export/asset request reads job.plan; rebuilding it from input.json
   * each time cost as much as the request itself. Cleared when the run ends. */
  running?:ScenePlan;
  projectDirectory:string;directory:string;controller:AbortController;completion:Promise<void>;storageError?:boolean;releaseAdmission?():void;
  /** The fast engine was chosen by the default (the request named no engine), so a failure of it may be retried once on the screenshot path. Only this process runs it; never recorded. */
  engineByDefault?:boolean}
interface LegacyReservation {root:string;projectId:string;id:string;controller:AbortController;releaseAdmission:()=>void;started:boolean}
type WaitingExport = {
  job:ExportJob;origin:string;admit():void;blockedSince?:number;
  outcome?:{phase:'cancelled'|'failed';finishedAt:string;error?:string};
};
const MAX_WAITING_EXPORTS=16;
const MAX_ADMISSION_WAIT_MS=120_000;
export interface LegacySnapshotExportReservation {
  readonly id:string;readonly signal:AbortSignal;
  start(origin:string,request:LegacySnapshotExportRequest,document:SequenceDocument):NativeExportStatus;
  cancel():void;
  /** Call after preparation settles, the native runner stops, and out/ publication finishes. */
  release():void;
}
/** An engine that cannot run here stops the request before anything is recorded, with the reason. Never silently the other engine. */
function assertEngineAvailable(settings:NativeExportSettings):void {
  const unavailable=canvasExportUnavailable(settings);if(unavailable)throw new HttpError(400,unavailable);
}
/** Shown with the result when the default fast engine failed and the screenshot path produced the video. */
export const ENGINE_FALLBACK_NOTICE='速い方式で書き出せなかったので、今までの方式で書き出しました。';
/** Files one engine's attempt may leave in the export directory: the next attempt starts from none of them. */
async function clearAttemptFiles(directory:string):Promise<void> {
  const names=new Set<string>([...Object.values(exportScratchFiles),'verification.json','output.mp4','output.mov']);
  try{for(const name of await readdir(directory))if(/^frame-\d+\.(png|jpg)$/.test(name))names.add(name);}catch{/* No directory, nothing left over. */}
  for(const name of names)await unlink(join(directory,name)).catch(error=>{if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;});
}
/** Every export this process is running, for recognizing this PID on records of a crashed server. */
const runningHere=processRegistry('exports.running');
/** Unreadable records already reported, so polling does not repeat the warning. */
const unreadable=new Set<string>();
/** The map owns running work only; completed plans and output bytes are read on demand. */
export class SequenceExports {
  private readonly jobs=new Map<string,ExportJob>();
  private readonly reservations=new Map<string,LegacyReservation>();
  private readonly waiting=new Map<string,WaitingExport>();
  private queueRetry:ReturnType<typeof setTimeout>|undefined;
  private stoppingQueue=false;
  constructor(private readonly runner:(input:ExportRunInput)=>Promise<void>=runSequenceExport){}
  private key(root:string,id:string){return `${root}\0${id}`;}
  private track(key:string,job:ExportJob){this.jobs.set(key,job);runningHere.add(key);}
  private untrack(key:string){this.jobs.delete(key);runningHere.delete(key);this.wakeQueue();}
  private wakeQueue(){
    if(this.waiting.size&&!this.stoppingQueue)queueMicrotask(()=>this.drainQueue());
  }
  private retryWaiting(){
    if(!this.queueRetry&&!this.stoppingQueue)
      this.queueRetry=setTimeout(()=>{this.queueRetry=undefined;this.drainQueue();},500).unref();
  }
  private saveWaitingOutcome(key:string,item:WaitingExport):boolean{
    const {job,outcome}=item;
    if(!outcome)return true;
    delete job.status.notice;
    Object.assign(job.status,outcome);
    try{persistExport(job.directory,job.record);}
    catch{
      job.status.phase='queued';
      delete job.status.finishedAt;
      delete job.status.error;
      job.status.notice='書き出し結果の記録を保存できません。保存先の復旧を待っています。';
      this.retryWaiting();
      return false;
    }
    this.waiting.delete(key);
    job.releaseAdmission?.();
    this.untrack(key);
    return true;
  }
  private endWaiting(key:string,item:WaitingExport,error?:unknown){
    item.outcome??={phase:error===undefined?'cancelled':'failed',finishedAt:new Date().toISOString(),
      ...(error!==undefined?{error:(error instanceof Error?error.message:String(error)).slice(0,4000)}:{})};
    this.saveWaitingOutcome(key,item);
  }
  private drainQueue(){
    if(this.stoppingQueue)return;
    for(const [key,item] of this.waiting)if(item.outcome&&!this.saveWaitingOutcome(key,item))return;
    if(this.reservations.size||this.jobs.size>this.waiting.size)return;
    const first=this.waiting.entries().next();
    if(first.done)return;
    const [key,item]=first.value,{job,origin,admit}=item;
    let release:()=>void;
    try{admit();release=acquireExportAdmission(job.projectDirectory,job.status.id);}
    catch(error){
      if(error instanceof HttpError&&(error.status===409||error.status===429)){
        item.blockedSince??=Date.now();
        if(Date.now()-item.blockedSince>=MAX_ADMISSION_WAIT_MS)
          this.endWaiting(key,item,new Error(`順番待ちの待ち時間が上限に達しました。 ${error.message}`));
        else{
          job.status.notice=`開始できるようになるのを待っています。 ${error.message.slice(0,400)}`;
          this.retryWaiting();
        }
      }else this.endWaiting(key,item,error);
      return;
    }
    job.releaseAdmission=release;
    try{
      const plan=job.plan;
      this.waiting.delete(key);
      delete job.status.notice;
      job.running=plan;
      job.completion=this.run(job,plan,origin);
    }catch(error){this.endWaiting(key,item,error);}
  }
  private wrap(root:string,record:ExportRecord,running?:ScenePlan):ExportJob {
    const job:ExportJob={record,running,get status(){return record.status;},get plan(){return job.running??new ScenePlan(readExportInput(root,record));},projectDirectory:root,
      directory:exportDirectory(root,record.status.id),controller:new AbortController(),completion:Promise.resolve()};
    return job;
  }
  private load(root:string,id:string):ExportJob {
    const cached=this.jobs.get(this.key(root,id));
    if(cached){
      if(cached.storageError){
        try{persistExport(cached.directory,cached.record);cached.releaseAdmission?.();this.untrack(this.key(root,id));cached.storageError=false;}catch{/* Keep the explicit storage error and block new work until storage recovers. */}
      }
      return cached;
    }
    const record=readExportRecord(root,id),job=this.wrap(root,record);
    if(exportActive(record.status.phase)&&!ownerAlive(record.ownerPid,()=>runningHere.has(this.key(root,id)))) {
      record.status.phase='failed';record.status.finishedAt=new Date().toISOString();record.status.error='サーバーが停止したため書き出しを中断しました。内容を確認して、新しく書き出してください。';
      delete record.status.downloadUrl;persistExport(job.directory,record);
      for(const file of Object.values(exportScratchFiles)){
        try{unlinkSync(join(job.directory,file));}catch(error){
          if((error as NodeJS.ErrnoException).code!=='ENOENT'){
            record.status.error+=' 一時ファイルを削除できませんでした。保存先を確認してください。';persistExport(job.directory,record);
          }
        }
      }
    }
    return job;
  }
  start(projectDirectory:string,projectId:string,origin:string,input:ExportRequest&{queue?:undefined},snapshot:()=>SequenceSessionState,admit?:()=>void):NativeExportStatus;
  start(projectDirectory:string,projectId:string,origin:string,input:ExportRequest&{queue:true},snapshot:()=>SequenceSessionState,admit?:()=>void):Promise<NativeExportStatus>;
  start(projectDirectory:string,projectId:string,origin:string,input:ExportRequest,snapshot:()=>SequenceSessionState,admit?:()=>void):NativeExportStatus|Promise<NativeExportStatus>;
  start(projectDirectory:string,projectId:string,origin:string,input:ExportRequest,snapshot:()=>SequenceSessionState,admit:()=>void=()=>undefined):NativeExportStatus|Promise<NativeExportStatus> {
    const parsed=exportRequestSchema.parse(input),request={...parsed,settings:nativeExportSettings(parsed.settings)};
    assertEngineAvailable(request.settings);
    return this.startPrepared(projectDirectory,projectId,origin,request,()=>{
      const state=snapshot();
      if(state.sessionId!==request.sessionId||state.document.revision!==request.expectedRevision||state.dirty)throw new HttpError(409,'編集内容が変わっています。現在の編集を保存してから書き出してください');
      return state.document;
    },admit);
  }
  /** The caller owns cancellable preparation. Accept only its immutable legacy
   * snapshot, without manufacturing a native session or saving editing data.
   * Retries must reuse the persisted request and snapshot: preparing again creates
   * a new document identity even when the source files have not changed. */
  startLegacySnapshot(projectDirectory:string,projectId:string,origin:string,input:LegacySnapshotExportRequest,document:SequenceDocument,admit:()=>void=()=>undefined):NativeExportStatus {
    return this.startLegacySnapshotPrepared(projectDirectory,projectId,origin,input,document,admit);
  }
  /** One admission covers asynchronous preparation, native rendering, and the
   * legacy facade's final publication. No release/reacquire window or second count. */
  reserveLegacySnapshot(projectDirectory:string,projectId:string,executionId:string,admit:()=>void=()=>undefined):LegacySnapshotExportReservation {
    const root=realpathSync(projectDirectory),id=exportJobId(executionId),key=this.key(root,id);
    assertLegacySequenceAuthority(root);
    if(this.activeCount()||this.waiting.size||this.list(root).some(job=>exportActive(job.phase)))throw new HttpError(409,'別の書き出しが進行中です。完了を待ってください');
    if(exportIds(root).includes(id))throw new HttpError(409,'この書き出しIDは保存済みです。保存された要求から結果を確認してください');
    admit();const releaseAdmission=acquireExportAdmission(root,id);
    const state:LegacyReservation={root,projectId,id,controller:new AbortController(),releaseAdmission,started:false};
    this.reservations.set(key,state);
    return Object.freeze({id,signal:state.controller.signal,
      start:(origin:string,request:LegacySnapshotExportRequest,document:SequenceDocument)=>{
        if(this.reservations.get(key)!==state||state.started||request.executionId!==executionId)throw new HttpError(409,'書き出しの準備状態が変わっています');
        state.controller.signal.throwIfAborted();state.started=true;
        return this.startLegacySnapshotPrepared(root,projectId,origin,request,document,()=>undefined,state);
      },
      cancel:()=>{if(this.reservations.get(key)!==state)return;state.controller.abort();this.jobs.get(key)?.controller.abort();},
      release:()=>{
        if(this.reservations.get(key)!==state)return;
        const job=this.jobs.get(key);
        if(job&&(exportActive(job.status.phase)||job.storageError))throw new HttpError(503,'書き出しの終了処理を待っています');
        releaseAdmission();this.reservations.delete(key);this.wakeQueue();
      }});
  }
  private startLegacySnapshotPrepared(projectDirectory:string,projectId:string,origin:string,input:LegacySnapshotExportRequest,document:SequenceDocument,admit:()=>void,reservation?:LegacyReservation):NativeExportStatus {
    const parsed=legacySnapshotRequestSchema.parse(input),request={...parsed,settings:nativeExportSettings(parsed.settings)};
    assertEngineAvailable(request.settings);
    return this.startPrepared(projectDirectory,projectId,origin,request,()=>{
      assertLegacySequenceAuthority(projectDirectory);
      if(document.revision!==request.expectedRevision||document.legacy?.sourceFingerprint!==request.sourceFingerprint||sequenceContentHash(document)!==request.snapshotHash)
        throw new HttpError(409,'旧案件の書き出し用データが変更されています。現在の内容からやり直してください');
      return document;
    },admit,reservation);
  }
  private startPrepared(projectDirectory:string,projectId:string,origin:string,request:LegacySnapshotExportRequest,snapshot:()=>SequenceDocument,admit:()=>void,reservation?:LegacyReservation):NativeExportStatus;
  private startPrepared(projectDirectory:string,projectId:string,origin:string,request:PreparedExportRequest,snapshot:()=>SequenceDocument,admit:()=>void,reservation?:LegacyReservation):NativeExportStatus|Promise<NativeExportStatus>;
  private startPrepared(projectDirectory:string,projectId:string,origin:string,request:PreparedExportRequest,snapshot:()=>SequenceDocument,admit:()=>void,reservation?:LegacyReservation):NativeExportStatus|Promise<NativeExportStatus> {
    const root=realpathSync(projectDirectory),id=exportJobId(request.executionId);
    const queued='queue' in request&&request.queue===true;
    const replay=()=>{
      if(!exportIds(root).includes(id))return;
      const previous=this.load(root,id);
      const old=previous.record.request,normalized=old?{...old,settings:nativeExportSettings('settings' in old?old.settings:undefined)}:null;
      // A request that did not name an engine is the same request whichever engine the default chose when it was admitted.
      const asked=request.settings.engine;
      const withoutEngine=(value:{settings:object})=>JSON.stringify({...value,settings:{...value.settings,engine:undefined}});
      const sameAsRecorded=normalized&&(asked===undefined?withoutEngine(normalized)===withoutEngine(request):JSON.stringify(normalized)===JSON.stringify({...request,settings:resolveExportEngine(request.settings)}));
      if(!sameAsRecorded||previous.status.projectId!==projectId)throw new HttpError(409,'同じ書き出しIDに異なる要求があります');
      return {...previous.status};
    };
    const existing=replay();if(existing)return queued?Promise.resolve(existing):existing;
    const historical=this.list(root).find(job=>job.historical&&job.executionId===request.executionId);
    if(historical)throw new HttpError(409,'以前の書き出しには開始要求の記録がありません。履歴から結果を確認してください');
    if([...this.jobs.values()].some(job=>job.storageError))throw new HttpError(503,'書き出し結果の記録を保存できません。保存先を確認してください');
    const activeInProject=()=>this.list(root).some(job=>exportActive(job.phase)&&(!reservation||job.phase!=='queued'));
    if(!queued&&(this.activeCount()>(reservation?1:0)||!reservation&&this.waiting.size>0||activeInProject())){
      const accepted=replay();if(accepted)return accepted;
      throw new HttpError(409,'別の書き出しが進行中です。完了を待ってください');
    }
    if(queued&&this.waiting.size>=MAX_WAITING_EXPORTS)throw new HttpError(429,'書き出しの順番待ちがいっぱいです。完了を待ってください');
    if(!queued)admit();
    const plan=new ScenePlan(snapshot());
    const engineByDefault=request.settings.engine===undefined;
    // The default engine is decided here, once: what is frozen into the record is the engine this export uses.
    request={...request,settings:resolveExportEngine(request.settings,plan.document)};
    if(!plan.document.sequenceEndFrame)throw new HttpError(400,'出力する内容がありません');
    const outputResolution=targetResolution(plan.document.resolution.width,plan.document.resolution.height,request.settings.resolution);
    if(outputResolution.width%2||outputResolution.height%2)throw new HttpError(400,'MP4の幅と高さは偶数で指定してください');
    // The canvas engine's H.264 level comes from the size and frame rate. Past the highest one, refuse here, not after the audio is prepared.
    if(request.settings.engine==='canvas'){
      try{avcCodec(plan.document.resolution,plan.document.fps);}catch{throw new HttpError(400,'この案件の大きさとコマ速度は、速い書き出しでは扱えません（H.264 の上限を超えます）');}
    }
    const status={id,projectId,revision:plan.document.revision,contentHash:sequenceContentHash(plan.document),settings:request.settings,outputResolution,
      executionId:request.executionId,phase:'queued' as const,completedFrames:0,totalFrames:plan.document.sequenceEndFrame,createdAt:new Date().toISOString()};
    const record:ExportRecord='kind' in request?{version:3,request,ownerPid:process.pid,status}:{version:2,request,ownerPid:process.pid,status};
    if(queued)return (async()=>{
      try{
        await assertQueuedExportSpace(root,plan.document);
        const accepted=replay();if(accepted)return accepted;
        if(this.waiting.size>=MAX_WAITING_EXPORTS)throw new HttpError(429,'書き出しの順番待ちがいっぱいです。完了してから追加してください');
        if([...this.jobs.values()].some(job=>job.storageError))throw new HttpError(503,'書き出し結果の記録を保存できません。保存先を確認してください');
        createExportRecord(root,record,plan.document);
      }catch(error){const accepted=replay();if(accepted)return accepted;throw error;}
      const job=this.wrap(root,record),key=this.key(root,id);
      job.engineByDefault=engineByDefault&&request.settings.engine==='canvas';
      this.track(key,job);this.waiting.set(key,{job,origin,admit});
      this.wakeQueue();
      return {...status};
    })();
    let release:()=>void;
    try{
      if(reservation){
        if(this.reservations.get(this.key(root,id))!==reservation)throw new HttpError(409,'書き出しの準備状態が変わっています');
        reservation.controller.signal.throwIfAborted();
        release=()=>undefined;
      }else release=acquireExportAdmission(root,id);
    }catch(error){const accepted=replay();if(accepted)return accepted;throw error;}
    try {
      const accepted=replay();if(accepted){release();return accepted;}
      // Admission covers publication as well as encoding, including another server's start.
      if(activeInProject())throw new HttpError(409,'別の書き出しが進行中です。完了を待ってください');
      createExportRecord(root,record,plan.document);
      const job=this.wrap(root,record,plan);job.releaseAdmission=release;job.engineByDefault=engineByDefault&&request.settings.engine==='canvas';this.track(this.key(root,id),job);
      job.completion=this.run(job,plan,origin);return {...job.status};
    }catch(error){release();throw error;}
  }
  private async run(job:ExportJob,plan:ScenePlan,origin:string):Promise<void> {
    const {record,controller,directory}=job,status=record.status;let lastProgress=0,published=false,fellBack=false;
    const progress=()=>{if(Date.now()-lastProgress>=250){persistExport(directory,record);lastProgress=Date.now();}};
    try {
      controller.signal.throwIfAborted();
      let settings=nativeExportSettings(hasFrozenSettings(record)?record.request.settings:undefined);
      // The saved settings are checked again where they are read for running, as at the start.
      const unavailable=canvasExportUnavailable(settings);if(unavailable)throw new Error(unavailable);
      try{await this.runner({plan,settings,projectDirectory:job.projectDirectory,directory,status,origin,signal:controller.signal,progress});}
      catch(error){
        // Once, and only for the engine the default chose, and only for what the screenshot path could do differently:
        // a failure while drawing or finishing (after preparation and audio, which both engines share). Never after a cancel.
        if(!job.engineByDefault||settings.engine!=='canvas'||controller.signal.aborted||(status.phase!=='rendering'&&status.phase!=='finalizing'))throw error;
        console.warn('[sme] 速い方式の書き出しに失敗したため、今までの方式でやり直します:',status.id,error);
        job.engineByDefault=false;
        await clearAttemptFiles(directory);
        const {engine:_engine,...old}=settings;settings=old;
        // The record now says what is actually being exported, in both places that must agree.
        if(hasFrozenSettings(record))record.request={...record.request,settings:old} as typeof record.request;
        status.settings=old;status.phase='preparing';status.completedFrames=0;delete status.audioProgress;fellBack=true;
        persistExport(directory,record);
        await this.runner({plan,settings,projectDirectory:job.projectDirectory,directory,status,origin,signal:controller.signal,progress});
      }
      controller.signal.throwIfAborted();
      const verificationBytes=await readFile(join(directory,'verification.json'),'utf8'),verification=JSON.parse(verificationBytes);
      if(verification.revision!==status.revision||verification.contentHash!==status.contentHash)throw new Error('書き出しの検証結果と入力が一致しません');
      if(hasFrozenSettings(record))assertVerifiedSettings(verification,settings,status.outputResolution);
      const output=await hashExportFile(join(directory,nativeExportOutputName(status.settings)),controller.signal);
      record.output={sha256:output.sha256,bytes:output.bytes,verificationHash:digest(verificationBytes)};
      // Rendering used the plan made at the start, not input.json. Publish only while the saved
      // input still is that plan's input, as after completion and restart every reader checks it.
      readExportInput(job.projectDirectory,record);
      controller.signal.throwIfAborted();
      const matteNotice=verification.trackMatteSkipped===true?'マットに使えない映像・画像は切り抜きの元から外して書き出しました。'
        :trackMatteExportNotice(plan.document);
      const notices=[fellBack?ENGINE_FALLBACK_NOTICE:undefined,matteNotice].filter(Boolean);
      if(notices.length)status.notice=notices.join('\n');
      status.phase='complete';status.completedFrames=status.totalFrames;status.finishedAt=new Date().toISOString();
      status.downloadUrl=exportDownloadUrl(status.projectId,status.id);
      persistExport(directory,record);
      published=true;
      const receipt=join(job.projectDirectory,'.harness',`last-export.${randomUUID()}.tmp`);
      try {
        await writeFile(receipt,JSON.stringify({jobId:status.id,revision:status.revision,contentHash:status.contentHash}),{flag:'wx',mode:0o600});
        await rename(receipt,join(job.projectDirectory,'.harness','last-export.json'));
      }catch(error){
        status.error=`動画は完成しましたが、一覧の更新に失敗しました: ${String(error).slice(0,2000)}`;
        try{persistExport(directory,record);}catch{/* The completed manifest is already durable; do not downgrade a published output. */}
      }
      finally{await unlink(receipt).catch(()=>undefined);}
    }catch(error) {
      // The export's own first failure stays its result even when a cancel arrived while it was cleaning up.
      status.phase=controller.signal.aborted&&!isExportFailure(error)?'cancelled':'failed';status.finishedAt=new Date().toISOString();delete status.downloadUrl;delete record.output;delete status.notice;
      if(status.phase==='failed')status.error=error instanceof Error?error.message.slice(0,4000):String(error).slice(0,4000);
      try{await clearAttemptFiles(directory);}
      catch{status.error=[status.error,'一時ファイルを削除できませんでした。保存先を確認してください。'].filter(Boolean).join(' ');}
    }finally {
      job.running=undefined;
      try{if(!published)persistExport(directory,record);job.releaseAdmission?.();this.untrack(this.key(job.projectDirectory,status.id));}
      catch(error){if(!published){status.phase='failed';delete status.downloadUrl;}job.storageError=true;status.error=`書き出し結果の記録を保存できません: ${String(error).slice(0,2000)}`;}
    }
  }
  job(projectDirectory:string,id:string):ExportJob {return this.load(realpathSync(projectDirectory),id);}
  lookup(projectDirectory:string,executionId:string):NativeExportStatus|undefined {
    const root=realpathSync(projectDirectory),id=exportJobId(executionId);
    return exportIds(root).includes(id)?{...this.load(root,id).status}:this.list(root).find(job=>job.historical&&job.executionId===executionId);
  }
  list(projectDirectory:string):NativeExportStatus[] {
    const root=realpathSync(projectDirectory);
    return exportIds(root).flatMap(id=>{
      // One unreadable record must not block history, busy checks, or new exports. The admission
      // still serializes exports across servers, and downloading that record stays refused.
      try{return [{...this.load(root,id).status}];}
      catch(error){
        if(!unreadable.has(this.key(root,id))){unreadable.add(this.key(root,id));console.warn('[sme] 読み取れない書き出し記録を一覧と進行中の判定から除外しました:',id,error);}
        return [];
      }
    }).sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.id.localeCompare(b.id));
  }
  page(projectDirectory:string,offset=0,limit=20) {
    if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>100)throw new HttpError(400,'履歴の取得範囲が不正です');
    const jobs=this.list(projectDirectory).reverse();return {jobs:jobs.slice(offset,offset+limit),total:jobs.length,nextOffset:offset+limit<jobs.length?offset+limit:null};
  }
  get(projectId:string,directory?:string):{phase:string}|undefined {
    const reserved=[...this.reservations.values()].find(item=>item.projectId===projectId&&(!directory||item.root===realpathSync(directory)));
    if(reserved)return {phase:reserved.started?'finalizing':'preparing'};
    const active=[...this.jobs.values()].find(job=>job.status.projectId===projectId&&exportActive(job.status.phase));
    if(active)return {...active.status};
    if(directory){
      if(activeExportAdmission(directory))return {phase:'queued'};
      return this.list(directory).find(job=>exportActive(job.phase));
    }
  }
  activeCount(){return new Set([...this.reservations.keys(),...[...this.jobs.entries()].filter(([key,job])=>!this.waiting.has(key)&&exportActive(job.status.phase)).map(([key])=>key)]).size;}
  killAll(){return this.stopAll();}
  /** Abort every export (synchronously) and wait until their runners have ended, which closes their browsers
   * and FFmpeg, for at most timeoutMs. True when all ended in time. Server shutdown awaits this. */
  async stopAll(timeoutMs=4000):Promise<boolean>{
    this.stoppingQueue=true;
    if(this.queueRetry)clearTimeout(this.queueRetry);
    this.queueRetry=undefined;
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      for(const [key,item] of this.waiting)this.endWaiting(key,item);
      for(const reservation of this.reservations.values())reservation.controller.abort();
      const running=[...this.jobs.values()].filter(job=>exportActive(job.status.phase));
      for(const job of running)job.controller.abort();
      if(!running.length)return this.waiting.size===0;
      return await Promise.race([Promise.allSettled(running.map(job=>job.completion)).then(()=>this.waiting.size===0),
        new Promise<boolean>(resolve=>{timer=setTimeout(()=>resolve(false),timeoutMs);})]);
    }finally{clearTimeout(timer);this.stoppingQueue=false;}
  }
  async download(projectDirectory:string,id:string,signal?:AbortSignal) {
    const job=this.job(projectDirectory,id),record=await prepareLegacyExport(job.projectDirectory,job.record,signal);
    return verifiedExportOutput(job.projectDirectory,record,signal);
  }
  cancel(projectDirectory:string,id:string):NativeExportStatus {
    const root=realpathSync(projectDirectory),job=this.load(root,id);
    const key=this.key(root,id);
    const waiting=this.waiting.get(key);
    if(waiting){
      this.endWaiting(key,waiting);
      return {...job.status};
    }
    if(exportActive(job.status.phase)) {
      if(!this.jobs.has(key))throw new HttpError(409,'別のサーバーで書き出しが進行中です。実行中のサーバーで中止してください');
      job.controller.abort();
    }
    return {...job.status};
  }
}
export const sequenceExports=new SequenceExports();
