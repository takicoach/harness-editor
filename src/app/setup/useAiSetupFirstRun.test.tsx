/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AI_SETUP_SEEN_KEY } from './aiSetupFirstRun';
import { useAiSetupFirstRun } from './useAiSetupFirstRun';

type Reply = { ok: boolean; body?: unknown } | 'throw' | 'hang';
let config: Reply;
let status: Reply;

function reply(r: Reply): Promise<unknown> {
  if (r === 'throw') return Promise.reject(new Error('offline'));
  if (r === 'hang') return new Promise(() => {});
  return Promise.resolve({ ok: r.ok, status: r.ok ? 200 : 500, json: async () => r.body });
}
async function flush(ms = 0): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}
const urls = (): string[] => vi.mocked(fetch).mock.calls.map(([url]) => String(url));

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  config = { ok: true, body: { tutorialEnabled: true, aiSetupEnabled: true } };
  status = { ok: true, body: { items: [], ready: false } };
  vi.stubGlobal('fetch', vi.fn((url: string) => reply(String(url).startsWith('/api/config') ? config : status)));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useAiSetupFirstRun', () => {
  it('初回・使えない: 読み終えるまでは閉じたまま未決定、読み終えたら開く（開いている間も未決定）', async () => {
    const { result } = renderHook(() => useAiSetupFirstRun());
    expect(result.current).toMatchObject({ open: false, settled: false });
    await flush();
    expect(result.current).toMatchObject({ open: true, settled: false });
    expect(urls()).toEqual(['/api/config', '/api/setup/status']);
    expect(localStorage.getItem(AI_SETUP_SEEN_KEY)).toBeNull();
  });
  it('閉じると記録を付けて決定済みになる', async () => {
    const { result } = renderHook(() => useAiSetupFirstRun());
    await flush();
    act(() => result.current.close());
    expect(result.current).toMatchObject({ open: false, settled: true });
    expect(localStorage.getItem(AI_SETUP_SEEN_KEY)).toBe('{"v":1,"seen":true}');
  });
  it('もう使える: 開かずに記録を付けて決定済み', async () => {
    status = { ok: true, body: { items: [], ready: true } };
    const { result } = renderHook(() => useAiSetupFirstRun());
    await flush();
    expect(result.current).toMatchObject({ open: false, settled: true });
    expect(localStorage.getItem(AI_SETUP_SEEN_KEY)).not.toBeNull();
  });
  it('記録済み: 最初の描画から決定済みで、何も読まない', () => {
    localStorage.setItem(AI_SETUP_SEEN_KEY, '{"v":1,"seen":true}');
    const { result } = renderHook(() => useAiSetupFirstRun());
    expect(result.current).toMatchObject({ open: false, settled: true });
    expect(fetch).not.toHaveBeenCalled();
  });
  it('無効（aiSetupEnabled が無い・false）: 状態を読まずに決定済み、記録なし', async () => {
    for (const body of [{ tutorialEnabled: true }, { tutorialEnabled: true, aiSetupEnabled: false }]) {
      vi.mocked(fetch).mockClear();
      config = { ok: true, body };
      const { result, unmount } = renderHook(() => useAiSetupFirstRun());
      await flush();
      expect(result.current).toMatchObject({ open: false, settled: true });
      expect(urls()).toEqual(['/api/config']);
      unmount();
    }
    expect(localStorage.getItem(AI_SETUP_SEEN_KEY)).toBeNull();
  });
  it('設定を読めない: 出さずに決定済み、記録なし', async () => {
    config = 'throw';
    const { result } = renderHook(() => useAiSetupFirstRun());
    await flush();
    expect(result.current).toMatchObject({ open: false, settled: true });
    expect(localStorage.getItem(AI_SETUP_SEEN_KEY)).toBeNull();
  });
  it('状態を読めない（通信の失敗・500・形が違う）: 出さずに決定済み、記録なし', async () => {
    for (const r of ['throw', { ok: false, body: { error: 'x' } }, { ok: true, body: { items: [] } }] as Reply[]) {
      status = r;
      const { result, unmount } = renderHook(() => useAiSetupFirstRun());
      await flush();
      expect(result.current).toMatchObject({ open: false, settled: true });
      unmount();
    }
    expect(localStorage.getItem(AI_SETUP_SEEN_KEY)).toBeNull();
  });
  it('設定の応答が返らないまま 20 秒たっても、出さずに決定済みになる（チュートリアルを待たせ続けない）・記録なし', async () => {
    config = 'hang';
    const { result } = renderHook(() => useAiSetupFirstRun());
    await flush(19_000);
    expect(result.current).toMatchObject({ open: false, settled: false });
    await flush(1_500);
    expect(result.current).toMatchObject({ open: false, settled: true });
    expect(localStorage.getItem(AI_SETUP_SEEN_KEY)).toBeNull();
    expect(urls().some(url => url.startsWith('/api/setup/status'))).toBe(false);
  });

  it('状態の応答が返らないまま 20 秒たったら、読めなかった扱いで決定済み（チュートリアルを待たせ続けない）', async () => {
    status = 'hang';
    const { result } = renderHook(() => useAiSetupFirstRun());
    await flush(19_000);
    expect(result.current.settled).toBe(false);
    await flush(1_500);
    expect(result.current).toMatchObject({ open: false, settled: true });
    expect(localStorage.getItem(AI_SETUP_SEEN_KEY)).toBeNull();
  });
});
