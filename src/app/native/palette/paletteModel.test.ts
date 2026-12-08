import { describe, expect, it, vi } from 'vitest';
import { chordFromEvent } from '../keymap/keys';
import { chordKeyboardInit, filterPalette, flattenPalette, movePaletteIndex, paletteScore, settingsPaletteItems, type PaletteItem } from './paletteModel';

const item = (group: PaletteItem['group'], label: string, extra: Partial<PaletteItem> = {}): PaletteItem => ({ id: `${group}:${label}`, group, label, run: vi.fn(), ...extra });

describe('paletteModel', () => {
  const items = [
    item('projects', '旅行の動画'), item('actions', '再生位置で分割', { keys: '⌘ K' }), item('assets', 'BGM 明るい', { hint: '音' }),
    item('actions', '分割を元に戻す'), item('settings', 'スナップを最初から ON', { hint: '設定 · タイムライン' }),
  ];

  it('空の検索は 操作 → 設定の項目 → 案件 → 素材 の順にまとまりを並べ、空のまとまりは出さない', () => {
    const sections = filterPalette(items, '');
    expect(sections.map(section => section.title)).toEqual(['操作', '設定の項目', '案件', '素材']);
    expect(filterPalette([items[0]!], '').map(section => section.title)).toEqual(['案件']);
  });

  it('名前の先頭に当たる物を、途中に当たる物より上に出す', () => {
    const [actions] = filterPalette(items, '分割');
    expect(actions!.items.map(entry => entry.label)).toEqual(['分割を元に戻す', '再生位置で分割']);
  });

  it('補足（節の名前・種類）にも当たり、語はすべて含む物だけ残す', () => {
    expect(flattenPalette(filterPalette(items, 'タイムライン')).map(entry => entry.label)).toEqual(['スナップを最初から ON']);
    expect(flattenPalette(filterPalette(items, '分割 戻す')).map(entry => entry.label)).toEqual(['分割を元に戻す']);
    expect(filterPalette(items, 'どこにもない')).toEqual([]);
    expect(paletteScore({ label: 'ＢＧＭ' }, ['bgm'])).toBeGreaterThan(0);
  });

  it('まとまりごとの件数を絞る', () => {
    const many = Array.from({ length: 20 }, (_, index) => item('projects', `案件 ${index}`));
    expect(filterPalette(many, '', 8)[0]!.items).toHaveLength(8);
  });

  it('↑↓ は端で回り、Home・End は端へ', () => {
    expect(movePaletteIndex('ArrowDown', 2, 3)).toBe(0);
    expect(movePaletteIndex('ArrowUp', 0, 3)).toBe(2);
    expect(movePaletteIndex('ArrowDown', -1, 3)).toBe(0);
    expect(movePaletteIndex('End', 0, 3)).toBe(2);
    expect(movePaletteIndex('Enter', 0, 3)).toBeNull();
    expect(movePaletteIndex('ArrowDown', 0, 0)).toBeNull();
  });

  it('設定の項目は目録の行から作り、押すとその行へ飛ぶ', () => {
    const open = vi.fn();
    const settings = settingsPaletteItems(open, new Set(['snap', 'theme']));
    expect(settings.map(entry => entry.label)).toEqual(['テーマ', 'スナップを最初から ON']);
    settings[1]!.run();
    expect(open).toHaveBeenCalledWith('snap');
  });

  it('「背景を透かす」は Mac のデスクトップ版（透過の口がある時）だけ設定の項目に出す', () => {
    const labels = () => settingsPaletteItems(vi.fn()).map(entry => entry.label);
    expect(labels()).not.toContain('背景を透かす');
    vi.stubGlobal('window', { harnessDesktop: { getPathForFile: () => '', setWindowGlass: () => {} } });
    try { expect(labels()).toContain('背景を透かす'); } finally { vi.unstubAllGlobals(); }
  });

  it.each(['Mod+K', 'Mod+Shift+K', 'J', 'Shift+J', 'Space', 'ArrowLeft', 'Mod+Shift+ArrowLeft', '?', 'Mod+/', ';', 'Delete', 'Mod+9', 'Mod+Alt+V'])(
    'キー表記 %s から作った入力は、同じ表記として読まれる', chord => {
      for (const mac of [true, false]) {
        const init = chordKeyboardInit(chord, mac);
        expect(chordFromEvent({ key: init.key!, code: init.code!, shiftKey: !!init.shiftKey, altKey: !!init.altKey, ctrlKey: !!init.ctrlKey, metaKey: !!init.metaKey })).toBe(chord);
      }
    });
});
