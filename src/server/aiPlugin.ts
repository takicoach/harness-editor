/**
 * smeAi() — 埋め込み AI ターミナル関連の独立 Vite プラグイン。
 * vite.config.ts で smeServer() の「前」に置くこと（ミドルウェアは登録順に走り、
 * 既存ルーターは未知の /api/* を 404 で終端するため、後ろに置くと届かない）。
 * 既存 plugin.ts には触らない設計（スペック「構成」節）。
 *
 * ルーティング本体は handleAiApi として export する。configureServer 内の無名関数に
 * 閉じ込めるとテストから実経路を叩けず、文字列検査に頼るしかなくなるため
 * （外部レビュー P1-5）。
 */
import type { Plugin } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isAllowedLocalRequest } from './localGuard';
import { AI_TOOLS, DEFAULT_AI_TOOL, isAiToolId, type AiToolId } from './aiTools';
import { checkToolVersion, findTool, type ToolStatus } from './aiToolBin';
import { toolInstallJobs, type ToolInstallStatus } from './toolInstallJob';
import { handleSetupApi } from './setup/api';
import { chromeInstallJob } from './setup/chromeInstall';
import { loginJobs } from './setup/loginJob';
import { startAutoUpdate } from './setup/autoUpdate';
import { HttpError, sendJson } from './http';
import { handlePtyUpgrade, ptyTokens } from './ptyApi';
import { ptySessions } from './ptySession';
import { getProjectRoot } from './projectRoot';
import { JOB_BODY_MAX_BYTES, readJsonBody } from './readBody';
import { removeTerminalAttachments, saveTerminalAttachment } from './terminalAttachment';
import { aiFocus } from './aiFocus';
import { aiAgentState, parseAiHookBody } from './aiAgentState';
import { aiRequests, createTerminalRequest, NO_REQUEST_CONTEXT, requestTargetOf, terminalRequestContext } from './aiRequests';
import { withRequestNumber } from '../shared/agentPrompts';
import type { AiPresence } from '../shared/aiFocus';
import { instructionInbox, validateInstructionInput } from './instructionInbox';
import { aiWorkList } from './aiWork';
import { AI_WORK_PATH } from '../shared/aiWork';
import { cliLastSeen } from './cli/seen';
import { cliSelfCheck, resetCliSelfCheck, runCliSelfCheck } from './cli/selfCheck';
import { aiLoginState } from './aiLogin';
import { resolveProjectDir } from './projectRoot';
import { thumbnailAgent } from './thumbnail/agent';
import { createThumbnailAiButtonRequest, thumbnailAiLatest, type ThumbnailAiApiDeps } from './thumbnail/aiRequestApi';
import { handleThumbnailReferences } from './thumbnail/referencesApi';
import { loadResearchSources } from './thumbnail/researchSource';
import { openFolder } from './openMaterialFolder';
import { SequenceError } from '../core/sequence/errors';
import { editNoteRequests, loadEditNotesPart } from './optionalEditNotes';
import { buttonDelivery } from './aiDelivery';

/**
 * 今の画面（AiTerminal.tsx）が読む導入の状態の形。道具ごとの仕事の細かい段階（調べる・入れる・確かめる）は
 * running にまとめる（画面は idle・running・done・failed しか知らない）。
 */
export function legacyInstallStatus(status: ToolInstallStatus): { phase: 'idle' | 'running' | 'done' | 'failed'; log: string[]; error?: string } {
  const phase = status.phase === 'checking' || status.phase === 'installing' || status.phase === 'verifying' ? 'running' : status.phase;
  return { phase, log: status.log, ...(status.error !== undefined ? { error: status.error } : {}) };
}

/** 課金系の環境変数が検出されたか（UI 警告用。除去そのものは ptySession が行う）。 */
export function apiKeyDetected(env: NodeJS.ProcessEnv): boolean {
  const keys = new Set<string>();
  for (const t of Object.values(AI_TOOLS)) for (const k of t.billingEnvKeys) keys.add(k);
  for (const k of keys) if (env[k]) return true;
  return false;
}

/**
 * 実ポート解決に必要な最小限の形（構造的部分型。ViteDevServer 全体を要求しない
 * ことでテストが実サーバー無しにモック可能）。
 */
interface PortResolvable {
  httpServer?: { address(): { port: number } | string | null } | null;
  config: { server: { port?: number } };
}

