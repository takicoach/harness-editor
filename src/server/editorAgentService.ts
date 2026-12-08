import type {PlacementStages} from '../shared/placementWork';
import { createHash } from 'node:crypto';
import { editorChangeSetSchema, validateEditorTextTargets, type EditorTextTarget } from '../shared/editorCommands';
import { publicEditorOperation, type EditorOperation } from '../shared/editorOperations';
import { editorSessionHeartbeatSchema } from '../shared/editorSessions';
import { editorBoardHumanReview, editorBoardOperation, editorProjectBoardPageSchema, selectEditorBoardOperation } from '../shared/editorBoard';
import { EditorOperationStore, canUndoPlacementBatch, editorOperationHash } from './editorOperationStore';
import { EditorSessionRegistry } from './editorSessionRegistry';
import type { EditorAgentContext, EditorPreferencePage } from './editorAgentContext';
import type {NativeEditorAgentAdapter,NativeEditorReadOptions} from './nativeEditorAgentAdapter';
import type {EditorImportAdapter,EditorImportInput} from './sequence/importAgent';
import type { EditorServerExecutor } from './editorServerExecutor';
import { AiRequestTargetMismatch } from './aiRequestTarget';

/** AI が対象を示す方法（--project と、今までどおりの --sessionId）。 */
export interface EditorTargetInput { project?: string; sessionId?: string }
/** 担当の決め方の結果。画面が担当なら今までの経路、サーバーが担当なら editorServerExecutor。 */
export type EditorTarget = { owner: 'screen'; projectId: string | null; sessionId: string } | { owner: 'server'; projectId: string };

