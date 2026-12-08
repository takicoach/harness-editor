// src/server/systemLoad.test.ts — 重ジョブ負荷ゲートの算出表・allowed/409形・force貫通を検証。
import { describe, it, expect, afterEach, vi } from 'vitest';
import { recommendedMaxHeavyJobs, heavyJobGate, heavyJobCounts } from './systemLoad';
import { voiceNotes } from './voiceNoteSlot';
import { voiceWorker } from './voiceWorker';
import { activeSequenceStillCount } from './sequence/stillFrame';

const GB = 1024 ** 3;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('recommendedMaxHeavyJobs', () => {
  it('(10コア,24GB) → 2', () => {
    expect(recommendedMaxHeavyJobs(10, 24 * GB)).toBe(2);
  });

  it('(4コア,8GB) → 1（下限1で切り上げ）', () => {
    expect(recommendedMaxHeavyJobs(4, 8 * GB)).toBe(1);
  });

  it('(16コア,64GB) → 4', () => {
    expect(recommendedMaxHeavyJobs(16, 64 * GB)).toBe(4);
  });

  it("envOverride '5' → 5（環境変数優先）", () => {
    expect(recommendedMaxHeavyJobs(10, 24 * GB, '5')).toBe(5);
  });

  it("envOverride '0' → 算出値へフォールバック", () => {
    expect(recommendedMaxHeavyJobs(10, 24 * GB, '0')).toBe(2);
  });

  it("envOverride 'abc' → 算出値へフォールバック", () => {
    expect(recommendedMaxHeavyJobs(10, 24 * GB, 'abc')).toBe(2);
  });
});

describe('heavyJobGate', () => {
  it('running < recommendedMax なら allowed:true', () => {
    const result = heavyJobGate(false, {
      counts: [() => 0],
      cores: 10,
      memBytes: 24 * GB,
    });
    expect(result).toEqual({ allowed: true });
  });

  it('running >= recommendedMax なら 409 形（confirmation-required 相当）で拒否する', () => {
    const result = heavyJobGate(false, {
      counts: [() => 1, () => 1],
      cores: 4,
      memBytes: 8 * GB,
    });
    expect(result).toEqual({ allowed: false, running: 2, recommendedMax: 1 });
  });

  it('force:true は running が上限以上でも allowed:true を貫通させる', () => {
    const result = heavyJobGate(true, {
      counts: [() => 5],
      cores: 4,
      memBytes: 8 * GB,
    });
    expect(result).toEqual({ allowed: true });
  });

  it('複数 counts の合計で running を算出する', () => {
    const result = heavyJobGate(false, {
      counts: [() => 1, () => 0, () => 1],
      cores: 16,
      memBytes: 64 * GB,
    });
    expect(result).toEqual({ allowed: true });
  });

  it('SME_MAX_HEAVY_JOBS 環境変数で recommendedMax を上書きしてゲートする', () => {
    vi.stubEnv('SME_MAX_HEAVY_JOBS', '1');
    const result = heavyJobGate(false, {
      counts: [() => 1],
      cores: 10,
      memBytes: 24 * GB,
    });
    expect(result).toEqual({ allowed: false, running: 1, recommendedMax: 1 });
  });
});

describe('heavyJobCounts', () => {
  it('独自文字起こしと書き出し、受け渡し先の編集ソフトへの書き出し、スライドの書き出し・動画への取り込み・音声指示とその準備、PNG 保存（縮小画像は数えない）を含む13件の activeCount を返す（既定は全て 0）', () => {
    const counts = heavyJobCounts();
    expect(counts).toHaveLength(13);
    expect(counts).toContain(activeSequenceStillCount);
    for (const count of counts) {
      expect(typeof count).toBe('function');
      expect(count()).toBe(0);
    }
  });

  it('文字化の準備中は 1 本と数えるが、音声指示の受付は自分が引き継ぐ準備を数えない', () => {
    const loading = vi.spyOn(voiceWorker, 'isLoading').mockReturnValue(true);
    try {
      const total = (counts: Array<() => number>) => counts.reduce((sum, count) => sum + count(), 0);
      expect(total(heavyJobCounts())).toBe(1);
      expect(total(heavyJobCounts({ voiceLoading: false }))).toBe(0);
    } finally {
      loading.mockRestore();
    }
  });

  it('音声指示の文字化が動いている間は 1 本として数える', () => {
    const controller = voiceNotes.acquire('p1')!;
    try {
      expect(heavyJobCounts().reduce((sum, count) => sum + count(), 0)).toBe(1);
    } finally {
      voiceNotes.release(controller);
    }
  });

});
