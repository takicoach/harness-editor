/**
 * 編集指示（仕上げ）の依頼（設計「AI への依頼」）。
 * 依頼に指示の識別子と version を固定し、文書の命令で requested にして保存してから送る。送り方は aiDelivery.ts の判定どおり:
 * 入力待ちなら貼って Enter（利用者の Enter と同じ記録の道）、作業中・許可の確認待ちは保留（Stop・idle_prompt などで入力待ちに戻ったら確かめ直す）、
 * 入力欄が空と言えない（前の UserPromptSubmit の後に貼り付け・打鍵があった）時は貼るだけ、
 * Codex と状態が分からない時は貼るだけ、AI が動いていなければ最初の依頼として起動（60 秒入らなければ取り消し）。
 * 案件・端末のセッションが変わった・AI が終了した時、保留は取り消して指示を open に戻す。
 */
import { z } from 'zod';
import type { SequenceDocument } from '../core/sequence/model';
import { withRequestNumber } from '../shared/agentPrompts';
import { AI_MODE_LABEL, type AiMode } from '../shared/aiFocus';
import { EDIT_NOTE_REQUEST_MESSAGES as M, type EditNoteDeliveryAction, type EditNoteRequestView } from '../shared/editNotes';
import { decideAiDelivery, SUBMIT_DELAY_MS, type AiDeliveryReason } from './aiDelivery';
import { requestTargetOf } from './aiRequests';
import { HttpError } from './http';
import type { SequenceSessionState } from './sequence/service';

import type { AiLaunchContext, CancelEditNoteRequestInput, CreateEditNoteRequestInput, EditNoteRequestDeps } from './editNotesServerContract';
export type { EditNoteRequestDeps } from './editNotesServerContract';

export const LAUNCH_TIMEOUT_MS = 60_000;
/** 貼ってから Enter までの間（画面のボタンの依頼と共通。aiDelivery.ts）。 */
export { SUBMIT_DELAY_MS };

/** 編集指示（仕上げ）の依頼の進め方（harness-editor guide video の手順に入れる）。 */
export const EDIT_NOTES_WORKFLOW =
  '「編集指示の依頼 enr-…」で始まる依頼は、harness-editor notes read に依頼 ID を渡して指示を読み、後ろの指示（number の大きい方）から順に 1 件ずつ直す。' +
  '直す時は、その編集と同じ harness-editor video apply の commands の最後に set-edit-note-status（noteId・requestId・version は harness-editor notes read の値、status: "ai-done"、summary に一言）を入れる。' +
  'status が requested の指示のうち、fixable が true なら直して ai-done、false（位置が特定できない・候補が複数・映像の外）なら直さず、set-edit-note-status（status: "open"、summary に理由）だけを harness-editor video apply で返す。ai-done・open の指示は返し済みなので触らない。' +
  '1 件ごとに harness-editor video runs で saved を確かめ、harness-editor notes read を読み直す。指示にない所は変えない。全部返したら harness-editor report で結果を返す。';

/** 編集指示（仕上げ）の依頼文。改行を入れない（端末の入力として 1 行で扱われるように）。「編集指示の依頼」で始める（AI の手順と偽の AI が見分ける）。 */
export function editNotesRequestText(requestId: string, count: number): string {
  return `編集指示の依頼 ${requestId}（${count} 件）: この案件の編集指示の依頼 ${requestId} を harness-editor notes read で読み、後ろの指示から順に直してください。`
    + '直す時は、編集と同じ harness-editor video apply に set-edit-note-status（対応済み・一言）を含めてください。'
    + '位置が特定できない指示は直さず、理由を書いて残してください。指示にない所は変えないでください。';
}
/**
 * AI がまだ動いていない時に、起動の最初の依頼として渡す文（Enter は送らない）。
 * 説明書は付けない（見えない起動設定で渡してある）。ここは今の画面と利用者の依頼だけにする。
 */
export function editNotesFirstPrompt(screen: { projectName: string; mode: AiMode } | null, request: string): string {
  const where = screen ? `利用者はいま「${screen.projectName}（${AI_MODE_LABEL[screen.mode]}）」を開いている。` : '';
  return `${where}次の依頼を進める。${request}`;
}

