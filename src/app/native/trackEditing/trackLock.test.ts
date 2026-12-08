import { describe, expect, it } from 'vitest';
import { applySequenceCommand, type SequenceCommand } from '../../../core/sequence/commands';
import type { SequenceClip, SequenceDocument } from '../../../core/sequence/model';
import { rational as r } from '../../../core/sequence/time';
import { NO_LOCKS, changedLockedTracks, checkLockedCommands, liveLocks, lockVerdict, lockedChangeNotice, lockedSnapshot, toggleLock } from './trackLock';
import { labDocument, layout, withMusic, withV2, withoutMain } from './__fixtures__/lab';
/** 動画から作った形（主の記録なし）: v1・a1（a-v/a-a・b-v/b-a がリンク）、a2 に BGM [0,1200)、v2 に B ロール [100,700)。 */
/** 核は重なりを拒むので、A の後ろに 300 コマの隙間を空けて（b-* を 1500 へ）、A を +30 動かす命令が受け入れられる形にする。 */
const project = () => { const doc = withoutMain(withV2(withMusic(labDocument()))); for (const clip of doc.clips) if (clip.id.startsWith('b-')) clip.startFrame = 1500; doc.sequenceEndFrame = 2700; return doc; };
const name = (doc: SequenceDocument, id: string) => doc.tracks.find(t => t.id === id)!.name;
/** t1 に、a-a（原音）の使用箇所に付いた字幕（30〜60）を足した複製。核の rebuild で映像・原音に追従する。 */
function withFollowingTelop(doc: SequenceDocument): SequenceDocument {
  const next = structuredClone(doc); next.tracks.push({ id: 't1', kind: 'visual', name: '字幕', enabled: true });
  next.clips.push({ id: 'cap', name: '字幕', trackId: 't1', startFrame: 30, durationFrames: 30, clock: { offset: r(0), rate: r(1), duration: r(30) }, content: { kind: 'telop', data: { text: 'x' } },
    anchor: { kind: 'source', role: 'speech', sourceAssetId: 'clipA', clipOccurrenceId: 'a-a', sourceStart: r(1), sourceEnd: r(2) } } as SequenceClip);
  return next;
}
const verdict = (doc: SequenceDocument, command: SequenceCommand, ...ids: string[]) => checkLockedCommands(doc, [command], new Set(ids));
describe('鍵の集合', () => {
  it('押すと入／切、消えた段は外す（変わらなければ同じ物）', () => {
    const locks = toggleLock(NO_LOCKS, 'a2');
    expect([[...locks], [...toggleLock(locks, 'a2')]]).toEqual([['a2'], []]);
    expect(liveLocks(project().tracks, locks)).toBe(locks);
    expect([...liveLocks(project().tracks.filter(t => t.id !== 'a2'), locks)]).toEqual([]);
  });
});
describe('共通の検査（実際の核の処理を通す。設計 §4(b)）', () => {
  it('鍵が空なら手元で適用もしない（適用できない命令でも null）', () => {
    expect(checkLockedCommands(project(), [{ type: 'noop' } as never], NO_LOCKS)).toBeNull();
  });
  it('ロック中の段に触れない命令は通る。触れる命令は段の名前を添えて止める', () => {
    expect(verdict(project(), { type: 'move', clipIds: ['overlay'], deltaFrames: 10 }, 'a2')).toBeNull();
    expect(verdict(project(), { type: 'update-clip', clipId: 'music', patch: { name: 'x' } }, 'a2')).toBe(lockedChangeNotice([name(project(), 'a2')]));
    expect(verdict(project(), { type: 'set-track-enabled', trackId: 'a2', enabled: false }, 'a2')).toBe(lockedChangeNotice([name(project(), 'a2')]));
  });
  it('リンクの相手: 相手ごと動かす・分割すると止まる。linked:false で映像だけ切るのは通る。unlink は相手のリンク情報が変わるので止まる', () => {
    expect(verdict(project(), { type: 'move', clipIds: ['a-v'], deltaFrames: 30 }, 'a1')).toBe(lockedChangeNotice(['A1']));
    expect(verdict(project(), { type: 'split', clipIds: ['a-v'], frame: 300 }, 'a1')).toBe(lockedChangeNotice(['A1']));
    expect(verdict(project(), { type: 'split', clipIds: ['a-v'], frame: 300, linked: false }, 'a1')).toBeNull();
    expect(verdict(project(), { type: 'unlink', clipIds: ['a-v'] }, 'a1')).toBe(lockedChangeNotice(['A1']));
  });
  it('追従する字幕: 字幕の段だけロックしても、元の原音を動かす・消すと字幕が変わるので止まる', () => {
    const doc = withFollowingTelop(project()), moved = applySequenceCommand(doc, { type: 'move', clipIds: ['a-v'], deltaFrames: 30 });
    expect(layout(moved, 't1')).not.toEqual(layout(doc, 't1')); // 前提: 核が字幕を追従させる
    expect([verdict(doc, { type: 'move', clipIds: ['a-v'], deltaFrames: 30 }, 't1'), verdict(doc, { type: 'delete', clipIds: ['a-v'] }, 't1')]).toEqual([lockedChangeNotice(['字幕']), lockedChangeNotice(['字幕'])]);
  });
  it('追従する字幕: 字幕の段だけロックして映像を分割すると、字幕も一緒に切れるので止まる（字幕の外の分割は通る）', () => {
    const doc = withFollowingTelop(project()), split = (frame: number) => applySequenceCommand(doc, { type: 'split', clipIds: ['a-v'], frame });
    expect(doc.clips.filter(c => c.trackId === 't1').length).toBeLessThan(split(45).clips.filter(c => c.trackId === 't1').length); // 前提: 核が字幕も切る
    expect([verdict(doc, { type: 'split', clipIds: ['a-v'], frame: 45 }, 't1'), verdict(doc, { type: 'split', clipIds: ['a-v'], frame: 300 }, 't1')]).toEqual([lockedChangeNotice(['字幕']), null]);
  });
  it('batch の途中の変化・字幕の分割・まとめての書き換えも止まる', () => {
    const doc = withFollowingTelop(project());
    expect(verdict(doc, { type: 'batch', commands: [{ type: 'update-clip', clipId: 'b-v', patch: { name: 'y' } }, { type: 'update-clip', clipId: 'cap', patch: { name: 'z' } }] }, 't1')).toBe(lockedChangeNotice(['字幕']));
    expect(verdict(doc, { type: 'split', clipIds: ['cap'], frame: 45 }, 't1')).toBe(lockedChangeNotice(['字幕']));
  });
  it('詰める範囲（BGM [0,1200) をロック）: またぐ・中で消えるは止まる。開始ちょうどで終わるは通る。後ろに離れた B ロール（v2 [100,700)）は動くので止まる', () => {
    const doc = project(), bgm = lockedChangeNotice([name(doc, 'a2')]);
    expect([verdict(doc, { type: 'ripple-delete', startFrame: 600, endFrame: 700 }, 'a2'), verdict(doc, { type: 'ripple-delete', startFrame: 0, endFrame: 1300 }, 'a2'), verdict(doc, { type: 'ripple-delete', startFrame: 1200, endFrame: 1300 }, 'a2')]).toEqual([bgm, bgm, null]);
    expect(verdict(doc, { type: 'ripple-delete', startFrame: 0, endFrame: 50 }, 'v2')).toBe(lockedChangeNotice([name(doc, 'v2')]));
  });
  it('核が手元で断った命令は通す（サーバーが同じ核で断って今までの理由を知らせる）。束は断られた時点で全体を通す', () => {
    const doc = project(), locks = new Set(['a2']), bgm = { type: 'update-clip', clipId: 'music', patch: { name: 'x' } } as SequenceCommand;
    expect(() => applySequenceCommand(doc, { type: 'move', clipIds: ['a-v'], deltaFrames: 1300 })).toThrow(); // 前提: b-v と重なって核が断る
    expect(() => applySequenceCommand(doc, { type: 'move', clipIds: ['nothing'], deltaFrames: 1 })).toThrow(); // 前提: 存在しないクリップ
    expect([
      checkLockedCommands(doc, [{ type: 'move', clipIds: ['a-v'], deltaFrames: 1300 }], locks),
      checkLockedCommands(doc, [{ type: 'move', clipIds: ['nothing'], deltaFrames: 1 }], locks),
      checkLockedCommands(doc, [{ type: 'noop' } as never], locks),
      checkLockedCommands(doc, [bgm, { type: 'move', clipIds: ['nothing'], deltaFrames: 1 }], locks), // 先にロック中の段を変えても、後ろで断られたら束ごと通す
      lockVerdict(doc, null, locks),
    ]).toEqual([null, null, null, null, null]);
    expect(checkLockedCommands(doc, [bgm], locks)).toBe(lockedChangeNotice([name(doc, 'a2')])); // 断られなければ止まる（束の先頭だけでも）
  });
  it('比べる物: 名前と並び順は見ない。古い速度の記録（speed.operationBasis）も見ない（U17）。それ以外の速度は見る', () => {
    const doc = project(), renamed = structuredClone(doc); renamed.tracks.find(t => t.id === 'a2')!.name = '別名'; renamed.tracks.reverse();
    expect(changedLockedTracks(doc, renamed, new Set(['a2']))).toEqual([]);
    const speedy = (order: string[], kind = 'main') => { const next = structuredClone(doc); (next.clips.find(c => c.id === 'music') as unknown as { speed: unknown }).speed = { kind, operationBasis: { version: 1, order } }; return next; };
    expect(lockedSnapshot(speedy(['x']), new Set(['a2']))).toEqual(lockedSnapshot(speedy(['y']), new Set(['a2'])));
    expect(changedLockedTracks(speedy(['x']), speedy(['x'], 'own'), new Set(['a2']))).toEqual([name(doc, 'a2')]);
  });
});
it('重くならない（U21）: 字幕 1,000 本・クリップ 500 本の文書で、命令 1 回の検査（手元の適用＋比べる）が 50 ミリ秒未満。3 回のうち最速で判定', () => {
  const doc = project(); doc.tracks.push({ id: 't1', kind: 'visual', name: '字幕', enabled: true }, { id: 'v3', kind: 'visual', name: 'V3', enabled: true });
  doc.clips.push(...Array.from({ length: 1000 }, (_, i) => ({ id: `cap-${i}`, name: '字幕', trackId: 't1', startFrame: i, durationFrames: 1, clock: { offset: r(0), rate: r(1), duration: r(1) }, content: { kind: 'telop', data: { text: 'x' } } } as SequenceClip)),
    ...Array.from({ length: 500 }, (_, i) => ({ id: `b-roll-${i}`, name: 'B', trackId: 'v3', startFrame: i * 2, durationFrames: 2, clock: { offset: r(0), rate: r(1), duration: r(2) }, content: { kind: 'video', assetId: 'clipB', streamIndex: 0, sourceIn: r(0), rate: r(1) } } as SequenceClip)));
  const locks = new Set(['t1', 'v3']), command: SequenceCommand = { type: 'move', clipIds: ['music'], deltaFrames: 10 }, runs = 10;
  expect(checkLockedCommands(doc, [command], locks)).toBeNull();
  let fastest = Infinity;
  // 壁時計は他の試験との同時実行の順番待ちを含んで延びる。CPU 時間で測り、3 回のうち最速で判定する（処理そのものが遅くなれば 3 回とも遅い）
  for (let round = 0; round < 3; round++) { const start = process.cpuUsage(); for (let i = 0; i < runs; i++) checkLockedCommands(doc, [command], locks); const used = process.cpuUsage(start); fastest = Math.min(fastest, (used.user + used.system) / 1000 / runs); }
  console.info(`trackLock 1 回の検査: ${fastest.toFixed(1)} ms`);
  expect(fastest).toBeLessThan(50);
});
