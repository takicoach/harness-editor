import { curveTable, isIdentityColorCurves } from './colorCurves';
import { applyGradeChannel, colorGradeUniformRows, colorWheelTransfers, DEFAULT_COLOR_GRADE, type ColorGrade } from './colorGrade';
import { selectiveHslUniform } from './colorHsl';
import { applyCube, clamp01, type CubeLut, type RGB } from '../preview/native/lut';

/** compositor.ts の curveSample と同じ、RGBA それぞれの隣接テクセルの補間。 */
function channelAt(table: Float32Array, value: number, channel: number): number {
  const last = table.length / 4 - 1, position = clamp01(value) * last;
  const left = Math.floor(position), fraction = position - left;
  return table[left * 4 + channel]! * (1 - fraction) + table[Math.min(left + 1, last) * 4 + channel]! * fraction;
}

type HslUniform = ReturnType<typeof selectiveHslUniform>;
function colorInHueRange(rgb: RGB, [center, radius, saturation, light]: HslUniform): RGB {
  const [r, g, b] = rgb;
  const high = Math.max(r, g, b), low = Math.min(r, g, b), delta = high - low;
  if (delta < .00001) return rgb;
  const sector = high === r ? (g - b) / delta : high === g ? 2 + (b - r) / delta : 4 + (r - g) / delta;
  const hue = sector / 6 - Math.floor(sector / 6);
  const diff = Math.abs(hue - center), distance = Math.min(diff, 1 - diff);
  const t = clamp01((distance - .8 * radius) / (.2 * radius));
  const weight = radius >= .5 ? 1 : 1 - t * t * (3 - 2 * t);
  if (!weight) return rgb;
  const oldLight = (high + low) / 2;
  const nextLight = clamp01(oldLight + light * weight);
  const nextSat = clamp01(delta / (1 - Math.abs(2 * oldLight - 1)) + saturation * weight);
  const chroma = (1 - Math.abs(2 * nextLight - 1)) * nextSat;
  const channel = (offset: number) => {
    const component = clamp01(Math.abs((hue * 6 + offset) % 6 - 3) - 1);
    return clamp01(nextLight + (component - .5) * chroma);
  };
  return [channel(0), channel(4), channel(2)];
}

function floatRgb(rgb: RGB): RGB {
  return [Math.fround(rgb[0]), Math.fround(rgb[1]), Math.fround(rgb[2])];
}

/** Prepare the native shader's uniform values and curve texture once for all input pixels. */
export function colorPixelTransform(grade: ColorGrade = DEFAULT_COLOR_GRADE, lut?: { table: CubeLut; intensity: number }): (rgb: RGB) => RGB {
  const matrix = colorGradeUniformRows(grade);
  const wheels = colorWheelTransfers(grade);
  const curves = grade.curves && !isIdentityColorCurves(grade.curves) ? curveTable(grade.curves) : undefined;
  const hsl = selectiveHslUniform(grade.selectiveHsl);
  // WebGL uploads DOMAIN_MIN/MAX and intensity as floats. Keep the original grid for the lookup.
  const table = lut && { ...lut.table, domainMin: floatRgb(lut.table.domainMin), domainMax: floatRgb(lut.table.domainMax) };
  const intensity = Math.fround(lut?.intensity ?? 0);
  return rgb => {
    const channel = (i: 0 | 1 | 2) => applyGradeChannel(rgb, matrix[i], wheels[i]);
    let color: RGB = [channel(0), channel(1), channel(2)];
    if (curves) {
      const luma = .2126 * color[0] + .7152 * color[1] + .0722 * color[2];
      const shift = channelAt(curves, luma, 3) - luma;
      color = [channelAt(curves, color[0] + shift, 0), channelAt(curves, color[1] + shift, 1), channelAt(curves, color[2] + shift, 2)];
    }
    if (hsl[1] > 0) color = colorInHueRange(color, hsl);
    return table && intensity > 0 ? applyCube(table, floatRgb(color), intensity) : color;
  };
}
