/** @vitest-environment jsdom */
// src/app/native/NativeHeader.test.tsx
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NativeHeader, type NativeHeaderProps } from './NativeHeader';

afterEach(cleanup);
function props(extra: Partial<NativeHeaderProps> = {}): NativeHeaderProps {
  return { title: '2026-09-14-C0123', saveState: 'saved', mode: 'edit', onMode: vi.fn(), canUndo: true, canRedo: false, busy: false, onUndo: vi.fn(), onRedo: vi.fn(),
    onHome: vi.fn(), onActivity: vi.fn(), onSettings: vi.fn(), settingsOpen: false, onSave: vi.fn(), saveDisabled: false, exportControl: <button className="btn-primary">書き出し</button>,
    autoSave: true, onAutoSave: vi.fn(), ...extra };
}

it('左＝場所（題名の横に保存の状態と自動保存）・中央＝モード・右＝押す頻度の順の 3 群（添削 F2）', () => {
  const view = render(<NativeHeader {...props({ aiControl: <button type="button">AI に頼む</button> })} />);
  const names = view.getAllByRole('button').map(b => b.getAttribute('aria-label') ?? b.textContent);
  expect(names).toEqual(['ホームに戻る', '保存', '確認', '編集', '仕上げ', 'サムネ', '元に戻す', 'やり直す', 'AIの作業', 'その他', 'AI に頼む', '書き出し']);
  expect(view.getByRole('button', { name: '編集' }).getAttribute('aria-current')).toBe('page');
  const groups = [...view.container.querySelectorAll('.native-header-actions > .native-header-group')].map(group => group.getAttribute('data-group'));
  expect(groups).toEqual(['history', 'status', 'act']);
  const left = view.container.querySelector('.native-header-left')!;
  expect(left.contains(view.getByRole('button', { name: '保存' }))).toBe(true);
  expect(left.contains(view.getByRole('switch', { name: '自動保存' }))).toBe(true);
});

it('「…」の並び: キーの一覧・使い方・はじめの案内 ｜ 設定・作業画面 › ｜ テーマ ｜ 新しい版を確かめる。押すとそれぞれ呼ばれる（束 A O3）', () => {
  const p = props({ onHelp: vi.fn(), onShortcuts: vi.fn(), shortcutsKey: ['?'], onTutorial: vi.fn(), onWorkspaces: vi.fn(), onCheckUpdate: vi.fn(),
    workspacePresets: () => [{ label: '編集の配置', run: apply }], themePreference: 'light', onTheme: vi.fn() });
  const apply = vi.fn();
  const view = render(<NativeHeader {...p} />);
  expect(view.queryByRole('button', { name: '設定' })).toBeNull();
  const more = view.getByRole('button', { name: 'その他' });
  expect(more.getAttribute('data-tutorial')).toBe('help');
  expect(more.getAttribute('data-tooltip')).toBeTruthy();
  fireEvent.click(more);
  const menu = view.getByRole('menu', { name: 'その他' });
  const items = [...menu.querySelectorAll(':scope > .native-menu-row > [role^=menuitem]')].map(item => item.querySelector('.native-menu-label')?.textContent);
  expect(items).toEqual(['キーボードショートカット', '使い方（ヘルプ）', 'はじめの案内', '設定', '作業画面', 'システムに合わせる', 'ライト', 'ダーク', '新しい版を確かめる']);
  // 区切りはまとまりの頭に 1 本ずつ（設定・テーマ・新しい版）。
  const separated = [...menu.querySelectorAll(':scope > .native-menu-row')].filter(row => row.querySelector(':scope > .native-menu-sep')).map(row => row.querySelector('.native-menu-label')?.textContent);
  expect(separated).toEqual(['設定', 'システムに合わせる', '新しい版を確かめる']);
  expect([...view.getByRole('menuitem', { name: '設定' }).querySelectorAll('kbd')].map(k => k.textContent)).toEqual(['⌘', ',']);
  expect([...view.getByRole('menuitem', { name: 'キーボードショートカット' }).querySelectorAll('kbd')].map(k => k.textContent)).toEqual(['?']);
  expect(view.getByRole('menuitemradio', { name: 'ライト' }).getAttribute('aria-checked')).toBe('true');
  fireEvent.click(view.getByRole('menuitem', { name: '設定' }));
  expect(p.onSettings).toHaveBeenCalledOnce();
  expect(view.queryByRole('menu')).toBeNull();
  for (const name of ['キーボードショートカット', '使い方（ヘルプ）', 'はじめの案内', '新しい版を確かめる']) { fireEvent.click(more); fireEvent.click(view.getByRole('menuitem', { name })); }
  fireEvent.click(more); fireEvent.click(view.getByRole('menuitemradio', { name: 'ダーク' }));
  expect(p.onShortcuts).toHaveBeenCalledOnce(); expect(p.onHelp).toHaveBeenCalledOnce(); expect(p.onTutorial).toHaveBeenCalledOnce(); expect(p.onCheckUpdate).toHaveBeenCalledOnce(); expect(p.onTheme).toHaveBeenCalledWith('dark');
  // 作業画面 › は保存済みの配置と「作業画面を管理…」の子の一覧。
  fireEvent.click(more); fireEvent.click(view.getByRole('menuitem', { name: '作業画面' }));
  const sub = view.getByRole('menu', { name: '作業画面' });
  expect([...sub.querySelectorAll('[role=menuitem]')].map(item => item.textContent)).toEqual(['編集の配置', '作業画面を管理…']);
  fireEvent.click(view.getByRole('menuitem', { name: '編集の配置' }));
  expect(apply).toHaveBeenCalledOnce();
  fireEvent.click(more); fireEvent.click(view.getByRole('menuitem', { name: '作業画面' })); fireEvent.click(view.getByRole('menuitem', { name: '作業画面を管理…' }));
  expect(p.onWorkspaces).toHaveBeenCalledOnce();
});

