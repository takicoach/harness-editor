/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
import { EMPTY_KEYMAP_PREFS, loadKeymapPrefs, normalizeKeymapPrefs, saveKeymapPrefs, type KeymapPrefs } from './storage';

afterEach(() => localStorage.clear());

describe('keymap の保存', () => {
  it('未保存は空の上書き', () => { expect(loadKeymapPrefs()).toEqual({ prefs: EMPTY_KEYMAP_PREFS, repaired: false }); });
  it('保存して読み戻せる（追加の編集配置の編集タブの上書きも）', () => {
    const prefs: KeymapPrefs = { overrides: { review: {}, edit: { 'tool-razor': ['X'] }, finish: {} }, trackEdit: { 'tool-razor': ['B'] } };
    saveKeymapPrefs(prefs);
    expect(loadKeymapPrefs()).toEqual({ prefs, repaired: false });
    expect(localStorage.getItem('sme-keymap-v1')).not.toBeNull();
  });
  it('壊れた項目だけ捨てて repaired を立てる', () => {
    const { prefs, repaired } = normalizeKeymapPrefs({ overrides: { edit: { 'tool-razor': ['x'], 'no-such': ['Y'], 'tool-select': ['Hyper+V'], escape: ['Q'] }, finish: 'oops' } });
    expect(prefs.overrides.edit).toEqual({ 'tool-razor': ['X'] });
    expect(prefs.overrides.finish).toEqual({});
    expect(repaired).toBe(true);
  });
  it('空配列の保存値は明示的な割り当てなしとして残る', () => {
    const { prefs, repaired } = normalizeKeymapPrefs({ overrides: { edit: { save: [] } } });
    expect(prefs.overrides.edit).toEqual({ save: [] });
    expect(repaired).toBe(false);
  });
  it('JSON でない保存値は空に戻して repaired', () => {
    localStorage.setItem('sme-keymap-v1', '{');
    expect(loadKeymapPrefs()).toEqual({ prefs: EMPTY_KEYMAP_PREFS, repaired: true });
  });
  it('既存の設定キーには触らない', () => {
    localStorage.setItem('sme-editor-prefs', 'keep'); localStorage.setItem('sme-panel-layout-edit', 'tall-dock'); localStorage.setItem('sme-edit-style-v1', '{"v":1,"style":"track"}');
    saveKeymapPrefs(EMPTY_KEYMAP_PREFS);
    expect(localStorage.getItem('sme-editor-prefs')).toBe('keep');
    expect(localStorage.getItem('sme-panel-layout-edit')).toBe('tall-dock');
    expect(localStorage.getItem('sme-edit-style-v1')).toBe('{"v":1,"style":"track"}');
  });
});

describe('追加の編集配置の編集タブの上書き（trackEdit）', () => {
  it('Phase 1 の保存値（trackEdit が無い）はそのまま読め、trackEdit は空で repaired にならない', () => {
    localStorage.setItem('sme-keymap-v1', JSON.stringify({ overrides: { review: {}, edit: { 'tool-razor': ['X'] }, finish: { save: [] } } }));
    expect(loadKeymapPrefs()).toEqual({ prefs: { overrides: { review: {}, edit: { 'tool-razor': ['X'] }, finish: { save: [] } }, trackEdit: {} }, repaired: false });
  });
  it('編集タブで使えない操作・変更できない操作・読めないキーだけ捨てる', () => {
    const { prefs, repaired } = normalizeKeymapPrefs({ overrides: {}, trackEdit: { 'tool-razor': ['x'], 'edit-note': ['N'], escape: ['Q'], 'no-such': ['Y'], 'frame-forward-5': ['Hyper+F'] } });
    expect(prefs.trackEdit).toEqual({ 'tool-razor': ['X'] });
    expect(repaired).toBe(true);
  });
  it.each([['配列', []], ['文字列', 'oops'], ['null', null]])('%s の trackEdit は空にして repaired', (_name, trackEdit) => {
    const { prefs, repaired } = normalizeKeymapPrefs({ overrides: {}, trackEdit });
    expect(prefs.trackEdit).toEqual({});
    expect(repaired).toBe(true);
  });
  it('Harness 配置の上書きと混ざらない', () => {
    const { prefs } = normalizeKeymapPrefs({ overrides: { edit: { 'tool-razor': ['Y'] } }, trackEdit: { 'tool-razor': ['X'] } });
    expect(prefs.overrides.edit).toEqual({ 'tool-razor': ['Y'] });
    expect(prefs.trackEdit).toEqual({ 'tool-razor': ['X'] });
  });
});
