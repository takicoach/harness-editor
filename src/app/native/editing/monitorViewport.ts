export const MONITOR_MAGNIFICATIONS = ['fit', '10', '25', '50', '75', '100', '150', '200', '400', '800', '1600'] as const;
export type MonitorMagnification = typeof MONITOR_MAGNIFICATIONS[number];

export function monitorScale(fit: number, magnification: MonitorMagnification): number {
  return magnification === 'fit' ? fit : Number(magnification) / 100;
}

type Size = { width: number; height: number };

export function clampMonitorPan(point: { x: number; y: number }, picture: Size, viewport: Size) {
  const x = Math.max(0, (picture.width - viewport.width) / 2);
  const y = Math.max(0, (picture.height - viewport.height) / 2);
  return { x: Math.max(-x, Math.min(x, point.x)) || 0, y: Math.max(-y, Math.min(y, point.y)) || 0 };
}
