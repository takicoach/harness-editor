/** @vitest-environment jsdom */
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { isSettingsChord, useSettingsShortcut } from './useSettingsShortcut';

afterEach(() => { cleanup(); document.body.innerHTML = ''; });
const press = (init: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

it('⌘, と Ctrl+, だけを設定のキーとみなす（JIS でも物理キーで拾う）', () => {
  const base = { key: ',', code: 'Comma', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, isComposing: false };
  expect(isSettingsChord(base)).toBe(true);
  expect(isSettingsChord({ ...base, metaKey: false, ctrlKey: true })).toBe(true);
  expect(isSettingsChord({ ...base, key: '、' })).toBe(true);
  expect(isSettingsChord({ ...base, metaKey: false })).toBe(false);
  expect(isSettingsChord({ ...base, shiftKey: true })).toBe(false);
  expect(isSettingsChord({ ...base, isComposing: true })).toBe(false);
  expect(isSettingsChord({ ...base, key: '.', code: 'Period' })).toBe(false);
});

it('押すと設定を開き、確認のダイアログが開いている間は開かない', () => {
  const open = vi.fn();
  renderHook(() => useSettingsShortcut(open));
  press({ key: ',', code: 'Comma', metaKey: true });
  expect(open).toHaveBeenCalledOnce();
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true');
  document.body.append(dialog);
  press({ key: ',', code: 'Comma', metaKey: true });
  expect(open).toHaveBeenCalledOnce();
});
