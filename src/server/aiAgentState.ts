/**
 * AI（Claude Code）の状態の台帳（設計「送り方」）。起動の --settings に入れた hooks が /api/ai/hooks へ知らせる。
 * 端末のセッション（ptySessions の sessionId）ごとに 1 つ。知らせが 1 件も届いていない間と、hooks を入れずに起動した時は
 * 「分からない」（knownPhase が null）にする。hooks が動かない Claude を「作業中」のまま止めないため。
 * 入力欄の記録（inputMark）: 入力欄が空と言えるのは、その端末のセッションの UserPromptSubmit（送信された）の知らせの後だけ。
 * 起動・貼り付け・端末の入力すべて（noteInput。矢印・Esc・制御文字・Enter も）で「空と言えない」にする。消す操作でも空に戻さない。
 * 空に戻すのは、送信の Enter で控えた番号のあとに何も入っていない時の UserPromptSubmit だけ（知らせが届くまでに入った文を見落とさない）。
 * 番号を控えるのは入力待ちの時の Enter だけ（作業中・許可の確認待ち・分からない時の Enter は、許可や選択画面への答えで送信ではないかもしれない）。
 * 控えた送信の知らせが届く前に 2 回目の送信の Enter が来たら控えを捨てる（遅れた知らせがどちらの Enter のものか見分けられない）。
 * 許可の確認待ち（PermissionRequest・確認や選択の画面の Notification）: idle_prompt が来ても、確認の知らせの後に入力が 1 つも無ければ
 * 確認画面がまだ開いているとみなして許可の確認待ちのままにする（Enter が既定の Yes を選ばないように）。idle_prompt で入力待ちに戻した時は
 * （作業中から・確認の後に入力があった）Stop を経ていないので入力欄の中身に根拠が無く、「空と言えない」にして控えた送信も捨てる。
 */
export const AI_HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop', 'Notification', 'PermissionRequest'] as const;
export type AiHookEvent = (typeof AI_HOOK_EVENTS)[number];
export type AiAgentPhase = 'idle' | 'working' | 'permission';
export interface AiHookPayload { notification_type?: string; message?: string; source?: string }
export interface AiAgentSnapshot {
  terminalSessionId: string; hooks: boolean; phase: AiAgentPhase; lastEvent: AiHookEvent | null; updatedAt: number;
  /** 前の送信の後に入力欄へ何も入っていない（UserPromptSubmit の後だけ true）。 */
  inputClean: boolean;
  /** 入力欄の記録の番号。何か入るたび・送信のたびに 1 つ進む（貼ってから Enter までに何か起きたかを見分ける）。 */
  inputSeq: number;
  /** 最後の送信の Enter を受けた時の番号。控えが無い（起動の引数の最初の依頼など）間は空にしない。 */
  submitSeq: number | null;
  /** 控えた送信の Enter の知らせ（UserPromptSubmit）を待っている。 */
  awaitingSubmit: boolean;
  /** 確認・選択の画面の知らせを受けた時の番号（許可の確認待ちの間だけ）。この後に入力が無ければ画面はまだ開いている。 */
  permissionSeq: number | null;
  /**
   * 画面のボタンの依頼を届けてよいかの判定（設計 3.3。aiDelivery.ts）だけが使う「入力欄が空」の記録。inputClean（編集指示の守り）は変えずに別に持つ。
   * inputClean は、どんな入力でも次の送信の知らせまで「空と言えない」にするので、起動の直後や確認の画面に答えた後は、利用者が自分で
   * 依頼を打って送るまで空に戻らない。それでは、ボタンだけを使う人の依頼がいつまでも届かない。そこで、入力欄に入らないと分かっている入力だけを除く:
   * 起動してから何も入っていない／AI が最初の知らせを出す前（起動の画面・信頼の確認）の文字の無い入力／確認・選択の画面が開いてから
   * それを閉じる最初の入力（Enter・Esc）まで（その間の入力は画面への答えで、入力欄には入らない）。それ以外の入力・貼り付けでは空と言えなくし、
   * 戻すのは inputClean と同じく、控えた送信の Enter の後に何も無い送信の知らせだけ。
   */
  boxClean: boolean;
  /** 確認・選択の画面が開いた後に、閉じる入力（Enter・Esc）があった。以後の入力は入力欄に入る。 */
  dialogAnswered: boolean;
}
/** 端末の入力の中身（aiTerminalInput.ts が添える）。text: 文字（貼り付けを含む）があった。closes: 確認の画面を閉じうる入力（送信の Enter・Esc だけ）。 */
export interface AiInputDetail { serverSubmit?: boolean; text?: boolean; closes?: boolean }

