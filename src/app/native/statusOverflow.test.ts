import { expect, it } from 'vitest';
import { fitStatusItems } from './statusOverflow';

it('全部入れば全部見せ、札は出さない', () => {
  expect(fitStatusItems([40, 60, 30], 130, 24)).toBe(3);
  expect(fitStatusItems([40, 60, 30], 134, 24, 2)).toBe(3);
  expect(fitStatusItems([], 0, 24)).toBe(0);
});

it('入らない時は右から順に「+N」へまとめ、札の幅も数える', () => {
  // 40+60+24=124 ≤ 125 → 2 つ見せて +1。
  expect(fitStatusItems([40, 60, 30], 125, 24)).toBe(2);
  // 40+60+24=124 > 120 → 1 つ見せて +2。
  expect(fitStatusItems([40, 60, 30], 120, 24)).toBe(1);
  // 間の幅も数える: 40+2+60+2+24=128 > 127 → 1 つ。
  expect(fitStatusItems([40, 60, 30], 127, 24, 2)).toBe(1);
  // 札しか入らない。
  expect(fitStatusItems([40, 60, 30], 30, 24)).toBe(0);
});
