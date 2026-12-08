/**
 * aiPlugin の HTTP ハンドラを、実際のリクエスト/レスポンスに近い偽物を通して検証する。
 * 旧版はソースの文字列検査だったが、ルーティング・ステータス・ボディの実際の値を
 * 押さえられないという外部レビュー指摘（P1-5）を受けて実経路に切り替えた。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleAiApi, resolveActualPort, apiKeyDetected, smeAi } from './aiPlugin';
import * as aiToolBin from './aiToolBin';
import { ptySessions } from './ptySession';
import { toolInstallJobs } from './toolInstallJob';
import { chromeInstallJob } from './setup/chromeInstall';
import { loginJobs } from './setup/loginJob';
import { AI_TOOLS } from './aiTools';
import { writeCurrent } from './managedTools';
import { handlePtyUpgrade, ptyTokens } from './ptyApi';
import { safeAttachmentName, terminalAttachmentRoot } from './terminalAttachment';
import { aiFocus } from './aiFocus';
import { aiAgentState } from './aiAgentState';
import { aiRequests } from './aiRequests';
import * as aiLogin from './aiLogin';
import { instructionInbox } from './instructionInbox';
import { noteCliSeen, resetCliSeen } from './cli/seen';
import { resetCliSelfCheck, runCliSelfCheck } from './cli/selfCheck';
import { SequenceStore } from './sequence/store';
import { thumbnailService } from './thumbnail/service';
import { editNoteRequests, editNotesAvailable } from './optionalEditNotes';
const notesAvailable = vi.hoisted(() => ({ value:true }));
vi.mock('./optionalEditNotes', async load => {
  const actual = await load<typeof import('./optionalEditNotes')>();
  return { ...actual, loadEditNotesPart: () => {
    if (!notesAvailable.value) throw new HttpError(404,'この版では編集指示は使えません', { reason: 'EDIT_NOTES_UNAVAILABLE' });
    return actual.loadEditNotesPart();
  } };
});
import { HttpError } from './http';

interface Captured { status: number; body: unknown }

function makeReq(method: string, url: string, body?: unknown): IncomingMessage {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
  const req = {
    method,
    url,
    headers: { host: '127.0.0.1:2109', origin: 'http://127.0.0.1:2109', 'sec-fetch-site': 'same-origin' },
    // 実装（readBody.ts）は for await のみでボディを読む。on('data'/'end') は
    // 使われないため死にコードだった（Minor 3）。
    [Symbol.asyncIterator]: async function* () { for (const c of chunks) yield c; },
  };
  return req as unknown as IncomingMessage;
}

function makeRes(): { res: ServerResponse; captured: Captured } {
  const captured: Captured = { status: 0, body: null };
  const res = {
    headersSent: false,
    writableEnded: false,
    setHeader() { return this; },
    writeHead(status: number) { captured.status = status; return this; },
    end(payload?: string) {
      this.writableEnded = true;
      if (payload !== undefined) { try { captured.body = JSON.parse(payload); } catch { captured.body = payload; } }
      return this;
    },
  };
  return { res: res as unknown as ServerResponse, captured };
}

let editorDir: string;
beforeEach(() => { editorDir = mkdtempSync(join(tmpdir(), 'sme-aiplugin-')); });
afterEach(() => {
  rmSync(editorDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const ctx = () => ({ editorDir, port: 2109, env: { ...process.env } as NodeJS.ProcessEnv });

describe('ルーティング', () => {
  it('/api/ai/ 以外・/api/pty/ 以外は処理しない（false を返す）', async () => {
    const { res } = makeRes();
    expect(await handleAiApi(makeReq('GET', '/api/projects'), res, ctx())).toBe(false);
  });

  it('未知の /api/ai/* は 404', async () => {
    const { res, captured } = makeRes();
    expect(await handleAiApi(makeReq('GET', '/api/ai/nope'), res, ctx())).toBe(true);
    expect(captured.status).toBe(404);
  });

  it('ローカル以外からのアクセスは 403（個別ルート分岐より前に弾く）', async () => {
    const { res, captured } = makeRes();
    const req = makeReq('GET', '/api/ai/tools');
    (req.headers as Record<string, string>).host = 'evil.example.com';
    await handleAiApi(req, res, ctx());
    expect(captured.status).toBe(403);
  });

  it('調べ物の提供元（計画 4）: 一覧は { sources: [{ id, label }] }、知らない id の口は 404、ローカル以外は 403', async () => {
    const list = makeRes();
    expect(await handleAiApi(makeReq('GET', '/api/research-sources'), list.res, ctx())).toBe(true);
    expect(list.captured.status).toBe(200);
    const sources = (list.captured.body as { sources: Array<{ id: string; label: string }> }).sources;
    expect(Array.isArray(sources)).toBe(true);
    for (const item of sources) expect(Object.keys(item).sort()).toEqual(['id', 'label']);
    const unknown = makeRes();
    expect(await handleAiApi(makeReq('GET', '/api/research-sources/no-such-source/settings'), unknown.res, ctx())).toBe(true);
    expect(unknown.captured).toEqual({ status: 404, body: { error: '見つかりません' } });
    const other = makeRes();
    expect(await handleAiApi(makeReq('POST', '/api/research-sources'), other.res, ctx())).toBe(true);
    expect(other.captured.status).toBe(404);
    const remote = makeRes(), req = makeReq('GET', '/api/research-sources');
    (req.headers as Record<string, string>).host = 'evil.example.com';
    await handleAiApi(req, remote.res, ctx());
    expect(remote.captured.status).toBe(403);
    // 似た名前の別の道は処理しない。
    expect(await handleAiApi(makeReq('GET', '/api/research-sourcesX'), makeRes().res, ctx())).toBe(false);
  });

  it('Minor 6: 不正な request-target で URL 解析が失敗したら next() へ委譲する（false・500 にしない）', async () => {
    const { res, captured } = makeRes();
    // WHATWG URL が Invalid URL で throw する例（不正な IPv6 リテラル）。
    const result = await handleAiApi(makeReq('GET', 'http://[::1'), res, ctx());
    expect(result).toBe(false);
    expect(captured.status).toBe(0); // レスポンスを一切書いていない（next() に委ねた）
  });
});

describe('readBodySafe の上限（Minor 5）', () => {
  it('JOB_BODY_MAX_BYTES（64 KiB）を超えるボディは 413 を投げる（「未指定」に握り潰さない）', async () => {
    const bigTool = 'a'.repeat(70 * 1024);
    const { res } = makeRes();
    await expect(
      handleAiApi(makeReq('POST', '/api/pty/ensure', { tool: bigTool }), res, ctx()),
    ).rejects.toMatchObject({ status: 413 });
  });
});

describe('GET /api/pty/token', () => {
  it('ptyTokens.issue() の結果を 200 で返す（WebSocket 接続の入口）', async () => {
    vi.spyOn(ptyTokens, 'issue').mockReturnValue('tok-123');
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('GET', '/api/pty/token'), res, ctx());
    expect(captured.status).toBe(200);
    expect(captured.body).toEqual({ token: 'tok-123' });
  });
});

describe('起動の最初の依頼（/api/pty/ensure）', () => {
  const screen = { projectId: 'first-a', projectName: '10月の講義', mode: 'thumbnail', target: null, playheadSec: null, selection: [], materials: '' };
  it('AI タブを開いただけの起動（ensure・switch）では、最初の依頼を渡さない（説明書は見えない起動設定で渡し、今の画面は AI が harness-editor context で読む）', async () => {
    const ensure = vi.spyOn(ptySessions, 'ensure').mockResolvedValue({ ok: true });
    const switchTool = vi.spyOn(ptySessions, 'switchTool').mockResolvedValue({ ok: true, actualTool: 'codex', sessionId: 's', notes: [] });
    await handleAiApi(makeReq('POST', '/api/pty/ensure', { tool: 'claude', focus: { pageId: 'page-first-2', seq: 1, screen } }), makeRes().res, ctx());
    expect(ensure.mock.calls[0]![0].firstPrompt).toBeUndefined();
    await handleAiApi(makeReq('POST', '/api/pty/switch', { tool: 'codex', focus: { pageId: 'page-first-2', seq: 2, screen } }), makeRes().res, ctx());
    expect(switchTool.mock.calls[0]![0].firstPrompt).toBeUndefined();
    aiFocus.release('page-first-2');
  });
  it('purpose=login（ログインのための起動）では最初の依頼を渡さない', async () => {
    const ensure = vi.spyOn(ptySessions, 'ensure').mockResolvedValue({ ok: true });
    const { res } = makeRes();
    await handleAiApi(makeReq('POST', '/api/pty/ensure', { tool: 'claude', purpose: 'login' }), res, ctx());
    expect(ensure.mock.calls[0]![0]).toMatchObject({ purpose: 'login' });
    expect(ensure.mock.calls[0]![0].firstPrompt).toBeUndefined();
  });
  it('待機の口は無くなった', async () => {
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('POST', '/api/pty/waiting'), res, ctx());
    expect(captured.status).toBe(404);
  });
});

describe('GET /api/ai/tools', () => {
  // この試験の機械に本物の agy があっても、試験から起動しない（版の確かめの agy --version も走らせない）。Antigravity だけ「見つからない」にする。
  beforeEach(() => {
    const real = aiToolBin.findTool;
    vi.spyOn(aiToolBin, 'findTool').mockImplementation((tool, opts) => tool.id === 'antigravity' ? Promise.resolve(null) : real(tool, opts));
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('ツール一覧・current・課金検出を返す', async () => {
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('GET', '/api/ai/tools'), res, ctx());
    expect(captured.status).toBe(200);
    const body = captured.body as { tools: { id: string; label: string; installed: boolean }[]; current: string | null };
    expect(body.tools.map((t) => t.id).sort()).toEqual(['antigravity', 'claude', 'codex']);
    // Antigravity は自動導入できない（入っている物だけ使う）。
    expect(body.tools.find((t) => t.id === 'antigravity')).toMatchObject({ label: 'Antigravity', installed: false, installable: false });
    expect(body.tools.find((t) => t.id === 'claude')?.label).toBe('Claude');
    expect(body).toHaveProperty('current');
  });

  it('current は ptySessions.currentTool を反映する（サーバーが正本）', async () => {
    vi.spyOn(ptySessions, 'currentTool').mockReturnValue('codex');
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('GET', '/api/ai/tools'), res, ctx());
    expect((captured.body as { current: string | null }).current).toBe('codex');
  });

  it('採用パス・探索段・4 状態を返す', async () => {
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('GET', '/api/ai/tools'), res, ctx());
    const body = captured.body as { tools: Record<string, unknown>[] };
    for (const tool of body.tools) {
      expect(Object.keys(tool).sort()).toEqual(
        ['id', 'installable', 'installed', 'label', 'path', 'source', 'status', 'versionOk'],
      );
      expect(['ready', 'outdated', 'missing', 'unverified']).toContain(tool.status);
      if (tool.installed) expect(typeof tool.path).toBe('string');
      else expect(tool.path).toBeNull();
    }
  });

  it('I1: recheck=1 のときだけ findTool/checkToolVersion に bypassCache:true を渡す', async () => {
    const loc = { file: '/bin/claude', args: [], path: '/bin/claude', source: 'path' as const };
    const findSpy = vi.spyOn(aiToolBin, 'findTool').mockResolvedValue(loc);
    const verSpy = vi.spyOn(aiToolBin, 'checkToolVersion').mockResolvedValue({ ok: true });
    const { res } = makeRes();
    await handleAiApi(makeReq('GET', '/api/ai/tools?recheck=1'), res, ctx());
    expect(findSpy.mock.calls.length).toBeGreaterThan(0);
    for (const call of findSpy.mock.calls) expect(call[1]?.bypassCache).toBe(true);
    for (const call of verSpy.mock.calls) expect(call[2]?.bypassCache).toBe(true);
  });

  it('I1: recheck 無しでは bypassCache を渡さない', async () => {
    const loc = { file: '/bin/claude', args: [], path: '/bin/claude', source: 'path' as const };
    const findSpy = vi.spyOn(aiToolBin, 'findTool').mockResolvedValue(loc);
    const verSpy = vi.spyOn(aiToolBin, 'checkToolVersion').mockResolvedValue({ ok: true });
    const { res } = makeRes();
    await handleAiApi(makeReq('GET', '/api/ai/tools'), res, ctx());
    expect(findSpy.mock.calls.length).toBeGreaterThan(0);
    for (const call of findSpy.mock.calls) expect(call[1]?.bypassCache).not.toBe(true);
    for (const call of verSpy.mock.calls) expect(call[2]?.bypassCache).not.toBe(true);
  });
});

describe('POST /api/ai/install', () => {
  it('Codex も導入できる（道具ごとの導入の仕事を始める）', async () => {
    const start = vi.spyOn(toolInstallJobs, 'start').mockReturnValue({ ok: true });
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/install', { tool: 'codex' }), res, ctx());
    expect(captured).toEqual({ status: 200, body: { ok: true } });
    expect(start).toHaveBeenCalledWith('codex', editorDir);
  });

  it('tool 省略は既定の AI（Claude）', async () => {
    const start = vi.spyOn(toolInstallJobs, 'start').mockReturnValue({ ok: true });
    const { res } = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/install', {}), res, ctx());
    expect(start).toHaveBeenCalledWith('claude', editorDir);
  });

  it('Antigravity は自動導入の対象外なので 400（導入の仕事を始めない）', async () => {
    const start = vi.spyOn(toolInstallJobs, 'start').mockReturnValue({ ok: true });
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/install', { tool: 'antigravity' }), res, ctx());
    expect(captured.status).toBe(400);
    expect((captured.body as { error: string }).error).toContain('Antigravity は自動導入に対応していません');
    expect(start).not.toHaveBeenCalled();
  });

  it('自動導入の対象外ツールは 400。文言はツールの label を使った一般的な文言で、パッケージ名を含まない', async () => {
    const original = AI_TOOLS.codex.installPackage;
    AI_TOOLS.codex.installPackage = null;
    try {
      const { res, captured } = makeRes();
      await handleAiApi(makeReq('POST', '/api/ai/install', { tool: 'codex' }), res, ctx());
      expect(captured.status).toBe(400);
      const message = String((captured.body as { error: string }).error);
      expect(message).toContain('自動導入');
      expect(message).toContain('Codex');
      expect(message).not.toContain('@openai/codex');
      expect(message).not.toContain('npm i');
    } finally { AI_TOOLS.codex.installPackage = original; }
  });

  it('未知のツールは 400', async () => {
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/install', { tool: 'gemini' }), res, ctx());
    expect(captured.status).toBe(400);
  });

  it('toolInstallJobs.start() の失敗（同じ道具の多重起動中等）は 409', async () => {
    vi.spyOn(toolInstallJobs, 'start').mockReturnValue({ ok: false, error: '導入は既に実行中です' });
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/install', { tool: 'claude' }), res, ctx());
    expect(captured.status).toBe(409);
    expect((captured.body as { error: string }).error).toBe('導入は既に実行中です');
  });
});

describe('GET /api/ai/install/status（今の画面が使う形を保つ）', () => {
  const base = { version: '2.1.300', current: '2.1.250', log: ['a', 'b'] };

  it('調べる・入れる・確かめるは running にまとめる。error は無ければ出さない', async () => {
    for (const phase of ['checking', 'installing', 'verifying'] as const) {
      vi.spyOn(toolInstallJobs, 'status').mockReturnValue({ ...base, phase });
      const { res, captured } = makeRes();
      await handleAiApi(makeReq('GET', '/api/ai/install/status?tool=codex'), res, ctx());
      expect(captured).toEqual({ status: 200, body: { phase: 'running', log: ['a', 'b'] } });
    }
  });

  it('idle・done・failed はそのまま。failed は error を返す', async () => {
    for (const [phase, error] of [['idle', undefined], ['done', undefined], ['failed', '最新版を調べられませんでした。通信を確かめてください']] as const) {
      vi.spyOn(toolInstallJobs, 'status').mockReturnValue({ ...base, phase, ...(error ? { error } : {}) });
      const { res, captured } = makeRes();
      await handleAiApi(makeReq('GET', '/api/ai/install/status?tool=codex'), res, ctx());
      expect(captured.body).toEqual({ phase, log: ['a', 'b'], ...(error ? { error } : {}) });
    }
  });

  it('tool で道具を選ぶ。省略は既定の AI、知らない道具は 400', async () => {
    const status = vi.spyOn(toolInstallJobs, 'status');
    await handleAiApi(makeReq('GET', '/api/ai/install/status?tool=codex'), makeRes().res, ctx());
    await handleAiApi(makeReq('GET', '/api/ai/install/status'), makeRes().res, ctx());
    expect(status.mock.calls.map(c => c[0])).toEqual(['codex', 'claude']);
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('GET', '/api/ai/install/status?tool=gemini'), res, ctx());
    expect(captured.status).toBe(400);
  });

  it('GET /api/ai/tools: Claude と Codex は導入でき（Antigravity はできない）、install は同じ形', async () => {
    vi.spyOn(aiToolBin, 'findTool').mockResolvedValue(null);
    vi.spyOn(toolInstallJobs, 'status').mockReturnValue({ ...base, phase: 'installing' });
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('GET', '/api/ai/tools'), res, ctx());
    const body = captured.body as { tools: Array<{ id: string; installable: boolean }>; install: unknown };
    expect(body.tools.map(t => [t.id, t.installable])).toEqual([['claude', true], ['codex', true], ['antigravity', false]]);
    expect(body.install).toEqual({ phase: 'running', log: ['a', 'b'] });
  });
});

describe('POST /api/pty/ensure', () => {
  it('未知のツールは 400（許可リスト外を spawn 経路へ通さない）', async () => {
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('POST', '/api/pty/ensure', { tool: 'rm -rf /' }), res, ctx());
    expect(captured.status).toBe(400);
  });

  it('tool-mismatch は 409 で actualTool を返す', async () => {
    vi.spyOn(ptySessions, 'ensure').mockResolvedValue({
      ok: false, error: 'busy', code: 'tool-mismatch', actualTool: 'claude',
    });
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('POST', '/api/pty/ensure', { tool: 'codex' }), res, ctx());
    expect(captured.status).toBe(409);
    expect((captured.body as { actualTool: string }).actualTool).toBe('claude');
  });

  it('成功時（200）は actualTool と notes を body に載せ、検証済み tool を ensure へ転送する（Minor 4）', async () => {
    const ensureSpy = vi.spyOn(ptySessions, 'ensure').mockResolvedValue({ ok: true });
    vi.spyOn(ptySessions, 'state').mockReturnValue('running');
    vi.spyOn(ptySessions, 'currentTool').mockReturnValue('codex');
    vi.spyOn(ptySessions, 'notes').mockReturnValue(['注意事項']);

    const { res, captured } = makeRes();
    await handleAiApi(makeReq('POST', '/api/pty/ensure', { tool: 'codex', theme: 'light' }), res, ctx());

    expect(captured.status).toBe(200);
    expect(captured.body).toMatchObject({ ok: true, actualTool: 'codex', notes: ['注意事項'] });
    expect(ensureSpy).toHaveBeenCalledWith(expect.objectContaining({ tool: 'codex', theme: 'light' }));
  });
});

describe('POST /api/pty/switch', () => {
  it('未知のツールは 400', async () => {
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('POST', '/api/pty/switch', { tool: 'nope' }), res, ctx());
    expect(captured.status).toBe(400);
  });

  it('未指定（Minor 1: 「指定してください」）と未対応（「対応していない」）で別文言を返す', async () => {
    const { res: resMissing, captured: missing } = makeRes();
    await handleAiApi(makeReq('POST', '/api/pty/switch', {}), resMissing, ctx());
    expect(missing.status).toBe(400);
    expect((missing.body as { error: string }).error).toContain('指定してください');

    const { res: resUnknown, captured: unknown } = makeRes();
    await handleAiApi(makeReq('POST', '/api/pty/switch', { tool: 'nope' }), resUnknown, ctx());
    expect(unknown.status).toBe(400);
    expect((unknown.body as { error: string }).error).toContain('対応していない');
    expect((unknown.body as { error: string }).error).not.toBe((missing.body as { error: string }).error);
  });

  it('成功時に actualTool と notes を返す', async () => {
    vi.spyOn(ptySessions, 'switchTool').mockResolvedValue({
      ok: true, actualTool: 'codex', sessionId: 'sid-1', notes: ['注意'],
    });
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('POST', '/api/pty/switch', { tool: 'codex', theme: 'light' }), res, ctx());
    expect(captured.status).toBe(200);
    expect(captured.body).toMatchObject({ actualTool: 'codex', notes: ['注意'] });
  });

  it('失敗時は 409', async () => {
    vi.spyOn(ptySessions, 'switchTool').mockResolvedValue({ ok: false, error: '見つかりません', code: 'not-found' });
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('POST', '/api/pty/switch', { tool: 'codex' }), res, ctx());
    expect(captured.status).toBe(409);
  });
});

describe('apiKeyDetected', () => {
  it('全ツールの課金キーの和集合で判定する', () => {
    expect(apiKeyDetected({ ANTHROPIC_API_KEY: 'x' })).toBe(true);
    expect(apiKeyDetected({ OPENAI_API_KEY: 'x' })).toBe(true);
    expect(apiKeyDetected({ CODEX_API_KEY: 'x' })).toBe(true);
    expect(apiKeyDetected({ CLAUDE_CODE_USE_BEDROCK: '1' })).toBe(true);
    expect(apiKeyDetected({ PATH: '/bin' })).toBe(false);
  });

  it('サブスク認証（CODEX_ACCESS_TOKEN）は課金検出に含めない', () => {
    expect(apiKeyDetected({ CODEX_ACCESS_TOKEN: 'tok' })).toBe(false);
  });
});

describe('resolveActualPort', () => {
  it('listen 済みなら実ポートを返す', () => {
    expect(resolveActualPort({ httpServer: { address: () => ({ port: 2112 }) }, config: { server: { port: 2109 } } })).toBe(2112);
  });
  it('listen 前は設定値、それも無ければ 2109', () => {
    expect(resolveActualPort({ httpServer: null, config: { server: { port: 2115 } } })).toBe(2115);
    expect(resolveActualPort({ httpServer: null, config: { server: {} } })).toBe(2109);
  });
  it('httpServer.address() が null（listen 前）なら設定値へフォールバックする', () => {
    expect(
      resolveActualPort({ httpServer: { address: () => null }, config: { server: { port: 2115 } } }),
    ).toBe(2115);
  });
  it('httpServer.address() が文字列（unix ソケット）でも typeof object ガードでフォールバックする', () => {
    expect(
      resolveActualPort({
        httpServer: { address: () => '/tmp/sme.sock' },
        config: { server: { port: 2117 } },
      }),
    ).toBe(2117);
  });
});

/**
 * smeAi() の configureServer 配線そのものを検証する。
 * handleAiApi の単体テストだけでは、configureServer 内で実際に何が登録されるか
 * （close/upgrade ハンドラ・middlewares.use・resolveActualPort 由来の port）は
 * 検証できず、smeAi() を誰も呼ばない場合これらの配線が壊れても全緑になってしまう
 * （外部レビュー Important 1）。偽の Vite server を通してここを直接検証する。
 */
