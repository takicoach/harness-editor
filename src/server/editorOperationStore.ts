import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { editorChangeSetSchema } from '../shared/editorCommands';
import { editorOperationResultSchema, editorOperationSchema, type EditorOperation } from '../shared/editorOperations';
import { readAtomicJsonFile, updateAtomicJsonFile } from '../shared/atomicJsonFile.node';
import {nativeEditorEvidenceSchema,type NativeEditorEvidence} from '../shared/nativeEditorEvidence';

import {PLACEMENT_NOTICE_LEASE_MS, placementDeclaration, placementNoticeId, placementRecord, placementWorkId, type PlacementProgress, type PlacementStages} from '../shared/placementWork';

const journalSchema = z.object({ schemaVersion: z.literal(1), operations: z.array(editorOperationSchema), works:z.array(placementRecord).optional() }).strict();
type Journal = z.infer<typeof journalSchema>;
const idleLimitMs = 10 * 60 * 1000;
const unfinished = (op: EditorOperation) => ['queued', 'running', 'applied'].includes(op.phase);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export const editorOperationHash = (operation: EditorOperation): string => createHash('sha256').update(JSON.stringify(operation)).digest('hex');

export function canUndoPlacementBatch(op:EditorOperation):boolean {
  return op.request.sequence?.commands.every(command=>['insert-caption','insert-media','add-track'].includes(command.type))===true;
}

// The receipts are the only source of saved counts. A retry, crash or late acknowledgement
// cannot advance a second counter independently of the durable save confirmation.
function workProgress(work:z.infer<typeof placementRecord>, receipts:EditorOperation[], now:number):PlacementProgress {
  const stages = work.stages.map(stage => ({...stage, done:0}));
  let lastChange = work.startedAt;
  let issue: {status:'stopped'|'failed'; reason:string} | undefined;
  let hasSaved = false, includesOtherEdits = false;
  for (const op of receipts) {
    if (op.confirmed.saved) {
      hasSaved = true;
      includesOtherEdits ||= !canUndoPlacementBatch(op);
      const stage = stages.find(item => item.name === op.request.work!.stage)!;
      stage.done += op.nativeEvidence!.placements!;
    } else if (op.phase === 'unknown') {
      issue = {status:'failed', reason:'保存の結果を確認してください。'};
    } else if (op.phase === 'failed') {
      issue = {status:'failed', reason:'束の配置が終わりませんでした。AIの作業で結果を確認してください。'};
    } else if (op.phase === 'cancelled') {
      issue = {status:'stopped', reason:'束の配置を止めました。'};
    }
    lastChange = Math.max(lastChange, op.updatedAt);
  }
  const next = stages.find(stage => stage.done < stage.total);
  const deadline = lastChange + idleLimitMs;
  const idle = next && !work.closed && !issue && now >= deadline;
  if (idle) issue = {status:'stopped', reason:'10分間、配置の記録が届かなかったため止まりました。保存済みの配置は残っています。'};
  const status = work.closed?.status ?? issue?.status ?? (next ? 'running' : 'complete');
  const end = status === 'running' ? now : idle ? deadline : Math.max(lastChange,work.closed?.at ?? 0);
  const reason = work.closed?.reason ?? issue?.reason;
  return {id:work.id, projectId:work.projectId, status, stages, stage:(next ?? stages[stages.length-1]!).name,
    done:stages.reduce((sum,stage)=>sum+stage.done,0), startedAt:work.startedAt, elapsedMs:Math.max(0,end-work.startedAt),
    canUndoGrouped:hasSaved&&!includesOtherEdits,
    ...(reason && {reason})};
}

function progress(journal:Journal, projectId:string, id:string|undefined, now:number):PlacementProgress|null {
  const work=journal.works?.filter(item=>item.projectId===projectId && (id===undefined || item.id===id)).at(-1);
  if(!work)return null;
  const receipts=journal.operations.filter(op=>op.request.projectId===projectId && op.request.work?.id===work.id);
  return workProgress(work,receipts,now);
}
/**
 * A batch still waiting for a browser when its work stops or fails can never be claimed (the work no longer accepts batches),
 * so it must not keep the project busy. Cancel it and keep the stop that was already shown (reason and time) on the work.
 */
