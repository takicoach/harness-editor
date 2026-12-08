/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultEditButtons } from './editButtonLayout';
import { loadEditStyle, loadProMode, parseEditStyle, parseProMode, saveEditStyle, saveProMode, useEditStyle, useProMode, saveEditButtons, useEditButtons } from './editStylePref';

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

/** `style` と 'track'（一重・二重引用符）の === / !== / == / !=。左右どちらの順でも見つける。 */
const DIRECT_TRACK_COMPARE = /[Ss]tyle\s*[!=]==?\s*(['"])track\1|(['"])track\2\s*[!=]==?\s*[Ss]tyle/;

describe('編集タブの配置の保存', () => {
  it('未保存はトラック配置（2026-11-29 段 5: 編集タブは常にトラック配置）', () => { expect(loadEditStyle()).toBe('track'); });
  it('track を保存して読み戻せる（形は {"v":1,"style":…}）', () => {
    saveEditStyle('track');
    expect(localStorage.getItem('sme-edit-style-v1')).toBe('{"v":1,"style":"track"}');
    expect(loadEditStyle()).toBe('track');
  });
  it.each(['{', '"track"', 'null', '[]', '{"style":"track"}', '{"v":1,"style":"avid"}', '{"v":1}', '{"v":1,"style":"track-pro"}', '{"v":1,"style":"harness"}'])('壊れた値・未知の値・旧い Harness の値 %s はトラック配置', raw => {
    expect(parseEditStyle(raw)).toBe('track');
  });
  it('旧い Harness の記録は消さずに残し（旧い版のアプリ用）、編集タブは出す（0.9.0）', () => {
    localStorage.setItem('sme-edit-style-v1', '{"v":1,"style":"harness"}');
    expect([loadEditStyle(), loadProMode()]).toEqual(['track', true]);
    expect(localStorage.getItem('sme-edit-style-v1')).toBe('{"v":1,"style":"harness"}');
  });
  it('別の版から分かる配置を読み、配置とボタンを保存しても版と未知の欄を保つ', () => {
    const key = 'sme-edit-style-v1';
    const stored = {v:2, style:'track', future:{layout:['x']}};
    localStorage.setItem(key, JSON.stringify(stored));
    expect(loadEditStyle()).toBe('track');
    saveEditStyle('track-only');
    expect(loadEditStyle()).toBe('track-only');
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({...stored, style:'track-only'});
    localStorage.setItem(key, JSON.stringify({...stored, style:'future-style'}));
    const tools = defaultEditButtons('tools');
    saveEditButtons({tools});
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({...stored, style:'future-style', buttons:{tools}});
  });

  it('既存の保存キーには触らない', () => {
    localStorage.setItem('sme-editor-prefs', 'keep-prefs'); localStorage.setItem('sme-panel-layout-edit', 'tall-dock'); localStorage.setItem('sme-keymap-v1', 'keep-keymap');
    saveEditStyle('track');
    expect(localStorage.getItem('sme-editor-prefs')).toBe('keep-prefs');
    expect(localStorage.getItem('sme-panel-layout-edit')).toBe('tall-dock');
    expect(localStorage.getItem('sme-keymap-v1')).toBe('keep-keymap');
  });
  it('localStorage が使えなくてもトラック配置で動き、切り替えはこの画面の間だけ効く', () => {
    const fail = () => { throw new Error('denied'); };
    vi.stubGlobal('localStorage', { getItem: fail, setItem: fail });
    expect(loadEditStyle()).toBe('track');
    saveEditStyle('track-only');
    expect(loadEditStyle()).toBe('track-only');
    vi.unstubAllGlobals();
    saveEditStyle('track');
    expect(loadEditStyle()).toBe('track');
  });
  it('useEditStyle は保存した直後に新しい値を返す', () => {
    const { result } = renderHook(() => useEditStyle());
    expect(result.current).toBe('track');
    act(() => saveEditStyle('track-only'));
    expect(result.current).toBe('track-only');
  });
});

describe('追加の編集配置系の判定（設計 §13-1・§13-8）', () => {
  it('追加表示のない配置を {"v":1,"style":"track-only"} で保存して読み戻せる', () => {
    saveEditStyle('track-only');
    expect(localStorage.getItem('sme-edit-style-v1')).toBe('{"v":1,"style":"track-only"}');
    expect(loadEditStyle()).toBe('track-only');
  });
  it("style と 'track' の直接比較の検出は、=== だけでなく !==・左右逆・二重引用符も見つける", () => {
    for (const code of ["style === 'track'", "style !== 'track'", "'track' === style", 'style === "track"'])
      expect(code, code).toMatch(DIRECT_TRACK_COMPARE);
    expect("style === 'track-only'").not.toMatch(DIRECT_TRACK_COMPARE);
  });
  it("配置・キー配置・工具・ワークスペースは style === 'track' を直接見ない（編集タブは常にトラック配置）", () => {
    for (const file of ['./editLayout.ts', '../native/keymap/style.ts', '../native/trackEditing/editTools.ts', '../native/NativeWorkspace.tsx'])
      expect(readFileSync(resolve(__dirname, file), 'utf8'), file).not.toMatch(DIRECT_TRACK_COMPARE);
  });
});

describe('編集ボタンの並び', () => {
  it('古い保存から既定順を読み、並びと表示を配置と同じ鍵に保存する', () => {
    localStorage.setItem('sme-edit-style-v1', '{"v":1,"style":"track-only"}');
    const { result } = renderHook(() => useEditButtons());
    const original = result.current;
    expect(original.program.slice(0, 5).map(item => item.id)).toEqual(['find-similar','marker','mark-in','mark-out','go-in']);
    const program = [...original.program].reverse().map(item => item.id === 'proxy' ? { ...item, visible: false } : item);
    act(() => saveEditButtons({ ...original, program }));
    expect(result.current.program).toEqual(program);
    expect(loadEditStyle()).toBe('track-only');
    expect(Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))).toEqual(['sme-edit-style-v1']);
    act(() => saveEditStyle('track'));
    expect(result.current.program).toEqual(program);
  });

  it('壊れた並びだけを既定に戻し、配置は保つ', () => {
    localStorage.setItem('sme-edit-style-v1', '{"v":1,"style":"track","buttons":{"source":[{"id":"typo","visible":true}]}}');
    const { result } = renderHook(() => useEditButtons());
    expect(result.current.source.slice(0, 3).map(item => item.id)).toEqual(['find-similar','marker','mark-in']);
    expect(loadEditStyle()).toBe('track');
  });
});

