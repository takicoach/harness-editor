import { describe, expect, it } from 'vitest';
import { applySequenceCommand } from './commands';
import { fixture } from './fixtures';
import type { SequenceDocument } from './model';
import { ownershipFragments } from './rippleOwnershipContext';
import { F0 } from './rippleScope.fixture';

/** 命令の中の対応表（rebuild の断片）が、命令の前の文書を抱えていないか。値をたどって文書そのものを探す。 */
function reachesAny(root: unknown, documents: readonly SequenceDocument[]): boolean {
  const targets = new Set<unknown>(documents);
  const seen = new Set<unknown>();
  const stack: unknown[] = [root];
  while (stack.length) {
    const value = stack.pop();
    if (value === null || typeof value !== 'object' || seen.has(value)) continue;
    if (targets.has(value)) return true;
    seen.add(value);
    if (value instanceof Map) {
      for (const [key, item] of value) stack.push(key, item);
      continue;
    }
    stack.push(...Object.values(value));
  }
  return false;
}

describe('編集を続けても、前の文書を抱え続けない（C1 I-4）', () => {
  it('普段の文書: 分割・削除・分割の後の対応表は、どの前の文書も持たない', () => {
    const first = fixture();
    const second = applySequenceCommand(first, { type: 'split', clipIds: ['music'], frame: 100 });
    const third = applySequenceCommand(second, { type: 'delete', clipIds: ['video'], linked: false });
    const fourth = applySequenceCommand(third, { type: 'split', clipIds: ['audio'], frame: 50, linked: false });
    for (const result of [second, third, fourth]) {
      const receipt = ownershipFragments(result);
      expect(receipt).toBeDefined();
      expect(reachesAny(receipt, [first, second, third])).toBe(false);
    }
  });
  it('ロックで詰めた文書: 続けて編集しても、対応表は前の文書を持たない', () => {
    const first = applySequenceCommand(F0(), { type: 'ripple-delete', startFrame: 30, endFrame: 60, preserveTrackIds: ['bgm'] });
    expect(first.rippleCompletion).toBeDefined();
    const second = applySequenceCommand(first, { type: 'split', clipIds: ['v1'], frame: 20 });
    const third = applySequenceCommand(second, { type: 'delete', clipIds: ['music'] });
    for (const result of [second, third]) {
      const receipt = ownershipFragments(result);
      expect(receipt).toBeDefined();
      expect(reachesAny(receipt, [first, second])).toBe(false);
    }
  });
});
