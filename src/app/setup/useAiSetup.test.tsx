/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetupItem, SetupItemId, SetupStatus } from '../../shared/aiSetup';
import { useAiSetup } from './useAiSetup';

const LABELS: Record<SetupItemId, string> = { node: 'Node.js', ffmpeg: 'ffmpeg', chrome: 'Chrome（書き出し用）', cli: 'harness-editor コマンド', claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
function status(over: Partial<Record<SetupItemId, Partial<SetupItem>>> = {}): SetupStatus {
  const items = (Object.keys(LABELS) as SetupItemId[]).map((id): SetupItem => {
    const ai = id === 'claude' || id === 'codex' || id === 'antigravity';
    // Antigravity は自動で入れられず、ログインは AI タブに任せる（実際の status.ts と同じ形）。
    return { id, label: LABELS[id], detail: null, state: ai ? 'missing' : 'ok', installable: id === 'chrome' || (ai && id !== 'antigravity'), ...(ai ? { login: 'unknown' as const } : {}), ...(id === 'antigravity' ? { loginInTab: true } : {}), ...over[id] };
  });
  return { items, ready: false };
}

interface Call { url: string; method: string; body: unknown }
let calls: Call[];
let current: SetupStatus;
let failStatus: boolean;
let loginResponse: { status: number; body: unknown };

function stubFetch(): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url === '/api/setup/status') {
      if (failStatus) throw new TypeError('Failed to fetch');
      const snapshot = current;
      return { ok: true, status: 200, json: async () => snapshot };
    }
    if (url === '/api/setup/run') return { ok: true, status: 202, json: async () => ({ started: ['claude', 'codex'] }) };
    if (url === '/api/setup/login') return { ok: loginResponse.status < 300, status: loginResponse.status, json: async () => loginResponse.body };
    if (url === '/api/setup/login/cancel') return { ok: true, status: 200, json: async () => ({ ok: true }) };
    throw new Error(`unexpected ${url}`);
  }));
}
const statusReads = () => calls.filter(c => c.url === '/api/setup/status').length;
async function flush(ms = 0): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  current = status();
  failStatus = false;
  loginResponse = { status: 202, body: { started: true } };
  stubFetch();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useAiSetup', () => {
  it('開いている間だけ読む。閉じている間は読まない', async () => {
    const { result, rerender } = renderHook(({ active }) => useAiSetup(active), { initialProps: { active: false } });
    await flush(10_000);
    expect(statusReads()).toBe(0);
    expect(result.current.status).toBeNull();
    rerender({ active: true });
    await flush();
    expect(statusReads()).toBe(1);
    expect(result.current.view.step).toBe('start');
    rerender({ active: false });
    await flush(20_000);
    expect(statusReads()).toBe(1);
  });

  it('導入中は 1 秒、それ以外は 5 秒ごとに読む', async () => {
    renderHook(() => useAiSetup(true));
    await flush();
    expect(statusReads()).toBe(1);
    await flush(1000);
    expect(statusReads()).toBe(1);
    await flush(4000);
    expect(statusReads()).toBe(2);
    current = status({ claude: { state: 'installing' } });
    await flush(5000);
    expect(statusReads()).toBe(3);
    await flush(1000);
    expect(statusReads()).toBe(4);
  });

  it('ログインの仕事を待っている間は 1 秒ごとに読む', async () => {
    current = status({ claude: { state: 'ok', login: 'missing', loginJob: { phase: 'waiting', url: null } } });
    renderHook(() => useAiSetup(true));
    await flush();
    await flush(1000);
    expect(statusReads()).toBe(2);
  });

  it('外したら止める（閉じた後に読まない）', async () => {
    const { unmount } = renderHook(() => useAiSetup(true));
    await flush();
    unmount();
    await flush(20_000);
    expect(statusReads()).toBe(1);
  });

  it('通信に失敗しても前の状態を残し、error に入れる。次に読めたら消える', async () => {
    const { result } = renderHook(() => useAiSetup(true));
    await flush();
    expect(result.current.status).not.toBeNull();
    failStatus = true;
    await flush(5000);
    expect(result.current.status).not.toBeNull();
    expect(result.current.error).toBeTruthy();
    expect(result.current.view.rows).toHaveLength(7);
    failStatus = false;
    await flush(5000);
    expect(result.current.error).toBeNull();
  });

  it('run は POST /api/setup/run を打ち、すぐ読み直す。押した後は「準備しています…」', async () => {
    const { result } = renderHook(() => useAiSetup(true));
    await flush();
    await act(async () => { await result.current.run(); });
    expect(calls.find(c => c.url === '/api/setup/run')).toMatchObject({ method: 'POST', body: {} });
    expect(statusReads()).toBe(2);
    expect(result.current.view.primary).toMatchObject({ label: '準備しています…', enabled: false });
  });

  it('retry は 1 項目だけ始める', async () => {
    const { result } = renderHook(() => useAiSetup(true));
    await flush();
    await act(async () => { await result.current.retry('codex'); });
    expect(calls.find(c => c.url === '/api/setup/run')).toMatchObject({ method: 'POST', body: { items: ['codex'] } });
  });

  it('入れている所を見た項目は、入った後「入りました（最新版）」', async () => {
    current = status({ claude: { state: 'installing' }, codex: { state: 'installing' } });
    const { result } = renderHook(() => useAiSetup(true));
    await flush();
    current = status({ claude: { state: 'ok', login: 'missing' }, codex: { state: 'failed' } });
    await flush(1000);
    expect(result.current.view.rows[4]!.text).toBe('入りました（最新版）');
    act(() => result.current.next());
    expect(result.current.view.step).toBe('login');
  });

  it('login・cancelLogin は道具を送る。断られたら理由を error に出す', async () => {
    current = status({ claude: { state: 'ok', login: 'missing' } });
    const { result } = renderHook(() => useAiSetup(true));
    await flush();
    await act(async () => { await result.current.login('claude'); });
    expect(calls.find(c => c.url === '/api/setup/login')).toMatchObject({ method: 'POST', body: { tool: 'claude' } });
    await act(async () => { await result.current.cancelLogin('claude'); });
    expect(calls.find(c => c.url === '/api/setup/login/cancel')).toMatchObject({ method: 'POST', body: { tool: 'claude' } });
    loginResponse = { status: 409, body: { error: 'ログインは既に進んでいます' } };
    await act(async () => { await result.current.login('claude'); });
    expect(result.current.error).toBe('ログインは既に進んでいます');
  });
});
