// @vitest-environment jsdom
import { trackLayoutInstalled } from '../trackPlacement';
import { describe, expect, it } from 'vitest';
import type { ChordEvent } from './keys';
import { HARNESS_PRESET, TRACK_PRESET } from './presets';
import { matchAction } from './resolve';
import { EMPTY_KEYMAP_PREFS, type KeymapPrefs } from './storage';
import { effectiveStyle, overridesFor, presetFor, resolveFor, withOverrides } from './style';

const ev = (e: Partial<ChordEvent>): ChordEvent => ({ key: '', code: '', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...e });
const prefs: KeymapPrefs = { overrides: { review: { save: [] }, edit: { 'tool-razor': ['G'] }, finish: { 'tool-razor': ['Z'] } }, trackEdit: { 'tool-razor': ['X'] } };

describe('配置ごとの解決', () => {
  it('追加の編集配置プリセットは編集タブだけ（確認・仕上げは常に Harness）', () => {
    expect(presetFor('edit', 'track')).toBe(trackLayoutInstalled ? TRACK_PRESET : HARNESS_PRESET);
    expect(presetFor('review', 'track')).toBe(HARNESS_PRESET);
    expect(presetFor('finish', 'track')).toBe(HARNESS_PRESET);
  });
  it('上書きの入れ物は追加の編集配置の編集タブだけ trackEdit', () => {
    expect(overridesFor(prefs, 'edit', 'track')).toEqual(trackLayoutInstalled ? { 'tool-razor': ['X'] } : { 'tool-razor': ['G'] });
    expect(overridesFor(prefs, 'finish', 'track')).toEqual({ 'tool-razor': ['Z'] });
    expect(overridesFor(prefs, 'review', 'track')).toEqual({ save: [] });
  });
  it('書き戻しは今の配置の入れ物だけを変え、元の値は変えない', () => {
    expect(withOverrides(prefs, 'edit', 'track', {})).toEqual(trackLayoutInstalled ? { ...prefs, trackEdit: {} } : { ...prefs, overrides: { ...prefs.overrides, edit: {} } });
    expect(withOverrides(prefs, 'finish', 'track', {})).toEqual({ ...prefs, overrides: { ...prefs.overrides, finish: {} } });
    expect(prefs.trackEdit).toEqual({ 'tool-razor': ['X'] });
    expect(prefs.overrides.edit).toEqual({ 'tool-razor': ['G'] });
  });
  it('Shift+→ は追加の編集配置の編集タブだけ 5 コマ', () => {
    const shiftRight = ev({ key: 'ArrowRight', code: 'ArrowRight', shiftKey: true });
    expect(matchAction(shiftRight, resolveFor(EMPTY_KEYMAP_PREFS, 'edit', 'track'))).toBe(trackLayoutInstalled ? 'frame-forward-5' : 'frame-forward-10');
    expect(matchAction(shiftRight, resolveFor(EMPTY_KEYMAP_PREFS, 'finish', 'track'))).toBe('frame-forward-10');
    expect(matchAction(shiftRight, resolveFor(EMPTY_KEYMAP_PREFS, 'review', 'track'))).toBe('frame-forward-10');
  });
  it('track-only は track と同じプリセット・上書き・解決（編集タブだけ）', () => {
    expect(presetFor('edit', 'track-only')).toBe(trackLayoutInstalled ? TRACK_PRESET : HARNESS_PRESET);
    expect(presetFor('finish', 'track-only')).toBe(HARNESS_PRESET);
    expect(overridesFor(prefs, 'edit', 'track-only')).toEqual(trackLayoutInstalled ? { 'tool-razor': ['X'] } : { 'tool-razor': ['G'] });
    expect(withOverrides(prefs, 'edit', 'track-only', {})).toEqual(trackLayoutInstalled ? { ...prefs, trackEdit: {} } : { ...prefs, overrides: { ...prefs.overrides, edit: {} } });
    expect(effectiveStyle('edit', 'track-only')).toBe(trackLayoutInstalled ? 'track' : 'harness');
    expect(effectiveStyle('finish', 'track-only')).toBe('harness');
    const shiftRight = ev({ key: 'ArrowRight', code: 'ArrowRight', shiftKey: true });
    expect(matchAction(shiftRight, resolveFor(EMPTY_KEYMAP_PREFS, 'edit', 'track-only'))).toBe(trackLayoutInstalled ? 'frame-forward-5' : 'frame-forward-10');
  });
  it('配置ごとの上書きが効き、もう片方の上書きは効かない', () => {
    const x = ev({ key: 'x', code: 'KeyX' }), g = ev({ key: 'g', code: 'KeyG' });
    expect(matchAction(x, resolveFor(prefs, 'edit', 'track'))).toBe(trackLayoutInstalled ? 'tool-razor' : null);
    expect(matchAction(g, resolveFor(prefs, 'edit', 'track'))).toBe(trackLayoutInstalled ? 'clip-gain-dialog' : 'tool-razor');
    // 仕上げタブは overrides.finish（Z）。編集タブの上書き（X）も、使われなくなった overrides.edit（G）も効かない（2026-11-29 段 5）。
    const z = ev({ key: 'z', code: 'KeyZ' });
    expect(matchAction(z, resolveFor(prefs, 'finish', 'track'))).toBe('tool-razor');
    expect(matchAction(x, resolveFor(prefs, 'finish', 'track'))).toBeNull();
  });
  it.skipIf(!trackLayoutInstalled)('preserves a saved Track override on G when the gain shortcut is added', () => {
    const saved = withOverrides(prefs, 'edit', 'track', { 'tool-razor': ['G'] });
    const map = resolveFor(saved, 'edit', 'track');
    expect(matchAction(ev({key:'g',code:'KeyG'}),map)).toBe('tool-razor');
    expect(map.byAction.get('clip-gain-dialog')).toEqual([]);
  });
});

