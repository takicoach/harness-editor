// src/app/native/keymap/presets.test.ts
import { trackLayoutInstalled } from '../trackPlacement';
import { editNotesUiInstalled } from '../editNotesUi';
import { describe, expect, it } from 'vitest';
import { ACTIONS, FRAME_STEPS, TRACK_ACTION_IDS, actionDef, type ActionId, type TrackActionId } from './actions';
import { normalizeChord } from './keys';
import { HARNESS_PRESET, TRACK_PRESET, type Binding } from './presets';
import { resolveKeymap } from './resolve';
import { shortcutRows } from './rows';
import { EMPTY_KEYMAP_PREFS } from './storage';
import { resolveFor } from './style';

const table = (preset: readonly Binding[]) => { const t: Record<string, string[]> = {}; for (const b of preset) (t[b.action] ??= []).push(b.chord); return t; };

/** 5 コマ送りは追加の編集配置のために足した操作。Harness 配置には割り当てが無い。 */
const expected: Record<Exclude<ActionId, 'frame-back-5' | 'frame-forward-5' | TrackActionId>, string[]> = {
  'play-toggle': ['Space'], 'shuttle-reverse': ['J'], 'shuttle-stop': ['K'], 'shuttle-forward': ['L'],
  'shuttle-slow-reverse': ['Shift+J'], 'shuttle-slow-forward': ['Shift+L'],
  'frame-back': ['ArrowLeft'], 'frame-forward': ['ArrowRight'], 'frame-back-10': ['Shift+ArrowLeft'], 'frame-forward-10': ['Shift+ArrowRight'],
  'go-start': ['Home'], 'go-end': ['End'], 'tool-select': ['V'], 'tool-razor': ['C'], 'tool-range': ['B'],
  'snap-toggle': ['S'], 'ripple-toggle': ['R'], 'edit-note': ['N'], 'split': ['Mod+K'], 'delete': ['Delete', 'Backspace'],
  'escape': ['Escape'], 'undo': ['Mod+Z'], 'redo': ['Mod+Shift+Z'], 'save': ['Mod+S'], 'help': ['?'],
};