describe('smeAi() の configureServer 配線', () => {
  interface FakeServer {
    httpServer: { on: ReturnType<typeof vi.fn>; address: () => { port: number } | null };
    config: { server: Record<string, unknown> };
    middlewares: { use: ReturnType<typeof vi.fn> };
  }

  function makeFakeServer(): FakeServer {
    return {
      httpServer: { on: vi.fn(), address: () => ({ port: 2222 }) },
      config: { server: {} },
      middlewares: { use: vi.fn() },
    };
  }

  function applyPlugin(fakeServer: FakeServer): void {
    const plugin = smeAi();
    const configureServer = plugin.configureServer as unknown as (server: FakeServer) => void;
    configureServer(fakeServer);
  }

  function getHandler(fakeServer: FakeServer, event: string): (...args: unknown[]) => unknown {
    const call = fakeServer.httpServer.on.mock.calls.find(([e]) => e === event);
    if (!call) throw new Error(`'${event}' ハンドラが登録されていません`);
    return call[1] as (...args: unknown[]) => unknown;
  }

  function getMiddleware(
    fakeServer: FakeServer,
  ): (req: IncomingMessage, res: ServerResponse, next: () => void) => Promise<void> {
    const call = fakeServer.middlewares.use.mock.calls[0];
    if (!call) throw new Error('middlewares.use が呼ばれていません');
    return call[0] as (req: IncomingMessage, res: ServerResponse, next: () => void) => Promise<void>;
  }

  it("'close' ハンドラが toolInstallJobs.killAll と ptySessions.killAll の両方を呼ぶ", () => {
    const killInstall = vi.spyOn(toolInstallJobs, 'killAll').mockImplementation(() => {});
    const killPty = vi.spyOn(ptySessions, 'killAll').mockImplementation(() => {});
    const fakeServer = makeFakeServer();
    applyPlugin(fakeServer);

    const onClose = getHandler(fakeServer, 'close');
    onClose();

    expect(killInstall).toHaveBeenCalledTimes(1);
    expect(killPty).toHaveBeenCalledTimes(1);
  });

  it("'upgrade' に登録される関数は handlePtyUpgrade そのもの", () => {
    const fakeServer = makeFakeServer();
    applyPlugin(fakeServer);
    expect(getHandler(fakeServer, 'upgrade')).toBe(handlePtyUpgrade);
  });

  it('AI の準備の口（/api/setup/*）もこのミドルウェアが受ける。形の違う本文は 400 で、何も始めない', async () => {
    const start = vi.spyOn(toolInstallJobs, 'start');
    const fakeServer = makeFakeServer();
    applyPlugin(fakeServer);
    const middleware = getMiddleware(fakeServer);
    const next = vi.fn();
    const { res, captured } = makeRes();
    await middleware(makeReq('POST', '/api/setup/run', { items: ['gemini'] }), res, next);
    expect(captured.status).toBe(400);
    expect(next).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("'close' ハンドラが Chrome の導入も止める", () => {
    const stop = vi.spyOn(chromeInstallJob, 'stop').mockImplementation(() => {});
    vi.spyOn(toolInstallJobs, 'killAll').mockImplementation(() => {});
    vi.spyOn(ptySessions, 'killAll').mockImplementation(() => {});
    const fakeServer = makeFakeServer();
    applyPlugin(fakeServer);
    getHandler(fakeServer, 'close')();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("'close' ハンドラが待っているログインの命令も止める", () => {
    const killAll = vi.spyOn(loginJobs, 'killAll').mockImplementation(() => {});
    vi.spyOn(chromeInstallJob, 'stop').mockImplementation(() => {});
    vi.spyOn(toolInstallJobs, 'killAll').mockImplementation(() => {});
    vi.spyOn(ptySessions, 'killAll').mockImplementation(() => {});
    const fakeServer = makeFakeServer();
    applyPlugin(fakeServer);
    getHandler(fakeServer, 'close')();
    expect(killAll).toHaveBeenCalledTimes(1);
  });

  describe('更新の見張り（計画 B2c）', () => {
    /** アプリが入れた Claude Code がある管理フォルダ（一時フォルダ）を向け、導入そのものは差し替える。 */
    function arrange(autoUpdate: string) {
      const managed = join(editorDir, 'ai');
      vi.stubEnv('HARNESS_MANAGED_AI_DIR', managed);
      vi.stubEnv('HARNESS_AI_AUTO_UPDATE', autoUpdate);
      writeCurrent(editorDir, 'claude', '2.1.230');
      vi.spyOn(chromeInstallJob, 'stop').mockImplementation(() => {});
      vi.spyOn(loginJobs, 'killAll').mockImplementation(() => {});
      vi.spyOn(toolInstallJobs, 'killAll').mockImplementation(() => {});
      vi.spyOn(ptySessions, 'killAll').mockImplementation(() => {});
      return vi.spyOn(toolInstallJobs, 'start').mockImplementation(() => ({ ok: true }));
    }
    afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

    it('サーバーの起動の 60 秒後に、アプリが入れた道具の確認を始める', () => {
      vi.useFakeTimers();
      const start = arrange('1');
      applyPlugin(makeFakeServer());
      vi.advanceTimersByTime(59_999);
      expect(start).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(start).toHaveBeenCalledTimes(1);
      expect(start.mock.calls[0]?.[0]).toBe('claude');
    });

    it("'close' ハンドラが見張りを止める", () => {
      vi.useFakeTimers();
      const start = arrange('1');
      const fakeServer = makeFakeServer();
      applyPlugin(fakeServer);
      getHandler(fakeServer, 'close')();
      vi.advanceTimersByTime(3 * 24 * 60 * 60 * 1000);
      expect(start).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('試験の共通の設定（HARNESS_AI_AUTO_UPDATE=0）では、タイマーも作らない', () => {
      vi.useFakeTimers();
      const start = arrange('0');
      applyPlugin(makeFakeServer());
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(3 * 24 * 60 * 60 * 1000);
      expect(start).not.toHaveBeenCalled();
    });
  });

  it('試験の共通の設定は、更新の見張りを止めている（短く起動するサーバーが通信を始めない）', () => {
    expect(process.env.HARNESS_AI_AUTO_UPDATE).toBe('0');
  });

  it('middlewares.use のミドルウェアは無関係パスで next() を呼ぶ', async () => {
    const fakeServer = makeFakeServer();
    applyPlugin(fakeServer);
    const middleware = getMiddleware(fakeServer);

    const next = vi.fn();
    const { res } = makeRes();
    await middleware(makeReq('GET', '/api/projects'), res, next);

    expect(next).toHaveBeenCalledTimes(1);
  });

  it('/api/pty/ensure は resolveActualPort 由来の port（2222）で ptySessions.ensure を呼ぶ', async () => {
    const ensureSpy = vi.spyOn(ptySessions, 'ensure').mockResolvedValue({ ok: true });
    vi.spyOn(ptySessions, 'state').mockReturnValue('running');
    vi.spyOn(ptySessions, 'currentTool').mockReturnValue('claude');
    vi.spyOn(ptySessions, 'notes').mockReturnValue([]);

    const fakeServer = makeFakeServer();
    applyPlugin(fakeServer);
    const middleware = getMiddleware(fakeServer);

    const next = vi.fn();
    const { res, captured } = makeRes();
    await middleware(makeReq('POST', '/api/pty/ensure', { tool: 'claude' }), res, next);

    expect(captured.status).toBe(200);
    expect(ensureSpy).toHaveBeenCalledWith(expect.objectContaining({ port: 2222 }));
    expect(next).not.toHaveBeenCalled();
  });

  /**
   * readBodySafe が意図的に re-throw する 413（ボディ超過）を、レスポンスへ変換するのは
   * configureServer の catch 1箇所のみ（handleAiApi 自体は reject する）。この catch を
   * 誰かが外すと unhandled rejection になり応答が返らず接続がハングする（aiPlugin.ts の
   * コメントが警告する事故そのもの）。handleAiApi の reject を確認するだけのテストでは
   * catch 側の配線が壊れても検出できないため、ここでは実際にミドルウェアを経由させる。
   */
  it('413（ボディ超過）は catch がレスポンスへ変換し next() を呼ばない', async () => {
    const fakeServer = makeFakeServer();
    applyPlugin(fakeServer);
    const middleware = getMiddleware(fakeServer);

    const next = vi.fn();
    const { res, captured } = makeRes();
    const bigTool = 'a'.repeat(70 * 1024);
    await middleware(makeReq('POST', '/api/pty/ensure', { tool: bigTool }), res, next);

    expect(captured.status).toBe(413);
    expect(next).not.toHaveBeenCalled();
  });
});

describe('POST /api/pty/attachment（ブラウザ版のターミナルへのドロップ）', () => {
  const upload = (url: string, bytes: Buffer, headers: Record<string, string> = {}): IncomingMessage =>
    Object.assign(Readable.from([bytes]), {
      method: 'POST', url,
      headers: { host: '127.0.0.1:2109', origin: 'http://127.0.0.1:2109', 'sec-fetch-site': 'same-origin', ...headers },
    }) as unknown as IncomingMessage;

  it('中身を一時フォルダへ元の名前で保存し、その絶対パスを返す', async () => {
    const { res, captured } = makeRes();
    const name = 'スイング 画像(1).png';
    await handleAiApi(upload(`/api/pty/attachment?${new URLSearchParams({ name })}`, Buffer.from('PNGDATA')), res, ctx());
    expect(captured.status).toBe(200);
    const path = (captured.body as { path: string }).path;
    try {
      expect(isAbsolute(path)).toBe(true);
      expect(basename(path)).toBe(name);
      expect(dirname(dirname(path))).toBe(terminalAttachmentRoot());
      expect(readFileSync(path, 'utf8')).toBe('PNGDATA');
    } finally { rmSync(dirname(path), { recursive: true, force: true }); }
  });

  it('名前に含まれるフォルダ区切りは捨て、保存先の外へ出さない', async () => {
    const { res, captured } = makeRes();
    await handleAiApi(upload(`/api/pty/attachment?${new URLSearchParams({ name: '../../evil/../x.png' })}`, Buffer.from('a')), res, ctx());
    const path = (captured.body as { path: string }).path;
    try {
      expect(basename(path)).toBe('x.png');
      expect(dirname(dirname(path))).toBe(terminalAttachmentRoot());
    } finally { rmSync(dirname(path), { recursive: true, force: true }); }
  });

  it('ローカル以外からの送信は 403（保存しない）', async () => {
    const { res, captured } = makeRes();
    await handleAiApi(upload('/api/pty/attachment?name=a.png', Buffer.from('a'), { origin: 'https://evil.example' }), res, ctx());
    expect(captured.status).toBe(403);
  });
});

describe('safeAttachmentName', () => {
  it('空・区切りだけ・制御文字は既定名や除去で安全な 1 階層の名前にする', () => {
    expect(safeAttachmentName(null)).toBe('file');
    expect(safeAttachmentName('..')).toBe('file');
    expect(safeAttachmentName('a\u0000b\nc.png')).toBe('abc.png');
    expect(safeAttachmentName('C:\\Media\\clip.mov')).toBe('clip.mov');
  });
  it('長すぎる名前は拡張子を残して切り詰める', () => {
    const long = 'a'.repeat(300) + '.mov';
    const safe = safeAttachmentName(long);
    expect(safe.length).toBe(120);
    expect(safe.endsWith('.mov')).toBe(true);
  });
  it('日本語の名前は UTF-8 のバイト数で切り詰める（Linux の 255 バイト上限を超えない）', () => {
    const safe = safeAttachmentName('あ'.repeat(116) + '.mov');
    expect(Buffer.byteLength(safe)).toBeLessThanOrEqual(200);
    expect(safe.endsWith('.mov')).toBe(true);
    expect(safe.startsWith('あ')).toBe(true);
    // 文字の途中で切らない（壊れた UTF-8 を作らない）。
    expect(safe).not.toContain('\uFFFD');
  });
});

describe('/api/ai/focus（画面の状況）', () => {
  const screen = { projectId: 'focus-a', projectName: '案件A', mode: 'video', target: { kind: 'video', editorSessionId: 'w-a' },
    playheadSec: 1.5, selection: [], materials: '' };
  it('報告を受けて主画面かどうかを返し、GET で台帳の見え方を返す', async () => {
    aiFocus.claim({ pageId: 'page-focus-1', seq: 1, screen });
    const posted = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/focus', { pageId: 'page-focus-1', seq: 2, screen: { ...screen, mode: 'thumbnail', target: null } }), posted.res, ctx());
    expect(posted.captured).toEqual({ status: 200, body: { primary: true } });
    const read = makeRes();
    await handleAiApi(makeReq('GET', '/api/ai/focus'), read.res, ctx());
    expect(read.captured.status).toBe(200);
    expect((read.captured.body as { primary: { screen: { mode: string } } }).primary.screen.mode).toBe('thumbnail');
    aiFocus.release('page-focus-1');
  });
  it('形の違う報告は 400', async () => {
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/focus', { pageId: 'page-focus-2', seq: 1, screen: { projectId: 'x' } }), res, ctx());
    expect(captured).toEqual({ status: 400, body: { error: '画面の状況の形が正しくありません' } });
  });
  it('release でその画面を忘れる（主画面なら主画面も無くなる）', async () => {
    aiFocus.claim({ pageId: 'page-focus-3', seq: 1, screen });
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/focus/release', { pageId: 'page-focus-3' }), res, ctx());
    expect(captured).toEqual({ status: 200, body: { ok: true } });
    expect(aiFocus.primary()).toBeNull();
  });
});

describe('AI タブを開いた画面を主画面にする（/api/pty/ensure・/api/pty/switch）', () => {
  const screen = { projectId: 'claim-a', projectName: '案件A', mode: 'slides', target: null, playheadSec: null, selection: [], materials: '' };
  it('ensure の本文の focus で主画面を登録する', async () => {
    vi.spyOn(ptySessions, 'ensure').mockResolvedValue({ ok: true });
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('POST', '/api/pty/ensure', { tool: 'claude', theme: 'dark', focus: { pageId: 'page-claim-1', seq: 1, screen } }), res, ctx());
    expect(captured.status).toBe(200);
    expect(aiFocus.primary()).toMatchObject({ pageId: 'page-claim-1', screen: { projectId: 'claim-a', mode: 'slides' } });
    aiFocus.release('page-claim-1');
  });
  it('switch でも登録する。形の違う focus は無視して起動は続ける', async () => {
    vi.spyOn(ptySessions, 'switchTool').mockResolvedValue({ ok: true, actualTool: 'codex', sessionId: 's', notes: [] });
    const bad = makeRes();
    await handleAiApi(makeReq('POST', '/api/pty/switch', { tool: 'codex', focus: { pageId: 'x' } }), bad.res, ctx());
    expect(bad.captured.status).toBe(200);
    const good = makeRes();
    await handleAiApi(makeReq('POST', '/api/pty/switch', { tool: 'codex', focus: { pageId: 'page-claim-2', seq: 1, screen } }), good.res, ctx());
    expect(aiFocus.primary()?.pageId).toBe('page-claim-2');
    aiFocus.release('page-claim-2');
  });
});

/**
 * 届けてよい状態（Claude・入力待ち・入力欄が空）にする。画面のボタンの依頼は、この時だけ貼って送信まで行う（設計 3.3）。
 * 前の試験の貼ったままの依頼が「入力欄に書きかけ」に数えられないよう、送信待ちの依頼は先に片付ける。
 */
function readyClaude(sessionId: string) {
  instructionInbox.failPasted();
  vi.spyOn(ptySessions, 'state').mockReturnValue('running');
  vi.spyOn(ptySessions, 'currentTool').mockReturnValue('claude');
  vi.spyOn(ptySessions, 'sessionId').mockReturnValue(sessionId);
  vi.spyOn(ptySessions, 'write').mockImplementation(() => {});
  aiAgentState.started(sessionId, false, true);
  aiAgentState.receive(sessionId, 'SessionStart', { source: 'startup' });
}

describe('ボタンの依頼（/api/ai/requests）と在席（/api/ai/presence）', () => {
  // 同じ requestId の再送は受付時刻も同じ（画面は作った時の値を送り直す）。呼ぶたびに Date.now() だとミリ秒の境目で 409 になる。
  const requestCreatedAt = Date.now();
  const body = (projectId: string, requestId?: string) => ({ projectId, text: 'スライド: 構成案を作って', context: { frame: 0, timeSec: 0, selection: null },
    ...(requestId ? { requestId, requestCreatedAt } : {}) });
  beforeEach(() => { aiRequests.startGeneration('sid-button'); });
  it('依頼文は読み替えず、頭に案件の名前と ID、末尾に依頼の番号を付けてそのまま貼る', async () => {
    readyClaude('sid-button');
    const paste = vi.spyOn(ptySessions, 'paste').mockReturnValue({ ok: true });
    const text = 'harness-editor slides read で読み、終わったら harness-editor report で返す';
    const request = (projectId: string) => ({ projectId, text, context: { frame: 0, timeSec: 0, selection: null } });
    const result = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/requests', request('req-word-cli')), result.res, ctx());
    const record = result.captured.body as { id: string };
    expect(paste.mock.calls.at(-1)![0]).toBe(`【案件「req-word-cli」（ID: req-word-cli）】${text}（依頼 #${record.id.replace('inst-', '')}）`);
  });
  it('ボタンの依頼は、受け箱と同じ番号で依頼の台帳にも作る（その番号で書ける）。名前とモードは同じ案件の主画面から取る', async () => {
    readyClaude('sid-button');
    const paste = vi.spyOn(ptySessions, 'paste').mockReturnValue({ ok: true });
    aiFocus.claim({ pageId: 'page-button', seq: 1, screen: { projectId: 'req-ledger', projectName: '講義の台本', mode: 'slides', target: null, playheadSec: null, selection: [], materials: '' } });
    try {
      const result = makeRes();
      await handleAiApi(makeReq('POST', '/api/ai/requests', body('req-ledger')), result.res, ctx());
      const record = result.captured.body as { id: string };
      expect(aiRequests.get(record.id)).toMatchObject({ id: record.id, projectId: 'req-ledger', projectName: '講義の台本', mode: 'slides', source: 'button', state: 'open', generation: 'sid-button' });
      expect(aiRequests.checkWrite(record.id, 'req-ledger')).toMatchObject({ id: record.id });
      expect(paste.mock.calls.at(-1)![0]).toContain('【案件「講義の台本」（ID: req-ledger）】');
    } finally { aiFocus.release('page-button'); }
  });
  it('貼れなかったボタンの依頼は、台帳でも閉じる（その番号では書けない）', async () => {
    readyClaude('sid-button');
    vi.spyOn(ptySessions, 'paste').mockReturnValue({ ok: false, error: '端末がありません' });
    const result = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/requests', body('req-paste-fail')), result.res, ctx());
    expect(result.captured.status).toBe(409);
    const record = instructionInbox.list('req-paste-fail')[0]!;
    expect(aiRequests.get(record.id)).toMatchObject({ projectId: 'req-paste-fail', state: 'cancelled' });
  });
  it('記録を作って入力欄に入れ、記録（届け方の状態つき）を返す。同じ requestId は入れ直さない', async () => {
    readyClaude('sid-button');
    const paste = vi.spyOn(ptySessions, 'paste').mockReturnValue({ ok: true });
    const first = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/requests', body('req-a', 'request-a000000000000001')), first.res, ctx());
    expect(first.captured.status).toBe(200);
    const record = first.captured.body as { id: string; status: string; delivery?: unknown };
    expect(record.status).toBe('pending');
    expect(record.delivery).toEqual({ state: 'delivered', reason: null, submitted: false });
    expect(paste).toHaveBeenCalledWith(`【案件「req-a」（ID: req-a）】スライド: 構成案を作って（依頼 #${record.id.replace('inst-', '')}）`);
    const again = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/requests', body('req-a', 'request-a000000000000001')), again.res, ctx());
    expect((again.captured.body as { id: string }).id).toBe(record.id);
    expect(paste).toHaveBeenCalledTimes(1);
  });
  it('端末が起動していなければ 409 で、記録も作らない', async () => {
    vi.spyOn(ptySessions, 'state').mockReturnValue('idle');
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/requests', body('req-b')), res, ctx());
    expect(captured).toMatchObject({ status: 409, body: { code: 'AI_NOT_RUNNING' } });
    expect(instructionInbox.list('req-b')).toEqual([]);
  });
});

describe('ボタンの依頼の届け方（設計 3.3。受け箱で待たせ、届けてよい時だけ貼って送信まで）', () => {
  const TOKEN = 'c'.repeat(64);
  const requestCreatedAt = Date.now();
  const body = (projectId: string, requestId: string) => ({ projectId, text: '冒頭を詰めて', context: { frame: 0, timeSec: 0, selection: null }, requestId, requestCreatedAt });
  const post = async (path: string, payload: unknown, token?: string) => {
    const req = makeReq('POST', path, payload);
    if (token) (req.headers as Record<string, string>)['x-sme-ai-hook-token'] = token;
    const { res, captured } = makeRes(); await handleAiApi(req, res, ctx()); return captured;
  };
  afterEach(() => { vi.useRealTimers(); });
  it('確認の画面が出ている間は貼らずに待たせ、理由を返す。閉じた知らせ（フック）の後に貼って Enter まで送る', async () => {
    vi.useFakeTimers();
    readyClaude('sid-deliver');
    aiRequests.startGeneration('sid-deliver');
    vi.spyOn(ptySessions, 'verifyHook').mockImplementation(token => token === TOKEN ? 'sid-deliver' : null);
    vi.spyOn(editNoteRequests, 'onAgentEvent').mockImplementation(() => {});
    const paste = vi.spyOn(ptySessions, 'paste').mockImplementation(() => { aiAgentState.noteInput(); return { ok: true }; });
    const write = vi.spyOn(ptySessions, 'write').mockImplementation(() => {});
    await post('/api/ai/hooks', { event: 'PermissionRequest', payload: {} }, TOKEN);
    const queued = await post('/api/ai/requests', body('deliver-a', 'deliver-a000000000000001'));
    expect(queued).toMatchObject({ status: 200, body: { status: 'pending', delivery: { state: 'waiting', reason: 'permission', submitted: false } } });
    expect(paste).not.toHaveBeenCalled();
    await post('/api/ai/hooks', { event: 'Stop', payload: {} }, TOKEN);
    expect(paste).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(400);
    expect(write).toHaveBeenCalledWith('\r');
    const id = (queued.body as { id: string }).id;
    expect(instructionInbox.list('deliver-a').find(record => record.id === id)).toMatchObject({ status: 'processing', delivery: { submitted: true } });
    // 同じ依頼は 2 回届けない（次の知らせでも貼らない）。
    await post('/api/ai/hooks', { event: 'Stop', payload: {} }, TOKEN);
    expect(paste).toHaveBeenCalledTimes(1);
  });
  it('「今すぐ届ける」: Codex の前の依頼待ちを飛ばして届ける。待っていない依頼は 404、形が違えば 400', async () => {
    readyClaude('sid-codex');
    vi.spyOn(ptySessions, 'currentTool').mockReturnValue('codex');
    aiAgentState.started('sid-codex', false, false);
    aiRequests.startGeneration('sid-codex');
    aiRequests.create({ id: 'r-codexopen', projectId: 'deliver-b', projectName: 'B', mode: 'video', source: 'terminal' });
    const paste = vi.spyOn(ptySessions, 'paste').mockReturnValue({ ok: true });
    const queued = await post('/api/ai/requests', body('deliver-b', 'deliver-b000000000000001'));
    expect(queued.body).toMatchObject({ delivery: { state: 'waiting', reason: 'previous' } });
    expect(paste).not.toHaveBeenCalled();
    const id = (queued.body as { id: string }).id;
    const forced = await post('/api/ai/requests/deliver', { id, projectId: 'deliver-b' });
    expect(forced).toMatchObject({ status: 200, body: { ok: true, record: { id, delivery: { state: 'delivered' } } } });
    expect(paste).toHaveBeenCalledTimes(1);
    expect(await post('/api/ai/requests/deliver', { id, projectId: 'deliver-b' })).toMatchObject({ status: 404, body: { code: 'NOT_WAITING' } });
    expect((await post('/api/ai/requests/deliver', {})).status).toBe(400);
  });
});

describe('在席: harness-editor コマンド', () => {
  it('起動の後に harness-editor コマンドが来て初めて called・connected（起動より前の呼び出しは数えない）', async () => {
    resetCliSeen();
    vi.spyOn(ptySessions, 'state').mockReturnValue('running');
    vi.spyOn(ptySessions, 'startedAt').mockReturnValue(5_000);
    const before = makeRes();
    await handleAiApi(makeReq('GET', '/api/ai/presence'), before.res, ctx());
    expect(before.captured.body).toMatchObject({ terminal: 'running', called: false, connected: false, focus: { primary: null } });
    noteCliSeen(4_000);
    const old = makeRes();
    await handleAiApi(makeReq('GET', '/api/ai/presence'), old.res, ctx());
    expect(old.captured.body).toMatchObject({ called: false, connected: false });
    noteCliSeen(6_000);
    const after = makeRes();
    await handleAiApi(makeReq('GET', '/api/ai/presence'), after.res, ctx());
    expect(after.captured.body).toMatchObject({ called: true, connected: true });
    resetCliSeen();
  });
});

describe('在席: 端末を開いた直後の試し打ち', () => {
  const presence = async () => { const out = makeRes(); await handleAiApi(makeReq('GET', '/api/ai/presence'), out.res, ctx()); return out.captured.body as Record<string, unknown>; };
  it('今の端末の試し打ちが通っていれば、AI がまだ何も呼んでいなくても connected', async () => {
    resetCliSeen(); resetCliSelfCheck();
    vi.spyOn(ptySessions, 'state').mockReturnValue('running');
    vi.spyOn(ptySessions, 'startedAt').mockReturnValue(5_000);
    vi.spyOn(ptySessions, 'sessionId').mockReturnValue('sid-now');
    expect(await presence()).toMatchObject({ connected: false, called: false, cliCheck: null });
    await runCliSelfCheck('sid-now', {}, async () => ({ code: 0, output: '' }));
    expect(await presence()).toMatchObject({ connected: true, called: false, cliCheck: { state: 'ok', message: null } });
    resetCliSelfCheck();
  });
  it('試し打ちが落ちたら connected にせず、理由を返す。別の端末の結果は数えない', async () => {
    resetCliSeen(); resetCliSelfCheck();
    vi.spyOn(ptySessions, 'state').mockReturnValue('running');
    vi.spyOn(ptySessions, 'startedAt').mockReturnValue(5_000);
    vi.spyOn(ptySessions, 'sessionId').mockReturnValue('sid-now');
    await runCliSelfCheck('sid-now', {}, async () => ({ code: 1, output: 'harness-editor が見つかりません' }));
    expect(await presence()).toMatchObject({ connected: false, cliCheck: { state: 'failed', message: 'harness-editor が見つかりません' } });
    await runCliSelfCheck('sid-other', {}, async () => ({ code: 0, output: '' }));
    expect(await presence()).toMatchObject({ connected: false, cliCheck: null });
    resetCliSelfCheck();
  });
});

describe('サムネの AI のボタンの依頼（/api/ai/thumbnail-requests）', () => {
  const requestCreatedAt = Date.now();
  const post = (over: Record<string, unknown> = {}) => ({ projectId: 'thumb-wire', kind: 'new', pageId: null, cutout: 'auto', note: '配線の確認',
    requestId: 'thumbwire-0000000000000001', requestCreatedAt, ...over });
  it('形が違えば 400。AI が起動していなければ 409。id の無い照会は 400、知らない案件の照会は 404', async () => {
    vi.stubEnv('HARNESS_PROJECT_ROOT', editorDir);
    vi.spyOn(ptySessions, 'state').mockReturnValue('idle');
    const bad = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/thumbnail-requests', { projectId: 'x' }), bad.res, ctx());
    expect(bad.captured).toMatchObject({ status: 400, body: { code: 'INVALID_INPUT' } });
    const idle = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/thumbnail-requests', post()), idle.res, ctx());
    expect(idle.captured).toMatchObject({ status: 409, body: { code: 'AI_NOT_RUNNING' } });
    const noId = makeRes();
    await handleAiApi(makeReq('GET', '/api/ai/thumbnail-requests'), noId.res, ctx());
    expect(noId.captured.status).toBe(400);
    const unknown = makeRes();
    await handleAiApi(makeReq('GET', '/api/ai/thumbnail-requests?id=no-such-project'), unknown.res, ctx());
    expect(unknown.captured.status).toBe(404);
    vi.unstubAllEnvs();
  });
  it('案件のあるサムネで押すと依頼番号つきで貼り、照会が送信待ちを返す。同じ requestId は貼り直さない', async () => {
    aiRequests.startGeneration('sid-thumb');
    vi.stubEnv('HARNESS_PROJECT_ROOT', editorDir);
    readyClaude('sid-thumb');
    const paste = vi.spyOn(ptySessions, 'paste').mockReturnValue({ ok: true });
    const directory = join(editorDir, 'thumb-wire');
    mkdirSync(directory);
    new SequenceStore(directory).save({ expectedSavedRevision: null, executionId: 'v', document: { schemaVersion: 2, id: 'thumb-wire', name: 'thumb-wire', revision: 0, fps: { num: 30, den: 1 },
      resolution: { width: 1920, height: 1080 }, sequenceEndFrame: 30, background: '#000000', assets: [], tracks: [], clips: [], transitions: [], transcripts: [], ducking: { enabled: false, strength: 'mid' } } });
    thumbnailService.create(directory, 'c-wire');
    const first = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/thumbnail-requests', post()), first.res, ctx());
    expect(first.captured).toMatchObject({ status: 200, body: { status: 'pending', label: '送信待ち（AI タブで Enter）', request: { route: 'button', kind: 'new' } } });
    const requestId = (first.captured.body as { request: { requestId: string } }).request.requestId;
    expect(paste).toHaveBeenCalledWith(`【案件「thumb-wire」（ID: thumb-wire）】サムネ: 新しい案を作って（切り抜き: AI に任せる）配線の確認（依頼 #${requestId.replace('inst-', '')}）`);
    // サムネのボタンの依頼も、同じ番号で台帳に作る（モードはサムネ）。
    expect(aiRequests.get(requestId)).toMatchObject({ projectId: 'thumb-wire', mode: 'thumbnail', source: 'button', state: 'open' });
    const again = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/thumbnail-requests', post()), again.res, ctx());
    expect(paste).toHaveBeenCalledTimes(1);
    const read = makeRes();
    await handleAiApi(makeReq('GET', '/api/ai/thumbnail-requests?id=thumb-wire'), read.res, ctx());
    expect(read.captured).toMatchObject({ status: 200, body: { status: 'pending', request: { requestId } } });
    vi.unstubAllEnvs();
  });
});

describe('GET /api/ai/login', () => {
  it('ツールのログイン状態を返す。知らないツールは 400', async () => {
    vi.spyOn(aiLogin, 'aiLoginState').mockResolvedValue('missing');
    const ok = makeRes();
    await handleAiApi(makeReq('GET', '/api/ai/login?tool=codex'), ok.res, ctx());
    expect(ok.captured).toEqual({ status: 200, body: { state: 'missing' } });
    const bad = makeRes();
    await handleAiApi(makeReq('GET', '/api/ai/login?tool=gemini'), bad.res, ctx());
    expect(bad.captured.status).toBe(400);
  });
});

describe('/api/ai/hooks（AI の状態の知らせ）', () => {
  const TOKEN = 'a'.repeat(64);
  const hookReq = (body: unknown, token?: string) => {
    const req = makeReq('POST', '/api/ai/hooks', body);
    if (token !== undefined) (req.headers as Record<string, string>)['x-sme-ai-hook-token'] = token;
    return req;
  };
  afterEach(() => { aiAgentState.exited(); });
  it('合言葉が無い・違う知らせは 403 で断り、状態を変えない', async () => {
    vi.spyOn(ptySessions, 'verifyHook').mockImplementation(token => token === TOKEN ? 'sid-1' : null);
    aiAgentState.started('sid-1', true, true);
    for (const req of [hookReq({ event: 'Stop', payload: {} }), hookReq({ event: 'Stop', payload: {} }, 'b'.repeat(64))]) {
      const { res, captured } = makeRes();
      await handleAiApi(req, res, ctx());
      expect(captured.status).toBe(403);
    }
    expect(aiAgentState.knownPhase('sid-1')).toBeNull();
  });
  it('起動中の世代の合言葉なら、その端末のセッションの状態にする。知らない事象は 400', async () => {
    vi.spyOn(ptySessions, 'verifyHook').mockImplementation(token => token === TOKEN ? 'sid-1' : null);
    aiAgentState.started('sid-1', true, true);
    const ok = makeRes();
    await handleAiApi(hookReq({ event: 'Stop', payload: {} }, TOKEN), ok.res, ctx());
    expect(ok.captured).toEqual({ status: 200, body: { ok: true, phase: 'idle' } });
    expect(aiAgentState.knownPhase('sid-1')).toBe('idle');
    const permission = makeRes();
    await handleAiApi(hookReq({ event: 'PermissionRequest', payload: { tool_name: 'Bash' } }, TOKEN), permission.res, ctx());
    expect(permission.captured).toEqual({ status: 200, body: { ok: true, phase: 'permission' } });
    const bad = makeRes();
    await handleAiApi(hookReq({ event: 'PreToolUse', payload: {} }, TOKEN), bad.res, ctx());
    expect(bad.captured.status).toBe(400);
  });
  describe('送信のフックで端末からの依頼を作る（設計 3.1）', () => {
    const screen = (projectId: string) => ({ projectId, projectName: `講義-${projectId}`, mode: 'video' as const, target: null, playheadSec: null, selection: [], materials: '' });
    let seq = 0;
    beforeEach(() => {
      vi.spyOn(ptySessions, 'verifyHook').mockImplementation(token => token === TOKEN ? 'sid-hook' : null);
      vi.spyOn(editNoteRequests, 'onAgentEvent').mockImplementation(() => {});
      aiAgentState.started('sid-hook', false, true);
      aiRequests.startGeneration('sid-hook');
    });
    afterEach(() => { aiFocus.release('page-hook'); });
    const send = async (body: unknown) => { const { res, captured } = makeRes(); await handleAiApi(hookReq(body, TOKEN), res, ctx()); return captured; };
    it('印の無い入力（端末に直接打った依頼）は、今の主画面の案件で依頼を作り、番号・案件・モードを文脈で返す', async () => {
      aiFocus.claim({ pageId: 'page-hook', seq: ++seq, screen: screen('hook-a') });
      const before = aiRequests.list().length;
      const captured = await send({ event: 'UserPromptSubmit', payload: {}, pasted: false });
      const created = aiRequests.list()[0]!;
      expect(aiRequests.list()).toHaveLength(before + 1);
      expect(created).toMatchObject({ projectId: 'hook-a', projectName: '講義-hook-a', mode: 'video', source: 'terminal', generation: 'sid-hook', state: 'open', handed: true });
      expect(captured.status).toBe(200);
      const context = (captured.body as { context: string }).context;
      for (const word of [created.id, '講義-hook-a', 'hook-a', '動画', `--request ${created.id}`, `harness-editor report --id ${created.id}`]) expect(context).toContain(word);
    });
    it('ボタンの依頼の印がある入力・印の分からない知らせは依頼を作らず、文脈も返さない', async () => {
      aiFocus.claim({ pageId: 'page-hook', seq: ++seq, screen: screen('hook-b') });
      const before = aiRequests.list().length;
      for (const body of [{ event: 'UserPromptSubmit', payload: {}, pasted: true }, { event: 'UserPromptSubmit', payload: {} }, { event: 'Stop', payload: {}, pasted: false }]) {
        const captured = await send(body);
        expect(captured.status).toBe(200);
        expect(captured.body).not.toHaveProperty('context');
      }
      expect(aiRequests.list()).toHaveLength(before);
    });
    it('主画面が無い・ホームの時は依頼を作らず、その事を文脈で返す（推測で案件を決めない）', async () => {
      const before = aiRequests.list().length;
      const none = await send({ event: 'UserPromptSubmit', payload: {}, pasted: false });
      expect((none.body as { context: string }).context).toContain('依頼の番号がありません');
      aiFocus.claim({ pageId: 'page-hook', seq: ++seq, screen: null });
      const home = await send({ event: 'UserPromptSubmit', payload: {}, pasted: false });
      expect((home.body as { context: string }).context).toContain('依頼の番号がありません');
      expect(aiRequests.list()).toHaveLength(before);
    });
  });
});

describe('編集指示の依頼の口', () => {
  const VIEW = { id: 'enr-1', projectId: 'p1', state: 'sent' as const, action: 'submitted' as const, reason: 'idle' as const, message: 'AI に依頼しました。AI が直し始めます', noteIds: ['note-a'], remaining: 1 };
  const body = { projectId: 'p1', editNotes: { sessionId: 's1', expectedRevision: 3, noteIds: ['note-a'] }, theme: 'light' };
  it('部品のない版では指示の照会・取消・投稿を 404 にし、通常依頼に読み替えない', async () => {
    notesAvailable.value = false;
    try {
      const create = vi.spyOn(editNoteRequests,'create');
      const enqueue = vi.spyOn(instructionInbox,'enqueuePasted');
      for (const request of [makeReq('GET','/api/ai/edit-note-requests?id=p1'),makeReq('POST','/api/ai/edit-note-requests/cancel',{}),makeReq('POST','/api/ai/requests',body)]) {
        const {res,captured} = makeRes();
        await handleAiApi(request,res,ctx());
        expect(captured.status).toBe(404);
        expect(captured.body).toMatchObject({ code: 'EDIT_NOTES_UNAVAILABLE' });
      }
      expect(create).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
    } finally { notesAvailable.value = true; }
  });
  it.skipIf(!editNotesAvailable())('editNotes を付けた /api/ai/requests は依頼の固定と送り方へ回し、実際にしたことを返す', async () => {
    const create = vi.spyOn(editNoteRequests, 'create').mockResolvedValue({ request: VIEW, session: { sessionId: 's1' } as never });
    const { res, captured } = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/requests', body), res, ctx());
    expect(captured.status).toBe(200);
    expect(create).toHaveBeenCalledWith({ projectId: 'p1', sessionId: 's1', expectedRevision: 3, noteIds: ['note-a'], theme: 'light', tool: 'claude' },
      expect.objectContaining({ port: 2109 }));
    expect((captured.body as { request: { action: string } }).request.action).toBe('submitted');
  });
  it.skipIf(!editNotesAvailable())('断った理由はコードつきで返し、形の違う本文は 400 にする', async () => {
    vi.spyOn(editNoteRequests, 'create').mockRejectedValue(new HttpError(409, '書きかけがあります', { reason: 'AI_INPUT_DRAFT' }));
    const refused = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/requests', body), refused.res, ctx());
    expect(refused.captured).toEqual({ status: 409, body: { error: '書きかけがあります', code: 'AI_INPUT_DRAFT' } });
    const bad = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/requests', { ...body, editNotes: { noteIds: [] } }), bad.res, ctx());
    expect(bad.captured.status).toBe(400);
  });
  it.skipIf(!editNotesAvailable())('状態の照会と取り消しの口', async () => {
    vi.spyOn(editNoteRequests, 'view').mockReturnValue(VIEW);
    const cancel = vi.spyOn(editNoteRequests, 'cancel').mockReturnValue({ session: { sessionId: 's1' } as never });
    const read = makeRes();
    await handleAiApi(makeReq('GET', '/api/ai/edit-note-requests?id=p1'), read.res, ctx());
    expect(read.captured).toEqual({ status: 200, body: { request: VIEW } });
    const cancelled = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/edit-note-requests/cancel', { projectId: 'p1', requestId: 'enr-1', sessionId: 's1', expectedRevision: 4 }), cancelled.res, ctx());
    expect(cancelled.captured.status).toBe(200);
    expect(cancel).toHaveBeenCalledWith({ projectId: 'p1', requestId: 'enr-1', sessionId: 's1', expectedRevision: 4 });
  });
  it('hooks の知らせを受けたら保留の依頼を確かめ直す。合言葉の違う知らせでは確かめ直さない', async () => {
    const onAgentEvent = vi.spyOn(editNoteRequests, 'onAgentEvent').mockImplementation(() => {});
    vi.spyOn(ptySessions, 'verifyHook').mockImplementation(token => token === 'a'.repeat(64) ? 'sid-1' : null);
    aiAgentState.started('sid-1', true, true);
    try {
      for (const token of ['b'.repeat(64), 'a'.repeat(64)]) {
        const req = makeReq('POST', '/api/ai/hooks', { event: 'Stop', payload: {} });
        (req.headers as Record<string, string>)['x-sme-ai-hook-token'] = token;
        await handleAiApi(req, makeRes().res, ctx());
      }
      expect(onAgentEvent).toHaveBeenCalledTimes(1);
    } finally { aiAgentState.exited(); }
  });
  it('入力欄に貼ったら入力欄の記録に知らせる（configureServer の貼り付けの知らせ）', () => {
    const captured: { paste?: () => void } = {};
    vi.spyOn(ptySessions, 'onSpawn').mockImplementation(() => () => {});
    vi.spyOn(ptySessions, 'onExit').mockImplementation(() => () => {});
    vi.spyOn(ptySessions, 'onPaste').mockImplementation(fn => { captured.paste = fn; return () => {}; });
    const noteInput = vi.spyOn(aiAgentState, 'noteInput');
    const configureServer = smeAi().configureServer as unknown as (server: unknown) => void;
    configureServer({ httpServer: { on: vi.fn(), address: () => ({ port: 2222 }) }, config: { server: {} }, middlewares: { use: vi.fn() } });
    captured.paste!();
    expect(noteInput).toHaveBeenCalledTimes(1);
  });
  it('入力欄を空と見なすのは合言葉の合った UserPromptSubmit だけ', async () => {
    vi.spyOn(ptySessions, 'verifyHook').mockImplementation(token => token === 'a'.repeat(64) ? 'sid-1' : null);
    vi.spyOn(editNoteRequests, 'onAgentEvent').mockImplementation(() => {});
    aiAgentState.started('sid-1', true, true);
    try {
      const send = async (token: string) => {
        const req = makeReq('POST', '/api/ai/hooks', { event: 'UserPromptSubmit', payload: {} });
        (req.headers as Record<string, string>)['x-sme-ai-hook-token'] = token;
        await handleAiApi(req, makeRes().res, ctx());
      };
      aiAgentState.receive('sid-1', 'Stop', {});
      aiAgentState.noteInput(true);
      await send('b'.repeat(64));
      expect(aiAgentState.inputMark('sid-1')?.clean).toBe(false);
      await send('a'.repeat(64));
      expect(aiAgentState.inputMark('sid-1')?.clean).toBe(true);
    } finally { aiAgentState.exited(); }
  });
  it('端末を起動したら依頼の台帳の世代を始め直す（前の起動の依頼では書けない。configureServer の起動の知らせ）', () => {
    const captured: { spawn?: (info: { sessionId: string; tool: 'claude'; withPrompt: boolean; hooks: boolean }) => void } = {};
    vi.spyOn(ptySessions, 'onSpawn').mockImplementation(fn => { captured.spawn = fn as never; return () => {}; });
    vi.spyOn(ptySessions, 'onExit').mockImplementation(() => () => {});
    vi.spyOn(ptySessions, 'cliCheckEnv').mockReturnValue(null);
    const configureServer = smeAi().configureServer as unknown as (server: unknown) => void;
    configureServer({ httpServer: { on: vi.fn(), address: () => ({ port: 2222 }) }, config: { server: {} }, middlewares: { use: vi.fn() } });
    captured.spawn!({ sessionId: 'sid-old', tool: 'claude', withPrompt: false, hooks: true });
    const old = aiRequests.create({ projectId: 'p', projectName: 'p', mode: 'video', source: 'terminal' });
    captured.spawn!({ sessionId: 'sid-new', tool: 'claude', withPrompt: false, hooks: true });
    expect(aiRequests.checkWrite(old.id, 'p')).toMatchObject({ code: 'REQUEST_CLOSED' });
    expect(aiRequests.create({ projectId: 'p', projectName: 'p', mode: 'video', source: 'terminal' }).generation).toBe('sid-new');
    aiAgentState.exited();
  });
  it('AI が終了したら保留の依頼を取り消す（configureServer の終了の知らせ）', () => {
    const captured: { exit?: () => void } = {};
    vi.spyOn(ptySessions, 'onSpawn').mockImplementation(() => () => {});
    vi.spyOn(ptySessions, 'onExit').mockImplementation(fn => { captured.exit = () => fn(0, null); return () => {}; });
    vi.spyOn(instructionInbox, 'failPasted').mockReturnValue([]);
    const onTerminalExit = vi.spyOn(editNoteRequests, 'onTerminalExit').mockImplementation(() => {});
    const configureServer = smeAi().configureServer as unknown as (server: unknown) => void;
    configureServer({ httpServer: { on: vi.fn(), address: () => ({ port: 2222 }) }, config: { server: {} }, middlewares: { use: vi.fn() } });
    expect(captured.exit).toBeDefined();
    captured.exit!();
    expect(onTerminalExit).toHaveBeenCalledTimes(1);
  });
});

describe('作業の一覧（GET /api/ai/work。束 D1）', () => {
  it('台帳の依頼を 1 案件 1 行で返し、ボタンの依頼は頼んだ文を「していること」にする', async () => {
    readyClaude('sid-work');
    aiRequests.startGeneration('sid-work');
    vi.spyOn(ptySessions, 'paste').mockReturnValue({ ok: true });
    const made = makeRes();
    await handleAiApi(makeReq('POST', '/api/ai/requests', { projectId: 'work-a', text: '冒頭を詰めて', context: { frame: 0, timeSec: 0, selection: null } }), made.res, ctx());
    const id = (made.captured.body as { id: string }).id;
    const result = makeRes();
    await handleAiApi(makeReq('GET', '/api/ai/work'), result.res, ctx());
    expect(result.captured.status).toBe(200);
    const list = result.captured.body as { tool: string; items: Array<Record<string, unknown>> };
    expect(list.tool).toBe('claude');
    expect(list.items.find(item => item.projectId === 'work-a')).toMatchObject({ requestId: id, state: 'working', detail: expect.stringContaining('冒頭を詰めて') });
  });
});
