/** @vitest-environment jsdom */
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadAiToolChoice, saveAiToolChoice, subscribeAiToolChoice, useAiToolChoice } from './aiToolChoice';
import { AI_TOOL_STORAGE_KEY } from './aiToolSwitcher';

beforeEach(() => localStorage.clear());
afterEach(cleanup);

it('sme.aiTool を読み書きし、知らない値は無いものとして扱う', () => {
  expect(loadAiToolChoice()).toBeNull();
  saveAiToolChoice('codex');
  expect(localStorage.getItem(AI_TOOL_STORAGE_KEY)).toBe('codex');
  expect(loadAiToolChoice()).toBe('codex');
  localStorage.setItem(AI_TOOL_STORAGE_KEY, 'gemini');
  expect(loadAiToolChoice()).toBeNull();
});

it('片方で変えると、同じ窓のもう一方の部品も描き直す（帯と AI タブの同期）', () => {
  function Probe({ id }: { id: string }) { return <span data-testid={id}>{useAiToolChoice()}</span>; }
  const view = render(<><Probe id="bar" /><Probe id="tab" /></>);
  expect(view.getByTestId('bar').textContent).toBe('claude');
  act(() => saveAiToolChoice('antigravity'));
  expect(view.getByTestId('bar').textContent).toBe('antigravity');
  expect(view.getByTestId('tab').textContent).toBe('antigravity');
});

it('合図は同じ窓の保存と、別の窓の storage の両方で届く', () => {
  const listener = vi.fn();
  const stop = subscribeAiToolChoice(listener);
  saveAiToolChoice('codex');
  window.dispatchEvent(new StorageEvent('storage', { key: AI_TOOL_STORAGE_KEY, newValue: 'claude' }));
  window.dispatchEvent(new StorageEvent('storage', { key: 'other', newValue: 'claude' }));
  expect(listener.mock.calls).toEqual([['codex'], ['claude']]);
  stop();
  saveAiToolChoice('antigravity');
  expect(listener).toHaveBeenCalledTimes(2);
});
