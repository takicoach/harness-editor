/** @vitest-environment jsdom */
import { afterEach, expect, it } from 'vitest';
import { requestThumbnailOnOpen, takeThumbnailIntent } from './workspaceIntent';

afterEach(() => sessionStorage.clear());

it('同じ案件への頼みは 1 回だけ受け取り、別の案件への頼みは捨てる', () => {
  requestThumbnailOnOpen('a');
  expect(takeThumbnailIntent('a')).toBe(true);
  expect(takeThumbnailIntent('a')).toBe(false);
  requestThumbnailOnOpen('a');
  expect(takeThumbnailIntent('b')).toBe(false);
  expect(takeThumbnailIntent('a')).toBe(false);
});
