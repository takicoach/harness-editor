/**
 * 編集指示の依頼をどう送るか（設計「送り方」。安全に送れる時だけ Enter を送る）。純関数。
 * Enter は 4 条件を全部満たす時だけ: 入力待ち・書きかけ無し・同じ端末のセッション・主画面がこの案件でほかの案件の依頼が作業中でない。
 * 入力欄が空と言えない時（前の送信＝UserPromptSubmit の後に貼り付けや打鍵があった・起動の後にまだ送信が無い）は貼るだけ（その文まで送らないため）。
 * Codex（状態を確かに知る手段が無い）と状態が分からない時は貼るだけ（書きかけ・入力欄が空と言えない時は input-dirty の文言）。
 * 保留の確かめ直し（retry）で案件・端末が変わっていたら取り消す。
 */
import { aiAgentState, type AiAgentPhase, type AiAgentStateRegistry } from './aiAgentState';
import type { AiToolId } from './aiTools';
import type { EditNoteDeliveryReason } from '../shared/editNotes';
import { DELIVERY_WAIT_MESSAGES, type InstructionDeliveryReason } from '../shared/instructionDelivery';
import type { AiMode } from '../shared/aiFocus';
import { aiFocus } from './aiFocus';
import { aiRequests, type AiRequestLedger } from './aiRequests';
import { buttonDeliveryDraft, handleTerminalInput } from './aiTerminalInput';
import { instructionInbox, type InstructionInbox } from './instructionInbox';
import { ptySessions } from './ptySession';

/** 貼ってから Enter までの間。AI が貼り付けを入力欄へ入れ終える前に Enter が届かないように空ける（編集指示の依頼と共通）。 */
export const SUBMIT_DELAY_MS = 400;

export type AiDeliveryAction = 'launch' | 'submit' | 'queue' | 'paste' | 'refuse' | 'cancel';
/** 画面にも返すので型は shared/editNotes.ts に置く。 */
export type AiDeliveryReason = EditNoteDeliveryReason;
export interface AiDeliveryInput {
  attempt: 'initial' | 'retry';
  projectId: string;
  terminal: 'idle' | 'running' | 'exited';
  tool: AiToolId | null;
  phase: AiAgentPhase | null;
  terminalSessionId: string | null;
  requestTerminalSessionId: string | null;
  primaryProjectId: string | null;
  hasDraft: boolean;
  /** 前の送信（UserPromptSubmit）の後に入力欄へ何か入ったかもしれない（AiAgentStateRegistry の入力欄の記録）。 */
  inputDirty: boolean;
  otherProjectProcessing: boolean;
}
export function decideAiDelivery(input: AiDeliveryInput): { action: AiDeliveryAction; reason: AiDeliveryReason } {
  const retry = input.attempt === 'retry';
  if (input.terminal !== 'running') return { action: retry ? 'cancel' : 'launch', reason: 'not-running' };
  if (retry && input.terminalSessionId !== input.requestTerminalSessionId) return { action: 'cancel', reason: 'session-changed' };
  if (input.primaryProjectId !== input.projectId) return { action: retry ? 'cancel' : 'paste', reason: 'other-screen' };
  // Codex・状態が分からない時も、入力欄にほかの文が入っているかもしれなければ（書きかけ・空と言えない）中身を確かめてもらう文言にする。
  const unsure = input.hasDraft || input.inputDirty;
  // フックの無い AI（Codex・Antigravity）は状態が分からないので貼るだけ。理由の符号 'codex' は「フックの無い AI」の意味で、画面との約束なので名前は変えない。
  if (input.tool !== 'claude') return { action: 'paste', reason: unsure ? 'input-dirty' : 'codex' };
  if (input.phase === null) return { action: 'paste', reason: unsure ? 'input-dirty' : 'unknown-state' };
  if (input.phase === 'working' || input.phase === 'permission') return { action: 'queue', reason: input.phase };
  if (input.hasDraft) return { action: retry ? 'queue' : 'refuse', reason: 'draft' };
  if (input.inputDirty) return { action: 'paste', reason: 'input-dirty' };
  if (input.otherProjectProcessing) return { action: 'paste', reason: 'other-project-working' };
  return { action: 'submit', reason: 'idle' };
}