/** 確認・選択の画面が開いている（Enter を送らない）Notification の種類。 */
const PERMISSION_TYPES = ['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input'];
const isIdlePrompt = (event: AiHookEvent, payload: AiHookPayload) => event === 'Notification' && payload.notification_type === 'idle_prompt';
/** 確認・選択の画面を開いた知らせ。 */
function opensDialog(event: AiHookEvent, payload: AiHookPayload): boolean {
  if (event === 'PermissionRequest') return true;
  return event === 'Notification' && !isIdlePrompt(event, payload)
    && (PERMISSION_TYPES.includes(payload.notification_type ?? '') || /permission|許可/i.test(payload.message ?? ''));
}
/** 知らせだけで決まる次の状態（idle_prompt で許可の確認待ちを保つかは入力の記録で決めるので AiAgentStateRegistry.receive で見る）。 */
export function phaseAfter(previous: AiAgentPhase, event: AiHookEvent, payload: AiHookPayload): AiAgentPhase {
  switch (event) {
    case 'PermissionRequest': return 'permission';
    case 'UserPromptSubmit': return 'working';
    case 'Stop': return 'idle';
    // 起動直後の知らせ。最初の依頼を渡して起動した時は作業中のまま。会話を消した（/clear）時は入力待ち。
    case 'SessionStart': return payload.source === 'clear' ? 'idle' : previous;
    case 'Notification': return isIdlePrompt(event, payload) ? 'idle' : opensDialog(event, payload) ? 'permission' : previous;
  }
}
/**
 * 知らせの本文を読む。pasted は送信のフック（UserPromptSubmit）だけが付ける「入力にボタンの依頼の番号の印があったか」の真偽。
 * プロンプトの本文はフックの側で見分けて捨てる（サーバーへ送らない決まり）ので、ここで受けるのは真偽だけ。真偽でなければ無かった事にする。
 */
export function parseAiHookBody(body: unknown): { event: AiHookEvent; payload: AiHookPayload; pasted?: boolean } | null {
  if (typeof body !== 'object' || body === null) return null;
  const { event, payload, pasted } = body as { event?: unknown; payload?: unknown; pasted?: unknown };
  if (typeof event !== 'string' || !(AI_HOOK_EVENTS as readonly string[]).includes(event)) return null;
  const raw = typeof payload === 'object' && payload !== null ? payload as Record<string, unknown> : {};
  const text = (value: unknown) => typeof value === 'string' ? value.slice(0, 200) : undefined;
  const picked: AiHookPayload = {};
  for (const key of ['notification_type', 'message', 'source'] as const) { const value = text(raw[key]); if (value !== undefined) picked[key] = value; }
  return { event: event as AiHookEvent, payload: picked, ...(event === 'UserPromptSubmit' && typeof pasted === 'boolean' ? { pasted } : {}) };
}