function retireStrandedBatches(journal:Journal, now:number, include:(op:EditorOperation)=>boolean):Journal {
  const expired = new Map<string, PlacementProgress>();
  for (const op of journal.operations) {
    const work = op.phase === 'queued' && op.claim === null && include(op) ? op.request.work : undefined;
    const key = work && JSON.stringify([op.request.projectId, work.id]);
    if (!work || !key || expired.has(key)) continue;
    const view = progress(journal, op.request.projectId, work.id, now);
    if (view && (view.status === 'stopped' || view.status === 'failed') && view.reason) expired.set(key, view);
  }
  if (!expired.size) return journal;
  const keyOf = (projectId:string, id:string) => JSON.stringify([projectId, id]);
  const operations = journal.operations.map((op): EditorOperation =>
    op.phase === 'queued' && op.claim === null && op.request.work && include(op) && expired.has(keyOf(op.request.projectId, op.request.work.id))
      ? { ...op, phase: 'cancelled', cancelRequested: true,
        result: { phase: 'cancelled', revision: null, code: 'CANCELLED_BEFORE_START', applied: false, saved: false } }
      : op);
  const works = journal.works?.map(work => {
    const view = expired.get(keyOf(work.projectId, work.id));
    return view && !work.closed && (view.status === 'stopped' || view.status === 'failed')
      ? { ...work, closed: { status: view.status, reason: view.reason!, at: work.startedAt + view.elapsedMs } } : work;
  });
  return { ...journal, operations, ...(works && { works }) };
}
function assertPlacementFits(journal:Journal,request:EditorOperation['request'],evidence:NativeEditorEvidence|undefined,now:number){
  if(!request.work)return;
  const view=progress(journal,request.projectId,request.work.id,now);
  if(!view || view.status!=='running')throw new Error('INVALID_EDITOR_INPUT: この配置作業は新しい束を受け付けていません');
  const stage=view.stages.find(item=>item.name===request.work!.stage);
  if(!stage || stage.name!==view.stage || evidence?.placements===undefined)
    throw new Error('INVALID_EDITOR_INPUT: 配置する工程または予定件数が合いません');
  if(stage.done+evidence.placements>stage.total)
    throw new Error(`INVALID_EDITOR_INPUT: 工程「${stage.name}」の予定${stage.total}件を超えるため、この束の${evidence.placements}件は配置しませんでした。`);
}
/** Receipts for typed editor mutations, not a replacement for the existing instruction inbox/job queue.
 * No project files are written here. Each update rereads the file under a cross-process lock.
 */
export class EditorOperationStore {
  constructor(readonly file: string, readonly serverInstance: string, private readonly now = Date.now) {}

