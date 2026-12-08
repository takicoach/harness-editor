import { describe, expect, it, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleSetupApi, type SetupApiDeps } from './api';
import type { SetupItem, SetupItemId, SetupStatus } from './status';

function makeReq(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): IncomingMessage {
  const chunks = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))];
  return {
    method, url,
    headers: { host: '127.0.0.1:2109', origin: 'http://127.0.0.1:2109', 'sec-fetch-site': 'same-origin', ...headers },
    [Symbol.asyncIterator]: async function* () { for (const c of chunks) yield c; },
  } as unknown as IncomingMessage;
}
function makeRes() {
  const captured: { status: number; body: unknown } = { status: 0, body: null };
  const res = {
    headersSent: false, writableEnded: false,
    setHeader() { return this; },
    writeHead(status: number) { captured.status = status; return this; },
    end(payload?: string) { this.writableEnded = true; if (payload !== undefined) captured.body = JSON.parse(payload); return this; },
  };
  return { res: res as unknown as ServerResponse, captured };
}

const LABELS: Record<SetupItemId, string> = { node: 'Node.js', ffmpeg: 'ffmpeg', chrome: 'Chrome（書き出し用）', cli: 'harness-editor コマンド', claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
function status(states: Partial<Record<SetupItemId, SetupItem['state']>>, installable: Partial<Record<SetupItemId, boolean>> = {}): SetupStatus {
  const items = (Object.keys(LABELS) as SetupItemId[]).map(id => ({
    id, label: LABELS[id], state: states[id] ?? 'ok', detail: null,
    installable: installable[id] ?? (id === 'chrome' || id === 'claude' || id === 'codex'),
    // Antigravity は自動で入れられない（実際の status.ts と同じ）。
  }));
  return { items, ready: false };
}
function deps(current: SetupStatus): SetupApiDeps & { startTool: ReturnType<typeof vi.fn>; startChrome: ReturnType<typeof vi.fn> } {
  return {
    collect: vi.fn(async () => current),
    startTool: vi.fn(() => ({ ok: true as const })),
    startChrome: vi.fn(() => ({ ok: true as const })),
  };
}
const ctx = { editorDir: '/editor', env: {} };

describe('GET /api/setup/status', () => {
  it('7 項目の状態を返す', async () => {
    const d = deps(status({ codex: 'missing' }));
    const { res, captured } = makeRes();
    expect(await handleSetupApi(makeReq('GET', '/api/setup/status'), res, ctx, d)).toBe(true);
    expect(captured.status).toBe(200);
    expect((captured.body as SetupStatus).items).toHaveLength(7);
    expect(d.collect).toHaveBeenCalledWith(ctx);
  });

  it('ローカル以外からは 403', async () => {
    const { res, captured } = makeRes();
    await handleSetupApi(makeReq('GET', '/api/setup/status', undefined, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }), res, ctx, deps(status({})));
    expect(captured.status).toBe(403);
  });

  it('対象外のパスは false（次の口へ回す）', async () => {
    const { res } = makeRes();
    expect(await handleSetupApi(makeReq('GET', '/api/ai/tools'), res, ctx, deps(status({})))).toBe(false);
  });
});

