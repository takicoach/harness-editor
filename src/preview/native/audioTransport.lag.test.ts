import { afterEach, expect, it, vi } from 'vitest';
import { ScenePlan } from '../../core/sequence/scenePlan';
import { rational as r } from '../../core/sequence/time';
import { MAX_LAG_RESYNCS, NativeAudioTransport, SCHEDULE_WINDOW_SECONDS } from './audioTransport';

// 倍速再生の「止まる」報告（2026-10-17）への備え: main スレッドが詰まって予約時刻を過ぎても即停止せず、
// 無音で今の位置へ飛んで続ける。続けて起きる（同じ再生で MAX_LAG_RESYNCS 回を超える）なら従来の文言で止める。
// 予約の窓は 0.3 秒から 1.0 秒へ（一時停止は予約済みの node を即座に止めるので、窓を広げても遅れは出ない）。
afterEach(() => vi.useRealTimers());
const plan = () => new ScenePlan({ schemaVersion: 2, id: 'lag', name: '遅れ', revision: 0, fps: r(30), resolution: { width: 2, height: 2 }, sequenceEndFrame: 1800, background: '#000000',
  assets: [], tracks: [], clips: [], transitions: [], transcripts: [], ducking: { enabled: false, strength: 'mid' } });
function context() {
  const starts: number[] = [], stops = vi.fn();
  const value = { currentTime: 10, sampleRate: 48000, destination: {}, resume: vi.fn(async () => {}),
    createBuffer: vi.fn((_channels: number, count: number) => ({ length: count, copyToChannel: vi.fn() })),
    createGain: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() })),
    createBufferSource: vi.fn(() => ({ buffer: null, onended: null, connect: vi.fn(), disconnect: vi.fn(), stop: stops, start: (at: number) => starts.push(at) })) };
  return { value, starts, stops, audio: value as unknown as AudioContext };
}

it('schedules a full second ahead instead of 0.3 s', async () => {
  vi.useFakeTimers(); const ctx = context(), transport = new NativeAudioTransport(ctx.audio, plan(), new Map(), vi.fn(), 1);
  await transport.play();
  expect(SCHEDULE_WINDOW_SECONDS).toBe(1);
  // 4096 sample（約 85 ms）の塊で 1 秒ぶん → 12 個前後。0.3 秒なら 4 個。
  expect(ctx.starts.length).toBeGreaterThanOrEqual(11);
  expect(Math.max(...ctx.starts)).toBeGreaterThanOrEqual(10 + SCHEDULE_WINDOW_SECONDS - 0.1);
  transport.dispose();
});
it('resynchronizes after the main thread was blocked past the window and keeps playing, then stops only when it keeps happening', async () => {
  vi.useFakeTimers(); const ctx = context(), onError = vi.fn(), transport = new NativeAudioTransport(ctx.audio, plan(), new Map(), onError, 1);
  await transport.play();
  expect(transport.lagResyncs).toBe(0);
  // 1.6 秒のあいだタイマーが動かなかった（main スレッドが詰まった）。予約済みの最後の塊は 1 秒先までなので、次の塊の予約時刻は過去になる。
  ctx.value.currentTime = 11.6; vi.advanceTimersByTime(25);
  expect(onError).not.toHaveBeenCalled(); expect(transport.isPlaying).toBe(true); expect(transport.lagResyncs).toBe(1);
  // 飛んだ先は「今」より前に予約しない
  expect(Math.min(...ctx.starts.slice(-3))).toBeGreaterThanOrEqual(11.6);
  for (let i = 0; i < MAX_LAG_RESYNCS - 1; i++) { ctx.value.currentTime += 1.6; vi.advanceTimersByTime(25); }
  expect(transport.lagResyncs).toBe(MAX_LAG_RESYNCS); expect(onError).not.toHaveBeenCalled(); expect(transport.isPlaying).toBe(true);
  ctx.value.currentTime += 1.6; vi.advanceTimersByTime(25);
  expect(onError).toHaveBeenCalledTimes(1); expect(String((onError.mock.calls[0]![0] as Error).message)).toContain('追いつきません');
  expect(transport.isPlaying).toBe(false);
  transport.dispose();
});
it('starts each play with a clean resync count', async () => {
  vi.useFakeTimers(); const ctx = context(), transport = new NativeAudioTransport(ctx.audio, plan(), new Map(), vi.fn(), 1);
  await transport.play(); ctx.value.currentTime = 11.6; vi.advanceTimersByTime(25); expect(transport.lagResyncs).toBe(1);
  transport.pause(); await transport.play(); expect(transport.lagResyncs).toBe(0);
  transport.dispose();
});