/** 追加の編集配置 2026 の既定キー（決定事項 D1）。表に無い操作は割り当てなし。 */
const trackExpected: Partial<Record<ActionId, string[]>> = {
  'play-toggle': ['Space'], 'shuttle-reverse': ['J'], 'shuttle-stop': ['K'], 'shuttle-forward': ['L'],
  'shuttle-slow-reverse': ['Shift+J'], 'shuttle-slow-forward': ['Shift+L'],
  'frame-back': ['ArrowLeft'], 'frame-forward': ['ArrowRight'], 'frame-back-5': ['Shift+ArrowLeft'], 'frame-forward-5': ['Shift+ArrowRight'],
  'go-start': ['Home'], 'go-end': ['End'], 'go-prev-edit': ['ArrowUp'], 'go-next-edit': ['ArrowDown'],
  'mark-in': ['I'], 'mark-out': ['O'], 'mark-clip': ['X'], 'go-in': ['Shift+I'], 'go-out': ['Shift+O'],
  'clear-in': ['Alt+I'], 'clear-out': ['Alt+O'], 'clear-in-out': ['Alt+X'],
  'tool-select': ['V'], 'tool-razor': ['C'], 'tool-ripple': ['B'], 'tool-roll': ['N'], 'tool-fit-duration-by-speed': ['R'], 'snap-toggle': ['S'],
  'tool-track-select': ['A'], 'tool-track-select-back': ['Shift+A'], 'tool-slip': ['Y'], 'tool-slide': ['U'], 'tool-hand': ['H'], 'tool-zoom': ['Z'],
  'add-edit': ['Mod+K'], 'add-edit-all': ['Mod+Shift+K'], 'lift': [';'], 'extract': [':'],
  'trim-prev-to-playhead': ['Q'], 'trim-next-to-playhead': ['W'],
  'camera-angle-1':['1'],
  'camera-angle-2':['2'],
  'camera-angle-3':['3'],
  'camera-angle-4':['4'],
  'toggle-audio-targets': ['Mod+9'],
  'clear-selection': ['Delete', 'Backspace'], 'ripple-delete-selection': ['Shift+Delete', 'Shift+Backspace', 'Alt+Backspace'],
  'zoom-fit': ['\\', '¥'], 'zoom-in': ['^', '='], 'zoom-out': ['-'],
  'add-marker': ['M'],
  'remove-marker-at-playhead': ['Alt+M'],
  'go-next-marker': ['Shift+M'],
  'go-prev-marker': ['Mod+Shift+M'],
  'nudge-left': ['Mod+ArrowLeft'],
  'nudge-right': ['Mod+ArrowRight'],
  'nudge-left-five': ['Mod+Shift+ArrowLeft'],
  'nudge-right-five': ['Mod+Shift+ArrowRight'],
  'select-at-playhead': ['D'],
  'select-all-clips': ['Mod+A'],
  'copy-clips': ['Mod+C'],
  'cut-clips': ['Mod+X'],
  'paste-clips': ['Mod+V'],
  'insert-paste-clips': ['Mod+Shift+V'],
  'duplicate-clips': ['Mod+?'],
  'paste-clip-attributes': ['Mod+Alt+V'],
  'group-clips': ['Mod+G'],
  'ungroup-clips': ['Mod+Shift+G'],
  'focus-materials': ['Shift+1'],
  'focus-source-monitor': ['Shift+2'],
  'focus-timeline': ['Shift+3'],
  'focus-program-monitor': ['Shift+4'],
  'focus-effects': ['Shift+7'],
  'focus-track-mixer': ['Shift+6'],
  'queue-video-export': ['Alt+Shift+M'],
  'create-material-folder': ['Mod+/'],
  'source-insert': [','],
  'source-overwrite': ['.'],
  'clip-gain-up': [']'],
  'clip-gain-down': ['['],
  'clip-gain-dialog': ['G'],
  'clip-speed-dialog': ['Mod+R'],
  'toggle-clip-enabled': ['Shift+E'],
  'move-clip-up': ['Alt+ArrowUp'],
  'move-clip-down': ['Alt+ArrowDown'],
  'import-project-media': ['Mod+I'],
  'open-program-timecode': ['Shift+T'],
  'open-text-add': ['T'],
  'track-heights-expand': ['+'],
  'track-heights-compact': ['_', 'Shift+-'],
  'deselect-clips': ['Mod+Shift+A'],
  'escape': ['Escape'], 'undo': ['Mod+Z'], 'redo': ['Mod+Shift+Z'], 'save': ['Mod+S'], 'help': ['?'],
};

/** Phase 1 時点の Harness 配置の照合表（キー → 操作）。確認・編集タブはこれ、仕上げタブは N を足したもの。 */
const HARNESS_BY_CHORD: Record<string, ActionId> = {
  Space: 'play-toggle', J: 'shuttle-reverse', K: 'shuttle-stop', L: 'shuttle-forward', 'Shift+J': 'shuttle-slow-reverse', 'Shift+L': 'shuttle-slow-forward',
  ArrowLeft: 'frame-back', ArrowRight: 'frame-forward', 'Shift+ArrowLeft': 'frame-back-10', 'Shift+ArrowRight': 'frame-forward-10',
  Home: 'go-start', End: 'go-end', V: 'tool-select', C: 'tool-razor', B: 'tool-range', S: 'snap-toggle', R: 'ripple-toggle',
  'Mod+K': 'split', Delete: 'delete', Backspace: 'delete', Escape: 'escape', 'Mod+Z': 'undo', 'Mod+Shift+Z': 'redo', 'Mod+S': 'save', '?': 'help',
};

