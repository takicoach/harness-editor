/**
 * harness-editor コマンドの受け口（POST /api/cli/<命令の語を / でつないだ道>）。
 * 順番: 合言葉 → 命令を探す → 入力を組み立てて検査 → 依頼の照合（--request の番号の案件・モード） → 実行。合言葉の無い要求は何もしない。
 * 案件を照合する書き込みは、依頼 1 件の番号が無ければ断る（設計 3.1）。断った時は実行の関数を呼ばない（文書を一切変えない）。
 * この守りは、協力的な AI が案件を取り違える事故を止める物で、悪意のあるプログラムを止める壁ではない（設計書 3 節）。
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { editorAgentHttpStatus, editorAgentRequestIdentifiers, publicEditorAgentError } from '../../shared/editorAgentErrors';
import { EDIT_NOTES_COMMAND } from '../editNotesServerContract';
import { HttpError, sendJson } from '../http';
import { EDIT_NOTES_UNAVAILABLE, loadEditNotesPart } from '../optionalEditNotes';
import { readJsonBody } from '../readBody';
import { isAiRequestDenial, type AiRequest, type AiRequestDenial } from '../aiRequests';
import { AiRequestTargetMismatch } from '../aiRequestTarget';
import type { CliCommand, CliContext } from './commands';

export const CLI_TOKEN_HEADER = 'x-harness-editor-token';
export const CLI_CHECK_HEADER = 'x-harness-editor-check';
export interface CliApiDeps {
  commands: readonly CliCommand[];
  /** 今の端末の合言葉なら端末のセッション ID、違えば null（ptySessions.verifyCli）。 */
  verifyToken(token: string): string | null;
  /** 合言葉の通った要求が来た（「AI が使えるか」の判定に使う）。 */
  noteSeen(): void;
  context: CliContext;
}

export { cliLastSeen, noteCliSeen, resetCliSeen } from './seen';

class CliFailure extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) { super(message); }
}
/** 依頼の照合で断った。応答の形は、その命令のほかの失敗と同じにする（sendFailure）。 */
class CliDenial extends Error {
  constructor(readonly denial: AiRequestDenial) { super(denial.message); }
}
/** 番号を直せば通る断り（付け忘れ・知らない番号・別の案件）と、利用者に頼み直してもらう断り（終わった依頼・別の画面の依頼）。 */
const DENIAL_ACTION: Record<AiRequestDenial['code'], 'fix_request' | 'confirm_with_user'> = {
  REQUEST_REQUIRED: 'fix_request', REQUEST_UNKNOWN: 'fix_request', REQUEST_PROJECT_MISMATCH: 'fix_request',
  REQUEST_CLOSED: 'confirm_with_user', REQUEST_MODE_MISMATCH: 'confirm_with_user',
};
/** --request の後ろに値が無かった。「#」から始まる値はシェルで注釈になり、値の無い引数として届く。 */
const REQUEST_VALUE_HINT = '（--request の後ろに値がありません。「#」から始まる値はシェルで注釈になって消えるので、#12 は 12 と書いてください）';
const send = (res: ServerResponse, status: number, code: string, message: string, extra: Record<string, unknown> = {}) =>
  sendJson(res, status, { error: { code, message, ...extra } });

/** 命令の語が一番長く一致する命令を探す。残りの語は positionals に入る。 */
function findCommand(commands: readonly CliCommand[], words: string[]): { command: CliCommand; rest: string[] } | null {
  for (let count = words.length; count >= 1; count -= 1) {
    const command = commands.find(item => item.name === words.slice(0, count).join(' '));
    if (command) return { command, rest: words.slice(count) };
  }
  return null;
}

/**
 * 共通の引数 --request を取り出す。案件を照合する書き込みは受け口が照合に使い、命令の入力には混ぜない。
 * 照合しない命令（読む・自前の記録で守る書き込み）に付いていても断らずに捨てる（AI がどの命令にも付けて来ても止まらないように）。
 * context だけは自分の引数として受ける。
 */
function takeRequestArg(command: CliCommand, raw: unknown): { args: unknown; request: unknown } {
  if (command.options.request || raw === null || typeof raw !== 'object' || Array.isArray(raw) || !('request' in raw)) return { args: raw, request: undefined };
  const { request, ...args } = raw as Record<string, unknown>;
  return { args, request };
}

