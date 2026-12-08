import { describe, expect, it } from 'vitest';
import { applySequenceCommand } from './commands';
import { F0, F4, scopedCut } from './rippleScope.fixture';
import { captionInputDigest, sameCaptionInput } from './speedCaptionLedger';
import { rational } from './time';

/** 再現できる乱数（mulberry32）。 */
function randomFrom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** JSON の書き方で迷いやすい値（有理数・undefined・NaN・-0・配列の穴）を混ぜた値を作る。 */
function randomValue(random: () => number, depth: number): unknown {
  const roll = random();
  if (depth <= 0 || roll < 0.3) {
    const leaves: unknown[] = [0, -0, 1, 2, NaN, Infinity, null, undefined, '', 'a', 'b', true, false,
      rational(1, 2), { num: 2, den: 4 }, { num: 1, den: 2, extra: undefined }, { den: 2, num: 1 }, { num: 1, den: 0 }];
    return leaves[Math.floor(random() * leaves.length)];
  }
  if (roll < 0.6) return Array.from({ length: Math.floor(random() * 4) }, () => randomValue(random, depth - 1));
  const record: Record<string, unknown> = {};
  const keys = ['a', 'b', 'num', 'den', 'c'];
  for (const key of keys) if (random() < 0.5) record[key] = randomValue(random, depth - 1);
  return record;
}

/** 値の一部だけを変えた（または変えない）写しを作る。触らない枝は同じ参照のまま。 */
function nearCopy(random: () => number, value: unknown, depth: number): unknown {
  if (random() < 0.15) return randomValue(random, depth);
  if (Array.isArray(value)) return value.map(item => random() < 0.5 ? item : nearCopy(random, item, depth - 1));
  if (value && typeof value === 'object') {
    const copy: Record<string, unknown> = { ...(value as Record<string, unknown>) };
    for (const key of Object.keys(copy)) if (random() < 0.4) copy[key] = nearCopy(random, copy[key], depth - 1);
    if (random() < 0.1) copy.added = undefined;
    return copy;
  }
  return random() < 0.2 ? structuredClone(value) : value;
}

const sameDigest = (a: unknown, b: unknown): boolean => captionInputDigest(a) === captionInputDigest(b);

describe('sameCaptionInput は、文書全体のハッシュの比較（captionInputDigest の一致）と同じ答えを返す', () => {
  it('乱数の値 2,000 組で、ハッシュの比較と答えが一致する', () => {
    const random = randomFrom(7);
    let equalPairs = 0;
    for (let index = 0; index < 2000; index++) {
      const left = randomValue(random, 4);
      const right = random() < 0.5 ? nearCopy(random, left, 4) : randomValue(random, 4);
      const expected = sameDigest(left, right);
      if (expected) equalPairs++;
      expect(sameCaptionInput(left, right), JSON.stringify([left, right])).toBe(expected);
    }
    // 等しい組と違う組の両方を十分に含む。
    expect(equalPairs).toBeGreaterThan(200);
    expect(equalPairs).toBeLessThan(1800);
  });
  it('版 3 の文書の命令の前後（版と記録を除く）で、ハッシュの比較と答えが一致する', () => {
    const plain = scopedCut(F0(), 30, 60, ['bgm']);
    const speed = scopedCut(F4(rational(1)), 100, 110, ['bgm']);
    const pairs = [
      [plain, applySequenceCommand(plain, { type: 'split', clipIds: ['music'], frame: 10 })],
      [plain, applySequenceCommand(plain, { type: 'update-clip', clipId: 'music', patch: { name: '音楽' } })],
      [plain, { ...plain, editNotes: [] }],
      [plain, structuredClone(plain)],
      [speed, applySequenceCommand(speed, { type: 'set-native-global-speed', rate: rational(2) })],
      [speed, structuredClone(speed)],
    ] as const;
    for (const [before, after] of pairs) {
      const left = { ...before, rippleCompletion: undefined, revision: 0 };
      const right = { ...after, rippleCompletion: undefined, revision: 0 };
      expect(sameCaptionInput(left, right)).toBe(sameDigest(left, right));
    }
  });
});