/** A thin bridge between the existing local UI and durable typed-edit receipts. No model or file editor. */
export class EditorAgentService {
  readonly sessions: EditorSessionRegistry;
  constructor(readonly operations: EditorOperationStore, private readonly requireProject: (id: string) => void,
    private readonly now = Date.now, ttlMs = 15000,
    private readonly readSaved?: (projectId: string) => { elements: EditorTextTarget[]; fingerprint: string },
    private readonly context?: EditorAgentContext,private readonly native?:NativeEditorAgentAdapter,private readonly imports?:EditorImportAdapter,
    private readonly server?: EditorServerExecutor) {
    this.sessions = new EditorSessionRegistry((id) => operations.disconnect(id), now, ttlMs);
  }
  declareWork(projectId:string,id:string,stages:PlacementStages) {
    this.requireProject(projectId);
    return this.operations.declareWork(projectId,id,stages);
  }
  stopWork(projectId:string,id:string) {
    this.requireProject(projectId);
    return this.operations.closeWork(projectId,id,'stopped','以後の束の受付を止めました。');
  }
  undoWork(projectId:string,id:string) {
    this.requireProject(projectId);
    const work=this.operations.workStatus(projectId,id);
    if(!work || work.status==='running')throw new Error('INVALID_EDITOR_INPUT: 作業が終わるか止めてから外してください');
    const operations=this.operations.list(projectId);
    if(operations.some(op=>['queued','running','applied'].includes(op.phase) || (op.phase==='unknown'&&!op.reconciliation)))
      throw new Error('PROJECT_BUSY: ほかの束の保存結果を確認してから外してください');
    const saved=operations.filter(op=>op.request.work?.id===work.id && op.confirmed.saved);
    if(!saved.length || !saved.every(canUndoPlacementBatch))
      throw new Error('INVALID_EDITOR_INPUT: 配置以外の編集を含む作業は、束ごとに取り消してください');
    this.serverExecutor().undoPlacements(projectId,saved.map(op=>op.request.operationId));
    this.operations.dismissWork(projectId,id);
    return {removed:work.done};
  }
  claimWorkNotice(projectId:string,id:string,noticeId:string) {
    this.requireProject(projectId);
    return this.operations.claimWorkNotice(projectId,id,noticeId);
  }
  confirmWorkNotice(projectId:string,id:string,noticeId:string) {
    this.requireProject(projectId);
    return this.operations.confirmWorkNotice(projectId,id,noticeId);
  }
  workStatus(projectId:string,id?:string) {
    this.sessions.expire();
    this.requireProject(projectId);
    return this.operations.workStatus(projectId,id);
  }
  projects(offset?: number, limit?: number) {
    if (!this.context) throw new Error('CONTEXT_UNAVAILABLE: 案件一覧を利用できません');
    return this.context.projects(offset, limit, this.sessions.list());
  }
  /** Home board projection. It intentionally excludes edit bodies, revisions, run IDs, and ownership credentials. */
  board(offset = 0, limit = 20) {
    const projects = this.projects(offset, limit);
    const operations = this.operations.list();
    const reviewedOperations = this.context ? this.context.review(operations) : operations.map(publicEditorOperation);
    return editorProjectBoardPageSchema.parse({ schemaVersion: 1, total: projects.total, nextOffset: projects.nextOffset,
      items: projects.items.map((project) => {
        const projectOperations = operations.filter((operation) => operation.request.projectId === project.id);
        const selected = selectEditorBoardOperation(projectOperations);
        return { projectId: project.id,
          editor: { connected: project.sessions.length > 0, ready: project.sessions.some((session) => session.status === 'ready'),
            dirty: project.sessions.some((session) => session.status === 'ready' && session.dirty),
            failed: project.sessions.some((session) => session.status === 'error') },
          operation: selected ? editorBoardOperation(selected) : null,
          humanReview: editorBoardHumanReview(reviewedOperations.filter((operation) => operation.request.projectId === project.id)) };
      }) });
  }
  preferences(projectId: string, options?: EditorPreferencePage) {
    this.requireProject(projectId);
    if (!this.context) throw new Error('CONTEXT_UNAVAILABLE: 編集方針を利用できません');
    return this.context.readPreferences(projectId, options);
  }
  private expose(operation: EditorOperation) {
    return this.context ? this.context.review([operation])[0]! : publicEditorOperation(operation);
  }
  heartbeat(input: unknown) {
    const request = editorSessionHeartbeatSchema.parse(input);
    if (request.snapshot.projectId) this.requireProject(request.snapshot.projectId);
    const session = this.sessions.heartbeat(request);
    // A repeated heartbeat can redeliver the same claim; the browser deduplicates by operationId.
    // Expired/restarted claims stay fenced as unknown and never enter this delivery list.
    const {operations,works,notice}=this.operations.heartbeatState(request.snapshot.projectId,request.followedWorkIds);
    const deliveries = operations.filter((op) => op.serverInstance === this.operations.serverInstance
      && op.claim?.sessionId === request.sessionId && ['running', 'applied'].includes(op.phase));
    const unresolved=!!request.snapshot.projectId && operations.some(operation=>operation.request.projectId===request.snapshot.projectId && operation.phase==='unknown' && !operation.reconciliation);
    return { session, deliveries, unresolved, ...(works.length?{works}:{}), ...(notice?{placementNotice:notice}:{}) };
  }
  read(sessionId: string, offset = 0, limit = 100) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new Error('INVALID_PAGE: 取得件数は1〜100件で指定してください');
    }
    const snapshot = this.sessions.snapshot(sessionId);
    if (snapshot.status !== 'ready') return { ...snapshot, sessionId };
    return { ...snapshot, sessionId, elements: snapshot.elements.slice(offset, offset + limit),
      total: snapshot.elements.length, nextOffset: offset + limit < snapshot.elements.length ? offset + limit : null };
  }
  readNative(sessionId:string,options:NativeEditorReadOptions){
    const snapshot=this.sessions.snapshot(sessionId);
    if(snapshot.status!=='ready')throw new Error('EDITOR_NOT_READY: 案件の読み込み完了を待ってください');
    this.requireProject(snapshot.projectId);
    if(!this.native)throw new Error('CONTEXT_UNAVAILABLE: タイムラインの読み取りに接続していません');
    return this.native.read(snapshot,options);
  }
  validate(sessionId: string, input: unknown) {
    const snapshot = this.sessions.snapshot(sessionId);
    if (snapshot.status !== 'ready') throw new Error('EDITOR_NOT_READY: 案件の読み込み完了を待ってください');
    this.requireProject(snapshot.projectId);
    if (snapshot.humanBusy) throw new Error('HUMAN_BUSY: 人がダイアログを操作中です');
    if (snapshot.dirty) throw new Error('UNSAVED_CHANGES: 人の未保存編集があります');
    if (snapshot.saving) throw new Error('SAVE_IN_PROGRESS: 保存完了を待ってください');
    const parsed = editorChangeSetSchema.parse(input);
    let request,nativeEvidence;
    if(parsed.sequence){
      if(!this.native)throw new Error('CONTEXT_UNAVAILABLE: タイムライン編集に接続していません');
      nativeEvidence=this.native.validate(snapshot,parsed);
      this.operations.validatePlacement(parsed,nativeEvidence);request=parsed;
    }else if (parsed.script) {
      if (parsed.projectId !== snapshot.projectId) throw new Error('PROJECT_MISMATCH: 対象の案件が異なります');
      if (parsed.baseRevision !== snapshot.revision) throw new Error('REVISION_CONFLICT: 編集状態が変わりました');
      if (!this.context) throw new Error('SCRIPT_REVIEW_REQUIRED: 台本の採用記録を利用できません');
      this.context.validateScriptDecision(parsed);
      if(snapshot.documentFormat==='sequence-v2') {
        const saved=this.context.inspectSavedScriptEdit(parsed.projectId,parsed.script.artifact,parsed.script.modification);
        if(saved.documentFormat!=='sequence-v2'||saved.savedState!=='input'||snapshot.scriptEditingHash!==saved.presenceHash)
          throw new Error('STALE_SCRIPT_EDIT: 保存内容と確認した台本案が一致しません');
      }else if(parsed.script.artifact.input.native)throw new Error('NATIVE_SCRIPT_REQUIRED: 独自編集の画面で台本案を確認してください');
      request = parsed;
    } else request = validateEditorTextTargets(snapshot, snapshot.elements, parsed);
    return { valid: true as const, sessionId, revision: snapshot.revision, request,...(nativeEvidence?{nativeEvidence}: {}) };
  }
  enqueue(sessionId: string, input: unknown) {
    const request = editorChangeSetSchema.parse(input);
    this.sessions.expire();
    this.requireProject(request.projectId);
    const existing = this.operations.list().find((op) => op.request.operationId === request.operationId);
    if (existing?.phase === 'queued' && existing.request.script && request.script) {
      // queued has no claim and therefore never reached a browser. Revalidate
      // against the current browser, then retain the exact script intent while
      // replacing only its stale transport revision.
      this.validate(sessionId, request);
      const queued = this.operations.rebindQueuedScript(existing.runId, request);
      return this.expose(this.operations.claim(queued.runId, sessionId));
    }
    if (existing) {
      // Store validates exact-body idempotency even after the browser has edited, closed, or restarted.
      const receipt = this.operations.enqueue(request);
      if (receipt.phase !== 'queued') return this.expose(receipt);
    }
    const validated=this.validate(sessionId, request);
    const queued = this.operations.enqueue(request,validated.nativeEvidence);
    return this.expose(this.operations.claim(queued.runId, sessionId));
  }
  acknowledge(sessionId: string, sessionKey: string, runId: string, token: string, result: unknown) {
    this.sessions.authenticate(sessionId, sessionKey);
    return this.expose(this.operations.acknowledge(runId, sessionId, token, result));
  }
  disconnect(sessionId: string, sessionKey: string) { this.sessions.close(sessionId, sessionKey); }
  get(runId: string) { this.sessions.expire(); return this.expose(this.operations.get(runId)); }
  list(projectId?: string) {
    this.sessions.expire();
    if (projectId) this.requireProject(projectId);
    const operations = this.operations.list(projectId);
    return this.context ? this.context.review(operations) : operations.map(publicEditorOperation);
  }
  cancel(runId: string) { this.sessions.expire(); return this.expose(this.operations.cancel(runId)); }
  /** AI の取り込み（設計 §2-8）。同じ操作 ID の再送は人の編集が始まった後も同じ束を返す。新しい取り込みは既存の編集の道具と同じ条件で受ける。 */
  importMedia(sessionId:string,input:EditorImportInput){
    if(!this.imports)throw new Error('CONTEXT_UNAVAILABLE: 取り込みに接続していません');
    this.requireProject(input.projectId);
    if(this.imports.find(input.projectId,input.operationId))return this.imports.start(input);
    const checkEditor=()=>{
      const snapshot=this.sessions.snapshot(sessionId);
      if(snapshot.status!=='ready')throw new Error('EDITOR_NOT_READY: 案件の読み込み完了を待ってください');
      if(snapshot.projectId!==input.projectId)throw new Error('PROJECT_MISMATCH: 対象の案件が異なります');
      if(snapshot.documentFormat!=='sequence-v2')throw new Error('NATIVE_EDITOR_REQUIRED: 独自編集の案件を開いてください');
      if(snapshot.humanBusy)throw new Error('HUMAN_BUSY: 人がダイアログを操作中です');
      if(snapshot.dirty)throw new Error('UNSAVED_CHANGES: 人の未保存編集があります');
      if(snapshot.saving)throw new Error('SAVE_IN_PROGRESS: 保存完了を待ってください');
    };
    checkEditor();
    return this.imports.start(input,checkEditor);
  }
  importRuns(projectId:string,batchId?:string){
    if(!this.imports)throw new Error('CONTEXT_UNAVAILABLE: 取り込みに接続していません');this.requireProject(projectId);return this.imports.runs(projectId,batchId);
  }
  cancelImport(projectId:string,batchId:string){
    if(!this.imports)throw new Error('CONTEXT_UNAVAILABLE: 取り込みに接続していません');this.requireProject(projectId);return this.imports.cancel(projectId,batchId);
  }
  prepareReconciliation(sessionId: string, runId: string) {
    const snapshot = this.sessions.snapshot(sessionId);
    const operation = this.operations.get(runId);
    if (snapshot.status !== 'ready' || snapshot.projectId !== operation.request.projectId) throw new Error('PROJECT_MISMATCH: 対象の案件を開いてください');
    if (snapshot.dirty || snapshot.saving) throw new Error('UNSAVED_CHANGES: 先に保存するか、変更を取り消してください');
    if (operation.phase !== 'unknown') throw new Error('REVIEW_NOT_REQUIRED: 結果不明の実行ではありません');
    if (!this.readSaved) throw new Error('REVIEW_UNAVAILABLE: 保存内容の確認を利用できません');
    const saved = this.readSaved(snapshot.projectId);
    const canonical = (elements: EditorTextTarget[]) => elements.map((element) => ({ id: element.id, text: element.text,
      sourceFrameRange: { start: element.sourceFrameRange.start, end: element.sourceFrameRange.end },
      ...(element.reference ? {reference:element.reference,referenceRequired:element.referenceRequired}: {}) }));
    if (JSON.stringify(canonical(snapshot.elements)) !== JSON.stringify(canonical(saved.elements))) {
      throw new Error('SAVED_STATE_MISMATCH: 画面と保存内容が異なります。案件を読み直してください');
    }
    const script = operation.request.script
      ? this.context?.inspectSavedScriptEdit(snapshot.projectId, operation.request.script.artifact, operation.request.script.modification)
      : undefined;
    const sequence=operation.request.sequence?(()=>{
      if(!this.native||!operation.nativeEvidence)throw new Error('REVIEW_UNAVAILABLE: 編集前後の保存記録がありません');
      return this.native.reconcile(snapshot,operation.nativeEvidence);
    })():undefined;
    if (operation.request.script && !script) {
      throw new Error('REVIEW_UNAVAILABLE: 台本編集の保存内容を確認できません');
    }
    if (script && snapshot.scriptEditingHash !== script.presenceHash) {
      throw new Error(snapshot.scriptEditingHash
        ? 'SAVED_STATE_MISMATCH: 画面と保存済みの台本・字幕・構成が異なります。案件を読み直してください'
        : 'REVIEW_UNAVAILABLE: この編集画面は台本・構成の保存照合に対応していません。案件を読み直してください');
    }
    const snapshotHash = createHash('sha256').update(JSON.stringify({ operation, sessionId,
      revision: snapshot.revision, saved: { ...saved, elements: canonical(saved.elements) }, script,sequence })).digest('hex');
    return { runId, sessionId, revision: snapshot.revision, snapshotHash, operationHash: editorOperationHash(operation), operation: this.expose(operation),
      targets: operation.request.changes.map((change) => ({ ...change,
        current: saved.elements.find((element) => element.id === change.elementId) ?? null })),
      ...(script ? { script } : {}),...(sequence?{sequence}:{}) };
  }
  reconcile(sessionId: string, sessionKey: string, runId: string, reviewId: string, snapshotHash: string, source: 'human' | 'synthetic') {
    this.sessions.authenticate(sessionId, sessionKey);
    const existing = this.operations.get(runId).reconciliation;
    if (existing?.reviewId === reviewId && existing.sessionId === sessionId && existing.snapshotHash === snapshotHash) {
      return this.expose(this.operations.get(runId));
    }
    const preview = this.prepareReconciliation(sessionId, runId);
    if (preview.snapshotHash !== snapshotHash) throw new Error('REVIEW_STALE: 内容が変わりました。確認を更新してください');
    const script = preview.script ? (() => { const { current: _current, modified: _modified, ...compact } = preview.script; return compact; })() : undefined;
    return this.expose(this.operations.reconcile(runId, { reviewId, sessionId, revision: preview.revision,
      snapshotHash, operationHash: preview.operationHash, reviewedAt: this.now(), source,
      ...(script ? { script } : {}),...(preview.sequence?{sequence:preview.sequence}:{}) }));
  }
  /**
   * 担当の決め方（設計 3.2。ここ 1 か所だけで決め、決めた後は渡し直さない）。
   * --project の案件を開いている編集画面（期限の内）があれば画面が担当（人の書きかけ・確認の画面を尊重する今までの経路）。
   * 読み込み中・失敗の画面でも画面を担当にする（その間にサーバーが書くと、画面が読み込む文書と食い違う）。無ければサーバーが担当。
   * --sessionId だけの時は今までどおりその画面。両方ある時と本文の projectId は、全部一致しなければ断る（取り違えを通さない）。
   */
  resolveTarget(target: EditorTargetInput, bodyProjectId?: string): EditorTarget {
    const { project, sessionId } = target;
    if (!project && !sessionId) throw new Error('TARGET_REQUIRED: --project <案件の ID> で対象の案件を指定してください（harness-editor context --request <番号> の request.projectId）');
    if (project && bodyProjectId !== undefined && bodyProjectId !== project) {
      throw new Error(`TARGET_MISMATCH: 編集案の projectId（${bodyProjectId}）が --project（${project}）と違います`);
    }
    // --sessionId だけの時は、今までの経路（画面の有無・案件の照合は、その経路の検査が今までどおり行う）。
    if (sessionId && !project) return { owner: 'screen', projectId: null, sessionId };
    if (sessionId) {
      const snapshot = this.sessions.snapshot(sessionId);
      if (project && snapshot.projectId !== project) throw new Error(`TARGET_MISMATCH: 編集画面 ${sessionId} は別の案件（${snapshot.projectId ?? 'ホーム'}）を開いています。--project（${project}）と合いません`);
      return { owner: 'screen', projectId: snapshot.projectId, sessionId };
    }
    this.requireProject(project!);
    const screens = this.sessions.list().filter(session => session.projectId === project);
    const screen = screens.find(session => session.status === 'ready') ?? screens[0];
    return screen ? { owner: 'screen', projectId: project!, sessionId: screen.sessionId } : { owner: 'server', projectId: project! };
  }
  private screenProject(sessionId: string): string | null {
    try { return this.sessions.snapshot(sessionId).projectId; } catch { return null; }
  }
  private serverExecutor(): EditorServerExecutor {
    if (!this.server) throw new Error('CONTEXT_UNAVAILABLE: 画面を開いていない案件への編集に接続していません');
    return this.server;
  }
  readTarget(target: EditorTargetInput, offset?: number, limit?: number) {
    const owner = this.resolveTarget(target);
    return owner.owner === 'screen' ? this.read(owner.sessionId, offset, limit) : this.serverExecutor().read(owner.projectId, offset, limit);
  }
  readNativeTarget(target: EditorTargetInput, options: NativeEditorReadOptions) {
    const owner = this.resolveTarget(target);
    return owner.owner === 'screen' ? this.readNative(owner.sessionId, options) : this.serverExecutor().readNative(owner.projectId, options);
  }
  validateTarget(target: EditorTargetInput, input: unknown) {
    const request = editorChangeSetSchema.parse(input);
    const owner = this.resolveTarget(target, request.projectId);
    return owner.owner === 'screen' ? this.validate(owner.sessionId, request) : this.serverExecutor().validate(owner.projectId, request,this.operations);
  }
  /**
   * 編集の依頼（video apply）。同じ operationId の再送は、担当の決め方・画面・版の検査より先に記録と照合する
   * （同じ中身は前の結果・違う中身は断る。画面経由と直接をまたいでも同じ）。まだ画面へ渡していない記録（queued）は、
   * 担当の経路が照合し直してから渡す（今までの enqueue と同じ）。
   * requestProjectId は AI の依頼の案件（束 D1）。担当が決まった後の実際の書き込み先（画面が開いている案件・サーバーが保存する案件）と
   * 違えば、文書にも記録にも触れずに AiRequestTargetMismatch で断る（受け口が依頼に「止めた」記録を残す）。
   */
  applyTarget(target: EditorTargetInput, input: unknown, requestProjectId?: string) {
    const request = editorChangeSetSchema.parse(input);
    this.sessions.expire();
    this.requireProject(request.projectId);
    // 名指しの食い違いだけは先に断る（前の結果を返す場合も、別の案件の名で照会させない）。
    if (target.project && target.project !== request.projectId) throw new Error(`TARGET_MISMATCH: 編集案の projectId（${request.projectId}）が --project（${target.project}）と違います`);
    if (requestProjectId !== undefined && request.projectId !== requestProjectId) throw new AiRequestTargetMismatch(request.projectId);
    const existing = this.operations.list().find((op) => op.request.operationId === request.operationId);
    if (existing && existing.phase !== 'queued') return this.expose(this.operations.enqueue(request));
    const owner = this.resolveTarget(target, request.projectId);
    if (requestProjectId !== undefined) {
      // --sessionId だけの時、担当の案件はその画面が今開いている案件（ホーム・読み込み中なら null）。
      // 画面が期限切れなら、ここでは決めない（後の経路が今までどおり EDITOR_OFFLINE で断る）。
      const writeTo = owner.owner === 'server' ? owner.projectId : owner.projectId ?? this.screenProject(owner.sessionId);
      if (writeTo !== null && writeTo !== requestProjectId) throw new AiRequestTargetMismatch(writeTo);
    }
    try {
      if (owner.owner === 'screen') return this.enqueue(owner.sessionId, request);
      return this.expose(this.serverExecutor().apply(owner.projectId, request, this.operations));
    } catch (error) {
      // An invalid batch can be rejected by either executor before a receipt exists.
      if(request.work && error instanceof Error && error.message.startsWith('INVALID_EDITOR_INPUT:') &&
        this.operations.workStatus(request.projectId,request.work.id)?.status==='running')
        this.operations.closeWork(request.projectId,request.work.id,'failed',error.message,request.work.stage);
      throw error;
    }
  }
  /** Browser-only claim refresh before each effect. Public agent responses never contain the claim token. */
  delivery(sessionId: string, sessionKey: string, runId: string): EditorOperation {
    this.sessions.authenticate(sessionId, sessionKey);
    const operation = this.operations.get(runId);
    if (operation.claim?.sessionId !== sessionId) throw new Error('CLAIM_MISMATCH: 実行担当が異なります');
    return operation;
  }
}