describe('版をまたいだボタン設定', () => {
  const key = 'sme-edit-style-v1';
  const hiddenMarker = {id:'marker', visible:false};
  it.each([
    ['新しいボタンが旧データに無い', []],
    ['別の版の ID が混じる', [{id:'future-action', visible:true}]],
    ['ID が重複する', [{id:'marker', visible:true}]],
  ])('%s場合も既存の位置と表示を維持する', (_case, extra) => {
    localStorage.setItem(key, JSON.stringify({v:1,style:'track',buttons:{program:[
      hiddenMarker, ...extra, {id:'find-similar',visible:true}, {id:'mark-in',visible:true},
    ]}}));
    const {result} = renderHook(() => useEditButtons());
    expect(result.current.program.slice(0,4)).toEqual([
      hiddenMarker, {id:'find-similar',visible:true}, {id:'mark-in',visible:true}, {id:'mark-out',visible:true},
    ]);
    expect(result.current.program.filter(button => button.id === 'marker')).toHaveLength(1);
  });

  it('ちょうど1個足りない場合にそのボタンだけを既定位置へ足す', () => {
    const defaults = defaultEditButtons('program');
    const missing = defaults.findIndex(button => button.id === 'mark-out');
    const program = defaults.filter(button => button.id !== 'mark-out');
    [program[0],program[1]] = [program[1]!,{id:'find-similar',visible:false}];
    localStorage.setItem(key,JSON.stringify({v:1,style:'track',buttons:{program}}));
    const {result} = renderHook(() => useEditButtons());
    expect(result.current.program).toEqual([
      ...program.slice(0,missing),{id:'mark-out',visible:true},...program.slice(missing),
    ]);
  });

  it('ひとつの欄の保存は、別の版が書いたほかの欄を保持する', () => {
    const source = {perGroup:[['future-button']]};
    localStorage.setItem(key,JSON.stringify({v:1,style:'track',buttons:{source}}));
    saveEditButtons({program:defaultEditButtons('program')});
    expect(JSON.parse(localStorage.getItem(key)!).buttons.source).toEqual(source);
  });

  it('旧来の配置だけの保存は別の版のボタン設定を書き換えない', () => {
    const buttons = {program:[{id:'future-action', visible:true, group:'new'}], toolRail:{slotOrder:['z']}};
    localStorage.setItem(key, JSON.stringify({v:1,style:'track',buttons}));
    saveEditStyle('track-only');
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({v:1,style:'track-only',buttons});
  });

  it('既知のボタンを保存しても未知の領域・ID・フィールドを保持する', () => {
    const extra = {id:'future-action',visible:false,group:'new'};
    localStorage.setItem(key, JSON.stringify({
      v:1, style:'track', anotherField:true, buttons:{program:[extra, {...hiddenMarker, group:'new'}], future:{rows:['z']}},
    }));
    const {result} = renderHook(() => useEditButtons());
    act(() => saveEditButtons({...result.current, program:result.current.program.map(button =>
      button.id === hiddenMarker.id ? {...button,visible:true} : button)}));
    const saved = JSON.parse(localStorage.getItem(key)!);
    expect(saved.anotherField).toBe(true);
    expect(saved.buttons.future).toEqual({rows:['z']});
    expect(saved.buttons.program).toContainEqual(extra);
    expect(saved.buttons.program).toContainEqual({id:'marker',visible:true,group:'new'});
  });
});