describe('追加の編集配置の新しい操作', () => {
  const track = resolveFor(EMPTY_KEYMAP_PREFS, 'edit', 'track');
  it.skipIf(!trackLayoutInstalled).each([
    [{ key: 'i', code: 'KeyI' }, 'mark-in'], [{ key: 'o', code: 'KeyO' }, 'mark-out'],
    [{ key: 'I', code: 'KeyI', shiftKey: true }, 'go-in'], [{ key: 'O', code: 'KeyO', shiftKey: true }, 'go-out'],
    [{ key: 'i', code: 'KeyI', altKey: true }, 'clear-in'], [{ key: 'o', code: 'KeyO', altKey: true }, 'clear-out'], [{ key: 'x', code: 'KeyX', altKey: true }, 'clear-in-out'],
    [{ key: 'ˆ', code: 'KeyI', altKey: true }, 'clear-in'], [{ key: 'ø', code: 'KeyO', altKey: true }, 'clear-out'], [{ key: '≈', code: 'KeyX', altKey: true }, 'clear-in-out'],
    [{ key: ';', code: 'Semicolon' }, 'lift'],
    [{ key: ':', code: 'Quote' }, 'extract'],
    [{ key: ':', code: 'Semicolon', shiftKey: true }, 'extract'],
    [{ key: 'k', code: 'KeyK', metaKey: true }, 'add-edit'], [{ key: 'k', code: 'KeyK', metaKey: true, shiftKey: true }, 'add-edit-all'],
    [{ key: 'q', code: 'KeyQ' }, 'trim-prev-to-playhead'], [{ key: 'w', code: 'KeyW' }, 'trim-next-to-playhead'],
    [{ key: '9', code: 'Digit9', metaKey: true }, 'toggle-audio-targets'],
    [{ key: 'ArrowUp', code: 'ArrowUp' }, 'go-prev-edit'], [{ key: 'ArrowDown', code: 'ArrowDown' }, 'go-next-edit'],
    [{ key: 'b', code: 'KeyB' }, 'tool-ripple'], [{ key: 'n', code: 'KeyN' }, 'tool-roll'],
    [{ key: 'Backspace', code: 'Backspace' }, 'clear-selection'], [{ key: 'Delete', code: 'Delete' }, 'clear-selection'],
    [{ key: 'Delete', code: 'Delete', shiftKey: true }, 'ripple-delete-selection'],
    [{ key: 'Backspace', code: 'Backspace', shiftKey: true }, 'ripple-delete-selection'],
    [{ key: 'Backspace', code: 'Backspace', altKey: true }, 'ripple-delete-selection'],
    [{ key: '¥', code: 'IntlYen' }, 'zoom-fit'], [{ key: '\\', code: 'Backslash' }, 'zoom-fit'],
    [{ key: '^', code: 'Equal' }, 'zoom-in'], [{ key: '=', code: 'Equal' }, 'zoom-in'], [{ key: '-', code: 'Minus' }, 'zoom-out'],
  ] as const)('%o は %s', (e, id) => { expect(matchAction(ev(e), track)).toBe(id); });
  it.skipIf(!trackLayoutInstalled)('本物の KeyboardEvent でも当たる（スプレッドで key・code が消える罠の確認）', () => {
    expect(matchAction(new KeyboardEvent('keydown', { key: 'i', code: 'KeyI' }), track)).toBe('mark-in');
    expect(matchAction(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, shiftKey: true }), track)).toBe('add-edit-all');
  });
  it('仕上げタブでは新しい操作に当たらない（; は空き、B はなぞってカット、Delete は従来の削除）', () => {
    for (const map of [resolveFor(EMPTY_KEYMAP_PREFS, 'finish', 'track'), resolveFor(EMPTY_KEYMAP_PREFS, 'review', 'track')]) {
      expect(matchAction(ev({ key: ';', code: 'Semicolon' }), map)).toBeNull();
      expect(matchAction(ev({ key: 'b', code: 'KeyB' }), map)).toBe('tool-range');
      expect(matchAction(ev({ key: 'Delete', code: 'Delete' }), map)).toBe('delete');
      expect(map.byAction.has('lift')).toBe(false);
      expect(matchAction(ev({ key: 'i', code: 'KeyI', altKey: true }), map)).toBeNull();
      expect(matchAction(ev({ key: 'x', code: 'KeyX', altKey: true }), map)).toBeNull();
      expect(matchAction(ev({ key: '9', code: 'Digit9', metaKey: true }), map)).toBeNull();
      for (const id of ['clear-in', 'clear-out', 'clear-in-out'] as const) expect(map.byAction.has(id)).toBe(false);
    }
  });
});
