/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { openSettings, toggleSettings } from '../appCommands';
import { useSettingsPage } from './useSettingsPage';

const press = (init: KeyboardEventInit) => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })); });

it('⌘, と Ctrl+, で開閉し、Shift 付きは無視する', () => {
  const { result } = renderHook(useSettingsPage);
  press({ key: ',', code: 'Comma', metaKey: true });
  expect(result.current.open).toBe(true);
  press({ key: ',', code: 'Comma', ctrlKey: true });
  expect(result.current.open).toBe(false);
  press({ key: '<', code: 'Comma', metaKey: true, shiftKey: true });
  expect(result.current.open).toBe(false);
});

it('openSettings() の合図で行を指定して開き、閉じると送り先を消す（次の開閉で古い行へ飛ばない）', () => {
  const { result } = renderHook(useSettingsPage);
  act(() => openSettings({ row: 'snap' }));
  expect(result.current).toMatchObject({ open: true, target: { row: 'snap' } });
  act(() => toggleSettings());
  expect(result.current).toMatchObject({ open: false, target: undefined });
  act(() => result.current.setOpen(value => !value));
  expect(result.current).toMatchObject({ open: true, target: undefined });
  act(() => openSettings());
  expect(result.current.target).toBeUndefined();
});
