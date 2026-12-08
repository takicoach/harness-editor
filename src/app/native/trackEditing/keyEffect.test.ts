// src/app/native/trackEditing/keyEffect.test.ts
import { describe, expect, it } from 'vitest';
import { NO_MARKS } from './inOut';
import { TRACK_EDIT_ACTIONS, trackKeyEffect, type TrackContext } from './keyEffect';
import { NO_MARKS_NOTICE } from './rangeOps';
import { NO_TARGETS_NOTICE } from './trackTargets';
import { labDocument, withMusic } from './__fixtures__/lab';

const ctx = (patch: Partial<TrackContext> = {}): TrackContext =>
  ({ document: labDocument(), frame: 0, selected: [], range: null, marks: NO_MARKS, zoom: 1.5, minZoom: 0.5, ...patch });

describe('印と移動', () => {
  it('I・O で印を打つ', () => {
    expect(trackKeyEffect('mark-in', ctx({ frame: 60 }))).toEqual({ kind: 'marks', marks: { inFrame: 60, outFrame: null } });
    expect(trackKeyEffect('mark-out', ctx({ frame: 150, marks: { inFrame: 60, outFrame: null } }))).toEqual({ kind: 'marks', marks: { inFrame: 60, outFrame: 150 } });
  });
  it('⇧I・⇧O は印へ、印が無ければ何もしない', () => {
    expect(trackKeyEffect('go-in', ctx({ marks: { inFrame: 60, outFrame: 150 } }))).toEqual({ kind: 'seek', frame: 60 });
    expect(trackKeyEffect('go-out', ctx({ marks: { inFrame: 60, outFrame: 150 } }))).toEqual({ kind: 'seek', frame: 150 });
    expect(trackKeyEffect('go-in', ctx())).toBeNull();
  });
  it('⌥I・⌥O・⌥X は印を消す（片方だけ消せば、もう片方は残る）', () => {
    const marks = { inFrame: 60, outFrame: 150 };
    expect(trackKeyEffect('clear-in', ctx({ marks }))).toEqual({ kind: 'marks', marks: { inFrame: null, outFrame: 150 } });
    expect(trackKeyEffect('clear-out', ctx({ marks }))).toEqual({ kind: 'marks', marks: { inFrame: 60, outFrame: null } });
    expect(trackKeyEffect('clear-in-out', ctx({ marks }))).toEqual({ kind: 'marks', marks: NO_MARKS });
  });
  it('印が無い時に消しても印は無いまま（知らせない）', () => {
    for (const id of ['clear-in', 'clear-out', 'clear-in-out'] as const) expect(trackKeyEffect(id, ctx())).toEqual({ kind: 'marks', marks: NO_MARKS });
  });
  it('↑・↓ は主トラックのつなぎ目へ、末尾は尺 − 1 のコマで止まる', () => {
    expect(trackKeyEffect('go-next-edit', ctx({ frame: 0 }))).toEqual({ kind: 'seek', frame: 1200 });
    expect(trackKeyEffect('go-next-edit', ctx({ frame: 1200 }))).toEqual({ kind: 'seek', frame: 2399 });
    expect(trackKeyEffect('go-prev-edit', ctx({ frame: 1200 }))).toEqual({ kind: 'seek', frame: 0 });
    expect(trackKeyEffect('go-prev-edit', ctx({ frame: 0 }))).toBeNull();
  });
});

describe('ズーム', () => {
  it('^ / = で 2 倍、- で半分（全体表示の倍率で止まる）、\\ で全体表示', () => {
    expect(trackKeyEffect('zoom-in', ctx())).toEqual({ kind: 'zoom', zoom: 3 });
    expect(trackKeyEffect('zoom-out', ctx({ minZoom: 1 }))).toEqual({ kind: 'zoom', zoom: 1 });
    expect(trackKeyEffect('zoom-fit', ctx())).toEqual({ kind: 'fit' });
  });
});

