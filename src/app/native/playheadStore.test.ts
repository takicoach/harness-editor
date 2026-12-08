import { describe, expect, it, vi } from 'vitest';
import { createPlayheadStore, throttledPlayhead, type ThrottleClock } from './playheadStore';

function fakeClock() {
  let now = 0, nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const clock: ThrottleClock = {
    now: () => now,
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: id => { timers.delete(id as number); },
  };
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]); now = due[1].at; due[1].fn();
    }
    now = end;
  };
  return { clock, advance, pending: () => timers.size };
}

describe('createPlayheadStore（再生の時刻の入れ物。タイムラインを滑らかにする 段階 1-3）', () => {
  it('set は値が変わった時だけ知らせ、get は最新を返す', () => {
    const store = createPlayheadStore(10), listener = vi.fn();
    const off = store.subscribe(listener);
    expect(store.get()).toBe(10);
    store.set(10);
    expect(listener).not.toHaveBeenCalled();
    store.set(11);
    expect(store.get()).toBe(11);
    expect(listener).toHaveBeenCalledTimes(1);
    off();
    store.set(12);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('再生中かどうかも持ち、変わった時だけ知らせる', () => {
    const store = createPlayheadStore(0), listener = vi.fn();
    store.subscribe(listener);
    expect(store.isPlaying()).toBe(false);
    store.setPlaying(true);
    store.setPlaying(true);
    expect(store.isPlaying()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('知らせの途中で外れた購読者には知らせない', () => {
    const store = createPlayheadStore(0), second = vi.fn();
    let offSecond = () => {};
    store.subscribe(() => offSecond());
    offSecond = store.subscribe(second);
    store.set(1);
    expect(second).not.toHaveBeenCalled();
  });
});

describe('throttledPlayhead（時刻の表示だけが小さく購読する）', () => {
  it('止まっている時はシークを即座に渡す（間引かない）', () => {
    const { clock } = fakeClock(), store = createPlayheadStore(0), view = throttledPlayhead(store, 10, clock), listener = vi.fn();
    view.subscribe(listener);
    store.set(5); store.set(6); store.set(7);
    expect(listener).toHaveBeenCalledTimes(3);
    expect(view.get()).toBe(7);
  });

  it('再生中は 1 秒に hz 回までに間引き、最後の値は遅れて必ず届く', () => {
    const { clock, advance, pending } = fakeClock(), store = createPlayheadStore(0), view = throttledPlayhead(store, 10, clock), listener = vi.fn();
    view.subscribe(listener);
    store.setPlaying(true);
    listener.mockClear();
    // 60 コマ/秒で 1 秒
    for (let i = 1; i <= 60; i++) { advance(1000 / 60); store.set(i); }
    expect(listener.mock.calls.length).toBeGreaterThanOrEqual(9);
    expect(listener.mock.calls.length).toBeLessThanOrEqual(11);
    advance(200);
    expect(view.get()).toBe(60);
    expect(pending()).toBe(0);
  });

  it('再生が止まった時は待たずに最新の値へ確定する', () => {
    const { clock, advance, pending } = fakeClock(), store = createPlayheadStore(0), view = throttledPlayhead(store, 4, clock), listener = vi.fn();
    view.subscribe(listener);
    store.setPlaying(true);
    advance(300); store.set(1);
    advance(10); store.set(2);
    expect(view.get()).toBe(1);
    store.setPlaying(false);
    expect(view.get()).toBe(2);
    expect(pending()).toBe(0);
  });

  it('再生中のシーク（大きく飛ぶ）も間引きの枠で届き、止まれば即座', () => {
    const { clock, advance } = fakeClock(), store = createPlayheadStore(100), view = throttledPlayhead(store, 10, clock);
    view.subscribe(() => {});
    store.setPlaying(true);
    advance(500); store.set(900);
    expect(view.get()).toBe(900);
    advance(5); store.set(20);
    expect(view.get()).toBe(900);
    advance(100);
    expect(view.get()).toBe(20);
  });

  it('購読を外すと待ちの予約も消える。購読し直すと今の値から始まる', () => {
    const { clock, advance, pending } = fakeClock(), store = createPlayheadStore(0), view = throttledPlayhead(store, 10, clock);
    const off = view.subscribe(() => {});
    store.setPlaying(true);
    advance(500); store.set(1); advance(1); store.set(2);
    expect(pending()).toBe(1);
    off();
    expect(pending()).toBe(0);
    store.set(3);
    view.subscribe(() => {});
    expect(view.get()).toBe(3);
  });
});
