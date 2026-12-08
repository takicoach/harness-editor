/**
 * 依頼の台帳（設計 3.1）。AI の書き込みを「依頼 1 件の番号」に結び付ける。
 * 端末はサーバー全体で 1 本なので、「最後に Enter を押した時の案件」だけを鍵にすると、案件を切り替えた途端に
 * 前の案件の作業が止まり、次の依頼で別の案件に編集が入る。
 * そこで依頼ごとに番号を振り、番号から案件とモードを決める。命令が名指しした案件が番号の案件と一致する時だけ通す。
 * 依頼は、報告（report）・取り消し・端末の起動し直し・最後の書き込みから 6 時間で閉じ、閉じた依頼では書けない。
 * この守りは協力的な AI の取り違えを止める物で、悪意のあるプログラムを止める壁ではない（合言葉と同じ立場）。
 */
import { randomBytes } from 'node:crypto';
import { AI_MODE_LABEL, aiScreenLabel, type AiMode, type AiScreen } from '../shared/aiFocus';
import { instructionInbox, type InstructionInbox } from './instructionInbox';

export interface AiRequest {
  /** 画面のボタンの依頼は受け箱の番号（inst-N）をそのまま使う。端末からの依頼は 'r-' + 乱数 8 桁（16 進）。 */
  id: string;
  projectId: string; projectName: string; mode: AiMode;
  source: 'button' | 'terminal';
  /** 端末の起動の世代（ptySessions の sessionId）。 */
  generation: string;
  state: 'open' | 'done' | 'cancelled';
  createdAt: number; lastWriteAt: number | null;
  /** 端末からの依頼を、AI に渡したか（フックの無い AI 用）。 */
  handed: boolean;
  /** 閉じた時刻（作業の一覧の「終わった」と、縦タブのベルの点の新しさに使う）。開いている間は null。 */
  closedAt: number | null;
  /** この依頼で入った動画の実行の ID（同じ実行の再送は 1 件のまま）。作業の一覧が「何回入れたか」を数える元。 */
  runs: string[];
  /**
   * 書き込みを止めた最後の記録（依頼の案件と書き込み先が違った）。作業の一覧で「確認待ち」として利用者に知らせる。
   * AI への断りの応答だけでは、利用者は止まった事に気づけないため。
   */
  blocked: { at: number; targetProjectId: string } | null;
}
export type AiRequestDenialCode = 'REQUEST_REQUIRED' | 'REQUEST_UNKNOWN' | 'REQUEST_CLOSED' | 'REQUEST_PROJECT_MISMATCH' | 'REQUEST_MODE_MISMATCH';
export interface AiRequestDenial { code: AiRequestDenialCode; message: string; recovery: string }
export interface AiRequestCreateInput {
  id?: string; projectId: string; projectName: string; mode: AiMode; source: 'button' | 'terminal';
  /** 渡し済みにして作る（ボタンの依頼と、送信のフックで番号を渡した端末の依頼）。省略時はボタンだけ渡し済み。 */
  handed?: boolean;
}
export const AI_REQUEST_IDLE_MS = 6 * 60 * 60 * 1000;

const DENIAL_CODES: readonly string[] = ['REQUEST_REQUIRED', 'REQUEST_UNKNOWN', 'REQUEST_CLOSED', 'REQUEST_PROJECT_MISMATCH', 'REQUEST_MODE_MISMATCH'];
export function isAiRequestDenial(value: unknown): value is AiRequestDenial {
  return typeof value === 'object' && value !== null && DENIAL_CODES.includes((value as { code?: unknown }).code as string)
    && typeof (value as { recovery?: unknown }).recovery === 'string';
}
/** 依頼文の「（依頼 #12）」から AI が返す #12・12 は、受け箱の番号 inst-12 として引く（report の --id と同じ読み方）。 */
export function normalizeAiRequestId(id: string): string {
  const number = /^#?(\d+)$/.exec(id.trim())?.[1];
  return number === undefined ? id.trim() : `inst-${number}`;
}
/** 「講義 A（動画）」の形。 */
export const aiRequestLabel = (request: Pick<AiRequest, 'projectName' | 'mode'>): string => aiScreenLabel(request);

const LIST_HINT = '分からない時は harness-editor context で開いている依頼の一覧を見てください。';

