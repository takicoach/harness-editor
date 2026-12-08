import { EMPTY_SEQUENCE_RATES } from '../../shared/emptySequenceFormat';
import { isRational, type Rational } from './time';

const NTSC_RATES = EMPTY_SEQUENCE_RATES.filter(rate => rate.den === 1001);
// Keep the integer rates first, as before, if two approximations are equally close.
const STANDARD_RATES = [...EMPTY_SEQUENCE_RATES.filter(rate => rate.den === 1), ...NTSC_RATES];

function gcd(a: number, b: number): number { return b === 0 ? Math.abs(a) : gcd(b, a % b); }
export function reduceRational(value: Rational): Rational {
  const divisor = gcd(value.num, value.den) || 1;
  return { num: value.num / divisor, den: value.den / divisor };
}

export const validVideoFps = (rate: Rational | undefined): rate is Rational => isRational(rate) && rate.num > 0;

/** 2997/100 など NTSC と 0.02% 未満だけ違う丸め表記を、同じコマ数のまま正確な速さへ寄せる。 */
export function nominalFps(fps: Rational): { fps: Rational; changed: boolean } {
  const value = fps.num / fps.den;
  for (const { num, den } of NTSC_RATES) {
    const ntsc = num / den;
    if (Math.abs(value - ntsc) / ntsc < 2e-4) {
      const reduced = reduceRational(fps);
      return reduced.num === num && reduced.den === den ? { fps, changed: false } : { fps: { num, den }, changed: true };
    }
  }
  return { fps, changed: false };
}

export function nearbyStandardVideoFps(rate: Rational): Rational | undefined {
  const value = rate.num / rate.den;
  const distance = (fps: Rational) => Math.abs(value - fps.num / fps.den);
  const { num, den } = STANDARD_RATES.reduce((best, fps) => distance(fps) < distance(best) ? fps : best);
  const delta = BigInt(rate.num) * BigInt(den) - BigInt(num) * BigInt(rate.den);
  if ((delta < 0n ? -delta : delta) * 100n <= BigInt(num) * BigInt(rate.den)) return { num, den };
}

/** 最初の素材から作品を作る時だけ、標準から外れた平均を撮影時の名目に寄せる。素材の情報はそのまま使う。 */
export function initialVideoFps(average: Rational, nominal?: Rational): Rational {
  if (!validVideoFps(nominal)) return average;
  const { num, den } = reduceRational(nominalFps(average).fps);
  if (STANDARD_RATES.some(rate => rate.num === num && rate.den === den)) return average;
  return nearbyStandardVideoFps(nominal) ?? average;
}