  private readJournal(): Journal {
    return readAtomicJsonFile<Journal>(this.file, (input) => {
      const journal = journalSchema.parse(input);
      const ids = new Set<string>(); const runs = new Set<string>();
      for (const op of journal.operations) {
        if (ids.has(op.request.operationId) || runs.has(op.runId)) throw new Error('JOURNAL_INVALID: 実行IDが重複しています');
        ids.add(op.request.operationId); runs.add(op.runId);
        if (op.confirmed.saved && !op.confirmed.applied) throw new Error('JOURNAL_INVALID: 保存確認が不正です');
        if (op.phase === 'saved' && !op.confirmed.saved) throw new Error('JOURNAL_INVALID: 保存結果がありません');
        if (op.phase === 'queued' && (op.claim || op.confirmed.applied)) throw new Error('JOURNAL_INVALID: 未実行状態が不正です');
        if (['running', 'applied'].includes(op.phase) && !op.claim) throw new Error('JOURNAL_INVALID: 実行担当がありません');
      }
      return journal;
    }, () => ({ schemaVersion: 1, operations: [] }));
  }
  list(projectId?: string): EditorOperation[] {
    return this.readJournal().operations.filter((op) => projectId === undefined || op.request.projectId === projectId);
  }
  heartbeatState(projectId:string|null,followedWorkIds:readonly string[]=[]) {
    const journal=this.readJournal();
    const declarations=journal.works?.filter(work=>work.projectId===projectId)??[];
    const now=this.now();
    const pending=declarations.find(work=>!work.dismissed && work.completedAt!==undefined && !work.noticeId &&
      (!work.noticeClaim || work.noticeClaim.expiresAt<=now));
    const notice=pending && {projectId:pending.projectId,id:pending.id,done:pending.stages.reduce((sum,stage)=>sum+stage.total,0)};
    const receipts=new Map<string,EditorOperation[]>();
    if(declarations.length)for(const op of journal.operations){
      if(op.request.projectId!==projectId || !op.request.work)continue;
      const id=op.request.work.id, list=receipts.get(id);
      if(list)list.push(op); else receipts.set(id,[op]);
    }
    // A screen keeps the completion controls for work it saw in progress.
    const followed=new Set(followedWorkIds);
    const latest=declarations.at(-1), works:PlacementProgress[]=[];
    for(const declaration of declarations){
      if(declaration.dismissed || (declaration!==latest && declaration.completedAt!==undefined && !followed.has(declaration.id)))continue;
      const view=workProgress(declaration,receipts.get(declaration.id)??[],this.now());
      works.push(view);
    }
    return {operations:journal.operations,works,notice};
  }
  workStatus(projectId:string,workId?:string) { return progress(this.readJournal(),projectId,placementWorkId.optional().parse(workId),this.now()); }
  declareWork(project:string,workId:string,stages:PlacementStages) {
    const declaration=placementDeclaration.parse({projectId:project,id:workId,stages});
    const {projectId,id}=declaration;
    const journal=updateAtomicJsonFile(this.file,()=>this.readJournal(),current=>{
      const previous=current.works?.find(work=>work.projectId===projectId && work.id===id);
      if(previous){
        if(!same(previous.stages,declaration.stages))throw new Error('OPERATION_CONFLICT: 同じ作業IDの工程が違います');
        return current;
      }
      return {...current,works:[...(current.works??[]),{...declaration,startedAt:this.now()}]};
    });
    return progress(journal,projectId,id,this.now())!;
  }
  /** Reserve delivery briefly. The same screen can renew its claim after a lost response. */
  claimWorkNotice(projectId:string,workId:string,rawNoticeId:string):boolean {
    const id=placementWorkId.parse(workId);
    const noticeId=placementNoticeId.parse(rawNoticeId);
    let granted=false;
    updateAtomicJsonFile(this.file,()=>this.readJournal(),current=>{
      const now=this.now();
      const work=current.works?.find(item=>item.projectId===projectId && item.id===id);
      if(!work || work.dismissed || work.noticeId || progress(current,projectId,id,now)?.status!=='complete')return current;
      if(work.noticeClaim && work.noticeClaim.expiresAt>now && work.noticeClaim.id!==noticeId)return current;
      granted=true;
      return {...current,works:current.works!.map(item=>item===work
        ? {...item,noticeClaim:{id:noticeId,expiresAt:now+PLACEMENT_NOTICE_LEASE_MS}} : item)};
    });
    return granted;
  }
  confirmWorkNotice(projectId:string,workId:string,rawNoticeId:string):boolean {
    const id=placementWorkId.parse(workId);
    const noticeId=placementNoticeId.parse(rawNoticeId);
    const journal=updateAtomicJsonFile(this.file,()=>this.readJournal(),current=>{
      const work=current.works?.find(item=>item.projectId===projectId && item.id===id);
      if(!work || work.dismissed || work.noticeId || work.noticeClaim?.id!==noticeId)return current;
      return {...current,works:current.works!.map(item=>item===work ? {...item,noticeId,noticeClaim:undefined} : item)};
    });
    return journal.works?.some(item=>item.projectId===projectId && item.id===id && !item.dismissed && item.noticeId===noticeId)??false;
  }
  closeWork(projectId:string,workId:string,status:'failed'|'stopped',reason:string, stage?:string) {
    const id=placementWorkId.parse(workId);
    const journal=updateAtomicJsonFile(this.file,()=>this.readJournal(),current=>{
      const view=progress(current,projectId,id,this.now());
      if(!view)throw new Error('RUN_NOT_FOUND: 配置作業がありません');
      if(view.status!=='running'||(stage!==undefined && stage!==view.stage))return current;
      return {...current,works:current.works!.map(work=>work.projectId===projectId && work.id===id
        ? {...work,closed:{status,reason,at:this.now()}} : work)};
    });
    return progress(journal,projectId,id,this.now())!;
  }
  dismissWork(projectId:string,workId:string) {
    const id=placementWorkId.parse(workId);
    updateAtomicJsonFile(this.file,()=>this.readJournal(),current=>{
      const view=progress(current,projectId,id,this.now());
      if(!view || view.status==='running')throw new Error('INVALID_EDITOR_INPUT: 作業が終わってから表示を消してください');
      return {...current,works:current.works!.map(work=>work.projectId===projectId && work.id===id
        ? {...work,dismissed:true as const} : work)};
    });
  }
  get(runId: string): EditorOperation {
    const operation = this.list().find((op) => op.runId === runId);
    if (!operation) throw new Error('RUN_NOT_FOUND: 実行がありません');
    return operation;
  }
  private change(runId: string, update: (op: EditorOperation) => EditorOperation): EditorOperation {
    const journal = updateAtomicJsonFile(this.file, () => this.readJournal(), (current) => {
      const index = current.operations.findIndex((op) => op.runId === runId);
      if (index < 0) throw new Error('RUN_NOT_FOUND: 実行がありません');
      const previous = current.operations[index]!;
      const next = update(previous);
      if (next === previous) return current;
      const operations = current.operations.slice();
      operations[index] = editorOperationSchema.parse({ ...next, updatedAt: this.now() });
      const journal = { ...current, operations };
      const ref=next.request.work;
      if(ref && unfinished(previous)){
        const old=progress(current,next.request.projectId,ref.id,this.now());
        if(old?.status==='stopped' && old.reason){
          journal.works=current.works!.map(w=>w.projectId===next.request.projectId && w.id===ref.id && !w.closed
            ? {...w,closed:{status:'stopped',at:old.startedAt+old.elapsedMs,reason:old.reason!}} : w);
        }
      }
      const work = next.request.work;
      if (work && next.phase === 'saved' && progress(journal,next.request.projectId,work.id,this.now())?.status === 'complete') {
        journal.works = current.works!.map(item => item.projectId === next.request.projectId && item.id === work.id
          ? {...item, completedAt:operations[index]!.updatedAt} : item);
      }
      return journal;
    });
    return journal.operations.find((op) => op.runId === runId)!;
  }