describe('編集', () => {
  it.each(['noFollow', 'locks'] as const)('隙間の消去キーとメニューは同じ段を保護する（%s）', protection => {
    const document = withMusic(labDocument());
    document.clips = document.clips.filter(clip => clip.id !== 'a-v' && clip.id !== 'a-a');
    const music = document.clips.find(clip => clip.id === 'music')!;
    music.startFrame = 1200;
    const context = ctx({
      document,
      range: { startFrame: 0, endFrame: 1200, trackId: 'v1', gap: true },
      [protection]: new Set(['a2']),
    });
    const menu = trackKeyEffect('ripple-delete-selection', context);
    expect(menu).toMatchObject({ kind: 'command', command: { type: 'ripple-delete', preserveTrackIds: ['a2'] } });
    expect(trackKeyEffect('clear-selection', context)).toEqual(menu);
  });

  it('通常の消去は追従を切った段でもクリップを選んで削除できる', () => {
    const context = ctx({ document: withMusic(labDocument()), selected: ['music'], noFollow: new Set(['a2']) });
    expect(trackKeyEffect('clear-selection', context)).toEqual({ kind: 'command', command: { type: 'delete', clipIds: ['music'] } });
    expect(trackKeyEffect('select-all-clips', context)).toMatchObject({ kind: 'selection', clipIds: expect.arrayContaining(['music']) });
  });

  it('印の範囲で抽出・リフトを組み、印が無ければ知らせる', () => {
    expect(trackKeyEffect('extract', ctx({ marks: { inFrame: 60, outFrame: 150 } })))
      .toEqual({ kind: 'command', command: { type: 'ripple-delete', startFrame: 60, endFrame: 151 }, seekTo: 60, clearMarks: true });
    expect(trackKeyEffect('lift', ctx())).toEqual({ kind: 'notice', text: NO_MARKS_NOTICE });
  });
  it('⌘K・Q・W・消去は再生位置と選択から組む', () => {
    expect(trackKeyEffect('add-edit', ctx({ frame: 300 }))).toEqual({ kind: 'command', command: { type: 'split', clipIds: ['a-v', 'a-a'], frame: 300 } });
    expect(trackKeyEffect('trim-prev-to-playhead', ctx({ frame: 1350 })))
      .toEqual({ kind: 'command', command: { type: 'ripple-delete', startFrame: 1200, endFrame: 1350 }, seekTo: 1200 });
    expect(trackKeyEffect('clear-selection', ctx({ selected: ['b-v'] }))).toEqual({ kind: 'command', command: { type: 'delete', clipIds: ['b-v'] } });
    expect(trackKeyEffect('clear-selection', ctx())).toBeNull();
  });
  it('試し差し替え中に止める編集と書き出しの操作一覧', () => {
    expect([...TRACK_EDIT_ACTIONS].sort()).toEqual([
      'add-edit', 'add-edit-all', 'add-marker', 'clear-selection', 'create-material-folder', 'cut-clips', 'duplicate-clips', 'extract',
      'group-clips', 'insert-paste-clips', 'lift',
      'move-clip-down', 'move-clip-up',
      'nudge-left', 'nudge-left-five', 'nudge-right', 'nudge-right-five', 'paste-clip-attributes', 'paste-clips',
      'queue-video-export', 'remove-marker-at-playhead', 'ripple-delete-selection', 'source-insert', 'source-overwrite', 'toggle-clip-enabled',
      'trim-next-to-playhead', 'trim-prev-to-playhead', 'ungroup-clips',
    ]);
  });
  it('工具と Track 以外の操作は null（ワークスペースの従来の分岐へ）', () => {
    for (const id of ['tool-ripple', 'tool-roll', 'play-toggle', 'split', 'delete'] as const) expect(trackKeyEffect(id, ctx())).toBeNull();
  });
});

describe('範囲と選択クリップの優先（申し送り）', () => {
  it('範囲があれば選択クリップより範囲を消す（消去・消して詰める）', () => {
    const range = { startFrame: 300, endFrame: 450, trackId: null };
    const expected = { kind: 'command', command: { type: 'ripple-delete', startFrame: 300, endFrame: 450 }, seekTo: 300 };
    expect(trackKeyEffect('clear-selection', ctx({ selected: ['b-v'], range }))).toEqual(expected);
    expect(trackKeyEffect('ripple-delete-selection', ctx({ selected: ['b-v'], range }))).toEqual(expected);
  });
  it('範囲に当たるクリップが無いリフトは何も返さない（C03 に知らせの定めが無い）', () => {
    const doc = { ...labDocument(), clips: [] };
    expect(trackKeyEffect('lift', ctx({ document: doc, marks: { inFrame: 60, outFrame: 150 } }))).toBeNull();
  });
});

describe('対象トラック（差分を ctx.targetOverrides で受ける）', () => {
  it('原音を切にすると ⌘K（選択なし）は映像だけを linked:false で切る', () => {
    expect(trackKeyEffect('add-edit', ctx({ frame: 300, targetOverrides: new Map([['a1', false]]) }))).toEqual({ kind: 'command', command: { type: 'split', clipIds: ['a-v'], frame: 300, linked: false } });
  });
  it('対象が 1 つも無い: ⌘K は全段、Q・W・リフトは知らせ（文書も印も変えない効果）、↓ は動かない', () => {
    const none = new Map([['v1', false], ['a1', false]]);
    expect(trackKeyEffect('add-edit', ctx({ frame: 300, targetOverrides: none }))).toEqual({ kind: 'command', command: { type: 'split', clipIds: ['a-v', 'a-a'], frame: 300 } });
    for (const id of ['trim-prev-to-playhead', 'trim-next-to-playhead'] as const) expect(trackKeyEffect(id, ctx({ frame: 900, targetOverrides: none }))).toEqual({ kind: 'notice', text: NO_TARGETS_NOTICE });
    expect(trackKeyEffect('lift', ctx({ marks: { inFrame: 60, outFrame: 150 }, targetOverrides: none }))).toEqual({ kind: 'notice', text: NO_TARGETS_NOTICE });
    expect(trackKeyEffect('go-next-edit', ctx({ frame: 0, targetOverrides: none }))).toBeNull();
  });
});

describe('対象を種類ごとに全部入／切（設計 §4(c)）', () => {
  it('⌘9: 音声の段を全部入（音楽は既定の切から入）、全部入ならもう一度で全部切。映像の分も同じ。文書を変える操作の一覧には入らない', () => {
    const doc = withMusic(labDocument());
    expect(trackKeyEffect('toggle-audio-targets', ctx({ document: doc }))).toEqual({ kind: 'targets', overrides: new Map([['a2', true]]) });
    expect(trackKeyEffect('toggle-audio-targets', ctx({ document: doc, targetOverrides: new Map([['a2', true]]) }))).toEqual({ kind: 'targets', overrides: new Map([['a1', false]]) });
    expect(trackKeyEffect('toggle-video-targets', ctx({ document: doc }))).toEqual({ kind: 'targets', overrides: new Map([['v1', false]]) });
    expect(TRACK_EDIT_ACTIONS.has('toggle-audio-targets')).toBe(false);
  });
});
