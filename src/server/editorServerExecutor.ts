/**
 * 画面を開いていない案件へ、サーバーが担当として動画の編集を入れる（計画 multi-project-ai の M2・設計 3.2）。
 * 端末は 1 本で複数の案件を任せるので、AI が直す案件の編集画面が開いているとは限らない。動画の文書の正本と取り消しの履歴は
 * もともとサーバーの SequenceService にあり、画面が担当の時も適用（applyEditor）と保存（save）はサーバーで起きている。
 * 画面がしているのは順番の管理・人の書きかけの尊重・照合なので、それを同じ順番・同じ検査でここが代わりに行う
 * （手本は app/native/nativeEditorBridge.ts と app/edit/editorDelivery.ts）。
 *
 * 担当を決めるのは EditorAgentService.resolveTarget の 1 か所だけで、ここは「画面が無い」と決まった後にだけ呼ばれる。
 * 適用から保存までは、間に他の要求が入らない 1 続きの同期の処理にする（非同期の待ちを挟むと、その間に画面が開いて
 * 人の書きかけと混ざる）。断る時は文書を一切変えない。保存で文書の形式が変わるか（利用者の確認が要るか）は、
 * applyEditor が共有の状態を変える前に、適用後の文書を純粋な関数で作って判定する。
 */
import type { EditorChangeSet } from '../shared/editorCommands';
import { editorChangeSetSchema } from '../shared/editorCommands';
import type { EditorOperation, EditorOperationResult } from '../shared/editorOperations';
import type { EditorSessionSnapshot } from '../shared/editorSessions';
import type { NativeEditorEvidence } from '../shared/nativeEditorEvidence';
import { applySequenceCommand, type SequenceCommand } from '../core/sequence/commands';
import { sequenceEditorCommand, sequenceEditorRevision, sequenceEditorTargets } from '../core/sequence/editorCommands';
import { SequenceError } from '../core/sequence/errors';
import type { SequenceDocument } from '../core/sequence/model';
import type { EditorOperationStore } from './editorOperationStore';
import { SERVER_SESSION_PREFIX } from './editorSessionRegistry';
import { createNativeEditorAgentAdapter, type NativeEditorAgentAdapter, type NativeEditorReadOptions } from './nativeEditorAgentAdapter';
import { resolveProjectDir } from './projectRoot';
import { sequenceService, type SequenceService, type SequenceSessionState } from './sequence/service';

/** 実行の記録（operations）の担当に入れる値。画面の ID（UUID）とはぶつからない（画面は「server:」で始まる ID を名乗れない）。 */
export const SERVER_EXECUTOR_SESSION_ID = `${SERVER_SESSION_PREFIX}executor`;
/** 適用後の文書を作る純粋な関数（試験で形式の変わる文書を作るためにだけ差し替える）。 */
export type SequencePreview = (document: SequenceDocument, command: SequenceCommand) => SequenceDocument;
type Ready = Extract<EditorSessionSnapshot, { status: 'ready' }>;

export interface ServerValidation {
  valid: true; executor: 'server'; projectId: string; sessionId: null; revision: string; request: EditorChangeSet; nativeEvidence?: NativeEditorEvidence;
}
export interface EditorServerExecutor {
  undoPlacements(projectId:string,operationIds:string[]):void;
  read(projectId: string, offset?: number, limit?: number): Record<string, unknown>;
  readNative(projectId: string, options: NativeEditorReadOptions): unknown;
  validate(projectId: string, input: unknown, operations:EditorOperationStore): ServerValidation;
  /** 受付 → 適用 → 保存 → 結果を 1 続きで行い、最後の記録を返す。 */
  apply(projectId: string, input: unknown, operations: EditorOperationStore): EditorOperation;
}

/** 「CODE: 文」の CODE。無ければ失敗の総称。実行の記録の結果に入れる。 */
const failureCode = (error: unknown): string => /^([A-Z][A-Z0-9_]{1,63})(?::|$)/.exec(error instanceof Error ? error.message : '')?.[1] ?? 'EDITOR_OPERATION_FAILED';