  validatePlacement(request:EditorOperation['request'],evidence?:NativeEditorEvidence) {
    if(request.work)assertPlacementFits(this.readJournal(),request,evidence,this.now());
  }

  enqueue(input: unknown, nativeEvidence?:NativeEditorEvidence): EditorOperation {
    const request = editorChangeSetSchema.parse(input);
    const evidence=nativeEvidence===undefined?undefined:nativeEditorEvidenceSchema.parse(nativeEvidence);
    const journal = updateAtomicJsonFile(this.file, () => this.readJournal(), (loaded) => {
      const current = retireStrandedBatches(loaded, this.now(), op => op.request.projectId === request.projectId);
      const existing = current.operations.find((op) => op.request.operationId === request.operationId);
      if (existing) {
        if (!same(existing.request, request)) throw new Error('OPERATION_CONFLICT: 同じ操作IDに別の内容は指定できません');
        if(evidence&&!same(existing.nativeEvidence,evidence))throw new Error('OPERATION_CONFLICT: 編集前後の確認内容が変わっています');
        return current;
      }
      assertPlacementFits(current,request,evidence,this.now());
      if(!!request.sequence!==!!evidence)throw new Error('REVIEW_UNAVAILABLE: タイムライン編集の保存照合がありません');
      if (current.operations.some((op) => op.request.projectId === request.projectId && op.phase === 'unknown' && !op.reconciliation)) {
        throw new Error('RECONCILIATION_REQUIRED: 前の編集結果が不明です。画面と保存内容を確認してから再開してください');
      }
      if (current.operations.some((op) => op.request.projectId === request.projectId && unfinished(op))) {
        throw new Error('PROJECT_BUSY: この案件への編集を実行中です');
      }
      const at = this.now();
      const operation: EditorOperation = { schemaVersion: 1, runId: randomUUID(), request, serverInstance: this.serverInstance,
        ...(evidence?{nativeEvidence:evidence}:{}),
        createdAt: at, updatedAt: at, phase: 'queued', cancelRequested: false, confirmed: { applied: false, saved: false },
        claim: null, result: null, lateResult: null, humanReview: 'pending' };
      return { ...current, operations: [...current.operations, editorOperationSchema.parse(operation)] };
    });
    return journal.operations.find((op) => op.request.operationId === request.operationId)!;
  }

