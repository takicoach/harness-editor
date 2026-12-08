/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPlayheadStore } from './playheadStore';
import { PlayheadDriver, type PlayheadDriverHost } from './playheadDriver';

let frames: FrameRequestCallback[] = [];
const raf = (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; };
const caf = vi.fn();
const flush = () => { const pending = frames; frames = []; for (const callback of pending) callback(0); };
beforeEach(() => { frames = []; caf.mockClear(); });

function host(element: HTMLElement | null, base: { x: number | null }, over: Partial<PlayheadDriverHost> = {}) {
  const follow = vi.fn<(frame: number) => void>(), moved = vi.fn<(element: HTMLElement, x: number) => void>();
  return {
    element: () => element,
    baseX: () => base.x,
    toX: (frame: number) => 100 + frame * 2,
    ...over,
    follow,
    moved,
  };
}

describe('PlayheadDriver（再生ヘッドを rAF で動かす。タイムラインを滑らかにする 段階 1-3）', () => {
  it('止まっている時のシークも次の rAF で即座に動く（追従スクロールはしない）', () => {
    const store = createPlayheadStore(0), el = document.createElement('div'), base = { x: 100 };
    const h = host(el, base), driver = new PlayheadDriver(store, h, raf, caf), stop = driver.start();
    store.set(50);
    expect(frames).toHaveLength(1);
    flush();
    expect(el.style.translate).toBe('100px');
    expect(h.follow).not.toHaveBeenCalled();
    expect(h.moved).toHaveBeenLastCalledWith(el, 200);
    stop();
  });

  it('再生中は 1 コマごとに追従スクロールを呼び、同じ rAF の中の変化はまとめる', () => {
    const store = createPlayheadStore(0), el = document.createElement('div'), base = { x: 100 };
    const h = host(el, base), driver = new PlayheadDriver(store, h, raf, caf); driver.start();
    store.setPlaying(true); flush(); h.follow.mockClear();
    store.set(1); store.set(2); store.set(3);
    expect(frames).toHaveLength(1);
    flush();
    expect(h.follow).toHaveBeenCalledTimes(1);
    expect(h.follow).toHaveBeenLastCalledWith(3);
    expect(el.style.translate).toBe('6px');
  });

  it('React が確定させた位置（baseX）に追いつけば移動（translate）を外す', () => {
    const store = createPlayheadStore(0), el = document.createElement('div'), base = { x: 100 };
    const driver = new PlayheadDriver(store, host(el, base), raf, caf); driver.start();
    store.set(30); flush();
    expect(el.style.translate).toBe('60px');
    base.x = 160; driver.apply();
    expect(el.style.translate).toBe('');
  });

  it('時刻で動かさない時（toX が null）・再生ヘッドが無い時は 移動を残さない', () => {
    const store = createPlayheadStore(0), el = document.createElement('div'), base = { x: 100 };
    let mapped = true;
    const driver = new PlayheadDriver(store, host(el, base, { toX: frame => mapped ? 100 + frame * 2 : null }), raf, caf); driver.start();
    store.set(10); flush();
    expect(el.style.translate).toBe('20px');
    mapped = false; driver.apply();
    expect(el.style.translate).toBe('');
    const empty = new PlayheadDriver(store, host(null, { x: null }), raf, caf); empty.start();
    store.set(11);
    expect(() => flush()).not.toThrow();
  });

  it('伸び縮みが線に入れた逆の倍率（transform の scaleX）は、動かしても・描き直しの後に追いついても消さない（移動は translate に別に持つ）', () => {
    const store = createPlayheadStore(0), el = document.createElement('div'), base = { x: 100 };
    const driver = new PlayheadDriver(store, host(el, base), raf, caf); driver.start();
    el.style.transform = 'scaleX(0.5)';
    store.set(30); flush();
    expect(el.style.transform).toBe('scaleX(0.5)');
    expect(el.style.translate).toBe('60px');
    base.x = 160; driver.apply();
    expect(el.style.transform).toBe('scaleX(0.5)');
    expect(el.style.translate).toBe('');
  });

  it('止めると購読と予約を外す', () => {
    const store = createPlayheadStore(0), el = document.createElement('div');
    const stop = new PlayheadDriver(store, host(el, { x: 100 }), raf, caf).start();
    store.set(5);
    stop();
    expect(caf).toHaveBeenCalled();
    frames = [];
    store.set(6);
    expect(frames).toHaveLength(0);
  });
});
