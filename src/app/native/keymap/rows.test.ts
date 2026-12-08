import { trackLayoutInstalled } from '../trackPlacement';
import { describe, expect, it } from 'vitest';
import { HARNESS_PRESET, TRACK_PRESET } from './presets';
import { resolveKeymap } from './resolve';
import { ariaFor, footerHints, keyLabel, shortcutRows } from './rows';
import { EMPTY_KEYMAP_PREFS } from './storage';
import { resolveFor } from './style';

const edit = resolveKeymap(HARNESS_PRESET, {}, 'edit');

describe('表示用の行', () => {
  it('一覧はタブで有効な操作だけ、キーは表示表記', () => {
    const rows = shortcutRows(edit,true);
    expect(rows.find(r => r.id === 'edit-note')).toBeUndefined();
    expect(rows.find(r => r.id === 'delete')!.chords).toEqual([['Delete'], ['Backspace']]);
    expect(rows.find(r => r.id === 'redo')!.chords).toEqual([['⌘⇧Z']]);
  });
  it('割り当ての無い操作も一覧に出す（設定画面で付けられるように）', () => {
    const rows = shortcutRows(resolveKeymap(HARNESS_PRESET, { save: [] }, 'edit'));
    expect(rows.find(r => r.id === 'save')!.chords).toEqual([]);
  });
  it('フッター: 範囲選択中はカットと解除だけ', () => {
    expect(footerHints('select', true, edit).map(h => h.label)).toEqual(['選択範囲をカット / クリップを削除', '選択を解除']);
  });
  it('フッター: 通常は再生・J/K/L・他の工具・分割', () => {
    expect(footerHints('select', false, edit, true)).toEqual([
      { label: '再生 / 停止', keys: ['Space'] },
      { label: '逆再生 / 停止 / 順再生', keys: ['J', 'K', 'L'] },
      { label: '分割', keys: ['C'] },
      { label: 'なぞってカット', keys: ['B'] },
      { label: '再生位置で分割', keys: ['⌘K'] },
    ]);
    expect(footerHints('select', false, edit, false).at(-1)?.keys).toEqual(['Ctrl+K']);
  });
  it('工具ボタンのキー表示は割り当てに追従する', () => {
    const map = resolveKeymap(HARNESS_PRESET, { 'tool-razor': ['X'] }, 'edit');
    expect(keyLabel(map, 'tool-razor')).toBe('X');
    expect(ariaFor(map, 'split')).toBe('Meta+K');
    expect(keyLabel(resolveKeymap(HARNESS_PRESET, { 'tool-razor': [] }, 'edit'), 'tool-razor')).toBeNull();
  });
});

describe('配置の切り替えに表示が追従する', () => {
  const track = resolveFor(EMPTY_KEYMAP_PREFS, 'edit', 'track');
  it.skipIf(!trackLayoutInstalled)('フッター: Track 配置の編集タブでは なぞってカット が消え、2 つの工具と 再生位置で切る が出る', () => {
    expect(footerHints('select', false, track).map(h => h.label)).toEqual(['再生 / 停止', '逆再生 / 停止 / 順再生', '分割', '詰めて調整', 'つなぎ目を動かす', '再生位置で切る']);
  });
  it.skipIf(!trackLayoutInstalled)('フッター: Track 配置で範囲・隙間を選んでいる時は 消去 と 解除', () => {
    expect(footerHints('select', true, track).map(h => h.label)).toEqual(['消去（クリップは隙間を残す・隙間は詰める）', '選択を解除']);
  });
  it.skipIf(!trackLayoutInstalled)('一覧: 5 コマ進む が ⇧→、10 コマ進む と なぞってカット は割り当てなし', () => {
    const rows = shortcutRows(track,true);
    expect(rows.find(r => r.id === 'frame-forward-5')!.chords).toEqual([['⇧→']]);
    expect(rows.find(r => r.id === 'frame-forward-10')!.chords).toEqual([]);
    expect(rows.find(r => r.id === 'tool-range')!.chords).toEqual([]);
  });
  it.skipIf(!trackLayoutInstalled)('shows every assigned Track key and the physical duplicate shortcut for the current OS',()=>{
    const mac=shortcutRows(track,true),other=shortcutRows(track,false);
    for(const {action} of TRACK_PRESET)expect(mac.find(row=>row.id===action)?.chords?.length,action).toBeGreaterThan(0);
    expect(mac.find(row=>row.id==='duplicate-clips')?.chords).toEqual([['⌘⇧/']]);
    expect(other.find(row=>row.id==='duplicate-clips')?.chords).toEqual([['Ctrl+Shift+/']]);
    expect(other.find(row=>row.id==='cut-clips')?.chords).toEqual([['Ctrl+X']]);
  });
  it.skipIf(!trackLayoutInstalled)('工具・トグルのキー表示: なぞってカット と 詰める は無し、分割は C', () => {
    expect(keyLabel(track, 'tool-range')).toBeNull();
    expect(keyLabel(track, 'ripple-toggle')).toBeNull();
    expect(keyLabel(track, 'tool-razor')).toBe('C');
  });
  it('仕上げタブは追加の編集配置でも Harness のヒント', () => {
    expect(footerHints('select', false, resolveFor(EMPTY_KEYMAP_PREFS, 'finish', 'track')).map(h => h.label)).toContain('なぞってカット');
  });
});