describe('POST /api/setup/run', () => {
  it('省略は「足りない物の全部」: 足りない・古い・失敗した AI と、足りない Chrome だけを始める', async () => {
    const d = deps(status({ claude: 'outdated', codex: 'failed', chrome: 'missing', ffmpeg: 'missing' }, { ffmpeg: false }));
    const { res, captured } = makeRes();
    await handleSetupApi(makeReq('POST', '/api/setup/run'), res, ctx, d);
    expect(captured).toEqual({ status: 202, body: { started: ['chrome', 'claude', 'codex'] } });
    expect(d.startTool.mock.calls).toEqual([['claude', '/editor'], ['codex', '/editor']]);
    expect(d.startChrome).toHaveBeenCalledWith('/editor');
  });

  it('自動で入れられない Antigravity は、足りなくても導入を始めない', async () => {
    const d = deps(status({ antigravity: 'missing' }, { antigravity: false }));
    const { res, captured } = makeRes();
    await handleSetupApi(makeReq('POST', '/api/setup/run', { items: ['antigravity'] }), res, ctx, d);
    expect(captured).toEqual({ status: 202, body: { started: [] } });
    expect(d.startTool).not.toHaveBeenCalled();
  });

  it('入っている・導入中・入れられない項目は始めない', async () => {
    const d = deps(status({ claude: 'installing', ffmpeg: 'missing', cli: 'failed' }, { ffmpeg: false, cli: false }));
    const { res, captured } = makeRes();
    await handleSetupApi(makeReq('POST', '/api/setup/run', {}), res, ctx, d);
    expect(captured).toEqual({ status: 202, body: { started: [] } });
    expect(d.startTool).not.toHaveBeenCalled();
    expect(d.startChrome).not.toHaveBeenCalled();
  });

  it('items で絞れる', async () => {
    const d = deps(status({ claude: 'missing', codex: 'missing', chrome: 'missing' }));
    const { res, captured } = makeRes();
    await handleSetupApi(makeReq('POST', '/api/setup/run', { items: ['codex'] }), res, ctx, d);
    expect(captured.body).toEqual({ started: ['codex'] });
    expect(d.startTool.mock.calls).toEqual([['codex', '/editor']]);
  });

  it('始められなかった項目（同じ道具が実行中など）は started に入れない', async () => {
    const d = deps(status({ claude: 'missing', codex: 'missing' }));
    d.startTool.mockImplementation((id: string) => id === 'claude' ? { ok: false, error: '導入は既に実行中です' } : { ok: true });
    const { res, captured } = makeRes();
    await handleSetupApi(makeReq('POST', '/api/setup/run'), res, ctx, d);
    expect(captured.body).toEqual({ started: ['codex'] });
  });

  it('知らない項目・形の違う本文は 400', async () => {
    for (const body of [{ items: ['gemini'] }, { items: 'claude' }, { items: [1] }, '{', '[]']) {
      const d = deps(status({ claude: 'missing' }));
      const { res, captured } = makeRes();
      await handleSetupApi(makeReq('POST', '/api/setup/run', body), res, ctx, d);
      expect(captured.status).toBe(400);
      expect(d.startTool).not.toHaveBeenCalled();
    }
  });

  it('ローカル以外からは 403（何も始めない）', async () => {
    const d = deps(status({ claude: 'missing' }));
    const { res, captured } = makeRes();
    await handleSetupApi(makeReq('POST', '/api/setup/run', undefined, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }), res, ctx, d);
    expect(captured.status).toBe(403);
    expect(d.startTool).not.toHaveBeenCalled();
  });
});

describe('POST /api/setup/login・/api/setup/login/cancel', () => {
  function loginDeps(startResult: { ok: true } | { ok: false; error: string } = { ok: true }) {
    const login = { start: vi.fn(async () => startResult), cancel: vi.fn() };
    return { ...deps(status({})), login };
  }

  it('ログインを始めて 202。判定と同じ ctx を渡す', async () => {
    const d = loginDeps();
    const { res, captured } = makeRes();
    await handleSetupApi(makeReq('POST', '/api/setup/login', { tool: 'codex' }), res, ctx, d);
    expect(captured).toEqual({ status: 202, body: { started: true } });
    expect(d.login.start).toHaveBeenCalledWith('codex', ctx);
  });

  it('知らない道具・形の違う本文は 400（起動しない）', async () => {
    for (const body of [{ tool: 'gemini' }, { tool: 1 }, {}, '{', '[]']) {
      const d = loginDeps();
      const { res, captured } = makeRes();
      await handleSetupApi(makeReq('POST', '/api/setup/login', body), res, ctx, d);
      expect(captured.status).toBe(400);
      expect(d.login.start).not.toHaveBeenCalled();
    }
  });

  it('始められない（実行中・見つからない）は 409 と理由', async () => {
    const d = loginDeps({ ok: false, error: 'ログインは既に進んでいます' });
    const { res, captured } = makeRes();
    await handleSetupApi(makeReq('POST', '/api/setup/login', { tool: 'claude' }), res, ctx, d);
    expect(captured).toEqual({ status: 409, body: { error: 'ログインは既に進んでいます' } });
  });

  it('cancel は 200、知らない道具は 400', async () => {
    const d = loginDeps();
    const ok = makeRes();
    await handleSetupApi(makeReq('POST', '/api/setup/login/cancel', { tool: 'claude' }), ok.res, ctx, d);
    expect(ok.captured).toEqual({ status: 200, body: { ok: true } });
    expect(d.login.cancel).toHaveBeenCalledWith('claude');
    const bad = makeRes();
    await handleSetupApi(makeReq('POST', '/api/setup/login/cancel', { tool: 'x' }), bad.res, ctx, d);
    expect(bad.captured.status).toBe(400);
  });

  it('GET は 405、ローカル以外は 403（起動しない）', async () => {
    const d = loginDeps();
    const get = makeRes();
    await handleSetupApi(makeReq('GET', '/api/setup/login'), get.res, ctx, d);
    expect(get.captured.status).toBe(405);
    const evil = makeRes();
    await handleSetupApi(makeReq('POST', '/api/setup/login', { tool: 'claude' }, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }), evil.res, ctx, d);
    expect(evil.captured.status).toBe(403);
    expect(d.login.start).not.toHaveBeenCalled();
  });
});
