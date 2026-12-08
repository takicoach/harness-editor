/**
 * 端末への入力の記録（AI タブの土台）。送信（Enter）の瞬間の主画面の状況を「最後の依頼」（画面の表示用）にし、
 * 入力欄に貼ってあったボタンの依頼を「作業中」にする。
 * フックの無い AI（Codex）では、文字を打った送信で依頼の台帳に端末の依頼を作る（設計 3.1。AI には harness-editor context が渡す）。
 * フックのある AI（Claude）は送信のフックで作るので、ここでは作らない（二重に作らない）。
 */
import { aiAgentState, type AiAgentStateRegistry } from './aiAgentState';
import { aiFocus, type AiFocusRegistry } from './aiFocus';
import { aiRequests, createTerminalRequest, type AiRequestLedger } from './aiRequests';
import { instructionInbox, type InstructionInbox } from './instructionInbox';

const BRACKETED_PASTE = /\x1b\[200~[\s\S]*?\x1b\[201~/g;
/** 入力が送信（Enter）を含むか。貼り付けの中の改行と、Alt+Enter（ESC CR＝改行の入力）は送信に数えない。 */
export function submitsInput(data: string): boolean {
  const typed = data.replace(BRACKETED_PASTE, '');
  for (let index = 0; index < typed.length; index += 1) if (typed[index] === '\r' && typed[index - 1] !== '\x1b') return true;
  return false;
}
export interface TerminalInputDeps {
  focus: Pick<AiFocusRegistry, 'noteSubmit' | 'request' | 'primary'>;
  inbox: Pick<InstructionInbox, 'markPastedSubmitted' | 'pendingPasted' | 'supersedePasted'>;
  /** 入力欄の記録（編集指示の Enter の守り）。端末の入力はすべて「空と言えない」にし、末尾が送信の Enter なら送信として控える。 */
  input?: Pick<AiAgentStateRegistry, 'noteInput'>;
  /** 依頼の台帳。渡した時だけ、フックの無い AI の送信で端末の依頼を作る。 */
  requests?: Pick<AiRequestLedger, 'create' | 'noteBareSubmit' | 'discardBareSubmit'>;
  /** 今の AI に送信のフックがあるか（あれば依頼はフックで作る）。 */
  hooks?(): boolean;
}
/**
 * 端末の入力を受けた時に呼ぶ（pty へ書いた後）。
 * Enter は許可の確認・信頼の確認・空の Enter でも届くので、どれでも依頼扱いにはしない。
 * - 送信待ちのボタンの依頼がある: 貼った依頼を消してから打った文の Enter は、案件が同じでも別の依頼（貼った依頼は取り下げ）。
 *   それ以外は、主画面がその依頼の案件の時だけ、依頼時点にして作業中にする。
 *   別の案件の画面で文字を伴う Enter は、貼った依頼を消して（Ctrl+U・Ctrl+C・本文の文字数以上の削除）から打った
 *   手の依頼なら依頼時点にし、貼った依頼は送られなかった扱いにする。消したと分からない時は、貼った依頼に書き足して
 *   送った可能性があるので、送られた扱い（作業中）にして依頼時点は動かさない（別案件への書き込みは AI に確かめさせる）。
 *   文字を伴わない Enter は何もしない。
 * - 送信待ちが無い: 依頼時点がまだ無い時、または前の送信から文字が打たれた Enter（手で打った依頼）の時に依頼時点にする。
 *   文字を伴わない Enter（許可の確認など）は、依頼時点を別案件へ広げない。フックの無い AI では、その時の主画面を控える
 *   （履歴から呼び出して送った依頼かもしれない。依頼にするかは番号なしの context の時に決める）。
 */
const typedSinceSubmit = new WeakMap<object, boolean>();
/** 今の送信待ちの貼り付け（番号の並び）に対して、消す操作をしたか。新しく貼られたら数え直す。 */
const pasteEdits = new WeakMap<object, { key: string; erased: number; cleared: boolean }>();
function notePasteEdit(owner: object, pending: ReadonlyArray<{ id: string; textLength: number }>, data: string): boolean {
  const key = pending.map(item => item.id).join(','), previous = pasteEdits.get(owner);
  const edit = previous && previous.key === key ? previous : { key, erased: 0, cleared: false };
  const outside = data.replace(BRACKETED_PASTE, '');
  if (/[\x03\x15]/.test(outside)) edit.cleared = true;
  edit.erased += outside.match(/[\x7f\x08]/g)?.length ?? 0;
  if (edit.erased >= pending.reduce((sum, item) => sum + item.textLength, 0)) edit.cleared = true;
  pasteEdits.set(owner, edit);
  return edit.cleared;
}
const ESCAPE_SEQUENCE = /\x1b\[[0-9;?]*[A-Za-z~]|\x1b./g;
/** 入力に、文字（貼り付け含む）が含まれるか。制御文字・矢印などの操作は含めない。 */
function hasText(data: string): boolean {
  if (/\x1b\[200~[\s\S]+?\x1b\[201~/.test(data)) return true;
  return data.replace(BRACKETED_PASTE, '').replace(ESCAPE_SEQUENCE, '').replace(/[\x00-\x1f\x7f]/g, '').length > 0;
}
/** 前の送信の後に端末へ文字を打ったか（編集指示の送り方の条件 2。サーバーが貼った文は数えない）。 */
export function hasTerminalDraft(focus: object = aiFocus): boolean { return typedSinceSubmit.get(focus) === true; }
/** 前の送信の後に、端末へ何か入力した（文字の無い矢印・制御文字も数える。端末が自動で送る報告は数えない）。 */
const touchedSinceSubmit = new WeakMap<object, boolean>();
/**
 * 画面のボタンの依頼を届ける前の「書きかけ」。フックの無い AI（Codex）は入力欄の中身を知る手段が無いので、
 * 文字の無い入力（履歴を呼び出す矢印など）でも書きかけとして扱う。履歴の文が入力欄に戻った所へ依頼を貼って送ると、
 * 2 つの文が混ざって 1 つの依頼として送られるため。フックのある AI は、入力欄が空かをフックの記録で見るので、打った文字だけを数える。
 */
export function buttonDeliveryDraft(focus: object = aiFocus, hooks: boolean = aiAgentState.current()?.hooks === true): boolean {
  return typedSinceSubmit.get(focus) === true || (!hooks && touchedSinceSubmit.get(focus) === true);
}
/**
 * 端末（xterm.js）がアプリの問い合わせ・設定に応じて自動で送る報告。入力欄の中身を変えないので、入力の記録（書きかけ・入力欄）に数えない。
 * 形は @xterm/xterm 6.0.0 の src で確かめた（browser/CoreBrowserTerminal.ts のフォーカス・色、common/InputHandler.ts の端末の種類・カーソル位置・モード）。
 * フォーカス ESC[I・ESC[O／カーソル位置 ESC[行;列R・ESC[?行;列R（ESC[1;2〜16R は修飾つき F3 のキーと同じ形なので除かない。
 * 修飾の値は Shift 1・Alt 2・Ctrl 4・Cmd/Win 8 の合計＋1＝2〜16。common/input/Keyboard.ts）／
 * 端末の種類 ESC[?…c・ESC[>…c／モード ESC[?番号;値$y・ESC[番号;値$y／キーボードの方式 ESC[?番号u（? の無い ESC[97u はキー）／
 * 色 OSC 10・11・12・4;番号（BEL か ESC\ で終わる）。
 */
const TERMINAL_REPORT = new RegExp('^(?:'
  + '\\x1b\\[[IO]'
  + '|\\x1b\\[(?:\\?\\d+;\\d+|(?!1;(?:[2-9]|1[0-6])R)\\d+;\\d+)R'
  + '|\\x1b\\[[?>][\\d;]*c'
  + '|\\x1b\\[\\??\\d+;\\d+\\$y'
  + '|\\x1b\\[\\?\\d+u'
  + '|\\x1b\\](?:10|11|12|4;\\d+);[^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)'
  + ')+$');
/** 入力の 1 回分が、端末が自動で送る報告だけで出来ているか（キーと混ざっていれば false）。 */
export function isTerminalReport(data: string): boolean { return TERMINAL_REPORT.test(data); }
const DEFAULT_DEPS: TerminalInputDeps = { focus: aiFocus, inbox: instructionInbox, input: aiAgentState, requests: aiRequests,
  hooks: () => aiAgentState.current()?.hooks === true };
/** 端末に直接打った依頼を、今の主画面の案件で台帳に作る（フックの無い AI だけ）。作った依頼は context が古い順に渡す。 */
function noteTerminalRequest(deps: TerminalInputDeps): void {
  if (!deps.requests || deps.hooks?.() !== false) return;
  deps.requests.discardBareSubmit();
  createTerminalRequest(deps.focus.primary()?.screen ?? null, deps.requests, false);
}
/** フックの無い AI の送信のうち、依頼を作らなかった物の控えを扱う。bare は文字の無い Enter（履歴から送った依頼かもしれない）。 */
function noteBareSubmit(deps: TerminalInputDeps, bare: boolean): void {
  if (!deps.requests || deps.hooks?.() !== false) return;
  if (bare) deps.requests.noteBareSubmit(deps.focus.primary()?.screen ?? null);
  else deps.requests.discardBareSubmit();
}
/** opts.serverSubmit: サーバーが画面のボタンの依頼を届けた時の送信の Enter（aiDelivery.ts）。作業中でも送信として控えさせる（aiAgentState.noteInput）。 */
export function handleTerminalInput(data: string, deps: TerminalInputDeps = DEFAULT_DEPS, opts?: { serverSubmit?: boolean }): void {
  if (isTerminalReport(data)) return; // 利用者の入力ではない（入力欄を変えない）
  const submit = submitsInput(data) && data.endsWith('\r') && !data.endsWith('\x1b\r');
  // 文字の有無と、確認の画面を閉じうる入力（送信の Enter・Esc）かを添える（画面のボタンの依頼の届け方が、入力欄に入らない入力を見分けるため）。
  deps.input?.noteInput(submit, { ...(opts?.serverSubmit ? { serverSubmit: true } : {}), text: hasText(data), closes: submitsInput(data) || data === '\x1b' });
  const typed = typedSinceSubmit.get(deps.focus) === true || hasText(data);
  const pending = deps.inbox.pendingPasted();
  const cleared = pending.length > 0 && notePasteEdit(deps.focus, pending, data);
  if (!submitsInput(data)) {
    if (typed) typedSinceSubmit.set(deps.focus, true);
    touchedSinceSubmit.set(deps.focus, true);
    return;
  }
  typedSinceSubmit.set(deps.focus, false);
  touchedSinceSubmit.set(deps.focus, false);
  if (pending.length > 0) {
    const current = deps.focus.primary()?.screen?.projectId ?? null;
    // 「消して打ち直した」を先に見る。案件が同じでも、消した後に打った文は貼った依頼とは別の依頼（M1 の Codex P2 の 1。
    // 案件の一致を先に見ると、貼った依頼の送信と取り違えて新しい依頼が作られず、フックの無い AI が書けなくなる）。
    if (typed && cleared) {
      deps.focus.noteSubmit();
      deps.inbox.supersedePasted();
      noteTerminalRequest(deps);
    } else if (current !== null && pending.every(item => item.projectId === current)) {
      deps.focus.noteSubmit();
      deps.inbox.markPastedSubmitted();
      noteBareSubmit(deps, false);
    } else if (typed) {
      deps.inbox.markPastedSubmitted();
      noteBareSubmit(deps, false);
    } else {
      return; // 文字の無い Enter は何も送らない。消した記録も残す（次の手の依頼を書き足しと取り違えない）
    }
    pasteEdits.delete(deps.focus);
    return;
  }
  if (typed || deps.focus.request() === null) deps.focus.noteSubmit();
  // 文字の無い Enter（許可や選択への答え）は依頼にしない（表示用の「最後の依頼」だけは今までどおり）。
  // ただし履歴から呼び出して送った依頼も同じ形なので、その時の主画面を控え、context で依頼にできるようにする（aiRequests の noteBareSubmit）。
  if (typed) noteTerminalRequest(deps);
  else noteBareSubmit(deps, true);
}
