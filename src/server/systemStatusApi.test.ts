import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sendApiError } from './http';
import type { KeepAwakeMode, KeepAwakeStatus } from './keepAwake';
import { handleSystemStatusApi } from './systemStatusApi';

let status: KeepAwakeStatus = { mode: 'auto', active: false, supported: true };
const keepAwake = {
  status: () => status,
  setMode: vi.fn(async (mode: KeepAwakeMode) => { status = { ...status, mode, active: mode === 'on' }; return status; }),
};
const updateStatus = { state: 'available' as const, current: '0.8.5', latest: '0.8.6', url: 'https://github.com/owner/editor-download/releases/tag/v0.8.6' };
const update = { current: vi.fn(() => updateStatus), check: vi.fn(async () => updateStatus) };
const usageState = { claude: undefined as unknown };
const usage = { current: () => (usageState.claude ? { claude: usageState.claude } : {}) as never, refreshCodex: vi.fn(async () => undefined),
  receiveClaude: vi.fn((limits: unknown) => { if (!limits) return false; usageState.claude = limits; return true; }) };
const verifyHook = (token: string) => (token === 'good' ? 'session-1' : null);
const snapshot = { supported: true, groups: [], total: { cpuPercent: 0, memoryBytes: 0 }, disk: null, takenAt: 'now' };
const resources = vi.fn(async (_path: string) => snapshot);
let server: Server, origin = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    handleSystemStatusApi(req, res, url, { keepAwake, update, usage, verifyHook, resources, projectRoot: '/projects' }).then(handled => { if (!handled) { res.statusCode = 404; res.end(); } })
      .catch(error => sendApiError(res, error));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise(resolve => server.close(resolve)); });

describe('/api/system', () => {
  it('状態を返す', async () => {
    const response = await fetch(`${origin}/api/system/status`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ keepAwake: { mode: 'auto', active: false, supported: true }, update: update.current(), usage: {}, resources: snapshot });
    expect(resources).toHaveBeenCalledWith('/projects');
    expect(usage.refreshCodex).toHaveBeenCalled();
  });

  it('状態の読み直し（数秒ごと）は配布を読まない。押した確かめ（update-check）だけ配布を読み直して状態を返す', async () => {
    update.check.mockClear();
    await fetch(`${origin}/api/system/status`);
    expect(update.check).not.toHaveBeenCalled();
    const response = await fetch(`${origin}/api/system/update-check`, { method: 'POST' });
    expect(response.status).toBe(200);
    expect(update.check).toHaveBeenCalledTimes(1);
    expect(await response.json()).toMatchObject({ update: updateStatus, keepAwake: { mode: 'auto' } });
    expect((await fetch(`${origin}/api/system/update-check`)).status).toBe(405);
  });
  it('モードを変える', async () => {
    const response = await fetch(`${origin}/api/system/keep-awake`, { method: 'POST', body: JSON.stringify({ mode: 'on' }) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ keepAwake: { mode: 'on', active: true, supported: true } });
    expect(keepAwake.setMode).toHaveBeenCalledWith('on');
  });

  it('知らないモード・違う方法は断る', async () => {
    expect((await fetch(`${origin}/api/system/keep-awake`, { method: 'POST', body: JSON.stringify({ mode: 'always' }) })).status).toBe(400);
    expect((await fetch(`${origin}/api/system/keep-awake`)).status).toBe(405);
    expect((await fetch(`${origin}/api/system/status`, { method: 'POST', body: '{}' })).status).toBe(405);
  });

  it('状態行の使用量は合言葉が合う時だけ受け取る', async () => {
    const post = (token: string | null, body: unknown) => fetch(`${origin}/api/system/ai-usage`, { method: 'POST', headers: token ? { 'x-sme-ai-hook-token': token } : {}, body: JSON.stringify(body) });
    expect((await post(null, { rate_limits: { five_hour: {} } })).status).toBe(403);
    expect((await post('bad', { rate_limits: { five_hour: {} } })).status).toBe(403);
    expect(usage.receiveClaude).not.toHaveBeenCalled();
    const response = await post('good', { rate_limits: { five_hour: { used_percentage: 3 } } });
    expect(await response.json()).toEqual({ ok: true });
    expect(usage.receiveClaude).toHaveBeenCalledWith({ five_hour: { used_percentage: 3 } });
    expect((await fetch(`${origin}/api/system/ai-usage`)).status).toBe(405);
  });

  it('関係ない道は扱わない', async () => {
    expect((await fetch(`${origin}/api/other`)).status).toBe(404);
    expect((await fetch(`${origin}/api/system/unknown`)).status).toBe(404);
  });
});