/**
 * 画面のボタンの依頼（設計 3.3）を、いま端末へ「貼って送信（Enter）」まで届けてよいか。純関数。
 * 貼るだけの依頼は入力欄に残って次の入力と混ざる（実物で確認）ので、届けられない時は受け箱で待たせる。
 * - 確認・選択の画面が出ている間は、どの道具でも・「今すぐ届ける」でも届けない（その文が選択への答えになる事故を再現済み）。
 * - 書きかけ（端末に打った文・貼ったまま送られていない依頼）がある間も届けない（混ざって 1 つの依頼として送られるため）。
 * - Claude（フックで状態が分かる）: 状態が分かり、入力欄が空と言える時に届ける。作業中でも届ける（順番待ちに入り、前の作業は中断されない）。
 * - Codex（状態を知る手段が無い）: 作業中に届けると前の作業に混ざるので、開いている依頼が無い時だけ届ける。
 *   前の依頼の終わりの知らせ（report）が来ない時のために、利用者の「今すぐ届ける」（force）だけはこの条件を飛ばす。
 * - 道具が分からない時は届けない（状態が分からない時に Enter を送らない）。
 */
export interface ButtonDeliveryInput {
  tool: AiToolId | null;
  /** フックの知らせで分かった AI の状態（aiAgentState.knownPhase）。分からなければ null。 */
  phase: AiAgentPhase | null;
  /** 入力欄が空と言える（フックのある AI の入力欄の記録。起動から何も入っていない時も空）。Codex では使わない（フックが無く記録が付かない）。 */
  inputClean: boolean;
  /** 前の送信の後に端末へ文字を打った（hasTerminalDraft）。 */
  hasDraft: boolean;
  /** 入力欄に貼ったまま送られていない依頼がある（受け箱の送信待ち）。 */
  pastedWaiting: boolean;
  /** 今の端末の世代で開いている依頼の数（aiRequests）。 */
  openRequests: number;
  /** 利用者が「今すぐ届ける」を押した。 */
  force: boolean;
}
export type ButtonDeliveryDecision = { action: 'deliver' } | { action: 'wait'; reason: InstructionDeliveryReason };
export function decideButtonDelivery(input: ButtonDeliveryInput): ButtonDeliveryDecision {
  const wait = (reason: InstructionDeliveryReason): ButtonDeliveryDecision => ({ action: 'wait', reason });
  if (input.phase === 'permission') return wait('permission');
  if (input.hasDraft || input.pastedWaiting) return wait('draft');
  if (input.tool === 'claude') {
    if (input.phase === null) return wait('unknown');
    if (!input.inputClean) return wait('draft');
    return { action: 'deliver' };
  }
  // Antigravity も Codex と同じ扱い（フックが無く状態を知る手段が無い。hooks は Claude にだけ入れる）。
  if (input.tool === 'codex' || input.tool === 'antigravity') return input.openRequests > 0 && !input.force ? wait('previous') : { action: 'deliver' };
  return wait('unknown');
}

export interface ButtonDeliveryEntry {
  /** 受け箱の記録の番号（台帳の依頼の番号にもなる）。 */
  recordId: string;
  /** 入力欄に貼る文（withRequestNumber で番号と案件を付けた形）。 */
  text: string;
  /** 台帳に作る依頼の案件とモード（押した時の画面で決める）。 */
  target: { projectId: string; projectName: string; mode: AiMode };
}
export interface ButtonDeliveryDeps {
  pty: { state(): 'idle' | 'running' | 'exited'; currentTool(): AiToolId | null; sessionId(): string | null;
    paste(text: string): { ok: true } | { ok: false; error: string }; write(data: string): void };
  agent: Pick<AiAgentStateRegistry, 'knownPhase' | 'inputMark' | 'boxClean'>;
  inbox: Pick<InstructionInbox, 'waitingPasted' | 'pendingPasted' | 'setDelivery' | 'markPastedSubmitted' | 'updateStatus'>;
  ledger: Pick<AiRequestLedger, 'create' | 'openCount'>;
  hasDraft(): boolean;
  /** サーバーの送信の Enter を端末の入力の記録へ渡す（handleTerminalInput に serverSubmit を付けて）。 */
  terminalInput(data: string): void;
  schedule(fn: () => void, ms: number): () => void;
}
export type DeliverNowResult = { ok: true } | { ok: false; code: 'NOT_WAITING' | 'AI_NOT_RUNNING' | 'DELIVERY_BUSY' | 'DELIVERY_WAIT'; error: string };

