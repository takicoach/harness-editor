/** @vitest-environment jsdom */
// src/app/native/windowGlass.test.tsx
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadWindowGlass, saveWindowGlass, useApplyWindowGlass, windowGlassSupported, WINDOW_GLASS_KEY } from './windowGlass';

beforeEach(() => { localStorage.clear(); document.documentElement.removeAttribute('data-glass'); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('保存が無ければ入、0 を保存すると切', () => {
  expect(loadWindowGlass()).toBe(true);
  saveWindowGlass(false);
  expect(localStorage.getItem(WINDOW_GLASS_KEY)).toBe('0');
  expect(loadWindowGlass()).toBe(false);
});

it('口の無いブラウザ・Mac 以外では印を付けず、窓にも知らせない', () => {
  vi.stubGlobal('harnessDesktop', { getPathForFile: () => '' });
  expect(windowGlassSupported()).toBe(false);
  renderHook(() => useApplyWindowGlass());
  expect(document.documentElement.hasAttribute('data-glass')).toBe(false);
});

it('Mac のデスクトップ版では根元の印と窓の vibrancy を設定に合わせ、切り替えは再起動なしで効く', () => {
  const setWindowGlass = vi.fn();
  vi.stubGlobal('harnessDesktop', { getPathForFile: () => '', setWindowGlass });
  const hook = renderHook(() => useApplyWindowGlass());
  expect(document.documentElement.hasAttribute('data-glass')).toBe(true);
  expect(setWindowGlass).toHaveBeenLastCalledWith(true);
  act(() => saveWindowGlass(false));
  expect(document.documentElement.hasAttribute('data-glass')).toBe(false);
  expect(setWindowGlass).toHaveBeenLastCalledWith(false);
  act(() => saveWindowGlass(true));
  expect(document.documentElement.hasAttribute('data-glass')).toBe(true);
  expect(setWindowGlass).toHaveBeenLastCalledWith(true);
  hook.unmount();
  expect(document.documentElement.hasAttribute('data-glass')).toBe(false);
});
