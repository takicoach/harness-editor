/** @vitest-environment jsdom */
// 画面の試験（jsdom）は agent.ts 経由でこのファイルを読み込む。import.meta.url が file URL でなくても読み込みが壊れないこと。
import { expect, it } from 'vitest';

it('jsdom の環境でも読み込めて、道具を作れる', async () => {
  const mod = await import('./cutoutTool');
  expect(typeof mod.createCutoutTool).toBe('function');
  expect(() => mod.createCutoutTool({ platform: 'linux' }).availability()).not.toThrow();
});
