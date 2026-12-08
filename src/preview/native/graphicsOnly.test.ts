import { describe, expect, it } from 'vitest';
import { fixture } from '../../core/sequence/fixtures';
import { ScenePlan } from '../../core/sequence/scenePlan';
import { rational as r } from '../../core/sequence/time';
import { graphicsOnlyScene, hasGraphics, isGraphicContent } from './graphicsOnly';

describe('isGraphicContent', () => {
  it('keeps telops, titles and shapes and drops media, images and scene fades', () => {
    expect(isGraphicContent({ kind: 'telop', data: { text: 'a' } }, true)).toBe(true);
    expect(isGraphicContent({ kind: 'telop', data: { text: 'a' } }, false)).toBe(false);
    expect(isGraphicContent({ kind: 'telop', data: { text: 'a', manual: true } }, false)).toBe(true);
    expect(isGraphicContent({ kind: 'title', data: { text: 't' }, style: { top: 0, left: 0, fontSize: 40 } }, false)).toBe(true);
    expect(isGraphicContent({ kind: 'shape', data: { kind: 'rect', x1: 0, y1: 0, x2: 1, y2: 1, color: '#fff', thickness: 'medium' } as never }, false)).toBe(true);
    expect(isGraphicContent({ kind: 'video', assetId: 'a', streamIndex: 0, sourceIn: r(0), rate: r(1) }, true)).toBe(false);
    expect(isGraphicContent({ kind: 'image', assetId: 'a' }, true)).toBe(false);
    expect(isGraphicContent({ kind: 'scene-fade', color: '#000', phase: 'head' }, true)).toBe(false);
  });
});
describe('graphicsOnlyScene', () => {
  it('filters the planned frame to graphics and clears transitions', () => {
    const plan = new ScenePlan(fixture());
    const planned = plan.frame(60);
    expect(planned.visuals.map(v => v.clip.id)).toEqual(['video', 'telop']);
    const scene = graphicsOnlyScene(planned, true);
    expect(scene.visuals.map(v => v.clip.id)).toEqual(['telop']); expect(scene.transitions).toEqual([]); expect(scene.frame).toBe(60);
    expect(graphicsOnlyScene(planned, false).visuals).toEqual([]);
    expect(hasGraphics(plan.frame(10), true)).toBe(false); expect(hasGraphics(plan.frame(60), true)).toBe(true);
  });
});