export class AiRequestLedger {
  private readonly requests = new Map<string, AiRequest>();
  private generation: string | null = null;
  /** フックの無い AI の、文字の無い Enter の時の主画面（履歴から呼び出して送った依頼かもしれない）。世代つきで控える。 */
  private bareSubmit: { screen: AiScreen; generation: string | null } | null = null;
  /** 依頼が閉じた時の知らせの先（届け方が、Codex の前の依頼の終わりで受け箱の次の依頼を届けるため。aiDelivery.ts）。 */
  private readonly closeListeners = new Set<() => void>();
  constructor(private readonly now: () => number = Date.now, private readonly randomId: () => string = () => randomBytes(4).toString('hex')) {}

  /** 端末を起動した。前の世代の依頼は書けなくなる（前の AI が受けた依頼を、新しい AI が続ける事は無い）。 */
  startGeneration(generation: string): void {
    this.generation = generation;
    this.bareSubmit = null; // 前の AI への Enter の控えを、新しい AI の依頼にしない
    let closed = false;
    // 端末は 1 本（設計の全体制約）なので、世代は「どの AI の会話が受けた依頼か」を表す。依頼を始めても世代は変わらず、
    // 変わるのは端末の起動（onSpawn）だけ。だから別の案件の依頼を始めても前の案件の依頼は閉じない（束 D1 の試験）。
    // 起動し直した時に前の世代を閉じるのは、新しい AI はその依頼を受けていない（続きを知らない）ため。
    for (const request of this.requests.values()) if (request.state === 'open' && request.generation !== generation) { this.finish(request, 'cancelled'); closed = true; }
    if (closed) this.notifyClose();
  }
  create(input: AiRequestCreateInput): AiRequest {
    // 端末が無い間の依頼は、どの AI も受けられない。世代を空にして作ると、後の起動で書ける依頼が残る恐れがあるので作らない。
    if (this.generation === null) throw new Error('AI_NOT_RUNNING: 端末が起動していないため、依頼を作れません');
    const id = input.id === undefined ? this.newTerminalId() : input.id;
    const existing = this.requests.get(id);
    if (existing) {
      // 同じ番号を別の案件で作り直すと、番号と案件の結び付きが崩れる（取り違えの元）。同じ案件の作り直しは前の記録を返す。
      if (existing.projectId !== input.projectId) throw new Error(`REQUEST_CONFLICT: 依頼 ${id} は別の案件の依頼です`);
      return existing;
    }
    const request: AiRequest = { id, projectId: input.projectId, projectName: input.projectName, mode: input.mode, source: input.source,
      generation: this.generation, state: 'open', createdAt: this.now(), lastWriteAt: null, handed: input.handed ?? input.source === 'button',
      closedAt: null, runs: [], blocked: null };
    this.requests.set(id, request);
    return request;
  }
  get(id: string): AiRequest | null {
    const request = this.requests.get(normalizeAiRequestId(id)) ?? null;
    if (request) this.expire(request);
    return request;
  }
  /** 新しい順。 */
  list(): AiRequest[] {
    for (const request of this.requests.values()) this.expire(request);
    // Map は作った順に並ぶ。同じ時刻に作った依頼も順番を崩さないよう、時刻ではなく作った順で返す。
    return [...this.requests.values()].reverse();
  }
  /** フックの無い AI 用: まだ渡していない一番古い端末からの依頼を渡す。pending は、それを含めて残っている数。 */
  handNextTerminal(): { request: AiRequest; pending: number } | null {
    const waiting = this.list().filter(request => request.source === 'terminal' && !request.handed && this.writable(request)).reverse();
    const request = waiting[0];
    if (!request) return null;
    request.handed = true;
    return { request, pending: waiting.length };
  }
  /**
   * フックの無い AI 用: 文字の無い Enter の時の主画面を控える（M1 の Codex P2 の 2）。
   * 履歴から呼び出して送った依頼（矢印 → Enter）は文字キーが無く、Enter の時点では選択・許可への答えと見分けられない。
   * そこで作るのは AI が番号なしの context を読んだ時まで待つ（handBareSubmit）。開いている依頼がある間の Enter は、
   * その依頼の作業中の答えと見て控えない。ホーム（screen が null）なら控えを消す（推測で案件を決めない）。
   */
  noteBareSubmit(screen: AiScreen | null): void {
    const open = [...this.requests.values()].some(request => this.writable(request));
    this.bareSubmit = screen && !open ? { screen, generation: this.generation } : null;
  }
  /** 文字を打った送信・貼った依頼の送信が来た時に捨てる（そちらで依頼ができる・依頼が届いている）。 */
  discardBareSubmit(): void { this.bareSubmit = null; }
  /**
   * 番号なしの context 用: 渡せる端末の依頼が無い時に呼ぶ。開いている端末の依頼も無ければ、控えから渡し済みの依頼を作って返す。
   * 控えは 1 回で使い切る（使わなかった控えが、後の別の context で依頼に化けないように）。
   */
  handBareSubmit(): AiRequest | null {
    const stash = this.bareSubmit;
    this.bareSubmit = null;
    if (!stash || stash.generation !== this.generation) return null;
    if ([...this.requests.values()].some(request => request.source === 'terminal' && this.writable(request))) return null;
    return createTerminalRequest(stash.screen, this, true);
  }
  /** 閉じる。閉じた依頼は閉じ直さない（終わった依頼を取り消し扱いに書き換えない）。 */
  close(id: string, state: 'done' | 'cancelled'): void {
    const request = this.get(id);
    if (request?.state !== 'open') return;
    this.finish(request, state);
    this.notifyClose();
  }
  /** 今の端末の世代で開いている（書ける）依頼の数。Codex に次の依頼を届けてよいかの判定に使う（設計 3.3）。 */
  openCount(): number {
    return [...this.requests.values()].filter(request => this.writable(request)).length;
  }
  /** 依頼が閉じた時に呼ぶ（6 時間の期限切れは知らせない。その時は画面の「今すぐ届ける」で進める）。解除の関数を返す。 */
  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener);
    return () => { this.closeListeners.delete(listener); };
  }
  private notifyClose(): void {
    for (const listener of [...this.closeListeners]) {
      try { listener(); } catch { /* 知らせの先の失敗で、閉じる処理（報告など）を止めない */ }
    }
  }
  /**
   * 書き込みの照合。通れば依頼を返し、lastWriteAt を進める。
   * projectId が undefined（命令が案件を名指ししない。例: 記録の無い実行の中止）の時は、番号の照合だけをする。
   */
  checkWrite(requestId: string | undefined, projectId: string | undefined, mode?: AiMode): AiRequest | AiRequestDenial {
    if (requestId === undefined || requestId.trim() === '') {
      return { code: 'REQUEST_REQUIRED', message: '書き込みの命令には --request <依頼の番号> が要ります',
        recovery: `依頼文の末尾の「（依頼 #12）」なら --request 12、送信の時に付いた「依頼番号: r-…」ならその番号を付けてください。${LIST_HINT}` };
    }
    const request = this.get(requestId);
    if (!request) {
      return { code: 'REQUEST_UNKNOWN', message: `依頼 ${requestId.trim()} は見つかりません`,
        recovery: `番号を作って付けないでください。${LIST_HINT}（エディタを起動し直すと、前の依頼は消えます）` };
    }
    if (!this.writable(request)) {
      return { code: 'REQUEST_CLOSED', message: `依頼 ${request.id}（${aiRequestLabel(request)}）はもう終わっています`,
        recovery: '終わった依頼では新しい書き込みはできません。結果は runs などの照会の命令で確かめられます。続きが要る時は、利用者に AI タブで改めて頼んでもらってください。' };
    }
    if (projectId !== undefined && projectId !== request.projectId) return this.blockWrite(request.id, projectId)!;
    if (mode !== undefined && mode !== request.mode) {
      return { code: 'REQUEST_MODE_MISMATCH', message: `依頼 ${request.id} は「${aiRequestLabel(request)}」で頼まれた依頼です。この命令は${AI_MODE_LABEL[mode]}の画面で頼まれた依頼でだけ使えます`,
        recovery: `利用者に、${AI_MODE_LABEL[mode]}の画面を開いてから頼み直してもらってください` };
    }
    request.lastWriteAt = this.now();
    return request;
  }
  /**
   * 依頼の案件と違う案件への書き込みを止めた（受け口の照合、または適用の直前に担当が決まった後の照合）。
   * 止めた記録を依頼に残し（作業の一覧の「確認待ち」）、AI へ返す断りを返す。知らない番号なら null。
   */
  blockWrite(requestId: string, targetProjectId: string): AiRequestDenial | null {
    const request = this.get(requestId);
    if (!request) return null;
    request.blocked = { at: this.now(), targetProjectId };
    return { code: 'REQUEST_PROJECT_MISMATCH', message: `依頼 ${request.id} は「${request.projectName}」（ID: ${request.projectId}）への依頼です。別の案件（${targetProjectId}）には書き込めません`,
      recovery: `この依頼では「${request.projectName}」（ID: ${request.projectId}）だけを直してください。別の案件への依頼なら、その依頼の番号を付けてください。${LIST_HINT}` };
  }
  /** この依頼で動画の実行が入った（同じ実行の再送は数え直さない）。 */
  noteRun(requestId: string, runId: string): void {
    const request = this.get(requestId);
    if (request && !request.runs.includes(runId)) request.runs.push(runId);
  }
  /** 受け箱の依頼が終わった（報告・取り消し・AI の終了・案件の削除）ら、同じ番号の依頼を閉じる。閉じ忘れの経路を作らないため、受け箱の知らせ 1 か所で受ける。 */
  followInbox(inbox: Pick<InstructionInbox, 'subscribe'>): () => void {
    return inbox.subscribe(record => {
      if (record.status === 'done') this.close(record.id, 'done');
      else if (record.status === 'failed') this.close(record.id, 'cancelled');
    });
  }
  private writable(request: AiRequest): boolean {
    this.expire(request);
    return request.state === 'open' && request.generation === this.generation;
  }
  private expire(request: AiRequest): void {
    if (request.state === 'open' && this.now() - (request.lastWriteAt ?? request.createdAt) >= AI_REQUEST_IDLE_MS) this.finish(request, 'done');
  }
  private finish(request: AiRequest, state: 'done' | 'cancelled'): void {
    request.state = state;
    request.closedAt = this.now();
  }
  private newTerminalId(): string {
    for (;;) { const id = `r-${this.randomId()}`; if (!this.requests.has(id)) return id; }
  }
}

