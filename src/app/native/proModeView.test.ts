/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { editTabVisible, openingMode, useEndWhenInactive, useTutorialProMode } from './proModeView';

afterEach(() => localStorage.clear());

it('記録が編集で終わっていても、プロモードが切なら仕上げで開く（右の欄の引き継ぎもこのモードで判定する）', () => {
  expect(openingMode('edit', false)).toBe('finish');
  expect(openingMode('edit', true)).toBe('edit');
  expect(openingMode('review', false)).toBe('review');
});

it('編集タブは、プロモードが入か、まだ編集にいる間（仕上げへ移れなかった間）は出す', () => {
  expect(editTabVisible(false, 'finish')).toBe(false);
  expect(editTabVisible(false, 'edit')).toBe(true);
  expect(editTabVisible(true, 'finish')).toBe(true);
});

it('有料の取り込み案内の間だけプロモードを入にし、案内が終われば戻す。保存値は書き換えない', () => {
  localStorage.setItem('sme-edit-style-v1', '{"v":1,"style":"harness","pro":false}');
  const { result, rerender } = renderHook(({ active }) => { const pro = useTutorialProMode(); useEndWhenInactive(active, pro.end); return pro; }, { initialProps: { active: true } });
  expect(result.current.on).toBe(false);
  act(() => result.current.enter());
  expect(result.current.on).toBe(true);
  rerender({ active: false });
  expect(result.current.on).toBe(false);
  expect(localStorage.getItem('sme-edit-style-v1')).toBe('{"v":1,"style":"harness","pro":false}');
});
