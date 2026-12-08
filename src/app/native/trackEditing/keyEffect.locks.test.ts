import {F0} from '../../../core/sequence/rippleScope.fixture';
import { describe, expect, it } from 'vitest';
import type { SequenceDocument } from '../../../core/sequence/model';
import type { ActionId } from '../keymap/actions';
import { NO_MARKS } from './inOut';
import { trackKeyEffect, type TrackContext } from './keyEffect';
import { ALL_LOCKED_NOTICE, keptDeleteNotice, keptSplitNotice } from './lockAdjust';
import { NO_LOCKS, checkLockedCommands } from './trackLock';
import { labDocument, layout, throughServer, withBrollAudio, withMusic, withV2, withoutMain } from './__fixtures__/lab';

const project = () => withBrollAudio(withoutMain(withV2(withMusic(labDocument()))));
const ctx = (doc: SequenceDocument, extra: Partial<TrackContext> = {}): TrackContext => ({ document: doc, frame: 300, selected: [], range: null, marks: NO_MARKS, zoom: 1, minZoom: 0.1, ...extra });
/** 命令の効果を、共通の検査とサーバーの受け口に通す（ロック中の段が同じ）。 */
function sent(doc: SequenceDocument, id: ActionId, extra: Partial<TrackContext>) {
  const effect = trackKeyEffect(id, ctx(doc, extra));
  if (effect?.kind !== 'command') throw new Error(`命令にならない: ${JSON.stringify(effect)}`);
  const locks = extra.locks ?? NO_LOCKS;
  expect(checkLockedCommands(doc, [effect.command], locks)).toBeNull();
  const after = throughServer(doc, effect.command).after;
  for (const t of locks) expect(layout(after, t)).toEqual(layout(doc, t));
  return { effect, after };
}

describe('ロックしていない側だけ行う（設計 §4(b) 3c）', () => {
  it('⌘K（選択なし）: 既定の対象からロック中の BGM（A2）を除いて切り、残したことを知らせる', () => {
    const { effect, after } = sent(project(), 'add-edit', { locks: new Set(['a2']) });
    expect(effect).toEqual({ kind: 'command', command: { type: 'split', clipIds: ['a-v', 'a-a', 'overlay', 'overlay-a'], frame: 300, linked: false }, afterNotice: keptSplitNotice(['A2']) });
    expect(layout(after, 'a1')).toEqual([[0, 300, 0], [300, 1200, 300], [1200, 2400, 0]]);
  });
  it('⌘K（V1 を選択）・⌫: 原音がロック中なら映像だけ', () => {
    const doc = project(), locks = new Set(['a1']);
    expect(sent(doc, 'add-edit', { locks, selected: ['a-v'] }).effect).toEqual({ kind: 'command', command: { type: 'split', clipIds: ['a-v'], frame: 300, linked: false }, afterNotice: keptSplitNotice(['A1']) });
    expect(layout(sent(doc, 'clear-selection', { locks, selected: ['a-v'] }).after, 'v1')).toEqual([[1200, 2400, 0]]);
  });
  it('⌘⇧K: V1 がロック中なら V1 だけ切らない', () => {
    const { effect, after } = sent(project(), 'add-edit-all', { locks: new Set(['v1']) });
    expect(effect).toMatchObject({ command: { clipIds: ['a-a', 'music', 'overlay', 'overlay-a'], linked: false }, afterNotice: keptSplitNotice(['V1']) });
    expect(layout(after, 'a1')).toEqual([[0, 300, 0], [300, 1200, 300], [1200, 2400, 0]]);
  });
  it('リフト: ロック中の原音を除いて消す', () => {
    const { effect, after } = sent(project(), 'lift', { locks: new Set(['a1']), marks: { inFrame: 400, outFrame: 799 } });
    expect([layout(after, 'v1'), effect.afterNotice]).toEqual([[[0, 400, 0], [800, 1200, 800], [1200, 2400, 0]], keptDeleteNotice(['A1'])]);
  });
  it('Q/W・抽出・範囲消去は保護BGMを残すscopeを核へ渡す', () => {
    const doc = project(), locks = new Set(['a2']), marks = { inFrame: 400, outFrame: 799 };
    for (const id of ['trim-prev-to-playhead', 'trim-next-to-playhead', 'extract', 'clear-selection', 'ripple-delete-selection'] as ActionId[]) {
      const { effect, after } = sent(doc, id, { locks, marks, frame: 450, range: { startFrame: 400, endFrame: 800, trackId: null } });
      expect(effect.command).toMatchObject({ type: 'ripple-delete', preserveTrackIds: ['a2'] });
      expect(after.clips.filter(c => c.trackId === 'a2')).toEqual(doc.clips.filter(c => c.trackId === 'a2'));
      expect(effect.afterNotice).toContain('段どうしの位置がずれる');
    }
  });
  it('Q/Wは保護段を候補から除き、全候補が保護なら何も送らない', () => {
    const doc = project(), targetOverrides = new Map([['v1', true], ['a1', false], ['a2', false], ['v2', false], ['a3', false]]);
    for (const id of ['trim-prev-to-playhead', 'trim-next-to-playhead'] as ActionId[]) {
      expect(trackKeyEffect(id, ctx(doc, { locks: new Set(['v1']), frame: 450, targetOverrides }))).toEqual({ kind: 'notice', text: ALL_LOCKED_NOTICE });
    }
  });
  it('鍵が空なら locks を渡しても渡さなくても同じ結果', () => {
    const doc = project();
    for (const id of ['add-edit', 'add-edit-all', 'clear-selection', 'lift'] as ActionId[]) expect(trackKeyEffect(id, ctx(doc, { locks: NO_LOCKS, selected: ['a-v'], marks: { inFrame: 400, outFrame: 799 } }))).toEqual(trackKeyEffect(id, ctx(doc, { selected: ['a-v'], marks: { inFrame: 400, outFrame: 799 } })));
  });
});

it('Q/Wの端探索は現在のtarget候補から保護段を除く（保護段の端へ吸い寄せない）',()=>{
  const doc=F0(),music=doc.clips.find(c=>c.id==='music')!;music.startFrame=40;music.durationFrames=40;
  const extra={locks:new Set(['bgm']),targetOverrides:new Map([['bgm',true]]),frame:60};
  expect(sent(doc,'trim-prev-to-playhead',extra).effect.command).toMatchObject({startFrame:0,endFrame:60,preserveTrackIds:['bgm']});
  expect(sent(doc,'trim-next-to-playhead',extra).effect.command).toMatchObject({startFrame:60,endFrame:120,preserveTrackIds:['bgm']});
});
