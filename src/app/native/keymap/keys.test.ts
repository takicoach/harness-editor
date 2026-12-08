// src/app/native/keymap/keys.test.ts
import { describe, expect, it } from 'vitest';
import { ariaKeys, baseOfChord, chordFromEvent, displayTokens, menuChordPresentation, normalizeChord, type ChordEvent } from './keys';

const ev = (e: Partial<ChordEvent>): ChordEvent => ({ key: '', code: '', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...e });

describe('chordFromEvent', () => {
  it.each([
    [ev({ key: 'v', code: 'KeyV' }), 'V'],
    [ev({ key: '+', code: 'Equal', shiftKey: true }), '+'],
    [ev({ key: 'V', code: 'KeyV', shiftKey: true }), 'Shift+V'],
    [ev({ key: 'k', code: 'KeyK', metaKey: true }), 'Mod+K'],
    [ev({ key: 'k', code: 'KeyK', ctrlKey: true }), 'Mod+K'],
    [ev({ key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true }), 'Mod+Shift+Z'],
    [ev({ key: '≈', code: 'KeyX', altKey: true }), 'Alt+X'],
    [ev({ key: ' ', code: 'Space' }), 'Space'],
    [ev({ key: 'ArrowLeft', code: 'ArrowLeft', shiftKey: true }), 'Shift+ArrowLeft'],
    [ev({ key: 'Delete', code: 'Delete', shiftKey: true }), 'Shift+Delete'],
    [ev({ key: '?', code: 'Slash', shiftKey: true }), '?'],
    [ev({ key: '=', code: 'Equal', metaKey: true }), 'Mod+='],
    [ev({ key: '1', code: 'Digit1' }), '1'],
    [ev({ key: 'j' }), 'J'],
  ])('%o -> %s', (input, chord) => { expect(chordFromEvent(input)).toBe(chord); });

  it('IME 変換中と修飾キー単独は null', () => {
    expect(chordFromEvent(ev({ key: 'v', code: 'KeyV', isComposing: true }))).toBeNull();
    // ブラウザの自動入力などは key を持たない keydown を投げる。例外にせず無視する。
    expect(chordFromEvent({} as never)).toBeNull();
    expect(chordFromEvent(ev({ key: 'Process', code: 'KeyV' }))).toBeNull();
    expect(chordFromEvent(ev({ key: 'v', code: 'KeyV', keyCode: 229 }))).toBeNull();
    expect(chordFromEvent(ev({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }))).toBeNull();
  });
});

describe('normalizeChord', () => {
  it('修飾の順と大文字を揃える', () => {
    expect(normalizeChord('shift+mod+z')).toBe('Mod+Shift+Z');
    expect(normalizeChord('Mod++')).toBe('Mod++');
    expect(normalizeChord('ArrowLeft')).toBe('ArrowLeft');
    expect(normalizeChord('+')).toBe('+');
  });
  it('壊れた表記は null', () => {
    expect(normalizeChord('')).toBeNull();
    expect(normalizeChord('Mod+')).toBeNull();
    expect(normalizeChord('Hyper+K')).toBeNull();
    expect(normalizeChord('Mod+Shift')).toBeNull();
  });
});

describe('表示', () => {
  it('displayTokens は画面の表記に変える', () => {
    expect(displayTokens('Mod+Shift+Z')).toEqual(['⌘/Ctrl', '⇧', 'Z']);
    expect(displayTokens('ArrowLeft')).toEqual(['←']);
    expect(displayTokens('Escape')).toEqual(['Esc']);
  });
  it('baseOfChord は修飾を外す', () => { expect(baseOfChord('Mod+Shift+K')).toBe('K'); expect(baseOfChord('Mod++')).toBe('+'); });
  it('素の + キーも表示・基底が読める', () => { expect(displayTokens('+')).toEqual(['+']); expect(baseOfChord('+')).toBe('+'); });
  it('ariaKeys は aria-keyshortcuts の書式', () => { expect(ariaKeys('Mod+K')).toBe('Meta+K'); expect(ariaKeys('V')).toBe('V'); });
  it.each([
    [true,  '⌘X',    'Meta+X',    '⌘⇧/',         'Meta+Shift+/'],
    [false, 'Ctrl+X','Control+X', 'Ctrl+Shift+/', 'Control+Shift+/'],
  ])('shows the menu combination for the current platform (Mac: %s)', (mac, cut, cutAria, duplicate, duplicateAria) => {
    expect(menuChordPresentation('Mod+X', mac)).toEqual({shortcut:cut,ariaShortcut:cutAria});
    const question = chordFromEvent(ev({key:'?',code:'Slash',shiftKey:true,metaKey:mac,ctrlKey:!mac}))!;
    expect(question).toBe('Mod+?');
    expect(menuChordPresentation(question, mac)).toEqual({shortcut:duplicate,ariaShortcut:duplicateAria});
  });
});