describe('操作一覧', () => {
  it('opens text addition from T in track editing without taking browser or existing shortcuts', () => {
    const track = resolveKeymap(TRACK_PRESET, {}, 'edit', 'track');
    expect(track.byChord.get('T')).toBe('open-text-add');
    expect(track.byChord.get('Shift+T')).toBe('open-program-timecode');
    expect(track.byChord.has('Mod+T')).toBe(false);
    expect(resolveKeymap(HARNESS_PRESET, {}, 'finish').byChord.has('T')).toBe(false);
    expect(resolveKeymap(TRACK_PRESET, {'tool-select':['T']}, 'edit', 'track').byChord.get('T')).toBe('tool-select');
  });
  it('ID とラベルは重複しない', () => {
    expect(new Set(ACTIONS.map(a => a.id)).size).toBe(ACTIONS.length);
    expect(new Set(ACTIONS.map(a => a.label)).size).toBe(ACTIONS.length);
  });
  it('仕上げの指示は仕上げタブだけ', () => { expect(ACTIONS.find(a => a.id === 'edit-note')!.modes).toEqual(['finish']); });
  it('Esc は変更できない', () => { expect(ACTIONS.find(a => a.id === 'escape')!.fixed).toBe(true); });
  it('5 コマ送りは再生の組で 3 タブ全部', () => {
    expect(actionDef('frame-back-5')).toMatchObject({ label: '5 コマ戻る', group: '再生', modes: ['review', 'edit', 'finish'] });
    expect(actionDef('frame-forward-5')).toMatchObject({ label: '5 コマ進む', group: '再生', modes: ['review', 'edit', 'finish'] });
  });
  it('コマ送りの量は 1・5・10', () => {
    expect(FRAME_STEPS).toEqual({ 'frame-back': -1, 'frame-forward': 1, 'frame-back-5': -5, 'frame-forward-5': 5, 'frame-back-10': -10, 'frame-forward-10': 10 });
  });
  it('追加の編集配置の操作は編集タブ・追加の編集配置だけで、Harness 配置の解決には出ない', () => {
    expect(ACTIONS.filter(a => a.styles?.includes('track')).map(a => a.id).sort()).toEqual([...TRACK_ACTION_IDS].sort());
    for (const id of TRACK_ACTION_IDS) expect(actionDef(id)).toMatchObject({ modes: ['edit'], styles: ['track'] });
    const harness = resolveKeymap(HARNESS_PRESET, {}, 'edit');
    for (const id of TRACK_ACTION_IDS) expect(harness.byAction.has(id)).toBe(false);
  });
});

describe('Harness プリセット', () => {
  it('現行のキーをそのまま持つ（5 コマ送りは割り当てなし）', () => { expect(table(HARNESS_PRESET)).toEqual(expected); });
  it('表記は全て正規形', () => { for (const b of HARNESS_PRESET) expect(normalizeChord(b.chord)).toBe(b.chord); });
  it('同じキーが 2 つの操作に割り当たっていない', () => {
    const chords = HARNESS_PRESET.map(b => b.chord); expect(new Set(chords).size).toBe(chords.length);
  });
  it.each(['review', 'edit', 'finish'] as const)('%s タブの解決結果は Phase 1 と 1 件も変わらない', mode => {
    const map = resolveKeymap(HARNESS_PRESET, {}, mode);
    expect(Object.fromEntries(map.byChord)).toEqual(mode === 'finish' && editNotesUiInstalled ? { ...HARNESS_BY_CHORD, N: 'edit-note' } : HARNESS_BY_CHORD);
    expect(map.dropped).toEqual([]);
    expect(map.byAction.get('frame-back-5')).toEqual([]);
    expect(map.byAction.get('frame-forward-5')).toEqual([]);
  });
});

