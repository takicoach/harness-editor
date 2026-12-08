import { describe, expect, it } from 'vitest';
import { FrameWindow, formatFrameStats, frameStats } from './fpsMeter';

describe('frameStats (rAF の間隔から平均 fps・p95・最悪)', () => {
  it('間隔が無ければ null', () => {
    expect(frameStats([])).toBeNull();
  });
  it('16.7ms がそろえば 約 60fps、p95 と最悪も 16.7ms', () => {
    const stats = frameStats(Array.from({ length: 60 }, () => 1000 / 60))!;
    expect(stats.fps).toBeCloseTo(60, 6);
    expect(stats.p95Ms).toBeCloseTo(16.667, 2);
    expect(stats.worstMs).toBeCloseTo(16.667, 2);
    expect(stats.frames).toBe(60);
  });
  it('平均 fps はコマ数 ÷ 合計時間（1 コマの重さが平均に効く）', () => {
    // 10ms が 9 コマ、100ms が 1 コマ → 10 コマ / 190ms = 52.63fps
    const stats = frameStats([...Array.from({ length: 9 }, () => 10), 100])!;
    expect(stats.fps).toBeCloseTo(10 / 0.19, 6);
    expect(stats.worstMs).toBe(100);
  });
  it('p95 は小さい順で floor(件数×0.95) 番目（測定スクリプトと同じ取り方）', () => {
    const deltas = Array.from({ length: 20 }, (_, i) => i + 1); // 1..20
    expect(frameStats(deltas)!.p95Ms).toBe(20); // floor(20*.95)=19 → 20
    const forty = Array.from({ length: 40 }, (_, i) => 40 - i); // 並びは問わない
    expect(frameStats(forty)!.p95Ms).toBe(39); // floor(40*.95)=38 → 39
  });
  it('渡した配列を並べ替えない', () => {
    const deltas = [30, 10, 20];
    frameStats(deltas);
    expect(deltas).toEqual([30, 10, 20]);
  });
});

describe('FrameWindow (直近 1 秒の rAF の時刻だけを持つ)', () => {
  it('窓の中の連続する時刻の差だけを間隔にする', () => {
    const window = new FrameWindow(1000);
    for (const t of [0, 16, 32, 48]) window.push(t);
    expect(window.deltas(48)).toEqual([16, 16, 16]);
  });
  it('1 秒より古い間隔は捨てる。間隔は終わりの時刻で数えるので、窓の外から窓の中への差は窓に入る', () => {
    const window = new FrameWindow(1000);
    for (const t of [0, 500, 1100, 1120, 1140]) window.push(t);
    // now=1600 → 窓は 600..1600。0→500 は終わりが外。500→1100 は終わりが中なので数える
    expect(window.deltas(1600)).toEqual([600, 20, 20]);
  });
  it('1 秒より長い止まり（描画の固まり）も、描き始めた後の最悪に出る', () => {
    const window = new FrameWindow(1000);
    for (const t of [0, 16, 32]) window.push(t);
    window.push(2032); // 2 秒固まった
    expect(window.deltas(2032)).toEqual([2000]);
    window.push(2048);
    expect(window.deltas(2048)).toEqual([2000, 16]);
  });
  it('reset の後（タブを隠した等）は止まっていた間の差を数えない', () => {
    const window = new FrameWindow(1000);
    window.push(0); window.push(16); window.reset(); window.push(5000); window.push(5016);
    expect(window.deltas(5016)).toEqual([16]);
  });
  it('持つ件数は窓の分に収まる（長く回しても増え続けない）', () => {
    const window = new FrameWindow(1000);
    for (let t = 0; t <= 60_000; t += 1000 / 120) window.push(t);
    expect(window.size).toBeLessThanOrEqual(122);
  });
});

describe('formatFrameStats', () => {
  it('fps は小数 1 桁、ms は小数 1 桁。無い時は横棒', () => {
    expect(formatFrameStats({ fps: 59.84, p95Ms: 16.71, worstMs: 18.25, frames: 60 })).toEqual({ fps: '59.8', p95: '16.7', worst: '18.3' });
    expect(formatFrameStats(null)).toEqual({ fps: '–', p95: '–', worst: '–' });
  });
});