  /**
   * A persisted script request that never reached a browser is safe to attach to
   * the current browser revision. Every intent-bearing field remains immutable;
   * only the transport revision may change before the first claim.
   */
  rebindQueuedScript(runId: string, input: unknown): EditorOperation {
    const request = editorChangeSetSchema.parse(input);
    return this.change(runId, (op) => {
      if (op.phase !== 'queued' || op.claim !== null || op.serverInstance !== this.serverInstance) {
        throw new Error('NOT_CLAIMABLE: この編集操作はすでに画面へ渡されています');
      }
      const { baseRevision: _previousRevision, ...previousIntent } = op.request;
      const { baseRevision: _nextRevision, ...nextIntent } = request;
      if (!op.request.script || !request.script || !same(previousIntent, nextIntent)) {
        throw new Error('OPERATION_CONFLICT: 同じ操作IDに別の内容は指定できません');
      }
      return same(op.request, request) ? op : { ...op, request };
    });
  }

  /** Persist the unique delivery token before handing work to one specific live UI session. */
  claim(runId: string, sessionId: string): EditorOperation {
    if (!sessionId.trim() || sessionId.length > 256) throw new Error('SESSION_INVALID: 編集画面を指定してください');
    return this.change(runId, (op) => {
      if (op.phase !== 'queued' || op.serverInstance !== this.serverInstance) throw new Error('NOT_CLAIMABLE: 再実行できない状態です');
      return { ...op, phase: 'running', claim: { sessionId, token: randomUUID() } };
    });
  }

  cancel(runId: string): EditorOperation {
    return this.change(runId, (op) => {
      if (!unfinished(op) || op.cancelRequested) return op;
      if (op.phase === 'queued') return { ...op, phase: 'cancelled', cancelRequested: true,
        result: { phase: 'cancelled', revision: null, code: 'CANCELLED_BEFORE_START', applied: false, saved: false } };
      // Execution may already have affected the UI. Its actual outcome still has to be acknowledged.
      return { ...op, cancelRequested: true };
    });
  }

  /** Release the project after a separate review of its current saved state. Never invent the old outcome. */
  reconcile(runId: string, review: NonNullable<EditorOperation['reconciliation']>): EditorOperation {
    return this.change(runId, (op) => {
      if (op.phase !== 'unknown') throw new Error('REVIEW_NOT_REQUIRED: 結果不明の実行ではありません');
      if (op.reconciliation) {
        if (!same(op.reconciliation, review)) throw new Error('REVIEW_CONFLICT: この実行の再開確認は記録済みです');
        return op;
      }
      if (editorOperationHash(op) !== review.operationHash) throw new Error('REVIEW_STALE: 実行結果が変わりました。確認を更新してください');
      return { ...op, reconciliation: review };
    });
  }