export function createEditorServerExecutor(root: string, sessions: SequenceService = sequenceService,
  native: NativeEditorAgentAdapter = createNativeEditorAgentAdapter(root, sessions), preview: SequencePreview = applySequenceCommand): EditorServerExecutor {
  /** 保存済みの文書を開く（開いていれば同じ編集の権威＝同じ取り消しの履歴を使う）。SequenceError は AI 向けの理由の形に直す。 */
  function open(projectId: string): { directory: string; state: SequenceSessionState } {
    const directory = resolveProjectDir(root, projectId);
    try { return { directory, state: sessions.open(directory) }; }
    catch (error) {
      if (!(error instanceof SequenceError)) throw error;
      // 古い形式の案件は、新しい形式の文書が無い（open が MISSING_TARGET で断る）。
      if (error.code === 'MISSING_TARGET') throw new Error('NATIVE_EDITOR_REQUIRED: この案件は古い形式です。画面を開いていない案件へ入れられるのは新しい形式の案件だけです。利用者に、この案件を編集画面で開いてもらってください');
      // 保存済みの内容が外で変わった時など。手元の編集の権威を勝手に捨てない（取り消しの履歴が消える）。
      throw new Error(`REVISION_CONFLICT: ${error.message}`);
    }
  }
  /** 画面の heartbeat と同じ形の情報を、保存済みの内容から作る（画面が無いので、人の書きかけ・保存中は無い）。 */
  function snapshotOf(projectId: string, state: SequenceSessionState): Ready {
    return { status: 'ready', projectId, documentFormat: 'sequence-v2', revision: sequenceEditorRevision(state.sessionId, state.document.revision),
      dirty: state.dirty, saving: false, humanBusy: false, ...(!state.dirty ? { scriptEditingHash: state.savedContentHash } : {}),
      elements: sequenceEditorTargets(state.document) };
  }
  /** 適用の前の検査（validate と apply で同じ）。共有の状態を何も変えない。 */
  function prepare(projectId: string, input: unknown) {
    const request = editorChangeSetSchema.parse(input);
    if (request.projectId !== projectId) throw new Error(`TARGET_MISMATCH: 編集案の projectId（${request.projectId}）が、対象の案件（${projectId}）と違います`);
    // 台本の採用は、人が画面で確かめた案だけを入れる仕組み（scriptEdits）なので、画面の無い所では受けない。
    if (request.script) throw new Error('SCRIPT_EDIT_NEEDS_EDITOR: 台本の採用は、利用者が案件の編集画面で確かめてから入れます。利用者に案件を開いてもらってください');
    const { directory, state } = open(projectId);
    // 画面を閉じても、未保存の変更はサーバーの編集の権威に残る。それに AI の編集を重ねて保存すると、人の書きかけまで保存してしまう。
    if (state.dirty) throw new Error('UNSAVED_CHANGES: この案件には未保存の変更があります（編集画面は開いていません）。利用者に案件を開いて保存するか取り消してもらってから、読み直してください');
    const snapshot = snapshotOf(projectId, state);
    if (request.baseRevision !== snapshot.revision) throw new Error('REVISION_CONFLICT: 編集状態が変わりました');
    let next: SequenceDocument;
    try { next = preview(state.document, sequenceEditorCommand(state.document, projectId, state.sessionId, request)); }
    catch (error) {
      if (error instanceof SequenceError) throw new Error(`${error.code === 'REVISION_CONFLICT' ? 'REVISION_CONFLICT' : 'INVALID_EDITOR_INPUT'}: ${error.message}`);
      throw error;
    }
    // 保存で形式が変わる（版 2 → 版 3）と、画面は写しを残す確認を利用者に出す。画面が無いので確かめられない。
    // applyEditor の後に断ると適用済みの変更が未保存で残るので、ここ（適用の前）で断る。
    if (next.schemaVersion !== state.document.schemaVersion) {
      throw new Error('FORMAT_CHANGE_NEEDS_EDITOR: この編集を保存すると文書の形式が新しくなり、利用者の確認が要ります。利用者に案件を編集画面で開いてもらってください');
    }
    const nativeEvidence = request.sequence ? native.validate(snapshot, request) : undefined;
    return { request, directory, state, snapshot, nativeEvidence };
  }
  return {
    undoPlacements(projectId,operationIds){sessions.undoPlacements(resolveProjectDir(root,projectId),operationIds);},
    read(projectId, offset = 0, limit = 100) {
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        throw new Error('INVALID_PAGE: 取得件数は1〜100件で指定してください');
      }
      const snapshot = snapshotOf(projectId, open(projectId).state);
      return { ...snapshot, executor: 'server', sessionId: null, elements: snapshot.elements.slice(offset, offset + limit),
        total: snapshot.elements.length, nextOffset: offset + limit < snapshot.elements.length ? offset + limit : null };
    },
    readNative(projectId, options) {
      return native.read(snapshotOf(projectId, open(projectId).state), options);
    },
    validate(projectId, input, operations) {
      const { request, snapshot, nativeEvidence } = prepare(projectId, input);
      operations.validatePlacement(request,nativeEvidence);
      return { valid: true, executor: 'server', projectId, sessionId: null, revision: snapshot.revision, request, ...(nativeEvidence ? { nativeEvidence } : {}) };
    },
    apply(projectId, input, operations) {
      const { request, directory, state, nativeEvidence } = prepare(projectId, input);
      // 受付。同じ案件の途中の実行・結果不明の実行があれば、記録が断る（PROJECT_BUSY・RECONCILIATION_REQUIRED）。
      const queued = operations.enqueue(request, nativeEvidence);
      if (queued.phase !== 'queued') return queued; // 同じ操作の前の結果（呼び出し元が先に照合しているので普通は来ない）
      const claimed = operations.claim(queued.runId, SERVER_EXECUTOR_SESSION_ID), token = claimed.claim!.token;
      const acknowledge = (result: EditorOperationResult) => operations.acknowledge(queued.runId, SERVER_EXECUTOR_SESSION_ID, token, result);
      let applied: ReturnType<SequenceService['applyEditor']>;
      try { applied = sessions.applyEditor(directory, projectId, state.sessionId, request); }
      catch (error) {
        // applyEditor は検査で落ちる時、文書を変えない。変わっていたら（想定外）、推測せず結果不明にする。
        let unchanged = false;
        try { unchanged = sessions.open(directory).document.revision === state.document.revision; } catch { unchanged = false; }
        return unchanged ? acknowledge({ phase: 'failed', revision: null, code: failureCode(error), applied: false, saved: false })
          : operations.markUnknown(queued.runId, SERVER_EXECUTOR_SESSION_ID, token);
      }
      const revision = sequenceEditorRevision(applied.sessionId, applied.appliedRevision);
      acknowledge({ phase: 'applied', revision, code: null, applied: true, saved: false });
      try {
        // 形式が変わらない事は prepare で確かめてあるので、写しを残す保存（saveWithFormat3Copy・非同期）は要らない。
        sessions.save(directory, { sessionId: applied.sessionId, expectedRevision: applied.appliedRevision, expectedSavedRevision: applied.savedRevision,
          executionId: `agent-save:${queued.runId}`, origin: { kind: 'ai' } });
      } catch {
        // 「適用済み・保存は未確認」。推測で適用し直さない（直し方は記録の recovery: 人が画面で開いて確かめる）。
        return operations.markUnknown(queued.runId, SERVER_EXECUTOR_SESSION_ID, token);
      }
      return acknowledge({ phase: 'saved', revision, code: null, applied: true, saved: true });
    },
  };
}
