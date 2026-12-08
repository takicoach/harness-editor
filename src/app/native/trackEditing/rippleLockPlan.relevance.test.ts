import { expect, it } from 'vitest';
import type { SequenceCommand } from '../../../core/sequence/commands';
import { ALL_LOCKED_NOTICE } from './lockAdjust';
import { rippleSuccessNotice, scopedRippleCommand, scopedRipplePlan } from './rippleLockPlan';
import { labDocument, withMusic, withV2, withoutMain } from './__fixtures__/lab';
/** 動画から作った形（主の記録なし）に、何も置いていない段 se を足す。V2 の映像は 100〜700、A2 の音楽は 0〜1200。 */
const project = () => { const doc = withoutMain(withV2(withMusic(labDocument()))); doc.tracks.push({ id: 'se', kind: 'audio', name: '効果音', enabled: true }); return doc; };
const cut = (startFrame: number, endFrame: number): SequenceCommand => ({ type: 'ripple-delete', startFrame, endFrame });
const preserved = (command: SequenceCommand) => (command as { preserveTrackIds?: string[] }).preserveTrackIds;
it('送る命令には鍵のある段の全部を載せる（編集点より前で終わる段・空の段も）。成功の知らせの名前だけが、実際に関係した段に絞られる', () => {
  const doc = project(), locks = new Set(['a2', 'v2', 'se']);
  const command = scopedRippleCommand(doc, cut(800, 900), locks);
  expect([preserved(command), rippleSuccessNotice(doc, command)]).toEqual([['a2', 'v2', 'se'], 'ロック中のA2を残して編集しました。段どうしの位置がずれることがあります。']);
});
it('編集点にかかる段は、知らせの名前に載る（終わりが編集点を過ぎている段）', () => {
  const doc = project(), command = scopedRippleCommand(doc, cut(600, 900), new Set(['a2', 'v2', 'se']));
  expect([preserved(command), rippleSuccessNotice(doc, command)]).toEqual([['a2', 'v2', 'se'], 'ロック中のA2・V2を残して編集しました。段どうしの位置がずれることがあります。']);
});
it('関係するロック中の段が無い時も命令は鍵の全部のまま送り、成功の知らせは出さない', () => {
  const doc = project(), command = scopedRippleCommand(doc, cut(1250, 1300), new Set(['v2', 'se']));
  expect([preserved(command), rippleSuccessNotice(doc, command)]).toEqual([['v2', 'se'], undefined]);
});
it('詰めるトリムも鍵の全部を載せ、知らせの名前は編集点（縮めた先）より後ろに続く段だけ', () => {
  const doc = project(), trim = scopedRippleCommand(doc, { type: 'trim', clipId: 'a-a', edge: 'end', frame: 1000, ripple: true } as SequenceCommand, new Set(['a2', 'v2', 'se']));
  expect([preserved(trim), rippleSuccessNotice(doc, trim)]).toEqual([['a2', 'v2', 'se'], 'ロック中のA2を残して編集しました。段どうしの位置がずれることがあります。']);
});
it('全部の段がロック中かは、クリップのある段で見る（何も置いていない段が開いていても止める）', () => {
  const doc = project(), locks = new Set(['v1', 'a1', 'v2', 'a2']);
  expect(scopedRipplePlan(doc, { command: cut(800, 900) }, locks)).toEqual({ notice: ALL_LOCKED_NOTICE });
  expect(scopedRipplePlan(doc, { command: cut(800, 900) }, new Set(['v1', 'a1', 'a2']))).not.toEqual({ notice: ALL_LOCKED_NOTICE });
});