export class AiAgentStateRegistry {
  private snapshot: AiAgentSnapshot | null = null;
  constructor(private readonly now: () => number = Date.now) {}
  /** 起動した。最初の依頼を渡した起動は作業中から始める（知らせが届くまでは knownPhase では使わない）。 */
  started(terminalSessionId: string, withPrompt: boolean, hooks: boolean): void {
    this.snapshot = { terminalSessionId, hooks, phase: withPrompt ? 'working' : 'idle', lastEvent: null, updatedAt: this.now(), inputClean: false, inputSeq: 0,
      submitSeq: null, awaitingSubmit: false, permissionSeq: null, boxClean: true, dialogAnswered: false };
  }
  exited(): void { this.snapshot = null; }
  receive(terminalSessionId: string, event: AiHookEvent, payload: AiHookPayload): AiAgentSnapshot | null {
    const current = this.snapshot;
    if (!current || current.terminalSessionId !== terminalSessionId) return null;
    const submitted = event === 'UserPromptSubmit', idlePrompt = isIdlePrompt(event, payload);
    // 確認の知らせの後に入力が 1 つも無い idle_prompt: 確認画面がまだ開いている。
    const dialogOpen = idlePrompt && current.phase === 'permission' && current.permissionSeq === current.inputSeq;
    const phase = dialogOpen ? 'permission' : phaseAfter(current.phase, event, payload);
    // Stop を経ずに idle_prompt で入力待ちに戻った: 入力欄の中身に根拠が無い。
    const unsure = idlePrompt && current.phase !== 'idle' && phase === 'idle';
    const inputSeq = submitted ? current.inputSeq + 1 : current.inputSeq;
    const confirmed = submitted && current.submitSeq === current.inputSeq;
    this.snapshot = { ...current, phase, lastEvent: event, updatedAt: this.now(),
      inputClean: !unsure && (current.inputClean || confirmed), inputSeq,
      boxClean: !unsure && (current.boxClean || confirmed), dialogAnswered: opensDialog(event, payload) ? false : current.dialogAnswered,
      submitSeq: unsure ? null : current.submitSeq, awaitingSubmit: !unsure && !submitted && current.awaitingSubmit,
      permissionSeq: phase !== 'permission' ? null : opensDialog(event, payload) ? inputSeq : current.permissionSeq };
    return this.snapshot;
  }
  current(): AiAgentSnapshot | null { return this.snapshot; }
  /**
   * 入力欄に何かが入った（ptySessions の貼り付け・端末の入力すべて）。今の端末のセッションの記録を「空と言えない」にする。
   * submit は送信の Enter（利用者の Enter もサーバーの Enter も）。入力待ちの時だけ番号を控え、UserPromptSubmit はその後に何も無い時だけ空にする。
   * 控えた送信の知らせを待つ間の 2 回目の送信の Enter（補完を選ぶだけの Enter かもしれない）は控えを捨てる。
   * detail.serverSubmit はサーバーが画面のボタンの依頼を届けた時の Enter（aiDelivery.ts）。作業中で確認の画面が無い事を確かめ、自分が貼った直後に送るので、
   * 作業中でも送信として控える（控えないと、届けた後ずっと「空と言えない」になり、次の依頼を届けられない）。許可の確認待ち・状態が分からない時は控えない。
   * detail の text・closes は端末の入力だけが添える（貼り付けなど添えない入力は、入力欄に入ったものとして扱う）。boxClean の決め方は AiAgentSnapshot を参照。
   */
  noteInput(submit = false, detail?: AiInputDetail): void {
    const current = this.snapshot;
    if (!current) return;
    const known = current.hooks && current.lastEvent !== null;
    const inputSeq = current.inputSeq + 1, idle = known && current.phase === 'idle';
    const submitting = submit && (idle || (detail?.serverSubmit === true && known && current.phase === 'working'));
    const fromTerminal = detail?.text !== undefined;
    const inDialog = fromTerminal && known && current.phase === 'permission' && !current.dialogAnswered;
    const beforeHooks = fromTerminal && current.hooks && current.lastEvent === null && detail.text === false;
    this.snapshot = { ...current, inputClean: false, inputSeq,
      boxClean: (inDialog || beforeHooks) && current.boxClean, dialogAnswered: current.dialogAnswered || (inDialog && detail?.closes === true),
      submitSeq: !submitting ? current.submitSeq : current.awaitingSubmit ? null : inputSeq, awaitingSubmit: current.awaitingSubmit || submitting };
  }
  /** その端末のセッションの入力欄の記録。今のセッションでなければ null（＝空と言えない）。 */
  inputMark(terminalSessionId: string | null): { clean: boolean; seq: number } | null {
    const current = this.snapshot;
    return current && current.terminalSessionId === terminalSessionId ? { clean: current.inputClean, seq: current.inputSeq } : null;
  }
  /** 画面のボタンの依頼の届け方が使う「入力欄が空」（AiAgentSnapshot.boxClean）。今の端末のセッションでなければ false。 */
  boxClean(terminalSessionId: string | null): boolean {
    const current = this.snapshot;
    return current !== null && current.terminalSessionId === terminalSessionId && current.boxClean;
  }
  knownPhase(terminalSessionId: string | null): AiAgentPhase | null {
    const current = this.snapshot;
    return current && current.hooks && current.lastEvent !== null && current.terminalSessionId === terminalSessionId ? current.phase : null;
  }
}
export const aiAgentState = new AiAgentStateRegistry();
