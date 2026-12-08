// src/app/native/keymap/NativeKeymapEditor.test.tsx
/** @vitest-environment jsdom */
import { trackLayoutInstalled } from '../trackPlacement';
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NativeKeymapEditor } from './NativeKeymapEditor';
import { menuChordPresentation } from './keys';
import { EMPTY_KEYMAP_PREFS, type KeymapPrefs } from './storage';

afterEach(cleanup);
const setup = () => { const onChange = vi.fn(); const view = render(<NativeKeymapEditor prefs={EMPTY_KEYMAP_PREFS} style="track" initialMode="finish" onChange={onChange} onClose={() => {}} />); return { onChange, view }; };
const row = (view: ReturnType<typeof render>, label: string) => view.getByRole('row', { name: new RegExp(label) });

describe('ショートカットの変更', () => {
  it('変更 → キーを押すと、そのタブの上書きとして保存する', () => {
    const { onChange, view } = setup();
    fireEvent.click(within(row(view, '^分割')).getByRole('button', { name: '変更' }));
    fireEvent.keyDown(window, { key: 'x', code: 'KeyX' });
    expect(onChange).toHaveBeenCalledWith({ overrides: { review: {}, edit: {}, finish: { 'tool-razor': ['X'] } }, trackEdit: {} });
  });
  it('他の操作が使っているキーは保存せず、どの操作かを知らせる', () => {
    const { onChange, view } = setup();
    fireEvent.click(within(row(view, '^分割')).getByRole('button', { name: '変更' }));
    fireEvent.keyDown(window, { key: 'v', code: 'KeyV' });
    expect(onChange).not.toHaveBeenCalled();
    expect(view.getByRole('alert').textContent).toContain('「選択」');
  });
  it('Esc は記録を取り消す', () => {
    const { onChange, view } = setup();
    fireEvent.click(within(row(view, '^分割')).getByRole('button', { name: '変更' }));
    fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
    expect(onChange).not.toHaveBeenCalled();
    expect(within(row(view, '^分割')).getByRole('button', { name: '変更' })).toBeTruthy();
  });
  it('検索で行を絞り、Esc の行には変更ボタンが無い', () => {
    const { view } = setup();
    fireEvent.change(view.getByRole('searchbox', { name: '操作を探す' }), { target: { value: '解除' } });
    expect(view.getAllByRole('row').length).toBe(1);
    expect(within(row(view, '選択を解除')).queryByRole('button', { name: '変更' })).toBeNull();
  });
  it('記録中に検索で行が消えても、キー入力を飲み込まず記録も残さない', () => {
    const { onChange, view } = setup();
    fireEvent.click(within(row(view, '^分割')).getByRole('button', { name: '変更' }));
    fireEvent.change(view.getByRole('searchbox', { name: '操作を探す' }), { target: { value: '解除' } });
    fireEvent.keyDown(window, { key: 'x', code: 'KeyX' });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(view.getByRole('searchbox', { name: '操作を探す' }), { target: { value: '' } });
    expect(within(row(view, '^分割')).getByRole('button', { name: '変更' })).toBeTruthy();
  });
  it('初期値に戻す（行）と（タブ全体）', () => {
    const onChange = vi.fn();
    const prefs = { overrides: { review: {}, edit: {}, finish: { 'tool-razor': ['X'], save: [] } }, trackEdit: {} };
    const view = render(<NativeKeymapEditor prefs={prefs} style="track" initialMode="finish" onChange={onChange} onClose={() => {}} />);
    fireEvent.click(within(row(view, '^分割')).getByRole('button', { name: '初期値に戻す' }));
    expect(onChange).toHaveBeenLastCalledWith({ overrides: { review: {}, edit: {}, finish: { save: [] } }, trackEdit: {} });
    fireEvent.click(view.getByRole('button', { name: 'このタブを全て初期値に戻す' }));
    expect(onChange).toHaveBeenLastCalledWith({ overrides: { review: {}, edit: {}, finish: {} }, trackEdit: {} });
  });
});

describe('行の初期値に戻す', () => {
  const resetRow = (prefs: KeymapPrefs, label: string) => {
    const onChange = vi.fn();
    const view = render(<NativeKeymapEditor prefs={prefs} style="track" initialMode="finish" onChange={onChange} onClose={() => {}} />);
    fireEvent.click(within(row(view, label)).getByRole('button', { name: '初期値に戻す' }));
    return { onChange, view };
  };
  it('戻したキーを同じタブの別の操作が使っていたら、保存せず知らせる', () => {
    const { onChange, view } = resetRow({ overrides: { review: {}, edit: {}, finish: { 'tool-select': ['X'], 'tool-razor': ['V'] } }, trackEdit: {} }, '^選択$');
    expect(onChange).not.toHaveBeenCalled();
    expect(view.getByRole('alert').textContent).toContain('「分割」');
  });
  it('重複しなければ今までどおり戻して保存する', () => {
    const { onChange } = resetRow({ overrides: { review: {}, edit: {}, finish: { 'tool-select': ['X'] } }, trackEdit: {} }, '^選択$');
    expect(onChange).toHaveBeenCalledWith({ overrides: { review: {}, edit: {}, finish: {} }, trackEdit: {} });
  });
});

