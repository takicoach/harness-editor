import { describe, expect, it } from 'vitest';
import { toolsFor, zoomStep, timelineToolZoom } from './editTools';

describe('タブごとの工具', () => {
  it('詰めて調整・つなぎ目を動かす は編集タブ（常にトラック配置）だけ', () => {
    expect(toolsFor('edit', 'track')).toEqual(['select', 'track-select', 'track-select-back', 'ripple', 'roll', 'fit-duration-by-speed', 'razor', 'slip', 'slide', 'range', 'hand', 'zoom', 'rect-mask', 'ellipse-mask']);
    for (const [mode, style] of [['finish', 'track'], ['review', 'track'], ['finish', 'track-only']] as const)
      expect(toolsFor(mode, style)).toEqual(['select', 'razor', 'range']);
  });
  it('track-only でも編集タブだけ追加の編集配置の工具', () => {
    expect(toolsFor('edit', 'track-only')).toEqual(['select', 'track-select', 'track-select-back', 'ripple', 'roll', 'fit-duration-by-speed', 'razor', 'slip', 'slide', 'range', 'hand', 'zoom', 'rect-mask', 'ellipse-mask']);
    expect(toolsFor('finish', 'track-only')).toEqual(['select', 'razor', 'range']);
  });
});

describe('ズームの刻み', () => {
  it('拡大は 2 倍、縮小は半分。全体表示の倍率より小さく・12 より大きくしない', () => {
    expect(zoomStep(1.5, 1, 0.5)).toBe(3); expect(zoomStep(1.5, -1, 0.5)).toBe(0.75);
    expect(zoomStep(1.5, -1, 1)).toBe(1); expect(zoomStep(8, 1, 0.5)).toBe(12);
  });
});

it('anchors click zoom at the pointer and fits the same range in either drag direction', () => {
  const viewport = { zoom: 1, minZoom: 0.25, gutter: 200, width: 800 };
  expect(timelineToolZoom(viewport, 410, 410, false)).toEqual({ zoom: 2, start: 410, destination: 410 });
  expect(timelineToolZoom(viewport, 410, 410, true)).toEqual({ zoom: 0.5, start: 410, destination: 410 });
  for (const [start, end] of [[350, 500], [500, 350]])
    expect(timelineToolZoom(viewport, start!, end!, false)).toEqual({ zoom: 4, start: 350, destination: 200 });
  expect(timelineToolZoom(viewport, 410, 419, false).zoom).toBe(12);
});