describe('追加の編集配置プリセット', () => {
  it('既定キーを操作へ割り当てる', () => { expect(table(TRACK_PRESET)).toEqual(trackExpected); });
  it('表記は全て正規形で、同じキーの重複が無い', () => {
    for (const b of TRACK_PRESET) expect(normalizeChord(b.chord)).toBe(b.chord);
    const chords = TRACK_PRESET.map(b => b.chord); expect(new Set(chords).size).toBe(chords.length);
  });
  it.skipIf(!trackLayoutInstalled)('編集タブで有効な操作だけを載せ、Track 配置で解決しても捨てられるキーが無い（全キーが当たる）', () => {
    for (const b of TRACK_PRESET) expect(actionDef(b.action).modes).toContain('edit');
    const map = resolveKeymap(TRACK_PRESET, {}, 'edit', 'track');
    expect(map.dropped).toEqual([]);
    for (const b of TRACK_PRESET) expect(map.byChord.get(b.chord)).toBe(b.action);
  });
  it('なぞってカット・10 コマ送り・再生位置で分割・選択範囲をカット は割り当てなし、詰める は操作ごと無い。R は速度を変えて長さを合わせる', () => {
    const map = resolveKeymap(TRACK_PRESET, {}, 'edit', 'track');
    for (const id of ['tool-range', 'frame-back-10', 'frame-forward-10', 'split', 'delete', 'toggle-video-targets'] as const) expect(map.byAction.get(id)).toEqual([]);
    expect(map.byAction.has('ripple-toggle')).toBe(false);
    expect(map.byChord.get('R')).toBe('tool-fit-duration-by-speed');
    expect(map.byChord.get('B')).toBe('tool-ripple');
    expect(map.byChord.get('Shift+ArrowRight')).toBe('frame-forward-5');
  });
  it('⌘9 は音声の段を全部対象にする／外す。映像の分は既定キーなし（⌘0 は空ける。未決 U8）。Harness 配置には出ない', () => {
    const map = resolveKeymap(TRACK_PRESET, {}, 'edit', 'track');
    expect([map.byChord.get('Mod+9'), map.byAction.get('toggle-video-targets'), map.byChord.has('Mod+0')]).toEqual(['toggle-audio-targets', [], false]);
    expect(resolveKeymap(HARNESS_PRESET, {}, 'edit').byAction.has('toggle-audio-targets')).toBe(false);
  });
  it.skipIf(!trackLayoutInstalled)('「詰める」は Track 配置の編集タブの割り当て画面にも照合にも出ない（記憶は全タブ共通なので、キー 1 つで他のタブの詰め方を黙って変えない）', () => {
    expect(actionDef('ripple-toggle').styles).toEqual(['harness']);
    const trackEdit = resolveFor({ ...EMPTY_KEYMAP_PREFS, trackEdit: { 'ripple-toggle': ['R'] } }, 'edit', 'track');
    expect(trackEdit.byAction.has('ripple-toggle')).toBe(false); expect(trackEdit.byChord.get('R')).toBe('tool-fit-duration-by-speed');
    expect(shortcutRows(trackEdit).some(row => row.id === 'ripple-toggle')).toBe(false);
    for (const mode of ['review', 'finish'] as const) expect(resolveFor(EMPTY_KEYMAP_PREFS, mode, 'track').byChord.get('R')).toBe('ripple-toggle');
  });
});

it('leaves H free in Harness and assigns it only once in the optional layout preset', () => {
  expect(TRACK_PRESET.filter(binding => binding.chord === 'H')).toEqual([{ action: 'tool-hand', chord: 'H' }]);
  expect(HARNESS_PRESET.some(binding => binding.chord === 'H')).toBe(false);
});

it('assigns Z once in the optional layout without changing the undo chord or Harness', () => {
  expect(TRACK_PRESET.filter(binding => binding.chord === 'Z')).toEqual([{ action: 'tool-zoom', chord: 'Z' }]);
  expect(TRACK_PRESET).toContainEqual({ action: 'undo', chord: 'Mod+Z' });
  expect(HARNESS_PRESET.some(binding => binding.chord === 'Z')).toBe(false);
});
