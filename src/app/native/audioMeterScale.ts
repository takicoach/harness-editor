// src/app/native/audioMeterScale.ts
/**
 * 音声メーターの目盛りと値の換算。
 * 目盛りは 0〜−60 dB を等間隔（dB に対して直線）。6 dB ごとに数字、最下段は「dB」。最大値の線は 1.5 秒保つ。
 * 1.5 秒の後は今の値の位置へ置き直す。
 */
export const METER_FLOOR_DB = -60;
export const METER_LABEL_STEP_DB = 6;
export const PEAK_HOLD_MS = 1500;

/** 振幅（1 = 0 dBFS）を dB に。0 以下は -Infinity。 */
export function peakToDb(peak: number): number {
  return peak > 0 ? 20 * Math.log10(peak) : -Infinity;
}

/** dB を棒の高さの割合に（下端 −60 dB が 0、上端 0 dB が 1 の直線。範囲の外は端で止める）。 */
export function meterFraction(db: number): number {
  if (!(db > METER_FLOOR_DB)) return 0;
  return Math.min(1, (db - METER_FLOOR_DB) / -METER_FLOOR_DB);
}

/** 振り切れ（0 dBFS 以上）。 */
export function isClipped(peak: number): boolean {
  return peak >= 1;
}

export interface PeakHold { db: number; at: number }

/** 最大値の線。高い値が来たら更新し、保ってから 1.5 秒たったら今の値で置き直す。 */
export function holdPeak(previous: PeakHold | null, db: number, now: number): PeakHold {
  if (!previous || db >= previous.db || now - previous.at >= PEAK_HOLD_MS) return { db, at: now };
  return previous;
}

export interface MeterLabel { text: string; /** 下端からの割合（0〜1）。 */ fraction: number }

/** 目盛りの数字（上から 0, -6, …, -54。最下段の −60 は「dB」）。 */
export const METER_LABELS: readonly MeterLabel[] = Array.from({ length: -METER_FLOOR_DB / METER_LABEL_STEP_DB + 1 }, (_, index) => {
  const db = -index * METER_LABEL_STEP_DB;
  return { text: db === METER_FLOOR_DB ? 'dB' : String(db), fraction: meterFraction(db) };
});
