/**
 * AI の準備の口（計画 B1 Task 4）。
 * - GET  /api/setup/status → 7 項目の状態（SetupStatus）。画面は進み具合をこれの繰り返しで読む。
 * - POST /api/setup/run    → 本文 { items?: SetupItemId[] }（省略は「足りない物の全部」）。足りない・古い・失敗した AI の道具と、
 *   足りない Chrome の導入を始めて 202 { started }。入れられない項目（ffmpeg・CLI）や、入っている・導入中の項目は始めない。
 * - POST /api/setup/login         → 本文 { tool }。道具のログインの命令を端末なしで起動して（ブラウザが開く）202。
 *   知らない道具は 400、実行中・見つからない時は 409。進み具合は /api/setup/status の loginJob で読む（計画 B2a）。
 * - POST /api/setup/login/cancel  → 本文 { tool }。止めて 200。
 * ローカルからの要求かの検査は、他の /api/ の口と同じ。
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isAllowedLocalRequest } from '../localGuard';
import { sendJson } from '../http';
import { JOB_BODY_MAX_BYTES, readBodyText } from '../readBody';
import { toolInstallJobs } from '../toolInstallJob';
import { isAiToolId, type AiToolId } from '../aiTools';
import { chromeInstallJob } from './chromeInstall';
import { loginJobs } from './loginJob';
import { collectSetupStatus, SETUP_ITEM_IDS, type SetupItemId, type SetupStatus } from './status';

export interface SetupApiContext { editorDir: string; env: NodeJS.ProcessEnv }
export interface SetupApiDeps {
  collect?(ctx: SetupApiContext): Promise<SetupStatus>;
  startTool?(toolId: AiToolId, editorDir: string): { ok: true } | { ok: false; error: string };
  startChrome?(editorDir: string): { ok: true } | { ok: false; error: string };
  login?: {
    start(tool: AiToolId, ctx: SetupApiContext): Promise<{ ok: true } | { ok: false; error: string }>;
    cancel(tool: AiToolId): void;
  };
}

const PATHS = new Set(['/api/setup/status', '/api/setup/run', '/api/setup/login', '/api/setup/login/cancel']);

/** 始め直してよい状態（足りない・古い・失敗した）。導入中・入っている物は始めない。 */
const STARTABLE = new Set(['missing', 'outdated', 'failed']);

/** 本文の items を読む。省略は null（全部）。形が違えば undefined（400）。 */
function readItems(text: string): SetupItemId[] | null | undefined {
  if (text.trim() === '') return null;
  let body: unknown;
  try { body = JSON.parse(text); } catch { return undefined; }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
  const items = (body as { items?: unknown }).items;
  if (items === undefined) return null;
  if (!Array.isArray(items) || !items.every((id): id is SetupItemId => typeof id === 'string' && (SETUP_ITEM_IDS as readonly string[]).includes(id))) return undefined;
  return items;
}

/** 本文の tool を読む。知らない道具・形の違う本文は null（400）。spawn に届くのは AI_TOOLS の許可リストの道具だけ。 */
function readTool(text: string): AiToolId | null {
  let body: unknown;
  try { body = JSON.parse(text); } catch { return null; }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const tool = (body as { tool?: unknown }).tool;
  return isAiToolId(tool) ? tool : null;
}

export async function handleSetupApi(req: IncomingMessage, res: ServerResponse, ctx: SetupApiContext, deps: SetupApiDeps = {}): Promise<boolean> {
  let pathname: string;
  try { pathname = new URL(req.url ?? '/', 'http://localhost').pathname; } catch { return false; }
  if (!PATHS.has(pathname)) return false;
  if (!isAllowedLocalRequest(req.headers)) { sendJson(res, 403, { error: 'ローカル以外からのアクセスは許可されていません' }); return true; }
  const method = (req.method ?? 'GET').toUpperCase();
  const collect = deps.collect ?? (c => collectSetupStatus(c));

  if (pathname === '/api/setup/status' && method === 'GET') {
    sendJson(res, 200, await collect(ctx));
    return true;
  }
  if (pathname === '/api/setup/run' && method === 'POST') {
    const wanted = readItems(await readBodyText(req, JOB_BODY_MAX_BYTES));
    if (wanted === undefined) { sendJson(res, 400, { error: `items は ${SETUP_ITEM_IDS.join('・')} の配列で指定してください` }); return true; }
    const status = await collect(ctx);
    const startTool = deps.startTool ?? ((id, dir) => toolInstallJobs.start(id, dir));
    const startChrome = deps.startChrome ?? (dir => chromeInstallJob.start(dir));
    const started: SetupItemId[] = [];
    for (const item of status.items) {
      if ((wanted !== null && !wanted.includes(item.id)) || !item.installable || !STARTABLE.has(item.state)) continue;
      // AI の道具は導入の仕事へ。入れられない道具（Antigravity）は上の installable で既に飛ばしている。
      const result = isAiToolId(item.id) ? startTool(item.id, ctx.editorDir)
        : item.id === 'chrome' ? startChrome(ctx.editorDir) : null;
      if (result?.ok) started.push(item.id);
    }
    sendJson(res, 202, { started });
    return true;
  }
  if ((pathname === '/api/setup/login' || pathname === '/api/setup/login/cancel') && method === 'POST') {
    const tool = readTool(await readBodyText(req, JOB_BODY_MAX_BYTES));
    if (tool === null) { sendJson(res, 400, { error: 'tool は claude・codex・antigravity のどれかで指定してください' }); return true; }
    const login = deps.login ?? loginJobs;
    if (pathname === '/api/setup/login/cancel') { login.cancel(tool); sendJson(res, 200, { ok: true }); return true; }
    const result = await login.start(tool, ctx);
    if (result.ok) sendJson(res, 202, { started: true });
    else sendJson(res, 409, { error: result.error });
    return true;
  }
  sendJson(res, 405, { error: `${method} は使えません` });
  return true;
}