/**
 * 端末に渡す接続先（HARNESS_EDITOR_URL・hooks の受け口）のポートは決め打ちではなく Vite の実ポートに追随させる。
 * 決め打ちだと 2109 以外で起動したエディタの埋め込み AI が「別インスタンスのエディタ」へ
 * 接続する汚染経路になる（address() は listen 後にのみ有効）。
 */
export function resolveActualPort(server: PortResolvable): number {
  const addr = server.httpServer?.address();
  if (addr && typeof addr === 'object') return addr.port;
  return server.config.server.port ?? 2109;
}

export interface AiApiContext {
  editorDir: string;
  port: number;
  env: NodeJS.ProcessEnv;
}

/**
 * ボディを読み、失敗しても throw しない（空ボディ・非 JSON を許す）。
 * この口が受けるのは tool/theme 程度の小さな JSON のみなので上限は
 * JOB_BODY_MAX_BYTES（64 KiB）に絞る。ただし 413（上限超過）は握り潰さない —
 * 巨大ボディを「空ボディ」と同列に扱うと、実際は「ボディが大きすぎる」DoS 的な
 * 入力が「対応していない AI ツールです」という無関係な 400 に化けて原因が分からなくなる。
 */
async function readBodySafe(req: IncomingMessage): Promise<Record<string, unknown>> {
  try {
    const body = await readJsonBody(req, JOB_BODY_MAX_BYTES);
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  } catch (err) {
    if (err instanceof HttpError && err.status === 413) throw err;
    return {};
  }
}

/** AI タブを開いた画面を主画面にする（ensure・switch の本文の focus）。形が違っても起動は止めない。 */
function claimFocus(body: Record<string, unknown>): void {
  if (body.focus === undefined) return;
  try { aiFocus.claim(body.focus); } catch { /* 古い画面・壊れた本文は主画面にしない */ }
}

function readTheme(body: Record<string, unknown>): 'light' | 'dark' {
  return body.theme === 'light' ? 'light' : 'dark';
}

/**
 * ボディの tool を許可リストで検証する。未指定は既定ツール。
 * 未知の値は null を返し、呼び出し側が 400 にする（許可リスト外の文字列が
 * spawn の引数へ届く経路を作らない）。
 */
function readTool(body: Record<string, unknown>): AiToolId | null {
  if (body.tool === undefined) return DEFAULT_AI_TOOL;
  return isAiToolId(body.tool) ? body.tool : null;
}

/** 編集指示の口の応答。断りは文言と機械可読なコード（HttpError の reason・SequenceError の code）で返す。 */
async function sendEditNotes(res: ServerResponse, run: () => unknown): Promise<void> {
  try { sendJson(res, 200, await run()); }
  catch (error) {
    if (error instanceof HttpError) { sendJson(res, error.status, { error: error.message, code: error.reason ?? null }); return; }
    // The optional module can have a separate copy of HttpError under the Vite config loader.
    if (error instanceof Error && error.name === 'HttpError' && 'status' in error && typeof error.status === 'number'
      && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599) {
      sendJson(res, error.status, { error: error.message, code: 'reason' in error && typeof error.reason === 'string' ? error.reason : null }); return;
    }
    if (error instanceof SequenceError) { sendJson(res, 409, { error: error.message, code: error.code }); return; }
    throw error;
  }
}

function editNotesApiPart(res: ServerResponse) {
  try { return loadEditNotesPart(); }
  catch (error) {
    if (!(error instanceof HttpError)) throw error;
    sendJson(res, error.status, { error: error.message, code: error.reason ?? null });
  }
}

/**
 * /api/ai/*・/api/pty/*・/api/research-sources（調べ物の提供元。計画 4）を処理する。処理したら true、対象外パスなら false。
 */