/**
 * ボタンの依頼の案件とモード。依頼の本文は画面が送る projectId だけなので、名前とモードは今の主画面が同じ案件ならそこから取る。
 * 違えば ID を名前にし、決めたモード（fallbackMode）を使う。fixedMode はモードを固定する依頼（サムネ）。
 */
export function requestTargetOf(screen: AiScreen | null, projectId: string, fallbackMode: AiMode, fixedMode = false): { projectId: string; projectName: string; mode: AiMode } {
  const same = screen?.projectId === projectId ? screen : null;
  return { projectId, projectName: same?.projectName ?? projectId, mode: fixedMode || !same ? fallbackMode : same.mode };
}

/**
 * 端末へ直接打った依頼を、今の主画面の案件で作る（送信のフック・フックの無い AI の Enter）。主画面が無い・ホームなら作らない（推測で案件を決めない）。
 * 台帳が作れない（端末の世代が無い）時も作らない（その入力は書けない依頼として扱う）。
 */
export function createTerminalRequest(screen: AiScreen | null, requests: Pick<AiRequestLedger, 'create'>, handed: boolean): AiRequest | null {
  if (!screen) return null;
  try { return requests.create({ projectId: screen.projectId, projectName: screen.projectName, mode: screen.mode, source: 'terminal', handed }); }
  catch { return null; }
}
/** 送信のフックが、その入力だけに付けて AI に渡す文（hookSpecificOutput.additionalContext）。利用者は何も足さずに済む。 */
export function terminalRequestContext(request: AiRequest): string {
  return `依頼番号: ${request.id}／案件: ${request.projectName}（ID: ${request.projectId}）／モード: ${AI_MODE_LABEL[request.mode]}。`
    + `この入力はこの依頼です（利用者が今どの画面を開いていても、この案件を直します）。案件と使える命令は harness-editor context --request ${request.id} で確かめ、`
    + `書き込みの命令には --request ${request.id} を付けてください。`
    + `終わったら harness-editor report --id ${request.id} --status done（失敗なら failed）--reply <一言> を実行してください。`;
}
/** 主画面が無い・ホームの時に、送信のフックが渡す文。 */
export const NO_REQUEST_CONTEXT = 'この入力には依頼の番号がありません（利用者は案件を開いておらず、ホームの AI の「対象」も選んでいません）。この入力では案件に書き込めません。'
  + '案件の一覧を見ての相談なら harness-editor projects を読んで答えてかまいません。'
  + '編集の依頼なら、推測で案件を決めず、ホームの AI の「対象」で直したい案件を選ぶか、その案件を開いてから頼み直してもらってください。';

export const aiRequests = new AiRequestLedger();
// 受け箱のボタンの依頼が終わったら、台帳の同じ番号も閉じる（報告・取り消し・AI の終了・案件の削除を 1 か所で受ける）。
aiRequests.followInbox(instructionInbox);