/**
 * 画面のボタンの依頼を、受け箱から端末へ届ける（設計 3.3）。届け方はここ 1 か所にまとめる。
 * - 受け箱の記録は「待っている」で作り（instructionInbox.enqueuePasted の waiting）、ここへ入れる。待っている間は入力欄に何も入れない。
 * - 状態が変わった時（フックの知らせ・依頼が閉じた＝report など・受付・「今すぐ届ける」）に pump し、一番古い待っている依頼だけを判定する
 *   （順番を崩さない。後ろの依頼にも同じ理由を出す）。
 * - 届ける時は、台帳に同じ番号の依頼を作ってから貼り、記録を「入れた」にする（同じ依頼を 2 回貼らない）。台帳を届ける時に作るのは、
 *   待っている間の依頼を AI が context の一覧で見て先に手を付けない・Codex の「開いている依頼」に数えないため。
 * - 貼り付けがちょうど 1 回として入力欄の記録に載った時だけ、SUBMIT_DELAY_MS 後に確かめ直して Enter を送る（編集指示の依頼と同じ考え方）。
 *   その間に何か入力された・確認の画面が出た・端末が変わった・ほかの貼り付けがある時は送らず、利用者の Enter を待つ表示にする
 *   （待ちに戻すと同じ文を 2 回貼る）。貼ってから Enter までの間は、ほかの依頼を届けない。
 */
