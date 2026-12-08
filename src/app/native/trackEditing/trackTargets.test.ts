import { describe, expect, it } from 'vitest';
import type { SequenceDocument } from '../../../core/sequence/model';
import { NO_TARGET_OVERRIDES, NO_TARGETS_NOTICE, liveTargetOverrides, resolveTargets, toggleKindTargets, toggleTarget, type TargetOverrides } from './trackTargets';
import { labDocument, throughServer, withMusic, withV2 } from './__fixtures__/lab';
import { rational as r } from '../../../core/sequence/time';
const on = (doc: SequenceDocument, overrides: TargetOverrides = NO_TARGET_OVERRIDES) => [...resolveTargets(doc, overrides)].sort();
/** 段: v1・a1（主）・a2 音楽・v2 映像。 */
const full = () => withV2(withMusic(labDocument()));
describe('対象トラック（設計 §4(a)・§7-2 の推奨）', () => {
  it('既定は主の映像と原音で、足した段（音楽・V2）は切。V2 の道具は画面と同じ受け口を通る文書。知らせの文は設計 §4(a)', () => {
    expect(on(full())).toEqual(['a1', 'v1']); expect(throughServer(full(), { type: 'split', clipIds: ['overlay'], frame: 300 }).restoredByOneUndo).toBe(true);
    expect(NO_TARGETS_NOTICE).toBe('対象のトラックがありません。左の番号（V1・A1 など）を押して対象にしてください。');
  });
  it('主が無ければ（動画から作った案件の形）、映像・音声・画像のクリップが載っている全部の段が既定で入（第 3 段 a の前の決まり）。クリップの無い段・場面フェードだけの段は入にならない。主が後から作られれば差分の無い段は既定に従う', () => {
    const doc = full(); delete doc.main; expect(on(doc)).toEqual(['a1', 'a2', 'v1', 'v2']);
    doc.tracks.unshift({ id: 'fade', kind: 'visual', name: '場面', enabled: true }, { id: 'a0', kind: 'audio', name: 'A0', enabled: true });
    doc.clips.push({ id: 'fade-head', name: '場面', trackId: 'fade', startFrame: 0, durationFrames: 15, clock: { offset: r(0), rate: r(1), duration: r(15) }, content: { kind: 'scene-fade', color: '#000000', phase: 'head' } });
    const o = toggleTarget(doc, NO_TARGET_OVERRIDES, 'a2'); expect([on(doc), on(doc, o), [...o]]).toEqual([['a1', 'a2', 'v1', 'v2'], ['a1', 'v1', 'v2'], [['a2', false]]]);
    doc.main = { videoTrackId: 'v2', audioTrackId: 'a1' }; expect(on(doc, o)).toEqual(['a1', 'v2']);
  });
  it('切→入で戻すと差分が消え、未操作と同じ（Codex P2-6）', () => {
    const doc = full(), off = toggleTarget(doc, NO_TARGET_OVERRIDES, 'a1'), back = toggleTarget(doc, off, 'a1');
    expect([on(doc, off), [...off], back.size, on(doc, back)]).toEqual([['v1'], [['a1', false]], 0, ['a1', 'v1']]);
  });
  it('足した段を入にできる。文書に無い段は同じ物を返す。段を足しても差分はそのまま、足した段は切（H10-1）', () => {
    const doc = full(), o = toggleTarget(doc, NO_TARGET_OVERRIDES, 'v2');
    expect([on(doc, o), toggleTarget(doc, o, 'nope') === o]).toEqual([['a1', 'v1', 'v2'], true]);
    doc.tracks.push({ id: 'a3', kind: 'audio', name: 'A3', enabled: true }); expect(on(doc, o)).toEqual(['a1', 'v1', 'v2']);
  });
  it('種類ごと（⌘9 など）: 全部入でなければ全部入、全部入なら全部切。既定と同じ段は差分を持たない。その種類の段が無ければ同じ物', () => {
    const doc = full(), all = toggleKindTargets(doc, NO_TARGET_OVERRIDES, 'audio'), none = toggleKindTargets(doc, all, 'audio');
    expect([on(doc, all), [...all], on(doc, none), [...none]]).toEqual([['a1', 'a2', 'v1'], [['a2', true]], ['v1'], [['a1', false]]]);
    expect(on(doc, toggleKindTargets(doc, NO_TARGET_OVERRIDES, 'visual'))).toEqual(['a1', 'v1', 'v2']);
    expect(toggleKindTargets({ ...doc, tracks: doc.tracks.filter(t => t.kind === 'audio') }, NO_TARGET_OVERRIDES, 'visual')).toBe(NO_TARGET_OVERRIDES);
  });
  it('消えた段の差分を外す（変わらなければ同じ物）。段を消してから戻すと既定（切）から', () => {
    const doc = full(), o = toggleTarget(doc, NO_TARGET_OVERRIDES, 'a2');
    const removed = { ...doc, tracks: doc.tracks.filter(t => t.id !== 'a2'), clips: doc.clips.filter(c => c.trackId !== 'a2') }, live = liveTargetOverrides(removed.tracks, o);
    expect([liveTargetOverrides(doc.tracks, o) === o, live.size, on(removed, o), on(doc, live)]).toEqual([true, 0, ['a1', 'v1'], ['a1', 'v1']]);
  });
});