/** 語・引数・--json から入力を組み立て、命令の決まり（schema）で検査する。 */
function parseInput(command: CliCommand, rest: string[], body: { args?: unknown; input?: unknown }): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const positionals = command.positionals ?? [];
  if (rest.length > positionals.length) throw new CliFailure(404, 'UNKNOWN_COMMAND', `この命令はありません: ${[command.name, ...rest].join(' ')}（一覧は harness-editor agent-context）`);
  rest.forEach((word, index) => { out[positionals[index]!] = word; });
  const args = body.args !== null && typeof body.args === 'object' && !Array.isArray(body.args) ? body.args as Record<string, unknown> : {};
  for (const [name, value] of Object.entries(args)) {
    const option = command.options[name];
    if (!option) throw new CliFailure(400, 'UNKNOWN_OPTION', `--${name} はこの命令にありません。使える引数: ${Object.keys(command.options).map(key => `--${key}`).join(' ') || '（なし）'}`);
    // 真偽の引数は、名前だけ（値なし）か true / false。それ以外の文字はそのまま渡し、命令の決まり（schema）に断らせる。
    if (option.type === 'boolean') { out[name] = value === true || value === 'true' ? true : value === 'false' ? false : value; continue; }
    if (typeof value !== 'string') throw new CliFailure(400, 'OPTION_VALUE_REQUIRED', `--${name} に値を付けてください`);
    const items = () => value.split(',').map(item => item.trim()).filter(Boolean);
    out[name] = option.type === 'number' ? Number(value) : option.type === 'numbers' ? items().map(Number) : option.type === 'list' ? items() : value;
  }
  if (body.input !== undefined) {
    if (!command.json) throw new CliFailure(400, 'JSON_NOT_ACCEPTED', 'この命令は --json を受け取りません');
    if (command.json.into !== null) out[command.json.into] = body.input;
    else if (body.input !== null && typeof body.input === 'object' && !Array.isArray(body.input)) Object.assign(out, body.input);
    else throw new CliFailure(400, 'INVALID_INPUT', '--json にはオブジェクトを書いてください');
  }
  const parsed = command.schema.safeParse(out);
  if (!parsed.success) {
    const reason = parsed.error.issues.map(issue => `${issue.path.join('.') || '入力'}: ${issue.message}`).join(' / ');
    // 動画の命令の入力の誤りは、ほかの失敗と同じ形（直し方の種類・やり直せるか付き）で返す（sendFailure の editor の枝）。
    if (command.needs === 'editor') throw new Error(`INVALID_EDITOR_INPUT: ${reason}`);
    throw new CliFailure(400, 'INVALID_INPUT', reason);
  }
  return parsed.data as Record<string, unknown>;
}

function sendFailure(res: ServerResponse, error: unknown, command: CliCommand | undefined, input: unknown): void {
  if (error instanceof CliFailure) { send(res, error.status, error.code, error.message, error.extra); return; }
  if (error instanceof CliDenial) {
    // 動画の命令は、ほかの動画の失敗と同じ形（直し方の種類と文・やり直せるか）。直し方の文は、番号や案件の名前が入った断りの文をそのまま使う。
    // スライドとサムネは、それぞれの失敗の形（code・message・直し方の文）で返す。
    const { code, message, recovery } = error.denial;
    if (command?.needs === 'editor') send(res, 409, code, message, { retryable: false, recovery: { action: DENIAL_ACTION[code], message: recovery } });
    else send(res, 409, code, message, { recovery });
    return;
  }
  if (error instanceof HttpError) {
    const code = error.reason === EDIT_NOTES_UNAVAILABLE ? error.reason : error.status === 413 ? 'BODY_TOO_LARGE' : 'BAD_REQUEST';
    send(res, error.status, code, error.message);
    return;
  }
  if (command?.needs === 'editor') {
    const detail = publicEditorAgentError(error, editorAgentRequestIdentifiers(input));
    send(res, editorAgentHttpStatus(detail), detail.code, detail.error, { retryable: detail.retryable, recovery: detail.recovery, ...(detail.identifiers ? { identifiers: detail.identifiers } : {}) });
    return;
  }
  if (command?.fail) {
    const failure = command.fail(error);
    send(res, 409, failure.code, failure.message, failure.recovery ? { recovery: failure.recovery } : {});
    return;
  }
  // 中身の関数は「CODE: 文」の形で理由を投げる（editorNotes など）。その形ならそのまま返す。
  const match = /^([A-Z][A-Z0-9_]+): ([\s\S]+)$/.exec(error instanceof Error ? error.message : String(error));
  if (match) { send(res, 409, match[1]!, match[2]!); return; }
  console.error('[sme] harness-editor コマンドのエラー:', error);
  send(res, 500, 'INTERNAL_ERROR', '処理を完了できませんでした');
}