it('旧版で保存した工具 ID も表示・非表示を引き継ぎ、再保存時は元の ID を保つ', () => {
  localStorage.setItem('sme-edit-style-v1',JSON.stringify({v:1,style:'track',buttons:{tools:[{id:'remix',visible:false}]}}));
  const {result} = renderHook(() => useEditButtons());
  expect(result.current.tools).toContainEqual({id:'rearrange-music',visible:false});
  act(() => saveEditButtons(result.current));
  expect(JSON.parse(localStorage.getItem('sme-edit-style-v1')!).buttons.tools).toContainEqual({id:'remix',visible:false});
});

describe('編集タブを出すか（この Mac ごと。0.9.0 で既定を出すに変更）', () => {
  const user = (shown: boolean) => ({ v: 1, shown, by: 'user' });
  it('0.9.0 より前の記録（記録なし・壊れた記録・Harness の配置・自動や明示の pro:false）はすべて出すと読む', () => {
    for (const raw of [null, '{"v":', '[]', '{"v":1,"style":"harness"}', '{"v":1,"style":"track"}', '{"v":1,"style":"track-only"}',
      '{"v":1,"style":"track","pro":false}', '{"v":1,"style":"harness","pro":false}', '{"v":1,"pro":"yes"}', '{"pro":false}'])
      expect(parseProMode(raw), String(raw)).toBe(true);
  });
  it('0.9.0 の設定で明示した値（editTab.by = user）だけを読む', () => {
    expect(parseProMode(JSON.stringify({ v: 1, style: 'track', editTab: user(false) }))).toBe(false);
    expect(parseProMode(JSON.stringify({ v: 1, style: 'harness', editTab: user(true) }))).toBe(true);
  });
  it('editTab と pro が食い違っても新版の明示値を優先する（旧い社内版の書き戻しを採らない）', () => {
    expect(parseProMode(JSON.stringify({ v: 1, pro: true, editTab: user(false) }))).toBe(false);
    expect(parseProMode(JSON.stringify({ v: 1, pro: false, editTab: user(true) }))).toBe(true);
  });
  it('形の違う editTab（版・作り手・型が違う）は無視して出す', () => {
    for (const editTab of [{ v: 2, shown: false, by: 'user' }, { v: 1, shown: false, by: 'auto' }, { v: 1, shown: 'no', by: 'user' }, { v: 1, by: 'user' }, false, null, []])
      expect(parseProMode(JSON.stringify({ v: 1, pro: false, editTab })), JSON.stringify(editTab)).toBe(true);
  });
  it('入切の保存は editTab と旧い版用の pro を書き、配置・ボタン・版・未知の欄を保つ', () => {
    localStorage.setItem('sme-edit-style-v1', JSON.stringify({ v: 2, style: 'track-only', buttons: { tools: [] }, future: 1 }));
    saveProMode(false);
    expect(JSON.parse(localStorage.getItem('sme-edit-style-v1')!)).toEqual({ v: 2, style: 'track-only', buttons: { tools: [] }, future: 1, pro: false, editTab: user(false) });
    expect(loadProMode()).toBe(false);
    saveEditStyle('track');
    expect(JSON.parse(localStorage.getItem('sme-edit-style-v1')!)).toMatchObject({ style: 'track', pro: false, editTab: user(false) });
    expect(loadProMode()).toBe(false);
    saveProMode(true);
    expect(JSON.parse(localStorage.getItem('sme-edit-style-v1')!)).toMatchObject({ pro: true, editTab: user(true) });
    expect(loadProMode()).toBe(true);
  });
  it('useProMode は既定で出し、保存した直後に新しい値を返す', () => {
    const { result } = renderHook(() => useProMode());
    expect(result.current).toBe(true);
    act(() => saveProMode(false));
    expect(result.current).toBe(false);
  });
});

it('配置やボタンの保存は pro も editTab も新しく書かない（自動の切を作らない）', () => {
  for (const stored of [{ v: 1, style: 'track' }, { v: 1, style: 'harness' }, {}]) {
    localStorage.setItem('sme-edit-style-v1', JSON.stringify(stored));
    saveEditStyle('track');
    saveEditButtons({});
    const saved = JSON.parse(localStorage.getItem('sme-edit-style-v1')!);
    expect('pro' in saved || 'editTab' in saved, JSON.stringify(stored)).toBe(false);
    expect(loadProMode()).toBe(true);
  }
  localStorage.setItem('sme-edit-style-v1', JSON.stringify({ v: 1, style: 'track', pro: false }));
  saveEditButtons({});
  expect(JSON.parse(localStorage.getItem('sme-edit-style-v1')!).pro).toBe(false);
  expect(loadProMode()).toBe(true);
});

it('配置の記録が無い時にボタンだけ保存しても style を書かない（段 4 より前の社内版が編集タブをトラック配置で開かない）', () => {
  saveEditButtons({});
  const saved = JSON.parse(localStorage.getItem('sme-edit-style-v1')!);
  expect('style' in saved).toBe(false);
  expect(loadEditStyle()).toBe('track');
});