describe.skipIf(!trackLayoutInstalled)('Track 配置', () => {
  const open = (prefs: KeymapPrefs, initialMode: 'edit' | 'finish' = 'edit') => {
    const onChange = vi.fn();
    const view = render(<NativeKeymapEditor prefs={prefs} style="track" initialMode={initialMode} onChange={onChange} onClose={() => {}} />);
    return { onChange, view };
  };
  const both: KeymapPrefs = { overrides: { review: {}, edit: { 'tool-razor': ['Y'] }, finish: {} }, trackEdit: { 'tool-razor': ['X'], save: [] } };

  it('編集タブは追加の編集配置の初期値と trackEdit で表を描く', () => {
    const { view } = open(both);
    expect(row(view, '^5 コマ進む').textContent).toContain(menuChordPresentation('Shift+ArrowRight').shortcut);
    expect(row(view, '^10 コマ進む').textContent).toContain('なし');
    expect(row(view, '^なぞってカット').textContent).toContain('なし');
    expect(row(view, '^分割').textContent).toContain('X');
    expect(row(view, '^分割').textContent).not.toContain('Y');
  });
  it('変更は trackEdit に書き、Harness 配置の上書きは残す', () => {
    const { onChange, view } = open({ ...both, trackEdit: {} });
    fireEvent.click(within(row(view, '^分割')).getByRole('button', { name: '変更' }));
    fireEvent.keyDown(window, { key: 'f', code: 'KeyF' });
    expect(onChange).toHaveBeenCalledWith({ ...both, trackEdit: { 'tool-razor': ['F'] } });
  });
  it('初期値に戻す（行・タブ全体）は trackEdit だけを消す', () => {
    const { onChange, view } = open(both);
    fireEvent.click(within(row(view, '^分割')).getByRole('button', { name: '初期値に戻す' }));
    expect(onChange).toHaveBeenLastCalledWith({ ...both, trackEdit: { save: [] } });
    fireEvent.click(view.getByRole('button', { name: 'このタブを全て初期値に戻す' }));
    expect(onChange).toHaveBeenLastCalledWith({ ...both, trackEdit: {} });
  });
  it('仕上げタブは追加の編集配置でも Harness の初期値と overrides.finish', () => {
    const { onChange, view } = open(both, 'finish');
    expect(row(view, '^10 コマ進む').textContent).toContain(menuChordPresentation('Shift+ArrowRight').shortcut);
    expect(row(view, '^5 コマ進む').textContent).toContain('なし');
    fireEvent.click(within(row(view, '^分割')).getByRole('button', { name: '変更' }));
    fireEvent.keyDown(window, { key: 'x', code: 'KeyX' });
    expect(onChange).toHaveBeenCalledWith({ ...both, overrides: { ...both.overrides, finish: { 'tool-razor': ['X'] } } });
  });
});

describe('変更画面の見出し', () => {
  it('配置の 2 択と配置名は出さない（2026-11-29 段 5: 編集タブは常にトラック配置）', () => {
    const view = render(<NativeKeymapEditor prefs={EMPTY_KEYMAP_PREFS} style="track" initialMode="edit" onChange={vi.fn()} onClose={() => {}} />);
    expect(view.queryByText(/編集タブの配置/)).toBeNull();
    expect(view.queryByRole('radiogroup', { name: 'キーを設定する配置' })).toBeNull();
  });
});

it('can edit track commands in the edit tab, including a command with no default',()=>{
  const onChange=vi.fn();
  const view=render(<NativeKeymapEditor prefs={EMPTY_KEYMAP_PREFS} style="track" initialMode="edit" onChange={onChange} onClose={() => {}} />);
  fireEvent.change(view.getByRole('searchbox',{name:'操作を探す'}),{target:{value:'クリップ名'}});
  const rename=within(row(view,'クリップ名'));
  expect(rename.getByText('なし')).toBeTruthy();
  fireEvent.click(rename.getByRole('button',{name:'変更'}));
  fireEvent.keyDown(window,{key:'v',code:'KeyV'});
  expect(view.getByRole('alert').textContent).toContain('選択');
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.keyDown(window,{key:'r',code:'KeyR',altKey:true});
  expect(onChange).toHaveBeenCalledWith({...EMPTY_KEYMAP_PREFS,trackEdit:{'rename-clip':['Alt+R']}});
});

it('プロモードが切の時は「編集」のキー設定を出さない（2026-11-29 段 4 の見直し）', () => {
  const view = render(<NativeKeymapEditor prefs={EMPTY_KEYMAP_PREFS} style="track" initialMode="finish" proMode={false} onChange={() => {}} onClose={() => {}} />);
  const tabs = within(view.getByRole('group', { name: 'タブ' })).getAllByRole('button').map(button => button.textContent);
  expect(tabs).toEqual(['確認', '仕上げ']);
});