/** /api/cli/ の要求を処理する。対象外の道なら false。 */
export async function handleCliApi(req: IncomingMessage, res: ServerResponse, deps: CliApiDeps): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (!url.pathname.startsWith('/api/cli/')) return false;
  if ((req.method ?? 'GET').toUpperCase() !== 'POST') { send(res, 405, 'METHOD_NOT_ALLOWED', 'POST で送ってください'); return true; }
  const token = req.headers[CLI_TOKEN_HEADER];
  if (typeof token !== 'string' || deps.verifyToken(token) === null) {
    send(res, 401, 'TOKEN_REQUIRED', 'Harness Editor の AI タブの中から実行してください（合言葉が無いか、その端末はもう終わっています）');
    return true;
  }
  // 端末を開いた直後のサーバー自身の試し打ち（selfCheck.ts）は、AI が呼んだ事に数えない。
  if (req.headers[CLI_CHECK_HEADER] !== '1') deps.noteSeen();
  let words: string[];
  try { words = url.pathname.slice('/api/cli/'.length).split('/').filter(Boolean).map(decodeURIComponent); }
  catch { send(res, 400, 'BAD_REQUEST', '命令の語を読めません'); return true; }
  const found = findCommand(deps.commands, words);
  let input: Record<string, unknown> | undefined;
  try {
    if (!found) {
      // Keep the same response for direct requests from an older client when the part is absent.
      if (words[0] === EDIT_NOTES_COMMAND || words.slice(0, 2).join(' ') === EDIT_NOTES_COMMAND) loadEditNotesPart();
      throw new CliFailure(404, 'UNKNOWN_COMMAND', `この命令はありません: ${words.join(' ')}（一覧は harness-editor agent-context）`);
    }
    const { command } = found;
    const raw = await readJsonBody(req);
    const body = raw !== null && typeof raw === 'object' ? raw as { args?: unknown; input?: unknown } : {};
    const { args, request } = takeRequestArg(command, body.args);
    input = parseInput(command, found.rest, { ...body, args });
    if (command.needs === 'editor' && !deps.context.editor) throw new CliFailure(503, 'EDITOR_NOT_READY', '編集画面の準備ができていません。少し待ってからもう一度実行してください');
    let aiRequest: AiRequest | undefined;
    if (command.access === 'write' && command.target === 'project') {
      // 案件は入力（または実行の記録）から 1 回だけ引き、その値で照合する。案件を名指ししない時（記録の無い実行の中止）も番号の照合はする。
      const projectId = command.projectOf(input, deps.context);
      const checked = deps.context.requests.checkWrite(typeof request === 'string' ? request : undefined, projectId, command.requireMode);
      if (isAiRequestDenial(checked)) {
        throw new CliDenial(request === true ? { ...checked, recovery: `${checked.recovery}${REQUEST_VALUE_HINT}` } : checked);
      }
      aiRequest = checked;
    }
    try {
      // 照合が通った依頼を命令へ渡す（実際の書き込み先が決まった所で、もう一度依頼の案件と照らすため。束 D1）。
      sendJson(res, 200, await command.run(input, aiRequest ? { ...deps.context, aiRequest } : deps.context));
    } catch (error) {
      if (aiRequest && error instanceof AiRequestTargetMismatch) {
        const denial = deps.context.requests.blockWrite(aiRequest.id, error.targetProjectId);
        if (denial) throw new CliDenial(denial);
      }
      throw error;
    }
  } catch (error) {
    sendFailure(res, error, found?.command, input);
  }
  return true;
}
