export const CURVE_CHANNELS = ['red', 'green', 'blue', 'luma'] as const;
export type CurveChannel = typeof CURVE_CHANNELS[number];
export type CurvePoint = { x: number; y: number };
export type ColorCurves = Partial<Record<CurveChannel, readonly CurvePoint[]>>;
export const MAX_CURVE_POINTS = 12;
export const IDENTITY_CURVE: readonly CurvePoint[] = [{x:0,y:0}, {x:100,y:100}];

export function isColorCurves(value: unknown): value is ColorCurves {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.entries(value).every(([key, points]) =>
    CURVE_CHANNELS.some(channel => channel === key) && Array.isArray(points) && points.length >= 2 &&
    points.length <= MAX_CURVE_POINTS && Array.from(points).every((point, index) => {
      if (point === null || typeof point !== 'object' || Array.isArray(point)) return false;
      const {x,y} = point;
      return Number.isInteger(x) && Number.isInteger(y) && y >= 0 && y <= 100 &&
        (index === 0 ? x === 0 : x > points[index - 1].x) && (index === points.length - 1 ? x === 100 : x < 100);
    }));
}

export function isIdentityColorCurves(curves: ColorCurves | undefined): boolean {
  return !curves || CURVE_CHANNELS.every(channel => curves[channel]?.every(point => point.x === point.y) ?? true);
}

// Hermite interpolation stays between each pair of control points. Flatten
// the tangent at a local extremum so a lift or dip does not ring.
export function curvePointAt(points: readonly CurvePoint[], x: number): number {
  if (x <= 0) return points[0]!.y;
  if (x >= 100) return points[points.length - 1]!.y;
  const right = points.findIndex(point => point.x >= x);
  const left = right - 1, start = points[left]!, end = points[right]!;
  const slope = (a: CurvePoint, b: CurvePoint) => (b.y - a.y) / (b.x - a.x);
  const tangent = (a: number, b: number) => a * b > 0 ? (2 * a * b) / (a + b) : 0;
  const delta = slope(start,end), width = end.x - start.x;
  const m0 = left > 0 ? tangent(slope(points[left - 1]!,start), delta) : delta;
  const m1 = right + 1 < points.length ? tangent(delta,slope(end,points[right+1]!)) : delta;
  const t = (x - start.x) / width, s = 1 - t;
  const y = s*s*((1+2*t)*start.y+t*width*m0) + t*t*((3-2*t)*end.y-s*width*m1);
  return Math.max(Math.min(start.y,end.y),Math.min(Math.max(start.y,end.y),y));
}

export const CURVE_TABLE_SIZE = 512;

/** RGBA is red, green, blue, master luminance. */
export function curveTable(curves: ColorCurves, size = CURVE_TABLE_SIZE): Float32Array<ArrayBuffer> {
  const samples = new Float32Array(size * CURVE_CHANNELS.length);
  for (let i = 0; i < size; i++) {
    const x = i * 100 / (size - 1);
    for (const [channelIndex,channel] of CURVE_CHANNELS.entries()) {
      const points = curves[channel];
      samples[i * CURVE_CHANNELS.length + channelIndex] = (points ? curvePointAt(points,x) : x) / 100;
    }
  }
  return samples;
}
