/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openCommandPalette } from '../appCommands';
import { CommandPalette } from './CommandPalette';
import type { PaletteItem } from './paletteModel';

afterEach(() => { cleanup(); vi.useRealTimers(); });

function setup(extra: { modKTaken?: boolean; modPTaken?: boolean; loadMore?: (signal: AbortSignal) => Promise<PaletteItem[]> } = {}) {
  const split = vi.fn(), snap = vi.fn(), project = vi.fn();
  const items = (): PaletteItem[] => [
    { id: 'split', group: 'actions', label: '再生位置で分割', keys: '⌘ K', run: split },
    { id: 'snap', group: 'settings', label: 'スナップを最初から ON', hint: '設定 · タイムライン', run: snap },
    { id: 'p1', group: 'projects', label: '旅行の動画', run: project },
  ];
  render(<CommandPalette items={items} {...extra} />);
  return { split, snap, project };
}
const press = (init: KeyboardEventInit) => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })); });
const input = () => screen.getByRole('combobox', { name: '操作・設定・案件・素材を探す' });

describe('CommandPalette', () => {
  it('⌘K で開き、検索欄に焦点。小見出しつきの結果を出し、もう一度 ⌘K で閉じる', () => {
    setup();
    expect(screen.queryByRole('dialog', { name: '検索窓' })).toBeNull();
    press({ key: 'k', code: 'KeyK', metaKey: true });
    expect(screen.getByRole('dialog', { name: '検索窓' })).toBeTruthy();
    expect(document.activeElement).toBe(input());
    expect(screen.getAllByRole('group').map(group => group.getAttribute('aria-label'))).toEqual(['操作', '設定の項目', '案件']);
    press({ key: 'k', code: 'KeyK', metaKey: true });
    expect(screen.queryByRole('dialog', { name: '検索窓' })).toBeNull();
  });

  it('⌘K が画面の操作に割り当てられている時は開かず（割り当てへ届く）、⌘P で開く', () => {
    setup({ modKTaken: true });
    const event = new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, bubbles: true, cancelable: true });
    act(() => { window.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(false);
    expect(screen.queryByRole('dialog', { name: '検索窓' })).toBeNull();
    press({ key: 'p', code: 'KeyP', ctrlKey: true });
    expect(screen.getByRole('dialog', { name: '検索窓' })).toBeTruthy();
  });

  it('⌘P が画面の操作に割り当てられている時は ⌘P で開かず（割り当てへ届く）、⌘K で開く', () => {
    setup({ modPTaken: true });
    const event = new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', metaKey: true, bubbles: true, cancelable: true });
    act(() => { window.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(false);
    expect(screen.queryByRole('dialog', { name: '検索窓' })).toBeNull();
    press({ key: 'k', code: 'KeyK', metaKey: true });
    expect(screen.getByRole('dialog', { name: '検索窓' })).toBeTruthy();
  });

  it('⌘K と ⌘P の両方が割り当てられていたら、どちらも割り当てへ通し、メニューなどの openCommandPalette() で開く', () => {
    setup({ modKTaken: true, modPTaken: true });
    for (const init of [{ key: 'k', code: 'KeyK' }, { key: 'p', code: 'KeyP' }]) {
      const event = new KeyboardEvent('keydown', { ...init, metaKey: true, bubbles: true, cancelable: true });
      act(() => { window.dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(false);
    }
    expect(screen.queryByRole('dialog', { name: '検索窓' })).toBeNull();
    act(() => openCommandPalette());
    expect(screen.getByRole('dialog', { name: '検索窓' })).toBeTruthy();
  });

  it('文字で絞り、↑↓で選び、↵ で閉じてから実行する', () => {
    vi.useFakeTimers();
    const { snap, project } = setup();
    act(() => openCommandPalette());
    fireEvent.change(input(), { target: { value: 'スナップ' } });
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['スナップを最初から ON設定 · タイムライン']);
    fireEvent.change(input(), { target: { value: '' } });
    expect(screen.getAllByRole('option')[0]!.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(input(), { key: 'ArrowDown' });
    fireEvent.keyDown(input(), { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')[2]!.getAttribute('aria-selected')).toBe('true');
    expect(input().getAttribute('aria-activedescendant')).toBe(screen.getAllByRole('option')[2]!.id);
    fireEvent.keyDown(input(), { key: 'ArrowUp' });
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(screen.queryByRole('dialog', { name: '検索窓' })).toBeNull();
    expect(snap).not.toHaveBeenCalled();
    act(() => { vi.runAllTimers(); });
    expect(snap).toHaveBeenCalledTimes(1);
    expect(project).not.toHaveBeenCalled();
  });

  it('esc と外側のクリックで閉じ、当たる物が無い時はそう出す', () => {
    setup();
    act(() => openCommandPalette());
    fireEvent.change(input(), { target: { value: 'どこにもない' } });
    expect(screen.getByRole('status').textContent).toBe('当たる物がありません');
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '検索窓' })).toBeNull();
    act(() => openCommandPalette());
    fireEvent.mouseDown(document.querySelector('.cmdk-overlay')!);
    expect(screen.queryByRole('dialog', { name: '検索窓' })).toBeNull();
  });

  it('読み込みの要る結果（素材置場など）は開いた後に足す', async () => {
    setup({ loadMore: async () => [{ id: 'bgm', group: 'assets', label: '明るい BGM', hint: '素材置場', run: vi.fn() }] });
    act(() => openCommandPalette());
    await waitFor(() => expect(screen.getByRole('group', { name: '素材' })).toBeTruthy());
  });
});