export function createButtonDelivery(deps: ButtonDeliveryDeps) {
  const entries = new Map<string, ButtonDeliveryEntry>();
  let inFlight: { id: string; seq: number; sessionId: string | null; tool: AiToolId | null } | null = null;
  let pumping = false, again = false;

  function decide(force: boolean): ButtonDeliveryDecision {
    const sessionId = deps.pty.sessionId(), mark = deps.agent.inputMark(sessionId);
    return decideButtonDelivery({ tool: deps.pty.currentTool(), phase: deps.agent.knownPhase(sessionId),
      inputClean: mark?.clean === true || deps.agent.boxClean(sessionId), hasDraft: deps.hasDraft(),
      pastedWaiting: deps.inbox.pendingPasted().length > 0, openRequests: deps.ledger.openCount(), force });
  }
  const waitingDelivery = (reason: InstructionDeliveryReason) => ({ state: 'waiting' as const, reason, submitted: false });

  function fail(id: string, reply: string): void {
    entries.delete(id);
    deps.inbox.updateStatus(id, 'failed', reply);
  }
  function deliver(entry: ButtonDeliveryEntry): void {
    const sessionId = deps.pty.sessionId(), tool = deps.pty.currentTool();
    // 先に台帳へ作る。作れない（端末の世代が無い）のに貼ると、AI はどの番号でも書けない依頼を受け取って止まる。
    try { deps.ledger.create({ id: entry.recordId, ...entry.target, source: 'button' }); }
    catch { fail(entry.recordId, 'AI の起動を確かめられませんでした。AI タブを開き直して、もう一度押してください'); return; }
    const before = deps.agent.inputMark(sessionId);
    entries.delete(entry.recordId); // 貼るのは 1 回だけ（失敗しても貼り直さない）
    const pasted = deps.pty.paste(entry.text);
    if (!pasted.ok) { fail(entry.recordId, 'AI の入力欄に入れられませんでした。AI タブを開き直して、もう一度押してください'); return; }
    deps.inbox.setDelivery(entry.recordId, { state: 'delivered', reason: null, submitted: false });
    const after = deps.agent.inputMark(sessionId);
    // 貼り付けがちょうど 1 回として記録に載らない時は、ほかの入力が混ざったかもしれないので Enter を送らない（利用者の Enter を待つ）。
    if (!before || !after || after.seq !== before.seq + 1) return;
    inFlight = { id: entry.recordId, seq: after.seq, sessionId, tool };
    deps.schedule(finish, SUBMIT_DELAY_MS);
  }
  function finish(): void {
    const flight = inFlight;
    inFlight = null;
    if (!flight) return;
    try {
      const pending = deps.inbox.pendingPasted();
      // 入力欄に入っているのがちょうどこの依頼だけ（ほかの貼り付け・取り消し・AI の終了が無い）。
      if (pending.length !== 1 || pending[0]!.id !== flight.id) return;
      if (deps.pty.state() !== 'running' || deps.pty.sessionId() !== flight.sessionId || deps.pty.currentTool() !== flight.tool) return;
      const mark = deps.agent.inputMark(flight.sessionId);
      if (!mark || mark.seq !== flight.seq || deps.hasDraft()) return; // 貼った後に何か入った
      const phase = deps.agent.knownPhase(flight.sessionId);
      if (phase === 'permission' || (flight.tool === 'claude' && phase === null)) return; // 確認の画面・状態が分からない時は Enter を送らない
      deps.inbox.setDelivery(flight.id, { state: 'delivered', reason: null, submitted: true });
      deps.pty.write('\r');
      deps.terminalInput('\r');
      // 送信で作業中にする（主画面が別の案件の時は、端末の入力の記録では作業中にならないため、ここで確かに移す）。
      deps.inbox.markPastedSubmitted();
    } finally { pump(); }
  }
  function step(): void {
    if (inFlight || deps.pty.state() !== 'running') return;
    const waiting = deps.inbox.waitingPasted().filter(record => entries.has(record.id));
    const oldest = waiting[0];
    if (!oldest) return;
    const decision = decide(false);
    if (decision.action === 'deliver') { deliver(entries.get(oldest.id)!); return; }
    for (const record of waiting) deps.inbox.setDelivery(record.id, waitingDelivery(decision.reason));
  }
  /** 状態が変わった時に呼ぶ。届けた後の失敗の知らせなどで中から呼ばれても、もう 1 回まわすだけにする（入れ子にしない）。 */
  function pump(): void {
    if (pumping) { again = true; return; }
    pumping = true;
    try { do { again = false; step(); } while (again); }
    finally { pumping = false; }
  }
  return {
    /** 受け箱に「待っている」で作った記録を届ける列に入れ、届けられればすぐ届ける。 */
    enqueue(entry: ButtonDeliveryEntry): void { entries.set(entry.recordId, entry); pump(); },
    pump,
    /**
     * 利用者の「今すぐ届ける」。Codex の「前の依頼が終わるのを待っています」を飛ばして、この依頼を届ける。
     * 確認・選択の画面・書きかけ・状態が分からない Claude は飛ばさない（decideButtonDelivery の force）。
     */
    deliverNow(id: string): DeliverNowResult {
      const record = deps.inbox.waitingPasted().find(item => item.id === id), entry = entries.get(id);
      if (!record || !entry) return { ok: false, code: 'NOT_WAITING', error: 'この依頼は待っていません（もう届いたか、終わっています）' };
      if (deps.pty.state() !== 'running') return { ok: false, code: 'AI_NOT_RUNNING', error: 'AI が起動していません。AI タブを開いてください' };
      if (inFlight) return { ok: false, code: 'DELIVERY_BUSY', error: 'ほかの依頼を届けているところです。少し待ってから、もう一度押してください' };
      const decision = decide(true);
      if (decision.action === 'wait') {
        deps.inbox.setDelivery(id, waitingDelivery(decision.reason));
        return { ok: false, code: 'DELIVERY_WAIT', error: DELIVERY_WAIT_MESSAGES[decision.reason] };
      }
      deliver(entry);
      return { ok: true };
    },
    /** 貼ってから Enter までの間（編集指示の依頼が、その間に入力欄へ貼らないため）。 */
    busy(): boolean { return inFlight !== null; },
  };
}
export type ButtonDelivery = ReturnType<typeof createButtonDelivery>;

export const buttonDelivery = createButtonDelivery({
  pty: ptySessions,
  agent: aiAgentState,
  inbox: instructionInbox,
  ledger: aiRequests,
  hasDraft: () => buttonDeliveryDraft(aiFocus),
  terminalInput: data => handleTerminalInput(data, undefined, { serverSubmit: true }),
  schedule: (fn, ms) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); },
});
// 依頼が閉じた（report・取り消し・AI の終了・案件の削除）ら、待っている次の依頼を確かめる（Codex は前の依頼の終わりで次が届く）。
aiRequests.onClose(() => buttonDelivery.pump());