export async function handleAiApi(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: AiApiContext,
): Promise<boolean> {
  let url: URL;
  try {
    url = new URL(req.url ?? '/', 'http://localhost');
  } catch {
    // 極端に不正な request-target で URL 解析が throw した場合、ここで例外を
    // 伝播させると無関係なリクエスト（本来 Vite の他ミドルウェアが処理すべきもの）まで
    // 500 で巻き添えにする。対象外パス（return false）と同じ扱いにして next() へ委譲する。
    return false;
  }
  const researchApi = url.pathname === '/api/research-sources' || url.pathname.startsWith('/api/research-sources/');
  if (!url.pathname.startsWith('/api/ai/') && !url.pathname.startsWith('/api/pty/') && !researchApi) return false;
  if (!isAllowedLocalRequest(req.headers)) {
    sendJson(res, 403, { error: 'ローカル以外からのアクセスは許可されていません' });
    return true;
  }
  const method = (req.method ?? 'GET').toUpperCase();

  if (url.pathname === '/api/pty/token' && method === 'GET') {
    sendJson(res, 200, { token: ptyTokens.issue() });
    return true;
  }

  if (url.pathname === '/api/pty/ensure' && method === 'POST') {
    const body = await readBodySafe(req);
    claimFocus(body);
    const tool = readTool(body);
    if (tool === null) { sendJson(res, 400, { error: '対応していない AI ツールです' }); return true; }
    const r = await ptySessions.ensure({
      editorDir: ctx.editorDir,
      projectRoot: getProjectRoot(),
      env: ctx.env,
      port: ctx.port,
      theme: readTheme(body),
      tool,
      purpose: body.purpose === 'login' ? 'login' : 'work',
    });
    if (!r.ok) {
      sendJson(res, 409, { error: r.error, code: r.code, actualTool: r.actualTool });
      return true;
    }
    sendJson(res, 200, {
      ok: true,
      state: ptySessions.state(),
      actualTool: ptySessions.currentTool(),
      notes: ptySessions.notes(),
    });
    return true;
  }

  if (url.pathname === '/api/pty/switch' && method === 'POST') {
    const body = await readBodySafe(req);
    claimFocus(body);
    // switch は ensure と違い「未指定なら既定ツール」を許さない（切り替え先を明示させる）。
    // 「未指定」と「指定されたが許可リスト外」は原因が違うので別文言にし、かつ
    // body.tool === undefined を先に見ることでその非対称の意図をコードからも読めるようにする。
    if (body.tool === undefined) {
      sendJson(res, 400, { error: '切り替え先の AI ツールを指定してください' });
      return true;
    }
    const tool = readTool(body);
    if (tool === null) {
      sendJson(res, 400, { error: '対応していない AI ツールです' });
      return true;
    }
    const r = await ptySessions.switchTool({
      editorDir: ctx.editorDir,
      projectRoot: getProjectRoot(),
      env: ctx.env,
      port: ctx.port,
      theme: readTheme(body),
      tool,
      purpose: body.purpose === 'login' ? 'login' : 'work',
    });
    if (!r.ok) { sendJson(res, 409, { error: r.error, code: r.code }); return true; }
    sendJson(res, 200, { ok: true, actualTool: r.actualTool, sessionId: r.sessionId, notes: r.notes });
    return true;
  }

  // ブラウザ版のターミナルへファイルをドロップした時の受け皿。保存先の絶対パスを返す。
  if (url.pathname === '/api/pty/attachment' && method === 'POST') {
    sendJson(res, 200, { path: await saveTerminalAttachment(req, url.searchParams.get('name')) });
    return true;
  }

  // AI タブの土台: 画面の状況（主画面の台帳）。画面は 2 秒ごとに送り、閉じる時は beacon で release を送る。
  if (url.pathname === '/api/ai/focus' && method === 'GET') {
    sendJson(res, 200, aiFocus.view());
    return true;
  }
  if (url.pathname === '/api/ai/focus' && method === 'POST') {
    const body = await readBodySafe(req);
    try { sendJson(res, 200, aiFocus.beat(body)); }
    catch { sendJson(res, 400, { error: '画面の状況の形が正しくありません' }); }
    return true;
  }
  if (url.pathname === '/api/ai/focus/release' && method === 'POST') {
    const body = await readBodySafe(req);
    if (typeof body.pageId === 'string') aiFocus.release(body.pageId);
    sendJson(res, 200, { ok: true });
    return true;
  }
  // 編集指示（仕上げ）: AI の状態の知らせ（Claude Code の hooks）。起動ごとの合言葉が一致した時だけ受け、その端末のセッションの状態にする。
  if (url.pathname === '/api/ai/hooks' && method === 'POST') {
    const token = req.headers['x-sme-ai-hook-token'];
    const terminalSessionId = typeof token === 'string' ? ptySessions.verifyHook(token) : null;
    if (terminalSessionId === null) { sendJson(res, 403, { error: '知らせの合言葉が違います' }); return true; }
    const hook = parseAiHookBody(await readBodySafe(req));
    if (!hook) { sendJson(res, 400, { error: '知らせの形が正しくありません' }); return true; }
    const snapshot = aiAgentState.receive(terminalSessionId, hook.event, hook.payload);
    // 送信のフックで、ボタンの依頼の印が無い入力（端末に直接打った依頼）は、今の主画面の案件で依頼を作り、番号を文脈で返す（設計 3.1）。
    // フックはこの文を、その入力だけに付けて AI に渡す。印が分からない知らせ（古いフック）では作らない（番号の無い依頼は書けない側に倒す）。
    let context: string | undefined;
    if (hook.event === 'UserPromptSubmit' && hook.pasted === false) {
      const request = createTerminalRequest(aiFocus.primary()?.screen ?? null, aiRequests, true);
      context = request ? terminalRequestContext(request) : NO_REQUEST_CONTEXT;
    }
    // 起動の知らせ・入力待ちへの戻りで、編集指示の依頼を進める（保留の確かめ直し）。
    editNoteRequests.onAgentEvent();
    // 画面のボタンの依頼で待っている物を確かめ直す（設計 3.3）。編集指示の後に回す: 編集指示が先に貼った時は、その文と混ざらないよう待つ側になる。
    buttonDelivery.pump();
    sendJson(res, 200, { ok: true, phase: snapshot?.phase ?? null, ...(context === undefined ? {} : { context }) });
    return true;
  }
  // AI タブの土台: 画面のボタンの依頼。受け箱に「待っている」で記録し、届けてよい時だけ貼って送信（Enter）まで行う（設計 3.3。aiDelivery.ts）。
  // 貼るだけにしないのは、貼った文が入力欄に残って次の入力と混ざるため（実物で確認）。貼る文の頭に案件、末尾に依頼の番号を付ける。
  // editNotes を付けた依頼（編集指示・仕上げ）は今までどおり、依頼を固定し、安全な時だけ Enter まで送る（editNoteRequests.ts）。
  if (url.pathname === '/api/ai/requests' && method === 'POST') {
    const body = await readJsonBody(req, JOB_BODY_MAX_BYTES);
    if (typeof body === 'object' && body !== null && 'editNotes' in body) {
      const part = editNotesApiPart(res);
      if (!part) return true;
      const parsed = part.editNoteRequestBodySchema.safeParse(body);
      if (!parsed.success) { sendJson(res, 400, { error: '編集指示の依頼の形が正しくありません' }); return true; }
      claimFocus(parsed.data as Record<string, unknown>);
      const { projectId, editNotes, theme, tool } = parsed.data;
      await sendEditNotes(res, () => editNoteRequests.create({ projectId, ...editNotes, theme: theme ?? 'dark', tool: tool ?? DEFAULT_AI_TOOL },
        { editorDir: ctx.editorDir, port: ctx.port, env: ctx.env }));
      return true;
    }
    const input = validateInstructionInput(body);
    if (ptySessions.state() !== 'running') {
      sendJson(res, 409, { error: 'AI が起動していません。AI タブ（AI の作業）を開いて AI が起動してから、もう一度押してください', code: 'AI_NOT_RUNNING' });
      return true;
    }
    const { record, created } = instructionInbox.enqueuePasted({ ...input, projectDir: resolveProjectDir(getProjectRoot(), input.projectId) }, { waiting: true });
    if (created) {
      // 届ける時に同じ番号で依頼の台帳にも作る（AI はこの番号を書き込みの --request に使う）。本文に無い名前とモードは、同じ案件の主画面から取る。
      const target = requestTargetOf(aiFocus.primary()?.screen ?? null, input.projectId, 'video');
      buttonDelivery.enqueue({ recordId: record.id, text: withRequestNumber(record.text, record.id, target), target });
      // 届けようとして台帳に作れなかった・入力欄に入れられなかった時は、記録が失敗になっている（理由は記録の返答）。
      if (record.status === 'failed') {
        sendJson(res, 409, { error: record.reply ?? 'AI が起動していません。AI タブ（AI の作業）を開いて AI が起動してから、もう一度押してください', code: 'AI_NOT_RUNNING' });
        return true;
      }
    }
    // 記録には届け方の状態（待っている・理由・入れた）が付く。以後の変化は受け箱の知らせ（claude の通り道）で画面へ届く。
    sendJson(res, 200, record);
    return true;
  }
  // 「今すぐ届ける」: Codex の「前の依頼が終わるのを待っています」を飛ばして届ける（確認・選択の画面・書きかけの検査は守る）。
  if (url.pathname === '/api/ai/requests/deliver' && method === 'POST') {
    const body = await readBodySafe(req);
    if (typeof body.id !== 'string' || body.id === '') { sendJson(res, 400, { error: '依頼の番号が必要です' }); return true; }
    const result = buttonDelivery.deliverNow(body.id);
    if (!result.ok) { sendJson(res, result.code === 'NOT_WAITING' ? 404 : 409, { error: result.error, code: result.code }); return true; }
    const record = instructionInbox.list(typeof body.projectId === 'string' ? body.projectId : '').find(item => item.id === body.id) ?? null;
    sendJson(res, 200, { ok: true, record });
    return true;
  }
  // 編集指示の依頼の状態（画面は依頼中の指示がある間 2 秒ごとに読む）と取り消し（「前の依頼を取り消す」）。
  if (url.pathname === '/api/ai/edit-note-requests' && method === 'GET') {
    if (!editNotesApiPart(res)) return true;
    const projectId = url.searchParams.get('id');
    if (!projectId) { sendJson(res, 400, { error: 'プロジェクトIDが必要です' }); return true; }
    sendJson(res, 200, { request: editNoteRequests.view(projectId) });
    return true;
  }
  if (url.pathname === '/api/ai/edit-note-requests/cancel' && method === 'POST') {
    const part = editNotesApiPart(res);
    if (!part) return true;
    const parsed = part.editNoteCancelBodySchema.safeParse(await readBodySafe(req));
    if (!parsed.success) { sendJson(res, 400, { error: '取り消しの形が正しくありません' }); return true; }
    await sendEditNotes(res, () => editNoteRequests.cancel(parsed.data));
    return true;
  }
  // サムネの AI: 画面の「AI タブに入れる」と、欄の下の状態の照会。
  if (url.pathname === '/api/ai/thumbnail-requests') {
    const deps: ThumbnailAiApiDeps = { agent: thumbnailAgent, inbox: instructionInbox, running: () => ptySessions.state() === 'running',
      deliver: entry => buttonDelivery.enqueue(entry), projectDir: projectId => resolveProjectDir(getProjectRoot(), projectId),
      screen: () => aiFocus.primary()?.screen ?? null };
    if (method === 'POST') { const result = createThumbnailAiButtonRequest(await readJsonBody(req, JOB_BODY_MAX_BYTES), deps); sendJson(res, result.status, result.body); return true; }
    if (method === 'GET') {
      const projectId = url.searchParams.get('id');
      if (!projectId) { sendJson(res, 400, { error: 'プロジェクトIDが必要です' }); return true; }
      try { sendJson(res, 200, thumbnailAiLatest(projectId, deps)); } catch { sendJson(res, 404, { error: '案件が見つかりません' }); }
      return true;
    }
  }
  // サムネの AI の参考画像（計画 3）: 数と容量・画像を入れる・Finder で開く。
  if (url.pathname.startsWith('/api/ai/thumbnail-references')
    && await handleThumbnailReferences(req, res, url, { root: getProjectRoot, orientation: projectId => thumbnailAgent.referenceOrientation(projectId),
      open: dir => openFolder(dir, process.platform) })) return true;
  // 調べ物の提供元（計画 4）: 一覧と、提供元ごとの口（/api/research-sources/<id>/...）。提供元が 0 個の配布物では一覧が空で、<id> は 404。
  if (researchApi) {
    const sources = await loadResearchSources();
    if (url.pathname === '/api/research-sources' && method === 'GET') { sendJson(res, 200, { sources: sources.map(({ id, label }) => ({ id, label })) }); return true; }
    const id = url.pathname.split('/')[3];
    const source = id ? sources.find(item => item.id === id) : undefined;
    if (url.pathname.startsWith('/api/research-sources/')) {
      if (!source?.handleApi || !await source.handleApi(req, res, url)) sendJson(res, 404, { error: '見つかりません' });
      return true;
    }
  }
  // 作業の一覧（束 D1・O15）: ホームの縦タブ「作業」とベルの点が読む。台帳・受け箱・AI の様子から作る（読むだけ）。
  if (url.pathname === AI_WORK_PATH && method === 'GET') {
    const agent = aiAgentState.current();
    sendJson(res, 200, aiWorkList({ requests: aiRequests.list(), recordOf: (id, projectId) => instructionInbox.list(projectId).find(record => record.id === id),
      phase: agent && agent.terminalSessionId === ptySessions.sessionId() ? agent.phase : null, tool: ptySessions.currentTool() }));
    return true;
  }
  // 「AI が使えるか」: 端末が起動していて、その起動の後に harness-editor コマンドが来たか、試し打ちが通っている。
  if (url.pathname === '/api/ai/presence' && method === 'GET') {
    const terminal = ptySessions.state(), startedAt = ptySessions.startedAt(), seen = cliLastSeen();
    const called = terminal === 'running' && startedAt !== null && seen !== null && seen >= startedAt;
    // AI は頼まれるまでエディタを呼ばないので、今の端末の試し打ちが通っていれば「使える」とする。別の端末の結果は数えない。
    const check = cliSelfCheck(), mine = check !== null && check.sessionId === ptySessions.sessionId() ? check : null;
    const connected = called || (terminal === 'running' && mine?.state === 'ok');
    const presence: AiPresence = { terminal, tool: ptySessions.currentTool(), called, connected, focus: aiFocus.view(),
      cliCheck: mine ? { state: mine.state, message: mine.message } : null };
    sendJson(res, 200, presence);
    return true;
  }

  if (url.pathname === '/api/ai/login' && method === 'GET') {
    const tool = url.searchParams.get('tool');
    if (!isAiToolId(tool)) { sendJson(res, 400, { error: '対応していない AI ツールです' }); return true; }
    sendJson(res, 200, { state: await aiLoginState(tool, { editorDir: ctx.editorDir, env: ctx.env }) });
    return true;
  }

  if (url.pathname === '/api/ai/tools' && method === 'GET') {
    // I1（レビュー指摘）: 「再確認」ボタンは同じ GET を叩くだけだと TOOL_CACHE_TTL_MS
    // （5秒）以内は同じ結果が返り無効化する。`?recheck=1` のときだけキャッシュを
    // 素通しする。通常の一覧取得（初回表示・導入完了後の refreshTools）はキャッシュ
    // を使う——乱打を毎回フルスキャンにしないため。
    const bypassCache = url.searchParams.get('recheck') === '1';
    const tools = await Promise.all(Object.values(AI_TOOLS).map(async (t) => {
      const loc = await findTool(t, { editorDir: ctx.editorDir, bypassCache });
      const version = loc === null ? null : await checkToolVersion(t, loc, { bypassCache });
      const status: ToolStatus = loc === null ? 'missing'
        : version === null || version.ok === true ? 'ready' : version.ok === 'unverified' ? 'unverified' : 'outdated';
      return {
        id: t.id, label: t.label,
        installed: loc !== null,
        path: loc?.path ?? null,
        source: loc?.source ?? null,
        status,
        versionOk: status !== 'outdated',
        installable: t.installPackage !== null,
      };
    }));
    sendJson(res, 200, {
      tools,
      current: ptySessions.currentTool(),
      notes: ptySessions.notes(),
      apiKeyDetected: apiKeyDetected(ctx.env),
      allowApiKey: ctx.env.SME_ALLOW_API_KEY === '1',
      // 画面はこの値を使っていない（導入中は /api/ai/install/status を読む）。形を保つため既定の AI の状態を返す。
      install: legacyInstallStatus(toolInstallJobs.status(DEFAULT_AI_TOOL)),
    });
    return true;
  }

  if (url.pathname === '/api/ai/install' && method === 'POST') {
    const body = await readBodySafe(req);
    const tool = readTool(body);
    if (tool === null) { sendJson(res, 400, { error: '対応していない AI ツールです' }); return true; }
    if (AI_TOOLS[tool].installPackage === null) {
      // installPackage === null の一般分岐なので、特定パッケージ名を決め打ちしない
      // （codex 決め打ちだと3つ目のツールを追加したとき誤案内になる）。
      sendJson(res, 400, {
        error: `${AI_TOOLS[tool].label} は自動導入に対応していません。ターミナルから手動で導入してください。`,
      });
      return true;
    }
    const r = toolInstallJobs.start(tool, ctx.editorDir);
    if (!r.ok) { sendJson(res, 409, { error: r.error }); return true; }
    sendJson(res, 200, { ok: true });
    return true;
  }

  // ?tool= で道具を選ぶ（省略は既定の AI）。道具ごとに仕事が分かれたので、画面は導入中の道具を渡す。
  if (url.pathname === '/api/ai/install/status' && method === 'GET') {
    const param = url.searchParams.get('tool');
    const tool = param === null ? DEFAULT_AI_TOOL : isAiToolId(param) ? param : null;
    if (tool === null) { sendJson(res, 400, { error: '対応していない AI ツールです' }); return true; }
    sendJson(res, 200, legacyInstallStatus(toolInstallJobs.status(tool)));
    return true;
  }

  sendJson(res, 404, { error: `API が見つかりません: ${url.pathname}` });
  return true;
}