it('「…」は Esc で閉じてボタンへ焦点を戻し、矢印で項目を移る', () => {
  const view = render(<NativeHeader {...props({ onHelp: vi.fn() })} />);
  const more = view.getByRole('button', { name: 'その他' });
  fireEvent.click(more);
  const [help, settings] = view.getAllByRole('menuitem');
  expect(document.activeElement).toBe(help);
  fireEvent.keyDown(help!, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(settings);
  fireEvent.keyDown(settings!, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(help);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(view.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(more);
});

it('自動保存の切替は role=switch で、入／切が aria-checked に出て、押すと親へ渡る（F16）', () => {
  const p = props();
  const view = render(<NativeHeader {...p} />);
  const toggle = view.getByRole('switch', { name: '自動保存' });
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(toggle.textContent).toContain('自動保存 入');
  fireEvent.click(toggle);
  expect(p.onAutoSave).toHaveBeenCalledWith(false);
  view.rerender(<NativeHeader {...props({ autoSave: false })} />);
  expect(view.getByRole('switch', { name: '自動保存' }).getAttribute('aria-checked')).toBe('false');
});

it('ボタンの階層: AI の作業は secondary・保存は状態の文字のボタン・Undo/Redo は ghost の 1 組', () => {
  const view = render(<NativeHeader {...props()} />);
  expect(view.getByRole('button', { name: 'AIの作業' }).className).toContain('btn-secondary');
  const save = view.getByRole('button', { name: '保存' });
  expect(save.className).toContain('native-save-status');
  expect(save.textContent).toBe('保存済み');
  const group = view.container.querySelector('.native-btn-group')!;
  expect(group.querySelectorAll('button.btn-ghost')).toHaveLength(2);
  expect((view.getByLabelText('やり直す') as HTMLButtonElement).disabled).toBe(true);
});

it('保存状態は点と文言で示す', () => {
  const view = render(<NativeHeader {...props({ saveState: 'dirty' })} />);
  const state = view.container.querySelector('.native-save-state')!;
  expect(state.className).toContain('native-save-dirty');
  expect(state.textContent).toBe('未保存の変更');
  expect(state.querySelector('.native-save-dot')).not.toBeNull();
});

it('操作はコールバックへ渡る', () => {
  const p = props();
  const view = render(<NativeHeader {...p} />);
  fireEvent.click(view.getByLabelText('元に戻す')); fireEvent.click(view.getByRole('button', { name: '保存' })); fireEvent.click(view.getByRole('button', { name: '仕上げ' }));
  expect(p.onUndo).toHaveBeenCalled(); expect(p.onSave).toHaveBeenCalled(); expect(p.onMode).toHaveBeenCalledWith('finish');
});

it('モードは「ワークスペース」navigation ランドマークの中にある', () => {
  const view = render(<NativeHeader {...props()} />);
  const nav = view.getByRole('navigation', { name: 'ワークスペース' });
  const editButton = view.getByRole('button', { name: '編集' });
  expect(nav.contains(editButton)).toBe(true);
  expect(editButton.getAttribute('aria-current')).toBe('page');
});

it('places notification history between AI work and the more menu and opens it independently',()=>{
 const onNotifications=vi.fn(),view=render(<NativeHeader {...props({onNotifications,unreadNotifications:2})}/>);
 const button=view.getByRole('button',{name:'通知・エラー履歴'});
 expect(button.previousElementSibling).toBe(view.getByRole('button',{name:'AIの作業'}));
 expect(button.nextElementSibling?.contains(view.getByRole('button',{name:'その他'}))).toBe(true);
 expect(button.textContent).toContain('2');fireEvent.click(button);expect(onNotifications).toHaveBeenCalledOnce();
});

it('data-compact でも自動保存とAIの作業のアクセシブル名は残る', () => {
  const view = render(<NativeHeader {...props()} />);
  view.container.querySelector('header')!.setAttribute('data-compact', 'true');
  expect(view.getByRole('switch', { name: '自動保存' })).toBeTruthy();
  expect(view.getByRole('button', { name: 'AIの作業' })).toBeTruthy();
});
it('shows save progress on the right only for an actual save, with an accessible percentage',()=>{
 const view=render(<NativeHeader {...props({saveState:'busy',busy:true})}/>);
 expect(view.queryByRole('progressbar',{name:'保存中'})).toBeNull();
 view.rerender(<NativeHeader {...props({saveState:'busy',busy:true,saveProgress:30})}/>);
 const progress=view.getByRole('progressbar',{name:'保存中'});
 expect(progress.getAttribute('aria-valuenow')).toBe('30');expect(progress.textContent).toBe('保存中 30%');
 expect(progress.closest('.native-save-cluster')).not.toBeNull();expect(view.queryByRole('button',{name:'保存'})).toBeNull();
 view.rerender(<NativeHeader {...props({saveProgress:100})}/>);
 expect(view.getByRole('progressbar',{name:'保存完了'}).getAttribute('aria-valuenow')).toBe('100');
 view.rerender(<NativeHeader {...props()}/>);expect(view.getByRole('button',{name:'保存'})).toBeDefined();
});

it('「…」は ？ を渡さない時も設定を持ち、案内の目印（help）は ？ がある時だけ付く', () => {
  const view = render(<NativeHeader {...props()} />);
  const more = view.getByRole('button', { name: 'その他' });
  expect(more.getAttribute('data-tutorial')).toBeNull();
  fireEvent.click(more);
  expect(view.getAllByRole('menuitem').map(item => item.querySelector('.native-menu-label')?.textContent)).toEqual(['設定']);
});

it('保存の状態のボタンは未保存・処理中・未読込を文字で出し、押せない時は disabled', () => {
  const view = render(<NativeHeader {...props({ saveState: 'none', saveDisabled: true })} />);
  const save = view.getByRole('button', { name: '保存' }) as HTMLButtonElement;
  expect(save.textContent).toBe('保存'); expect(save.disabled).toBe(true);
  view.rerender(<NativeHeader {...props({ saveState: 'busy' })} />);
  expect(view.getByRole('button', { name: '保存' }).textContent).toContain('処理中…');
});

it('サムネのときは「サムネ」が選ばれ、押すと onMode に thumbnail を渡す', () => {
  const p = props({ mode: 'thumbnail' });
  const view = render(<NativeHeader {...p} />);
  expect(view.getByRole('button', { name: 'サムネ' }).getAttribute('aria-current')).toBe('page');
  fireEvent.click(view.getByRole('button', { name: '編集' }));
  expect(p.onMode).toHaveBeenCalledWith('edit');
});

it('動画の編集データが読み込まれるまでは「サムネ」を押せない（理由はツールチップ）。ほかのモードは押せる', () => {
  const view = render(<NativeHeader {...props({ thumbnailUnavailable: '動画の編集データを読み込んでから使えます' })} />);
  const thumbnail = view.getByRole('button', { name: 'サムネ' }) as HTMLButtonElement;
  expect(thumbnail.disabled).toBe(true);
  expect(thumbnail.title).toBe('動画の編集データを読み込んでから使えます');
  expect((view.getByRole('button', { name: '確認' }) as HTMLButtonElement).disabled).toBe(false);
  cleanup();
  const ready = render(<NativeHeader {...props()} />);
  expect((ready.getByRole('button', { name: 'サムネ' }) as HTMLButtonElement).disabled).toBe(false);
});

it('編集タブはプロモードの時だけ出す（看板・確認・仕上げ・サムネは常に出る。2026-11-29 段 4）', () => {
  const off = render(<NativeHeader {...props({ mode: 'finish', pro: false })} />);
  const labels = () => [...off.container.querySelectorAll('[data-tutorial="modes"] button')].map(button => button.textContent);
  expect(labels()).toEqual(['確認', '仕上げ', 'サムネ']);
  off.rerender(<NativeHeader {...props({ mode: 'edit', pro: true })} />);
  expect(labels()).toEqual(['確認', '編集', '仕上げ', 'サムネ']);
});

it('元に戻すボタンは次に戻す操作の名前を添える（名前が無い時は今の表記）', () => {
  const view = render(<NativeHeader {...props({ undoLabel: 'テロップを追加' })} />);
  const undo = view.getByRole('button', { name: '元に戻す' });
  expect(undo.getAttribute('title')).toBe('元に戻す: テロップを追加（⌘/Ctrl Z）');
  view.rerender(<NativeHeader {...props()} />);
  expect(undo.getAttribute('title')).toBe('元に戻す（⌘/Ctrl Z）');
});

it('元に戻すにポインターを載せる・焦点を当てると、名前を読む合図を送る', () => {
  const onUndoHint = vi.fn();
  const view = render(<NativeHeader {...props({ onUndoHint })} />);
  const undo = view.getByRole('button', { name: '元に戻す' });
  fireEvent.pointerEnter(undo);
  fireEvent.focus(undo);
  expect(onUndoHint).toHaveBeenCalledTimes(2);
});

it('「…」の「検索窓を開く」: 渡した時だけキーの一覧の後に出し、開くキーの札を添える。押すと開く', () => {
  const onPalette = vi.fn();
  const view = render(<NativeHeader {...props({ onShortcuts: vi.fn(), shortcutsKey: ['?'], onPalette, paletteKey: ['⌘', 'P'] })} />);
  fireEvent.click(view.getByRole('button', { name: 'その他' }));
  const row = view.getByRole('menuitem', { name: '検索窓を開く' });
  expect([...row.querySelectorAll('kbd')].map(k => k.textContent)).toEqual(['⌘', 'P']);
  const labels = [...view.container.ownerDocument.querySelectorAll('[role^=menuitem] .native-menu-label')].map(item => item.textContent);
  expect(labels.indexOf('検索窓を開く')).toBe(labels.indexOf('キーボードショートカット') + 1);
  fireEvent.click(row);
  expect(onPalette).toHaveBeenCalledTimes(1);
});
