/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NativeMenuButton, themeMenuItems, type NativeMenuItem } from './NativeMenuButton';

afterEach(cleanup);

function open(items: NativeMenuItem[], extra: Partial<Parameters<typeof NativeMenuButton>[0]> = {}) {
  const view = render(<NativeMenuButton label="その他" items={items} {...extra} />);
  fireEvent.click(view.getByRole('button', { name: 'その他' }));
  return view;
}

it('項目の形: 左の印・右のキーの札・外部の印・› ・選んでいる check。読み上げ名は文字だけ', () => {
  const run = vi.fn();
  const view = open([
    { label: 'キーボードショートカット', icon: 'keyboard', shortcut: '?', run },
    { label: '使い方', icon: 'book', external: true, run },
    { label: '作業画面', icon: 'adjust', submenu: [{ label: '作業画面を管理…', run }] },
    { label: '設定', icon: 'settings', shortcut: ['⌘', ','], run, separatorBefore: true },
    ...themeMenuItems('dark', run),
  ]);
  const item = (name: string) => view.getByRole('menuitem', { name });
  const shortcut = item('キーボードショートカット');
  expect(shortcut.querySelector('.native-menu-icon svg')).not.toBeNull();
  expect([...shortcut.querySelectorAll('.native-menu-shortcut kbd')].map(k => k.textContent)).toEqual(['?']);
  expect([...item('設定').querySelectorAll('kbd')].map(k => k.textContent)).toEqual(['⌘', ',']);
  expect(item('使い方').querySelector('.native-menu-mark svg')).not.toBeNull();
  const workspace = item('作業画面');
  expect(workspace.getAttribute('aria-haspopup')).toBe('menu');
  expect(workspace.querySelector('.native-menu-mark svg')).not.toBeNull();
  // 区切りと小見出し（テーマ）。
  expect(view.container.querySelectorAll('[role=separator]').length).toBe(2);
  expect(view.container.querySelector('.native-menu-group')?.textContent).toBe('テーマ');
  // 選んでいる項目だけ右端に check の印。文字の ✓ は使わない。
  const dark = view.getByRole('menuitemradio', { name: 'ダーク' });
  expect(dark.getAttribute('aria-checked')).toBe('true');
  expect(dark.querySelector('.native-menu-check svg')).not.toBeNull();
  expect(view.getByRole('menuitemradio', { name: 'ライト' }).querySelector('.native-menu-check svg')).toBeNull();
  expect(view.container.textContent).not.toContain('✓');
  // 印・キーの札は読み上げ名に入らない（監査は exact な名前で探す）。
  for (const node of view.container.querySelectorAll('.native-menu-icon, .native-menu-shortcut, .native-menu-mark')) expect(node.getAttribute('aria-hidden')).toBe('true');
});

it('子の一覧: 押す・→ で開いて最初の項目へ。← と Esc で親へ戻り、子を選ぶと全部閉じる', () => {
  const manage = vi.fn(), apply = vi.fn();
  const view = open([
    { label: '設定', run: vi.fn() },
    { label: '作業画面', submenu: () => [{ label: '編集の配置', run: apply }, { label: '作業画面を管理…', run: manage }] },
  ]);
  const parent = view.getByRole('menuitem', { name: '作業画面' });
  parent.focus();
  fireEvent.keyDown(parent, { key: 'ArrowRight' });
  const sub = view.getByRole('menu', { name: '作業画面' });
  expect(parent.getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement?.textContent).toContain('編集の配置');
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
  expect(document.activeElement?.textContent).toContain('作業画面を管理…');
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
  expect(view.queryByRole('menu', { name: '作業画面' })).toBeNull();
  expect(document.activeElement).toBe(parent);
  fireEvent.click(parent);
  expect(sub.isConnected || view.getByRole('menu', { name: '作業画面' })).toBeTruthy();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(view.queryByRole('menu', { name: '作業画面' })).toBeNull();
  expect(view.getByRole('menu', { name: 'その他' })).toBeTruthy();
  fireEvent.click(parent);
  fireEvent.click(view.getByRole('menuitem', { name: '作業画面を管理…' }));
  expect(manage).toHaveBeenCalledOnce();
  expect(view.queryByRole('menu')).toBeNull();
});

it('子の一覧: 乗せて開いた直後に押しても閉じない（マウスでは乗せる→押すの順に届く）', () => {
  const manage = vi.fn();
  const view = open([
    { label: '設定', run: vi.fn() },
    { label: '作業画面', submenu: [{ label: '作業画面を管理…', run: manage }] },
  ]);
  const parent = view.getByRole('menuitem', { name: '作業画面' });
  fireEvent.pointerEnter(parent.closest('.native-menu-row')!);
  expect(parent.getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(parent);
  expect(parent.getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(view.getByRole('menuitem', { name: '作業画面を管理…' }));
  expect(manage).toHaveBeenCalledOnce();
});

it('上下の矢印は開いている一覧の中だけを移る（子の項目を数えない）', () => {
  const view = open([
    { label: 'A', run: vi.fn() },
    { label: 'B', submenu: [{ label: 'B1', run: vi.fn() }] },
    { label: 'C', run: vi.fn() },
  ]);
  const [a, b, c] = view.getAllByRole('menuitem');
  expect(document.activeElement).toBe(a);
  fireEvent.click(b!); // 子を開いたまま
  b!.focus();
  fireEvent.keyDown(b!, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(c);
  fireEvent.keyDown(c!, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(a);
});

it('上に出す（下端の帯）・右端の部品・読み上げ名の差し替え', () => {
  const install = vi.fn();
  const view = open([{ label: 'Codex', ariaLabel: 'Codex を入れる', trailing: <span>入れる</span>, run: install }], { side: 'top', align: 'start' });
  const list = view.getByRole('menu');
  expect(list.getAttribute('data-side')).toBe('top');
  const row = view.getByRole('menuitem', { name: 'Codex を入れる' });
  expect(row.querySelector('.native-menu-trailing')?.getAttribute('aria-hidden')).toBe('true');
  fireEvent.click(row);
  expect(install).toHaveBeenCalledOnce();
});

it('開閉を知らせる（開く時に一覧を読み直すため）', () => {
  const onOpenChange = vi.fn();
  const view = open([{ label: 'A', run: vi.fn() }], { onOpenChange });
  expect(onOpenChange).toHaveBeenLastCalledWith(true);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(onOpenChange).toHaveBeenLastCalledWith(false);
  view.unmount();
});
