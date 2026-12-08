import { expect, it } from 'vitest';
import { clampMonitorPan, monitorScale, MONITOR_MAGNIFICATIONS } from './monitorViewport';

it('uses the fitted scale until a numeric magnification is chosen', () => {
  expect(MONITOR_MAGNIFICATIONS[0]).toBe('fit');
  expect(monitorScale(0.35, 'fit')).toBe(0.35);
  expect(monitorScale(0.35, '25')).toBe(0.25);
  expect(monitorScale(0.35, '100')).toBe(1);
  expect(monitorScale(0.35, '200')).toBe(2);
});

it('pans the parts outside the monitor and clamps each axis at the picture edge', () => {
  const picture = { width: 1920, height: 1080 }, viewport = { width: 600, height: 400 };
  expect(clampMonitorPan({ x: -900, y: 80 }, picture, viewport)).toEqual({ x: -660, y: 80 });
  expect(clampMonitorPan({ x: 10, y: 12 }, { width: 400, height: 300 }, viewport)).toEqual({ x: 0, y: 0 });
});
