/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NativeProModeIntro } from './NativeProModeIntro';

afterEach(cleanup);
const region = (view: ReturnType<typeof render>) => view.getByRole('region', { name: '編集タブの案内' });

it('トラックで編集する編集タブであることと、隠し方を伝える（配置の 2 択は出さない）', () => {
  const view = render(<NativeProModeIntro onHelp={() => {}} onClose={() => {}} />);
  expect(region(view).textContent).toContain('トラックで編集する編集タブです');
  expect(region(view).textContent).toContain('設定 → 編集タブを出す');
  expect(region(view).textContent).not.toContain('プロモード');
  expect(view.queryByRole('button', { name: 'Harness のまま' })).toBeNull();
});

it('「使い方を見る」は使い方を開いて閉じる。「案内を閉じる」は閉じるだけ', () => {
  const onHelp = vi.fn(), onClose = vi.fn();
  const view = render(<NativeProModeIntro onHelp={onHelp} onClose={onClose} />);
  fireEvent.click(view.getByRole('button', { name: '使い方を見る' }));
  expect([onHelp.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 1]);
  fireEvent.click(view.getByRole('button', { name: '案内を閉じる' }));
  expect([onHelp.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 2]);
});

it('出た時にフォーカスを奪わず、キー操作は外へ伝わる', () => {
  const view = render(<NativeProModeIntro onHelp={() => {}} onClose={() => {}} />);
  expect(region(view).contains(document.activeElement)).toBe(false);
  const seen: string[] = [];
  const spy = (e: KeyboardEvent) => seen.push(e.code);
  document.addEventListener('keydown', spy);
  const event = new KeyboardEvent('keydown', { key: 'c', code: 'KeyC', bubbles: true, cancelable: true });
  region(view).dispatchEvent(event);
  document.removeEventListener('keydown', spy);
  expect(seen).toEqual(['KeyC']);
  expect(event.defaultPrevented).toBe(false);
});