  acknowledge(runId: string, sessionId: string, token: string, input: unknown): EditorOperation {
    const result = editorOperationResultSchema.parse(input);
    return this.change(runId, (op) => {
      if (op.claim?.sessionId !== sessionId || op.claim.token !== token) throw new Error('CLAIM_MISMATCH: 実行担当が異なります');
      if (op.phase === 'unknown' || op.serverInstance !== this.serverInstance) {
        // Keep the observation for reconciliation, but never convert a fenced old worker into a new success.
        if (op.lateResult && !same(op.lateResult, result)) throw new Error('LATE_RESULT_CONFLICT: 遅延結果が一致しません');
        return op.lateResult ? op : { ...op, lateResult: result };
      }
      if (op.result && same(op.result, result)) return op; // Retrying an acknowledgement never reapplies the edit.
      if (!['running', 'applied'].includes(op.phase)) throw new Error('RUN_FINISHED: 実行は終了しています');
      if (op.confirmed.applied && !result.applied) throw new Error('RESULT_REGRESSION: 適用済みの事実を取り消せません');
      if (op.result?.phase === 'applied') {
        if (result.phase === 'applied' || (result.applied && result.revision !== op.result.revision)) {
          throw new Error('CHECKPOINT_CONFLICT: 確認済みの適用結果と一致しません');
        }
      }
      if (result.phase === 'saved' && op.phase !== 'applied') throw new Error('APPLY_UNCONFIRMED: 先に適用結果を確認してください');
      return { ...op, phase: result.phase, result, confirmed: { applied: result.applied, saved: result.saved } };
    });
  }

  /**
   * 担当が、適用の後の結果（保存）を確かめられなかった時に「結果不明」にする（サーバーが担当の保存の失敗。設計 3.2）。
   * 推測で保存済み・未適用のどちらにも書き換えない。担当と合言葉が一致する、途中の実行だけを受ける。
   */
  markUnknown(runId: string, sessionId: string, token: string): EditorOperation {
    return this.change(runId, (op) => {
      if (op.claim?.sessionId !== sessionId || op.claim.token !== token) throw new Error('CLAIM_MISMATCH: 実行担当が異なります');
      if (!['running', 'applied'].includes(op.phase)) throw new Error('RUN_FINISHED: 実行は終了しています');
      return { ...op, phase: 'unknown' };
    });
  }

  /** Invoke only when a single owning editor server has acquired its root lock. No implicit retry. */
  recoverInterrupted(): void {
    updateAtomicJsonFile(this.file, () => this.readJournal(), (current) => {
      const now = this.now();
      const retired = retireStrandedBatches(current, now, op => op.serverInstance !== this.serverInstance);
      let changed = retired !== current;
      const operations = retired.operations.map((op): EditorOperation => {
        if (!unfinished(op) || op.serverInstance === this.serverInstance) return op;
        changed = true;
        // A queued operation has not reached a browser and therefore cannot have affected project state.
        // Transfer it to the new owning server so it remains safely claimable after restart.
        if (op.phase === 'queued') return { ...op, serverInstance: this.serverInstance,
          updatedAt: op.request.work ? op.updatedAt : now };
        return { ...op, phase: 'unknown', updatedAt: now };
      });
      // Validate before atomic rename so recovery never persists a state the normal read path rejects.
      return changed ? journalSchema.parse({ ...retired, operations }) : current;
    });
  }

  /** A vanished browser may have edited or saved before disconnecting; retain its confirmed checkpoints. */
  disconnect(sessionId: string): void {
    for (const operation of this.list().filter((op) => op.claim?.sessionId === sessionId && unfinished(op))) {
      this.change(operation.runId, (op) => unfinished(op) ? { ...op, phase: 'unknown' } : op);
    }
  }
}
