import {observeExternalEdits} from './externalEdits';
import { createHash, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { SequenceSession, type EditRequest, type SequenceHistory } from '../../core/sequence/session';
import { SequenceError } from '../../core/sequence/errors';
import type { SequenceDocument } from '../../core/sequence/model';
import { SequenceStore, sequenceContentHash, type SavedSequence, type SaveSequenceRequest } from './store';
import { timed, type CommandTiming } from './commandTiming';
import { editorChangeSetSchema } from '../../shared/editorCommands';
import { sequenceEditorCommand,sequenceEditorRevision } from '../../core/sequence/editorCommands';
import { assertNativeScriptEditCurrent } from './scriptEdits';
import { assertVersionAssetsPresent, assertVersionContentHash, findVersion, readVersionSnapshot, recordVersion, recordVersionInSaveLock, type VersionAssetPresence, type VersionEntry, type VersionKind } from './versions';

/** 保存の節目の種類（版の履歴）。無ければ手での保存。 */
export interface SaveOrigin { kind: Extract<VersionKind, 'ai' | 'restore'>; label?: string }
interface SessionSaveRequest { sessionId: string; expectedRevision: number; expectedSavedRevision: number; executionId: string; origin?: SaveOrigin }
/** expectedContentHash: 画面が見ている版の中身ハッシュ（目録の版と違えば REVISION_CONFLICT）。 */
export interface RestoreVersionRequest { sessionId: string; expectedRevision: number; versionId: string; expectedContentHash: string }
interface OpenSession { historyError?:string; session: SequenceSession; saved: SavedSequence; saves: Map<string, { input: SessionSaveRequest; snapshot: SaveSequenceRequest }>;
  agentRequests:Map<string,{input:string;edit:EditRequest}>;
  /** 前の保存から後に行った操作の種類（版の「何をしたか」）。取り消しで打ち消した分は除く。 */
  operations:string[];
  /** 保存待ちの「この版に戻す」（保存に失敗した時の取り下げ用）。 */
  pendingRestore?:{executionId:string;operations:string[]} }
export interface SequenceSessionState {
  sessionId: string;
  document: SequenceDocument;
  savedRevision: number;
  savedContentHash: string;
  canUndo: boolean;
  canRedo: boolean;
  /** 元に戻す履歴の一覧（操作の種類・古い順）と現在位置。画面のヒストリーパネル用。 */
  history?: SequenceHistory;
  dirty: boolean;
  historyError?: string;
  externalChange?: { savedRevision: number; contentHash: string; summary: string };
}
/** /command の応答。`omitDocument` の要求には文書を省き、代わりに現在の文書の内容ハッシュ（revision を除く正規化 JSON の SHA-256。保存ファイルの contentHash と同じ式）を返す（第3弾）。 */
export type SequenceCommandState = SequenceSessionState | (Omit<SequenceSessionState, 'document'> & { document?: undefined; contentHash: string });
export interface SequenceCommandReceipt { executionId: string; appliedRevision: number; changed: boolean; replayed: boolean }
/** 画面がいま見ている状態。これが同じなら /session/status は文書を省く（設計 §2-4）。 */
export interface SequenceStatusKnown {revision:number;savedRevision:number;savedContentHash:string;canUndo:boolean;canRedo:boolean;historyError:string|null}
export interface SequenceHistorySnapshot {sessionId:string;revision:number;history:SequenceHistory}
export type SequenceStatusResponse = SequenceSessionState | { unchanged: true; sessionId: string };

/** One editing authority per project. Human and AI requests use the same revision/undo history. */
export class SequenceService {
  private sessions = new Map<string, OpenSession>();
  private listeners = new Map<string, Set<() => void>>();
  subscribe(directory: string, listener: () => void): () => void {
    const key = realpathSync(directory);
    const listeners = this.listeners.get(key) ?? new Set<() => void>();
    listeners.add(listener); this.listeners.set(key, listeners);
    return () => { listeners.delete(listener); if (!listeners.size) this.listeners.delete(key); };
  }
  private changed(directory: string): void {
    for (const listener of this.listeners.get(realpathSync(directory)) ?? []) listener();
  }
  private state(open: OpenSession, omitHistory = false): SequenceSessionState {
    const document = open.session.document;
    return { sessionId: open.session.id, document, savedRevision: open.saved.savedRevision,
      savedContentHash: open.saved.contentHash, canUndo: open.session.canUndo, canRedo: open.session.canRedo,
      ...(omitHistory?{}:{history:open.session.history}),
      dirty: document.revision !== open.saved.savedRevision, ...(open.historyError?{historyError:open.historyError}:{}) };
  }
  open(directory: string, preserveExternal = false): SequenceSessionState {
    const key = realpathSync(directory), saved = new SequenceStore(key).load();
    if (!saved) throw new SequenceError('MISSING_TARGET', '新形式の編集データがありません。案件を移行してください');
    const historyError = this.observe(key, saved);
    let current = this.sessions.get(key);
    if (current && (current.saved.savedRevision !== saved.savedRevision || current.saved.contentHash !== saved.contentHash)) {
      if (current.session.document.revision !== current.saved.savedRevision) throw new SequenceError('REVISION_CONFLICT', '保存済みの内容が別の画面または外部で変更されています。未保存の編集を確認してください');
      if (preserveExternal) return this.inspect(key, current.session.id);
      throw new SequenceError('REVISION_CONFLICT', '保存済みの内容が外部で変更されています。編集画面で再読み込みしてください');
    }
    if (!current) {
      current = { session: new SequenceSession(randomUUID(), saved.document), saved, saves: new Map(), agentRequests:new Map(), operations:[] };
      this.sessions.set(key, current);
    }
    current.historyError = historyError;
    return this.state(current);
  }
  private observe(directory:string,saved:Pick<SavedSequence,'savedRevision'|'contentHash'>,own=false):string|undefined {
    try { observeExternalEdits(directory,saved,own); return undefined; }
    catch(error) { return `外部編集の履歴を記録できません: ${error instanceof Error?error.message:String(error)}`; }
  }
  /** 開いている編集セッションの印（マーカー）の ID。セッションが無い・別のセッションの時は空（呼び手は断る側に倒す）。 */
  markerNoteIds(directory: string, sessionId: string): readonly string[] {
    const current = this.sessions.get(realpathSync(directory));
    return current && current.session.id === sessionId ? current.session.document.markerNoteIds ?? [] : [];
  }
  assertExternalWritable(directory: string): void {
    const current = this.sessions.get(realpathSync(directory));
    if (current && this.state(current).dirty) throw new SequenceError('REVISION_CONFLICT', '未保存の編集があります。外部編集は保存していません');
  }
  /** 開いている編集セッションの文書（メモリ上・未保存の編集を含む）。開いていなければ undefined。ディスクは読まない。 */
  editingDocument(directory: string): SequenceDocument | undefined {
    return this.sessions.get(realpathSync(directory))?.session.document;
  }
  /** Polling must preserve the editing authority and its undo stack until explicit reload. */
  inspect(directory: string, sessionId: string, followCurrent = false): SequenceSessionState {
    const key = realpathSync(directory), current = this.sessions.get(key);
    if (!current || (!followCurrent && current.session.id !== sessionId))
      throw new SequenceError('REVISION_CONFLICT', '編集セッションが変わりました。保存済みの内容を読み直してください');
    const saved = new SequenceStore(key).peek();
    if (!saved) throw new SequenceError('MISSING_TARGET', '保存済みの編集データが見つかりません');
    current.historyError = this.observe(key, saved);
    const state = this.state(current);
    if (saved.savedRevision !== current.saved.savedRevision || saved.contentHash !== current.saved.contentHash) {
      state.externalChange = { savedRevision: saved.savedRevision, contentHash: saved.contentHash,
        summary: `保存版 ${current.saved.savedRevision} → ${saved.savedRevision}、クリップ ${current.saved.document.clips.length} → ${saved.clipCount} 件` };
    }
    return state;
  }
  /**
   * 編集中の文書と、最後に読んだか保存した文書の版。メモリの文書だけを見て、ディスクは読まない（保存の前の確認に使う）。
   * directory は resolveProjectDir が返す実際の場所で、セッションの鍵と同じ文字列。見つからなければ undefined（続く save が断る）。
   */
  schemaVersions(directory: string, sessionId: string): { editing: SequenceDocument['schemaVersion']; saved: SequenceDocument['schemaVersion'] } | undefined {
    const open = this.sessions.get(directory);
    if (!open || open.session.id !== sessionId) return undefined;
    return { editing: open.session.schemaVersion, saved: open.saved.document.schemaVersion };
  }
  /** 定期の問い合わせ。編集版・保存版・内容ハッシュ・外部変更の有無・保存状態・セッション ID（と取り消し可否・履歴の警告）が手元と同じなら文書を省く。 */
  status(directory: string, sessionId: string, known?: SequenceStatusKnown): SequenceStatusResponse {
    const key = realpathSync(directory), current = this.sessions.get(key);
    if (!current) throw new SequenceError('REVISION_CONFLICT', '編集セッションが変わりました。保存済みの内容を読み直してください');
    const saved = new SequenceStore(key).peek();
    if (!saved) throw new SequenceError('MISSING_TARGET', '保存済みの編集データが見つかりません');
    current.historyError = this.observe(key, saved);
    const external = saved.savedRevision !== current.saved.savedRevision || saved.contentHash !== current.saved.contentHash;
    if (known && !external && current.session.id === sessionId && known.revision === current.session.revision
      && known.savedRevision === current.saved.savedRevision && known.savedContentHash === current.saved.contentHash
      && known.canUndo === current.session.canUndo && known.canRedo === current.session.canRedo && known.historyError === (current.historyError ?? null))
      return { unchanged: true, sessionId };
    const state = this.state(current);
    if (external) state.externalChange = { savedRevision: saved.savedRevision, contentHash: saved.contentHash,
      summary: `保存版 ${current.saved.savedRevision} → ${saved.savedRevision}、クリップ ${current.saved.document.clips.length} → ${saved.clipCount} 件` };
    return state;
  }
  reload(directory: string, sessionId: string, expectedRevision: number, savedRevision: number, contentHash: string, onlyIfClean = false): SequenceSessionState {
    const saved = new SequenceStore(directory).load();
    if (!saved || saved.savedRevision !== savedRevision || saved.contentHash !== contentHash)
      throw new SequenceError('REVISION_CONFLICT', '確認中に外部の保存内容が変わりました。変更内容を再確認してください');
    const current = this.sessions.get(realpathSync(directory));
    if (onlyIfClean && current && this.state(current).dirty)
      throw new SequenceError('REVISION_CONFLICT', '未保存の編集があります。現在の内容を保持しています');
    return this.discard(directory, sessionId, expectedRevision);
  }
  private current(directory: string, sessionId: string): OpenSession {
    const key = realpathSync(directory), open = this.sessions.get(key);
    if (!open || open.session.id !== sessionId) throw new SequenceError('REVISION_CONFLICT', '編集セッションが変わりました。保存済みの内容を読み直してください');
    const saved = new SequenceStore(key).peek();
    if (!saved || saved.savedRevision !== open.saved.savedRevision || saved.contentHash !== open.saved.contentHash)
      throw new SequenceError('REVISION_CONFLICT', '保存済みの内容が別の画面または外部で変更されています');
    return open;
  }
  /** `timing` を渡すと工程別の所要（read=保存ファイルの読み直し、apply=適用、state=応答用の複製）を書き込む。応答は変わらない。
   *  `omitDocument` は、画面が手元でも同じ命令を適用している時の指定。文書の複製と送信を省き、内容ハッシュだけ返す（再送された要求の応答は従来どおり全文。第3弾）。 */
  execute(directory: string, request: EditRequest, timing?: CommandTiming, omitDocument?: false): SequenceSessionState & SequenceCommandReceipt;
  execute(directory: string, request: EditRequest, timing: CommandTiming | undefined, omitDocument: boolean, omitHistory?: boolean): SequenceCommandState & SequenceCommandReceipt;
  execute(directory: string, request: EditRequest, timing?: CommandTiming, omitDocument = false, omitHistory = false): SequenceCommandState & SequenceCommandReceipt {
    const open = timed(timing, 'read', () => this.current(directory, request.sessionId));
    const receipt = timed(timing, 'apply', () => open.session.execute(request));
    if (receipt.changed && !receipt.replayed) this.noteOperation(open, request.command.type === 'undo');
    if (receipt.changed) this.changed(directory);
    const state = timed(timing, 'state', () => omitDocument && !receipt.replayed ? this.stateWithoutDocument(open,omitHistory) : this.state(open,omitHistory));
    return { ...state, executionId: receipt.executionId, appliedRevision: receipt.appliedRevision, changed: receipt.changed, replayed: receipt.replayed };
  }
  private noteOperation(open: OpenSession, undo: boolean): void {
    if (undo) { open.operations.pop(); return; }
    const history = open.session.history, kind = history.entries[history.cursor - 1];
    if (kind) open.operations.push(kind);
  }
  /**
   * 保存が済んだ後に版を残す（store.save の whileLocked から。本体の保存の鍵の中なので鍵を取らない）。
   * 記録は保険なので、失敗しても保存は成功のまま（警告だけ）。
   */
  private recordSaved(directory: string, open: OpenSession, previous: SavedSequence, saved: SavedSequence, origin?: SaveOrigin): void {
    try {
      recordVersionInSaveLock(directory, { kind: origin?.kind ?? 'manual', document: saved.document, contentHash: saved.contentHash,
        ...(origin?.label ? { label: origin.label } : {}), operations: open.operations,
        before: { document: previous.document, contentHash: previous.contentHash } });
    } catch (error) { console.warn('[versions] 版を記録できませんでした（保存は済んでいます）', error); }
    open.operations = [];
  }
  /** 名前を付けて残す。今の中身（未保存の編集を含む）を名前付きの版にする。保存はしない。 */
  nameVersion(directory: string, sessionId: string, label: string): VersionEntry {
    const name = label.trim();
    if (!name || name.length > 80) throw new SequenceError('INVALID_DOCUMENT', '版の名前を 1〜80 文字で入れてください');
    const open = this.current(directory, sessionId);
    // 本体の保存の鍵を取って記録する（別のサーバーが保存の鍵を持つ間は 409）。
    return recordVersion(directory, { kind: 'named', label: name, document: open.session.document, operations: open.operations,
      before: { document: open.saved.document, contentHash: open.saved.contentHash } })!;
  }
  /**
   * 戻す前の確かめだけ（何も変えない）。beginRestore と同じ順で編集版・版・中身ハッシュを確かめ、戻す先と今の文書を返す。
   * 参照素材の参照先のように同期で調べられない確かめを、呼び手が beginRestore の前に非同期で行うために使う。
   */
  restoreTarget(directory: string, request: RestoreVersionRequest): { target: SequenceDocument; now: SequenceDocument } {
    const { open, target } = this.checkRestore(directory, request);
    return { target, now: open.session.document };
  }
  private checkRestore(directory: string, request: RestoreVersionRequest): { open: OpenSession; entry: VersionEntry; target: SequenceDocument } {
    const open = this.current(directory, request.sessionId);
    if (open.session.revision !== request.expectedRevision) throw new SequenceError('REVISION_CONFLICT', '戻そうとした時の編集版が変更されています');
    const entry = findVersion(directory, request.versionId);
    assertVersionContentHash(entry, request.expectedContentHash);
    // 確かめた中身ハッシュの控えを読む（版 ID で読み直すと、間に同じ版 ID の中身が替わった時に確かめていない中身へ戻す）。
    return { open, entry, target: readVersionSnapshot(directory, entry) };
  }
  /**
   * この版に戻す（前半）。今の中身（未保存の編集を含む）を必ず「戻す前の状態」として控えてから、取り消しの 1 段として戻す先の中身にする。
   * 戻した結果は普通の保存の経路で保存する（呼び手が返り値で save / saveWithFormat3Copy を呼ぶ）。今と同じ中身なら何もせず null。
   * present: 素材の有無の表（経路は observeVersionAssets で非同期に観測した表を、間に await を置かずに渡す）。省くと同期の lstat。
   */
  beginRestore(directory: string, request: RestoreVersionRequest, present?: VersionAssetPresence): SessionSaveRequest | null {
    const { open, entry, target } = this.checkRestore(directory, request), now = open.session.document;
    if (sequenceContentHash(target) === sequenceContentHash(now)) return null;
    // 版の素材が案件に無ければ（ゴミ箱へ移した等）戻さない。戻すと成功と出て素材が欠ける。控えも作らない。
    assertVersionAssetsPresent(directory, target, now, present);
    // 控えが作れなければ戻さない（今の中身を失わない）。控えは本体の保存の鍵を取って記録し、別のサーバーが保存の鍵を持つ間は 409。
    recordVersion(directory, { kind: 'backup', label: '戻す前の状態', document: now, operations: open.operations,
      before: { document: open.saved.document, contentHash: open.saved.contentHash } });
    open.session.replace(target);
    const executionId = `restore-${randomUUID()}`;
    open.pendingRestore = { executionId, operations: open.operations };
    open.operations = ['restore-version'];
    this.changed(directory);
    return { sessionId: open.session.id, expectedRevision: open.session.revision, expectedSavedRevision: open.saved.savedRevision,
      executionId, origin: { kind: 'restore', label: entry.label ? `「${entry.label}」に戻す` : '以前の版に戻す' } };
  }
  /**
   * この版に戻す（失敗の後始末）。戻した結果を保存できなかった時に呼ぶ。編集中の中身を戻す前に帰し、後の自動保存が戻した中身を保存しないようにする。
   * 戻した後に編集が入っていたら、その編集を捨てないよう何もしない。保存がディスクに届いていた（受領がある）時も何もしない。
   */
  abandonRestore(directory: string, request: SessionSaveRequest): void {
    const open = this.sessions.get(realpathSync(directory));
    if (!open || open.session.id !== request.sessionId || open.pendingRestore?.executionId !== request.executionId) return;
    const pending = open.pendingRestore;
    open.pendingRestore = undefined;
    if (open.saves.has(request.executionId)) return;
    if (new SequenceStore(directory).hasReceipt(request.executionId, request.expectedRevision, createHash('sha256').update(open.session.currentContent()).digest('hex'))) return;
    if (!open.session.rollbackReplace(request.expectedRevision)) return;
    open.operations = pending.operations;
    this.changed(directory);
  }
  private stateWithoutDocument(open: OpenSession, omitHistory:boolean): Omit<SequenceSessionState, 'document'> & { contentHash: string } {
    return { sessionId: open.session.id, contentHash: createHash('sha256').update(open.session.currentContent()).digest('hex'),
      savedRevision: open.saved.savedRevision, savedContentHash: open.saved.contentHash, canUndo: open.session.canUndo, canRedo: open.session.canRedo,
      ...(omitHistory?{}:{history:open.session.history}),
      dirty: open.session.revision !== open.saved.savedRevision, ...(open.historyError?{historyError:open.historyError}:{}) };
  }
  history(directory:string,sessionId:string):SequenceHistorySnapshot {
    const {session}=this.current(directory,sessionId);
    return {sessionId,revision:session.revision,history:session.history};
  }
  applyEditor(directory:string,projectId:string,sessionId:string,input:unknown) {
    const request=editorChangeSetSchema.parse(input), open=this.current(directory,sessionId), serialized=JSON.stringify(request);
    if(request.projectId!==projectId) throw new Error('PROJECT_MISMATCH: 対象の案件が異なります');
    const previous=open.agentRequests.get(request.operationId);
    if(previous) {
      if(previous.input!==serialized) throw new Error('OPERATION_CONFLICT: 同じ操作IDの内容が変わっています');
      return this.execute(directory,previous.edit);
    }
    if(this.state(open).dirty) throw new Error('UNSAVED_CHANGES: 人の未保存編集があります');
    const document=open.session.document;
    if(request.baseRevision!==sequenceEditorRevision(sessionId,document.revision))throw new Error('REVISION_CONFLICT: 編集状態が変わりました');
    const command=request.script
      ?assertNativeScriptEditCurrent(directory,projectId,request.script.artifact,document,request.script.modification).command
      :sequenceEditorCommand(document,projectId,sessionId,request);
    const edit:EditRequest={sessionId,expectedRevision:document.revision,executionId:`agent:${createHash('sha256').update(request.operationId).digest('hex')}`,command};
    const result=this.execute(directory,edit);
    open.agentRequests.set(request.operationId,{input:serialized,edit});
    return result;
  }
  /** Undo only a contiguous suffix of this authority's saved placement batches. Preflight every
   * revision and persist the destination under the normal CAS before moving any undo cursor. */
  undoPlacements(directory:string,operationIds:string[]) {
    const state=this.open(directory), open=this.current(directory,state.sessionId);
    const session=open.session, count=operationIds.length;
    const store=new SequenceStore(directory);
    const executionId='undo-ai:'+createHash('sha256').update(JSON.stringify(operationIds)).digest('hex');
    if(!state.dirty && store.hasReceipt(executionId,state.savedRevision,state.savedContentHash))return;
    const firstRevision=session.revision-count;
    if(state.dirty || count<1 || session.history.cursor<count || operationIds.some((id,i)=>
      open.agentRequests.get(id)?.edit.expectedRevision!==firstRevision+i)){
      throw new Error('REVISION_CONFLICT: 別の編集が入ったか、取り消し履歴がありません。まとめて外す操作を止めました。');
    }
    const document=session.previewUndo(count);
    let saved:SavedSequence, recorded=false;
    // 版の履歴: AI の配置を外した結果も AI の節目として残す（記録の失敗で取り消しを止めない。警告だけ）。保存の中（保存の鍵の中）では
    // 鍵を取らずに、保存の鍵の外の後始末では自分で保存の鍵を取って記録する。
    const record=(result:SavedSequence,inSaveLock:boolean)=>{
      recorded=true;
      const input={kind:'ai' as const,label:'AI の配置を外す',document:result.document,contentHash:result.contentHash,
        before:{document:open.saved.document,contentHash:open.saved.contentHash}};
      try{if(inSaveLock)recordVersionInSaveLock(directory,input);else recordVersion(directory,input);}
      catch(error){console.warn('[versions] 版を記録できませんでした（保存は済んでいます）',error);}
    };
    try {
      saved=store.save({document,expectedSavedRevision:state.savedRevision,expectedContentHash:state.savedContentHash,executionId},{whileLocked:result=>record(result,true)});
    } catch(error) {
      // A lost response after rename is safe to finish only for our exact persisted destination.
      const current=store.load(), hash=sequenceContentHash(document);
      if(current?.savedRevision!==document.revision || current.contentHash!==hash ||
        !store.hasReceipt(executionId,document.revision,hash))throw error;
      saved=current;
    }
    // Synchronous from preflight through the single save and all undo steps.
    for(let i=0;i<count;i++)session.execute({sessionId:session.id,expectedRevision:session.revision,executionId:randomUUID(),command:{type:'undo'}});
    if(!recorded)record(saved,false); // 書いた後の失敗を受け取りで確かめて続ける時（保存の鍵の中で記録できなかった）
    open.saved=saved; open.operations=[];
    open.historyError=this.observe(directory,saved,true);
    this.changed(directory);
  }
  save(directory: string, request: SessionSaveRequest): SequenceSessionState & { replayed: boolean } {
    const open = this.current(directory, request.sessionId), document = open.session.document;
    const previous = open.saves.get(request.executionId);
    if (previous) {
      if (previous.input.expectedRevision !== request.expectedRevision || previous.input.expectedSavedRevision !== request.expectedSavedRevision)
        throw new SequenceError('REVISION_CONFLICT', '同じ保存IDに異なる要求があります');
      const saved = new SequenceStore(directory).save(previous.snapshot);
      open.saved = saved;
      this.changed(directory);
      return { ...this.state(open), replayed: saved.replayed };
    }
    if (request.expectedRevision !== document.revision) throw new SequenceError('REVISION_CONFLICT', '保存しようとした編集版が変更されています');
    // current() verified open.saved.contentHash outside the lock; pass it so the store re-checks it inside the lock
    // (an external same-revision rewrite between the two would otherwise be overwritten).
    const snapshot = { expectedSavedRevision: request.expectedSavedRevision, expectedContentHash: open.saved.contentHash, executionId: request.executionId, document };
    const before = open.saved;
    // 版の記録は保存の鍵の中で行う（版の履歴を変える処理は全部この鍵の中。完全削除の確かめと削除の間に割り込まない）。
    const saved = new SequenceStore(directory).save(snapshot, { whileLocked: result => this.recordSaved(directory, open, before, result, request.origin) });
    open.saves.set(request.executionId, { input: { ...request }, snapshot });
    while (open.saves.size > 64) open.saves.delete(open.saves.keys().next().value!);
    open.saved = saved;
    open.historyError = this.observe(directory, saved, true);
    this.changed(directory);
    return { ...this.state(open), replayed: saved.replayed };
  }
  /** Explicit discard only; reopening normally must never throw away unsaved work. */
  discard(directory: string, sessionId: string, expectedRevision: number): SequenceSessionState {
    const key = realpathSync(directory), current = this.sessions.get(key);
    if (!current || current.session.id !== sessionId || current.session.document.revision !== expectedRevision)
      throw new SequenceError('REVISION_CONFLICT', '破棄しようとした編集版が変更されています');
    this.sessions.delete(key);
    const next = this.open(key);
    this.changed(key);
    return next;
  }
}

/** Shared by browser commands and the AI read/preview adapter. */
export const sequenceService=new SequenceService();