interface RequestRecord {
  /** 依頼 ID・案件 ID・文書の ID と版（requested にした後の版）・対象の指示の識別子と version（設計「依頼の固定」）。 */
  id: string; projectId: string; documentId: string; documentRevision: number; terminalSessionId: string | null; notes: Array<{ id: string; version: number }>;
  text: string; firstFrame: number; state: 'launching' | 'queued' | 'sent' | 'cancelled'; action: EditNoteDeliveryAction;
  reason: AiDeliveryReason | null; instructionId: string | null; createdAt: number; sentAt: number | null; cancelReason: string | null; stopWatch: (() => void) | null;
  /** この依頼を貼った直後の入力欄の記録の番号（Enter の直前に、その後に何も入っていないことを確かめる）。 */
  pastedSeq: number | null;
}
const ID = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
export const editNoteRequestBodySchema = z.object({
  projectId: z.string().min(1).max(256),
  editNotes: z.object({ sessionId: ID, expectedRevision: z.number().int().nonnegative().safe(), noteIds: z.array(ID).min(1).max(500) }).strict(),
  focus: z.unknown().optional(),
  theme: z.enum(['light', 'dark']).optional(),
  tool: z.enum(['claude', 'codex', 'antigravity']).optional(),
}).strict();
export const editNoteCancelBodySchema = z.object({
  projectId: z.string().min(1).max(256), requestId: ID, sessionId: ID, expectedRevision: z.number().int().nonnegative().safe(),
}).strict();
const conflict = (message: string, reason: string) => new HttpError(409, message, { reason });

