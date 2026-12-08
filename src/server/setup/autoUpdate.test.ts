import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiToolId } from '../../shared/aiToolId';
import { UPDATE_INTERVAL_MS, runUpdateCheck, startAutoUpdate, type AutoUpdateDeps } from './autoUpdate';

const NOW = new Date('2026-11-17T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;

/** 全部を差し替えた依存。既定は「両方ともアプリが入れた・記録なし・動いていない・始められる」。 */
function makeDeps(over: Partial<AutoUpdateDeps> = {}) {
  const marked: Array<{ toolId: AiToolId; at: string }> = [];
  const started: AiToolId[] = [];
  const deps: AutoUpdateDeps = {
    now: () => NOW,
    current: () => ({ version: '1.0.0' }),
    lastCheck: () => null,
    markChecked: (toolId, at) => { marked.push({ toolId, at: at.toISOString() }); },
    busy: () => false,
    start: (toolId) => { started.push(toolId); return { ok: true }; },
    ...over,
  };
  return { deps, marked, started };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('runUpdateCheck（1 回分）', () => {
  it('確認の記録が無ければ始めて、始めた時刻を書く', () => {
    const { deps, marked, started } = makeDeps();
    expect(runUpdateCheck('/e', deps)).toEqual(['claude', 'codex']);
    expect(started).toEqual(['claude', 'codex']);
    expect(marked).toEqual([{ toolId: 'claude', at: NOW.toISOString() }, { toolId: 'codex', at: NOW.toISOString() }]);
  });

  it('管理フォルダに無い道具（利用者が自分で入れた物・未導入）は始めず、時刻も書かない', () => {
    const { deps, marked, started } = makeDeps({ current: (t) => (t === 'codex' ? { version: '0.150.0' } : null) });
    expect(runUpdateCheck('/e', deps)).toEqual(['codex']);
    expect(started).toEqual(['codex']);
    expect(marked.map(m => m.toolId)).toEqual(['codex']);
  });

  it('前の確認から 24 時間たっていなければ始めない・たっていれば始める', () => {
    const recent = new Date(NOW.getTime() - UPDATE_INTERVAL_MS + 1000);
    const old = new Date(NOW.getTime() - UPDATE_INTERVAL_MS);
    const { deps, marked, started } = makeDeps({ lastCheck: (t) => (t === 'claude' ? recent : old) });
    expect(runUpdateCheck('/e', deps)).toEqual(['codex']);
    expect(started).toEqual(['codex']);
    expect(marked).toEqual([{ toolId: 'codex', at: NOW.toISOString() }]);
  });

  it('記録の時刻が未来（時計が戻った）なら、待ち続けずに確認する', () => {
    const { deps, started } = makeDeps({ lastCheck: () => new Date(NOW.getTime() + 3 * UPDATE_INTERVAL_MS) });
    expect(runUpdateCheck('/e', deps)).toEqual(['claude', 'codex']);
    expect(started).toEqual(['claude', 'codex']);
  });

  it('AI タブで動いている道具は見送り、時刻を書かない（次の回に回す）', () => {
    const { deps, marked, started } = makeDeps({ busy: (t) => t === 'claude' });
    expect(runUpdateCheck('/e', deps)).toEqual(['codex']);
    expect(started).toEqual(['codex']);
    expect(marked.map(m => m.toolId)).toEqual(['codex']);
  });

  it('start が断っても（導入が実行中）落ちない。時刻は書く', () => {
    const { deps, marked } = makeDeps({ start: () => ({ ok: false, error: '導入は既に実行中です' }) });
    expect(runUpdateCheck('/e', deps)).toEqual([]);
    expect(marked.map(m => m.toolId)).toEqual(['claude', 'codex']);
  });

  it('start が投げても落ちず、もう一方の道具は続ける', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { deps } = makeDeps({ start: (t) => { if (t === 'claude') throw new Error('壊れた'); return { ok: true }; } });
    expect(runUpdateCheck('/e', deps)).toEqual(['codex']);
  });

  it('時刻を書けない時は始めない（通信できない状態で、毎時試し続けないため）', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { deps, started } = makeDeps({ markChecked: () => { throw new Error('EACCES'); } });
    expect(runUpdateCheck('/e', deps)).toEqual([]);
    expect(started).toEqual([]);
  });

  it('既定の依存は、渡した editorDir の管理フォルダを読む（何も無ければ何も始めない）', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'sme-autoupdate-'));
    vi.stubEnv('HARNESS_MANAGED_AI_DIR', '');
    try {
      const start = vi.fn(() => ({ ok: true as const }));
      expect(runUpdateCheck(dir, { start })).toEqual([]);
      expect(start).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('startAutoUpdate（見張り）', () => {
  const env = (value?: string): NodeJS.ProcessEnv => (value === undefined ? {} : { HARNESS_AI_AUTO_UPDATE: value });

  it('HARNESS_AI_AUTO_UPDATE=0 なら何もしない（タイマーも作らない）', () => {
    vi.useFakeTimers();
    const { deps, started } = makeDeps();
    const stop = startAutoUpdate({ editorDir: '/e', env: env('0') }, { deps });
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(3 * UPDATE_INTERVAL_MS);
    expect(started).toEqual([]);
    expect(() => stop()).not.toThrow();
  });

  it('最初の 1 回は遅らせる（既定 60 秒）。起動の直後には始めない', () => {
    vi.useFakeTimers();
    const { deps, started } = makeDeps();
    startAutoUpdate({ editorDir: '/e', env: env() }, { deps });
    vi.advanceTimersByTime(59_999);
    expect(started).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(started).toEqual(['claude', 'codex']);
  });

  it('その後は 1 時間ごとに確かめる（24 時間たったかは記録で決まる）', () => {
    vi.useFakeTimers();
    let checks = 0;
    const { deps } = makeDeps({ current: () => { checks += 1; return null; } });
    startAutoUpdate({ editorDir: '/e', env: env() }, { deps, firstDelayMs: 10 });
    vi.advanceTimersByTime(10);
    expect(checks).toBe(2); // 道具 2 つ
    vi.advanceTimersByTime(HOUR - 1);
    expect(checks).toBe(2);
    vi.advanceTimersByTime(1);
    expect(checks).toBe(4);
    vi.advanceTimersByTime(2 * HOUR);
    expect(checks).toBe(8);
  });

  it('止める関数でタイマーが消える（最初の待ちの間でも、繰り返しの間でも）', () => {
    vi.useFakeTimers();
    const first = makeDeps();
    const stopEarly = startAutoUpdate({ editorDir: '/e', env: env() }, { deps: first.deps });
    expect(vi.getTimerCount()).toBe(1);
    stopEarly();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(3 * UPDATE_INTERVAL_MS);
    expect(first.started).toEqual([]);

    let checks = 0;
    const second = makeDeps({ current: () => { checks += 1; return null; } });
    const stopLater = startAutoUpdate({ editorDir: '/e', env: env() }, { deps: second.deps, firstDelayMs: 10, intervalMs: HOUR });
    vi.advanceTimersByTime(10);
    expect(checks).toBe(2);
    stopLater();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(3 * HOUR);
    expect(checks).toBe(2);
  });

  it('タイマーは unref する（サーバーの終了を妨げない）', () => {
    const unrefs: string[] = [];
    const realSetTimeout = globalThis.setTimeout;
    const realSetInterval = globalThis.setInterval;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      const handle = realSetTimeout(fn, ms);
      const unref = handle.unref.bind(handle);
      handle.unref = () => { unrefs.push('timeout'); return unref(); };
      return handle;
    }) as typeof setTimeout);
    vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
      const handle = realSetInterval(fn, ms);
      const unref = handle.unref.bind(handle);
      handle.unref = () => { unrefs.push('interval'); return unref(); };
      return handle;
    }) as typeof setInterval);
    const { deps } = makeDeps({ current: () => null });
    const stop = startAutoUpdate({ editorDir: '/e', env: env() }, { deps, firstDelayMs: 0 });
    return new Promise<void>((done) => {
      realSetTimeout(() => {
        stop();
        expect(unrefs).toEqual(['timeout', 'interval']);
        done();
      }, 20);
    });
  });

  it('1 回分が投げても見張りは止まらない', () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let calls = 0;
    const { deps } = makeDeps({ current: () => { calls += 1; throw new Error('読めない'); } });
    startAutoUpdate({ editorDir: '/e', env: env() }, { deps, firstDelayMs: 10 });
    vi.advanceTimersByTime(10);
    vi.advanceTimersByTime(HOUR);
    expect(calls).toBeGreaterThanOrEqual(2);
  });
});
