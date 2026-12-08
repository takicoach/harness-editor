// src/app/native/keymap/resolve.test.ts
/** @vitest-environment jsdom */
import { editNotesUiInstalled } from '../editNotesUi';
import { describe, expect, it } from 'vitest';
import type { ChordEvent } from './keys';
import { HARNESS_PRESET } from './presets';
import { conflictWith, matchAction, releases, resolveKeymap } from './resolve';

const ev = (e: Partial<ChordEvent>): ChordEvent => ({ key: '', code: '', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...e });

describe('resolveKeymap', () => {
  it('プリセットだけなら現行どおり照合する', () => {
    const map = resolveKeymap(HARNESS_PRESET, {}, 'edit');
    expect(matchAction(ev({ key: 'v', code: 'KeyV' }), map)).toBe('tool-select');
    expect(matchAction(ev({ key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true }), map)).toBe('redo');
    expect(matchAction(ev({ key: 's', code: 'KeyS', metaKey: true }), map)).toBe('save');
    expect(matchAction(ev({ key: 's', code: 'KeyS' }), map)).toBe('snap-toggle');
    expect(matchAction(ev({ key: 'x', code: 'KeyX' }), map)).toBeNull();
  });
  it('仕上げの指示 N は部品を同梱した仕上げタブで当たる', () => {
    expect(matchAction(ev({ key: 'n', code: 'KeyN' }), resolveKeymap(HARNESS_PRESET, {}, 'edit'))).toBeNull();
    expect(matchAction(ev({ key: 'n', code: 'KeyN' }), resolveKeymap(HARNESS_PRESET, {}, 'finish'))).toBe(editNotesUiInstalled ? 'edit-note' : null);
  });
  it('上書きはプリセットを置き換え、元のキーは空く', () => {
    const map = resolveKeymap(HARNESS_PRESET, { 'tool-razor': ['X'] }, 'edit');
    expect(matchAction(ev({ key: 'x', code: 'KeyX' }), map)).toBe('tool-razor');
    expect(matchAction(ev({ key: 'c', code: 'KeyC' }), map)).toBeNull();
  });
  it('Esc とタブで無効な操作の上書きは無視する', () => {
    const map = resolveKeymap(HARNESS_PRESET, { escape: ['Q'], 'edit-note': ['Q'] }, 'edit');
    expect(matchAction(ev({ key: 'q', code: 'KeyQ' }), map)).toBeNull();
    expect(map.byAction.get('escape')).toEqual(['Escape']);
  });
  it('壊れた保存値の重複は上書き側が取り、取られた側は dropped に入る', () => {
    const map = resolveKeymap(HARNESS_PRESET, { 'snap-toggle': ['R'] }, 'edit');
    expect(matchAction(ev({ key: 'r', code: 'KeyR' }), map)).toBe('snap-toggle');
    expect(map.dropped).toEqual([{ action: 'ripple-toggle', chord: 'R' }]);
  });
  it('conflictWith は別の操作が使っているキーだけ返す', () => {
    const map = resolveKeymap(HARNESS_PRESET, {}, 'edit');
    expect(conflictWith(map, 'tool-razor', 'V')).toBe('tool-select');
    expect(conflictWith(map, 'tool-razor', 'C')).toBeNull();
    expect(conflictWith(map, 'tool-razor', 'X')).toBeNull();
  });
  it('releases は修飾を外したキーで離したかを見る（K を押したまま Shift を足しても戻る）', () => {
    const map = resolveKeymap(HARNESS_PRESET, {}, 'edit');
    expect(releases(ev({ key: 'K', code: 'KeyK', shiftKey: true }), map, 'shuttle-stop')).toBe(true);
    expect(releases(ev({ key: 'j', code: 'KeyJ' }), map, 'shuttle-stop')).toBe(false);
  });
  it('releases は本物の KeyboardEvent でも K の解放を検出する（key/code はプロトタイプ上の getter）', () => {
    const map = resolveKeymap(HARNESS_PRESET, {}, 'edit');
    expect(releases(new KeyboardEvent('keyup', { key: 'k', code: 'KeyK' }), map, 'shuttle-stop')).toBe(true);
    expect(releases(new KeyboardEvent('keyup', { key: 'K', code: 'KeyK', shiftKey: true }), map, 'shuttle-stop')).toBe(true);
    expect(releases(new KeyboardEvent('keyup', { key: 'j', code: 'KeyJ' }), map, 'shuttle-stop')).toBe(false);
    expect(releases(new KeyboardEvent('keyup', { key: 'k', code: 'KeyK', isComposing: true }), map, 'shuttle-stop')).toBe(false);
  });
});
