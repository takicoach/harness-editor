import { expect, it } from 'vitest';
import { retainSelection } from './retainSelection';

const clips = [{ id: 'a' }, { id: 'b' }];
it('returns the very same array when every selected clip still exists', () => {
  const ids = ['a', 'b'];
  expect(retainSelection(ids, clips)).toBe(ids);
  const none: string[] = [];
  expect(retainSelection(none, clips)).toBe(none);
});
it('drops the ids of clips that disappeared', () => {
  expect(retainSelection(['a', 'gone', 'b'], clips)).toEqual(['a', 'b']);
  expect(retainSelection(['gone'], clips)).toEqual([]);
});