export function smeAi(): Plugin {
  const editorDir = process.cwd(); // vite は package.json のあるエディタルートで起動する
  return {
    name: 'sme-ai',
    configureServer(server) {
      server.httpServer?.on('upgrade', handlePtyUpgrade);
      // AI の状態の台帳: 起動で作り直し、終了で忘れる（古い起動の知らせは合言葉で断る）。
      ptySessions.onSpawn((info) => {
        aiAgentState.started(info.sessionId, info.withPrompt, info.hooks);
        // 依頼の台帳の世代を始め直す。前の起動の AI が受けた依頼は、新しい AI では書けない（設計 3.1）。
        aiRequests.startGeneration(info.sessionId);
        // 同じ環境で 1 回 harness-editor を試し打ちして「使えるか」を決める（結果は /api/ai/presence）。
        const env = ptySessions.cliCheckEnv();
        if (env) void runCliSelfCheck(info.sessionId, env);
      });
      // 入力欄に貼ったら「入力欄が空と言えない」にする（編集指示の Enter の守り。空に戻すのは合言葉の合った UserPromptSubmit だけ）。
      ptySessions.onPaste(() => { aiAgentState.noteInput(); });
      // AI が終了したら、貼り付けの依頼を「送られませんでした」「結果不明」にする（再起動後に結果を照会して送り直す）。
      ptySessions.onExit(() => { instructionInbox.failPasted(); aiAgentState.exited(); editNoteRequests.onTerminalExit(); resetCliSelfCheck(); });
      // アプリが入れた AI の道具の 1 日 1 回の更新の見張り（計画 B2c）。最初の確認は起動の 60 秒後で、
      // 試験・監査で短く起動するサーバーは通信を始めない（試験は HARNESS_AI_AUTO_UPDATE=0 で作りもしない）。
      const stopAutoUpdate = startAutoUpdate({ editorDir, env: process.env });
      server.httpServer?.on('close', () => {
        // 先に見張りを止める: 止めた導入の仕事を、見張りが閉じる途中で始め直さないため。
        stopAutoUpdate();
        toolInstallJobs.killAll();
        chromeInstallJob.stop();
        // 待っているログインの命令（ブラウザの返事を待つ子）も残さない。
        loginJobs.killAll();
        ptySessions.killAll();
        // 端末が終わればドロップした添付の一時コピーも参照されない。
        removeTerminalAttachments();
      });
      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next) => {
        // このハンドラ内で throw すると async 関数の Promise が unhandled rejection になり、
        // レスポンスを返さないまま接続がハングする。try/catch で必ず応答を返す。
        try {
          // AI の準備の口（/api/setup/*。計画 B1）も、未知の /api/* を 404 で終える既存ルーターより前のここで受ける。
          const handled = await handleSetupApi(req, res, { editorDir, env: process.env }) || await handleAiApi(req, res, {
            editorDir,
            port: resolveActualPort(server),
            env: process.env,
          });
          if (!handled) next();
        } catch (err) {
          const status = err instanceof HttpError ? err.status : 500;
          const message = err instanceof Error ? err.message : String(err);
          console.error('[sme] AI API エラー:', err);
          if (!res.headersSent) sendJson(res, status, { error: message });
          else if (!res.writableEnded) res.end();
        }
      });
    },
  };
}