export function createEditNoteRequests(deps: EditNoteRequestDeps) {
  const records = new Map<string, RequestRecord>();

  function documentOf(projectId: string): SequenceDocument | null {
    try { return deps.sequence.inspect(deps.projectDir(projectId), '', true).document; } catch { return null; }
  }
  /** 依頼中のまま（requested）の指示の数と、AI が返した（対応済み・理由つきの open。どちらも一言 aiSummary を持つ）指示の数。 */
  function progress(record: RequestRecord): { remaining: number; returned: number } {
    const mine = documentOf(record.projectId)?.editNotes?.filter(note => note.aiRequestId === record.id) ?? [];
    return { remaining: mine.filter(note => note.status === 'requested').length, returned: mine.filter(note => note.status !== 'requested' && !!note.aiSummary).length };
  }
  const remaining = (record: RequestRecord): number => progress(record).remaining;
  /**
   * pastedSeq を渡すのは貼ってから Enter までの確かめ直し。その時は「この依頼を貼った後に何も入っていない」を空の代わりにする。
   * それ以外は、前の送信（UserPromptSubmit）の後に何も入っていない時だけ空と言える。
   */
  function decide(attempt: 'initial' | 'retry', projectId: string, record?: RequestRecord, pastedSeq?: number) {
    const terminalSessionId = deps.pty.sessionId(), mark = deps.agent.inputMark(terminalSessionId);
    const inputClean = pastedSeq === undefined ? mark?.clean === true : mark !== null && !mark.clean && mark.seq === pastedSeq;
    return decideAiDelivery({ attempt, projectId, terminal: deps.pty.state(), tool: deps.pty.currentTool(), phase: deps.agent.knownPhase(terminalSessionId),
      terminalSessionId, requestTerminalSessionId: record ? record.terminalSessionId : terminalSessionId,
      primaryProjectId: deps.focus.primary()?.screen?.projectId ?? null, hasDraft: deps.hasDraft(),
      inputDirty: !inputClean,
      otherProjectProcessing: deps.inbox.processingProjectIds().some(id => id !== projectId) });
  }
  /** 案件の名前とモード（貼る文の頭と台帳に入れる）。編集指示は動画の依頼。 */
  const targetOf = (record: RequestRecord) => requestTargetOf(deps.focus.primary()?.screen ?? null, record.projectId, 'video', true);
  /** 受け箱と同じ番号で依頼の台帳に作る。作れない（端末の世代が無い）時は、AI がどの番号でも書けないので送らずに断る。 */
  function register(record: RequestRecord): void {
    if (!deps.ledger || record.instructionId === null) return;
    try { deps.ledger.create({ id: record.instructionId, ...targetOf(record), source: 'button' }); }
    catch { throw conflict('AI の起動を確かめられませんでした。AI タブを開き直してください', 'AI_NOT_RUNNING'); }
  }
  /**
   * 受け箱に「送信待ち」で記録し（AI の報告の番号）、入力欄に貼る文を返す。台帳への登録は、起動して渡す時だけ起動の後に行う
   * （起動で台帳の世代が新しくなり、起動の前に作った依頼は閉じるため）。
   */
  function enqueue(record: RequestRecord, registerNow = true): string {
    const { record: entry } = deps.inbox.enqueuePasted({ projectId: record.projectId, projectDir: deps.projectDir(record.projectId), text: record.text,
      context: { frame: record.firstFrame, timeSec: 0, selection: null } });
    record.instructionId = entry.id;
    if (registerNow) register(record);
    return withRequestNumber(record.text, entry.id, targetOf(record));
  }
  function sent(record: RequestRecord, action: EditNoteDeliveryAction, reason: AiDeliveryReason | null): void {
    record.state = 'sent'; record.action = action; record.reason = reason; record.sentAt = deps.now();
  }
  function pasteOnly(record: RequestRecord, reason: AiDeliveryReason): void {
    if (!deps.pty.paste(enqueue(record)).ok) throw conflict('AI の入力欄に貼れませんでした。AI タブを開き直してください', 'AI_NOT_RUNNING');
    sent(record, 'pasted', reason);
  }
  /** 貼って、SUBMIT_DELAY_MS 後に確かめ直してから Enter を送る。確かめ直しが済むと解決する（応答を「実際にしたこと」にするため）。 */
  function submit(record: RequestRecord): Promise<void> {
    const terminalSessionId = deps.pty.sessionId(), before = deps.agent.inputMark(terminalSessionId);
    if (!deps.pty.paste(enqueue(record)).ok) throw conflict('AI の入力欄に貼れませんでした。AI タブを開き直してください', 'AI_NOT_RUNNING');
    record.terminalSessionId = terminalSessionId;
    const after = deps.agent.inputMark(terminalSessionId);
    // 貼る直前に入力欄が空と言え、この貼り付けがちょうど 1 回として記録に載った時だけ Enter の道へ進む
    // （載らない時は、ほかの貼り付けも数えられていない恐れがあるので貼るだけ）。
    if (!before?.clean || !after || after.clean || after.seq !== before.seq + 1) { sent(record, 'pasted', 'input-dirty'); return Promise.resolve(); }
    record.pastedSeq = after.seq;
    sent(record, 'submitted', 'idle');
    return new Promise(resolve => {
      deps.schedule(() => {
        try {
          // 貼ってから Enter までの間に取り消された（「前の依頼を取り消す」・案件を消した）依頼には送らない。
          if (record.state !== 'sent') return;
          // 受け箱の送信待ちもちょうどこの依頼の 1 件だけの時に送る（入力欄の記録に重ねた確かめ。厳しくする向きだけ）。
          const pending = deps.inbox.pendingPasted(), onlyThis = pending.length === 1 && pending[0]!.id === record.instructionId;
          // 貼ってから Enter までの間に何か入った・送られた・条件が崩れたら送らない（貼ったまま、利用者に Enter を頼む。保留に戻すと同じ文を 2 回貼る）。
          const check = decide('retry', record.projectId, record, record.pastedSeq ?? -1);
          if (check.action === 'submit' && onlyThis) { deps.pty.write('\r'); deps.terminalInput('\r'); }
          else { record.action = 'pasted'; record.reason = check.reason; }
        } finally { resolve(); }
      }, SUBMIT_DELAY_MS);
    });
  }
  async function launch(record: RequestRecord, input: CreateEditNoteRequestInput, ctx: AiLaunchContext): Promise<void> {
    const text = enqueue(record, false), calledAt = deps.now();
    const result = await deps.pty.ensure({ editorDir: ctx.editorDir, projectRoot: deps.projectRoot(), env: ctx.env, port: ctx.port, theme: input.theme,
      tool: input.tool, purpose: 'work', firstPrompt: editNotesFirstPrompt(deps.focus.primary()?.screen ?? null, text) });
    if (!result.ok) throw conflict(result.error, 'AI_START_FAILED');
    // 起動の知らせで台帳の世代が新しくなった後に作る（待つ間に別の画面が起動していても、今の世代に作る）。
    register(record);
    const startedAt = deps.pty.startedAt();
    if (startedAt === null || startedAt < calledAt) {
      // 待つ間に別の画面が AI を起動していた（最初の依頼は渡らない）。貼って Enter を頼む。
      if (!deps.pty.paste(text).ok) throw conflict('AI の入力欄に貼れませんでした。AI タブを開き直してください', 'AI_NOT_RUNNING');
      sent(record, 'pasted', 'unknown-state');
      return;
    }
    // 最初の依頼は起動の引数で渡った（Enter は無い）。依頼した時点をこの案件にし、受け箱の記録を作業中にする。
    deps.focus.noteSubmit();
    deps.inbox.markPastedSubmitted();
    record.terminalSessionId = deps.pty.sessionId();
    record.state = 'launching'; record.action = 'launched'; record.sentAt = deps.now();
    record.stopWatch = deps.schedule(() => {
      if (record.state !== 'launching') return;
      const snapshot = deps.agent.current();
      if ((snapshot?.terminalSessionId === record.terminalSessionId && snapshot.lastEvent !== null) || deps.aiCalledSince(startedAt)) { record.state = 'sent'; return; }
      cancelInternal(record, 'AI が起動しませんでした。もう一度押してください');
    }, LAUNCH_TIMEOUT_MS);
  }
  /** この依頼で requested のまま残っている指示を open に戻す（文書の命令。画面は定期の問い合わせで受け取る）。 */
  function reopen(projectId: string, requestId: string): SequenceSessionState | null {
    const directory = deps.projectDir(projectId);
    let state: SequenceSessionState;
    try { state = deps.sequence.inspect(directory, '', true); } catch { return null; }
    const notes = (state.document.editNotes ?? []).filter(note => note.status === 'requested' && note.aiRequestId === requestId);
    if (!notes.length) return state;
    return deps.sequence.execute(directory, { sessionId: state.sessionId, expectedRevision: state.document.revision,
      executionId: `edit-notes-cancel:${requestId}:${state.document.revision}`,
      command: { type: 'batch', commands: notes.map(note => ({ type: 'set-edit-note-status' as const, noteId: note.id, status: 'open' as const, requestId })) } });
  }
  function stop(record: RequestRecord, reason: string): void {
    record.stopWatch?.(); record.stopWatch = null;
    record.state = 'cancelled'; record.cancelReason = reason;
    // 作業中にした受け箱の記録も閉じる（残すと「ほかの案件の依頼が作業中」に数えられ、別の案件で Enter を送れなくなる）。
    if (record.instructionId) deps.inbox.updateStatus(record.instructionId, 'failed', '依頼を取り消しました');
  }
  function cancelInternal(record: RequestRecord, reason: string): void {
    if (record.state === 'cancelled') return;
    stop(record, reason);
    try { reopen(record.projectId, record.id); } catch { /* 文書が変わっていたら、画面の「前の依頼を取り消す」で戻せる */ }
  }
  /** 保留を確かめ直す。送った（貼った）ら true。 */
  function retry(record: RequestRecord): boolean {
    if (remaining(record) === 0) { cancelInternal(record, '依頼する指示がなくなりました'); return false; }
    const decision = decide('retry', record.projectId, record);
    try {
      if (decision.action === 'cancel') {
        cancelInternal(record, decision.reason === 'session-changed' ? 'AI が起動し直されたため取り消しました。もう一度押してください'
          : decision.reason === 'not-running' ? 'AI が終了したため取り消しました' : '案件の画面が閉じられたため取り消しました');
        return false;
      }
      if (decision.action === 'submit') { void submit(record); return true; }
      if (decision.action === 'paste') { pasteOnly(record, decision.reason); return true; }
      record.reason = decision.reason;
      return false;
    } catch { cancelInternal(record, 'AI に依頼できませんでした'); return false; }
  }
  function messageOf(record: RequestRecord, state: EditNoteRequestView['state']): string {
    if (state === 'cancelled') return record.cancelReason ?? '取り消しました';
    if (state === 'done') return M.done;
    if (state === 'reverted') return M.reverted;
    if (state === 'stalled') return M.stalled;
    if (state === 'launching') return M.launching;
    if (state === 'queued') return record.reason === 'permission' ? M.queuedPermission : record.reason === 'draft' ? M.queuedDraft : M.queuedWorking;
    if (record.action === 'pasted') return record.reason === 'input-dirty' ? M.pastedUnsure : M.pasted;
    return record.action === 'launched' ? M.launched : M.submitted;
  }
  function viewOf(record: RequestRecord): EditNoteRequestView {
    const { remaining: left, returned } = progress(record), snapshot = deps.agent.current();
    const stalled = record.state === 'sent' && left > 0 && (deps.pty.state() !== 'running' || deps.pty.sessionId() !== record.terminalSessionId
      || (snapshot !== null && snapshot.terminalSessionId === record.terminalSessionId && deps.agent.knownPhase(record.terminalSessionId) === 'idle'
        && record.sentAt !== null && snapshot.updatedAt > record.sentAt));
    // 依頼中の指示がなくなった: AI が 1 件も返していなければ、元に戻した・書き直した（「すべて返ってきました」にしない）。
    const state = record.state === 'cancelled' ? 'cancelled' : record.state === 'sent' && left === 0 ? (returned > 0 ? 'done' : 'reverted') : stalled ? 'stalled' : record.state;
    return { id: record.id, projectId: record.projectId, state, action: record.action, reason: record.reason, message: messageOf(record, state),
      noteIds: record.notes.map(note => note.id), remaining: left };
  }

  /**
   * 台帳に無い（エディターの再起動）か取り消し済みなのに、文書で requested のまま残る依頼。取り消しで open に戻した文書を保存しないと
   * ディスクに requested が残るので、画面から取り消せるように「止まっている」依頼として見せる（設計「AI が途中で止まった時」）。
   */
  function strandedView(projectId: string): EditNoteRequestView | null {
    const notes = documentOf(projectId)?.editNotes ?? [];
    const id = notes.find(note => note.status === 'requested' && note.aiRequestId !== undefined
      && (records.get(note.aiRequestId)?.state ?? 'cancelled') === 'cancelled')?.aiRequestId;
    if (id === undefined) return null;
    const mine = notes.filter(note => note.aiRequestId === id && note.status !== 'open');
    return { id, projectId, state: 'stalled', action: 'pasted', reason: null, message: M.stalled, noteIds: mine.map(note => note.id),
      remaining: mine.filter(note => note.status === 'requested').length };
  }

  async function create(input: CreateEditNoteRequestInput, ctx: AiLaunchContext): Promise<{ request: EditNoteRequestView; session: SequenceSessionState }> {
    const directory = deps.projectDir(input.projectId), state = deps.sequence.inspect(directory, input.sessionId);
    // 依頼中の指示は文書で数える（エディターの再起動で台帳が空になっても、残っている依頼に重ねない）。
    if (state.document.editNotes?.some(note => note.status === 'requested'))
      throw conflict('前の依頼がまだ終わっていません。終わるのを待つか、取り消してください', 'EDIT_NOTES_REQUEST_ACTIVE');
    if (state.document.revision !== input.expectedRevision) throw conflict('編集内容が変わりました。もう一度押してください', 'REVISION_CONFLICT');
    if (state.dirty) throw conflict('保存してから依頼してください', 'UNSAVED_CHANGES');
    const notes = input.noteIds.map(id => state.document.editNotes?.find(note => note.id === id));
    if (notes.some(note => note?.status !== 'open')) throw conflict('依頼できるのは未対応の指示だけです。一覧を確かめてください', 'NOTES_CHANGED');
    const listed = (notes as NonNullable<(typeof notes)[number]>[]).sort((a, b) => a.frame - b.frame);
    const decision = decide('initial', input.projectId);
    if (decision.action === 'refuse') throw conflict(M.draftRefused, 'AI_INPUT_DRAFT');
    if (decision.action === 'launch') {
      const status = await deps.toolStatus(input.tool, ctx);
      if (status === 'missing') throw conflict('AI が入っていません。AI タブの案内に沿って入れてください', 'AI_NOT_INSTALLED');
      if (status === 'login') throw conflict('AI にログインしていません。AI タブの案内に沿ってログインしてください', 'AI_LOGIN_REQUIRED');
    }
    const id = deps.newId();
    const marked = deps.sequence.execute(directory, { sessionId: input.sessionId, expectedRevision: input.expectedRevision, executionId: `edit-notes-request:${id}`,
      command: { type: 'batch', commands: listed.map(note => ({ type: 'set-edit-note-status' as const, noteId: note.id, status: 'requested' as const, requestId: id, version: note.version })) } });
    deps.sequence.save(directory, { sessionId: input.sessionId, executionId: `edit-notes-save:${id}`, expectedRevision: marked.document.revision,
      expectedSavedRevision: marked.savedRevision });
    const record: RequestRecord = { id, projectId: input.projectId, documentId: state.document.id, documentRevision: marked.document.revision,
      terminalSessionId: deps.pty.sessionId(), notes: listed.map(note => ({ id: note.id, version: note.version })),
      text: editNotesRequestText(id, listed.length), firstFrame: listed[0]!.frame, state: 'queued', action: 'queued', reason: decision.reason,
      instructionId: null, createdAt: deps.now(), sentAt: null, cancelReason: null, stopWatch: null, pastedSeq: null };
    records.set(id, record);
    try {
      if (decision.action === 'launch') await launch(record, input, ctx);
      else if (decision.action === 'submit') await submit(record);
      else if (decision.action === 'paste') pasteOnly(record, decision.reason);
    } catch (error) { cancelInternal(record, 'AI に依頼できませんでした'); throw error; }
    return { request: viewOf(record), session: deps.sequence.inspect(directory, input.sessionId) };
  }

  return {
    create,
    cancel(input: CancelEditNoteRequestInput): { session: SequenceSessionState } {
      const record = records.get(input.requestId);
      if (record && record.projectId !== input.projectId) throw conflict('別の案件の依頼です', 'PROJECT_MISMATCH');
      const state = deps.sequence.inspect(deps.projectDir(input.projectId), input.sessionId);
      if (state.document.revision !== input.expectedRevision) throw conflict('編集内容が変わりました。もう一度押してください', 'REVISION_CONFLICT');
      if (record && record.state !== 'cancelled') stop(record, '取り消しました');
      return { session: reopen(input.projectId, input.requestId) ?? state };
    },
    view(projectId: string): EditNoteRequestView | null {
      const stranded = strandedView(projectId);
      if (stranded) return stranded;
      const latest = [...records.values()].filter(record => record.projectId === projectId).sort((a, b) => b.createdAt - a.createdAt)[0];
      return latest ? viewOf(latest) : null;
    },
    /** hooks の知らせを受けた後に呼ぶ。起動の知らせで「起動中」を終え、入力待ちに戻ったら保留を 1 件だけ確かめ直す。 */
    onAgentEvent(): void {
      const snapshot = deps.agent.current(), phase = deps.agent.knownPhase(deps.pty.sessionId());
      for (const record of [...records.values()].sort((a, b) => a.createdAt - b.createdAt)) {
        if (record.state === 'launching' && snapshot?.terminalSessionId === record.terminalSessionId && snapshot.lastEvent !== null) {
          record.stopWatch?.(); record.stopWatch = null; record.state = 'sent';
        } else if (record.state === 'queued' && phase === 'idle' && retry(record)) return;
      }
    },
    onTerminalExit(): void {
      for (const record of records.values()) if (record.state === 'queued' || record.state === 'launching') cancelInternal(record, 'AI が終了したため取り消しました');
    },
    cancelForProject(projectId: string): void {
      for (const record of records.values()) if (record.projectId === projectId && record.state !== 'cancelled') stop(record, '案件を消したため取り消しました');
    },
  };
}
