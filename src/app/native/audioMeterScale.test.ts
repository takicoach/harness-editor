import { describe, expect, it } from 'vitest';
import { METER_FLOOR_DB, METER_LABELS, PEAK_HOLD_MS, holdPeak, isClipped, meterFraction, peakToDb } from './audioMeterScale';

describe('音声メーターの換算（設計 §3・§7・§13-6）', () => {
  it('振幅を dB に（1 = 0 dB、0 は -Infinity）', () => {
    expect(peakToDb(1)).toBe(0);
    expect(peakToDb(0.5)).toBeCloseTo(-6.0206, 4);
    expect(peakToDb(0.001)).toBeCloseTo(-60, 6);
    expect(peakToDb(0)).toBe(-Infinity);
  });
  it('棒の高さは dB に対して直線（−60 で 0、0 で 1、範囲の外は端で止める）', () => {
    expect(METER_FLOOR_DB).toBe(-60);
    expect(meterFraction(0)).toBe(1);
    expect(meterFraction(-30)).toBe(0.5);
    expect(meterFraction(-60)).toBe(0);
    expect(meterFraction(6)).toBe(1);
    expect(meterFraction(-80)).toBe(0);
    expect(meterFraction(-Infinity)).toBe(0);
  });
  it('振り切れは 0 dBFS（振幅 1）以上', () => {
    expect(isClipped(1)).toBe(true);
    expect(isClipped(1.4)).toBe(true);
    expect(isClipped(0.999)).toBe(false);
  });
  it('最大値の線: 高い値で更新し、低い値は 1.5 秒保ち、1.5 秒たったら今の値へ置き直す', () => {
    expect(PEAK_HOLD_MS).toBe(1500);
    const first = holdPeak(null, -6, 0);
    expect(first).toEqual({ db: -6, at: 0 });
    expect(holdPeak(first, -3, 100)).toEqual({ db: -3, at: 100 });
    expect(holdPeak(first, -20, 1499)).toBe(first);
    expect(holdPeak(first, -20, 1500)).toEqual({ db: -20, at: 1500 });
  });
  it('目盛りの数字は上から 0, -6, …, -54、最下段は dB（等間隔）', () => {
    expect(METER_LABELS.map(label => label.text)).toEqual(['0', '-6', '-12', '-18', '-24', '-30', '-36', '-42', '-48', '-54', 'dB']);
    METER_LABELS.forEach((label, index) => expect(label.fraction).toBeCloseTo(1 - index / 10, 9));
  });
});
