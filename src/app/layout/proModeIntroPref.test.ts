/** @vitest-environment jsdom */
import { afterEach, expect, it } from 'vitest';
import { markProModeIntroShown, proModeIntroShown } from './proModeIntroPref';

afterEach(() => localStorage.clear());
it('記録が無ければ未表示、記録したら表示済み。旧い配置の案内の記録は見ない', () => {
  localStorage.setItem('sme-edit-style-intro-v1', '{"v":1,"shown":true}');
  expect(proModeIntroShown()).toBe(false);
  markProModeIntroShown();
  expect(localStorage.getItem('sme-pro-mode-intro-v1')).toBe('{"v":1,"shown":true}');
  expect(proModeIntroShown()).toBe(true);
});
