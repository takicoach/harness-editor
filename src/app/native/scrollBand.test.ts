import { describe, expect, it } from 'vitest';
import { SCROLL_BAND_MIN, scrollBand, scrollBandSpan, scrollBandStep } from './scrollBand';

describe('scrollBand（見える範囲を固定の区画に丸める。タイムラインを滑らかにする 段階 1-2）', () => {
  it('区画の幅は画面の幅の半分（狭すぎる時は下限）', () => {
    expect(scrollBandStep(1200)).toBe(600);
    expect(scrollBandStep(1201)).toBe(601);
    expect(scrollBandStep(0)).toBe(SCROLL_BAND_MIN);
    expect(scrollBandStep(40)).toBe(SCROLL_BAND_MIN);
  });

  it('区画の中のスクロールでは同じ値、またいだ時だけ変わる', () => {
    expect(scrollBand(0, 1200)).toBe(0);
    expect(scrollBand(599, 1200)).toBe(0);
    expect(scrollBand(600, 1200)).toBe(1);
    expect(scrollBand(1199.5, 1200)).toBe(1);
    expect(scrollBand(1200, 1200)).toBe(2);
    // 1px ずつ送って、値が変わるのは区画の境目だけ
    const changes: number[] = [];
    for (let left = 1; left <= 3000; left++) if (scrollBand(left, 1200) !== scrollBand(left - 1, 1200)) changes.push(left);
    expect(changes).toEqual([600, 1200, 1800, 2400, 3000]);
  });

  it('負のスクロール（弾みで戻る時）は 0 の区画', () => {
    expect(scrollBand(-30, 1200)).toBe(0);
  });

  it('描く範囲は区画のどの位置でも見える範囲を含み、前後に余白を持つ', () => {
    const viewport = 1200, visible = 1068, step = scrollBandStep(viewport);
    for (const band of [0, 1, 2, 7]) {
      const span = scrollBandSpan(band, viewport, visible);
      for (let scroll = band * step; scroll < (band + 1) * step; scroll += 7) {
        expect(span.start).toBeLessThanOrEqual(scroll);
        expect(span.end).toBeGreaterThanOrEqual(scroll + visible);
      }
      // 区画の右端まで送っても、さらに余白の分だけ右が描かれている
      expect(span.end - ((band + 1) * step + visible)).toBeGreaterThan(0);
      // 左の余白（0 より左は描かない）
      if (band > 0) expect(band * step - span.start).toBeGreaterThan(0);
      else expect(span.start).toBe(0);
    }
  });

  it('描く範囲は区画が同じなら同じ値（描き直さない）', () => {
    expect(scrollBandSpan(scrollBand(610, 1200), 1200, 1068)).toEqual(scrollBandSpan(scrollBand(1190, 1200), 1200, 1068));
    expect(scrollBandSpan(scrollBand(1190, 1200), 1200, 1068)).not.toEqual(scrollBandSpan(scrollBand(1200, 1200), 1200, 1068));
  });

  it('見える幅が 0 以下でも壊れない', () => {
    const span = scrollBandSpan(0, 0, -132);
    expect(span.start).toBe(0);
    expect(span.end).toBeGreaterThan(0);
  });
});
