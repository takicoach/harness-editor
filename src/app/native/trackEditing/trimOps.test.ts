import { describe, expect, it } from 'vitest';
import type { SequenceDocument } from '../../../core/sequence/model';
import type { OpCommand, OpPlan } from './opPlan';
import { NO_TARGETS_NOTICE, NO_TARGET_OVERRIDES } from './trackTargets';
import { planTrimNextToPlayhead, planTrimPrevToPlayhead } from './trimOps';
import { labDocument, layout, telopOnlyDocument, throughServer, withGapTelop, withV2 } from './__fixtures__/lab';
const T = (...ids: string[]): ReadonlySet<string> => new Set(ids), MAIN = T('v1', 'a1'), ALL_OFF = new Map([['v1', false], ['a1', false]]);

const sent = (plan: OpPlan): OpCommand => { if (!plan || 'notice' in plan) throw new Error(`命令になっていません: ${JSON.stringify(plan)}`); return plan; };
/** clipB を 1300 へずらし、V1 / A1 の 1200〜1300 を隙間にした文書。 */
const gapDocument = (): SequenceDocument => {
  const doc = labDocument();
  for (const clip of doc.clips) if (clip.id.startsWith('b-')) clip.startFrame = 1300;
  doc.sequenceEndFrame = 2500;
  return doc;
};

describe('前のつなぎ目から再生位置までを詰める（Q）', () => {
  it('OP05: 1350 で押すと clipB の頭 150 コマが詰まり、再生位置はつなぎ目へ', () => {
    const plan = sent(planTrimPrevToPlayhead(labDocument(), 1350, MAIN, NO_TARGET_OVERRIDES));
    expect(plan.seekTo).toBe(1200);
    const { after, restoredByOneUndo } = throughServer(labDocument(), plan.command);
    const expected = [[0, 1200, 0], [1200, 2250, 150]];
    expect(layout(after, 'v1')).toEqual(expected); expect(layout(after, 'a1')).toEqual(expected); expect(restoredByOneUndo).toBe(true);
  });
  it('クリップの頭ちょうど・隙間では何もしない', () => {
    expect(planTrimPrevToPlayhead(labDocument(), 1200, MAIN, NO_TARGET_OVERRIDES)).toBeNull();
    expect(planTrimPrevToPlayhead(gapDocument(), 1250, MAIN, NO_TARGET_OVERRIDES)).toBeNull();
  });
});

describe('再生位置から次のつなぎ目までを詰める（W）', () => {
  it('OP20: 再生位置がクリップの頭ちょうど（つなぎ目ちょうど）では何もしない（Track 実機と同じ）', () => {
    expect(planTrimNextToPlayhead(labDocument(), 1200, MAIN, NO_TARGET_OVERRIDES)).toBeNull();
    expect(planTrimNextToPlayhead(labDocument(), 0, MAIN, NO_TARGET_OVERRIDES)).toBeNull();
  });
  it('OP06: 900 で押すと clipA の 900〜1200 が詰まり、再生位置は動かない', () => {
    const plan = sent(planTrimNextToPlayhead(labDocument(), 900, MAIN, NO_TARGET_OVERRIDES));
    expect(plan.seekTo).toBeUndefined();
    const { after } = throughServer(labDocument(), plan.command);
    const expected = [[0, 900, 0], [900, 2100, 0]];
    expect(layout(after, 'v1')).toEqual(expected); expect(layout(after, 'a1')).toEqual(expected);
  });
  it('隙間・末尾より後ろでは何もしない', () => {
    expect(planTrimNextToPlayhead(gapDocument(), 1250, MAIN, NO_TARGET_OVERRIDES)).toBeNull();
    expect(planTrimNextToPlayhead(labDocument(), 2400, MAIN, NO_TARGET_OVERRIDES)).toBeNull();
  });
});

it('Q・W: 範囲は対象の段のクリップで決め、詰めるのは全段（G4）。対象が無ければ送らずに知らせる（未決 U5）', () => {
  expect(planTrimPrevToPlayhead(withV2(labDocument()), 400, T('v2'), NO_TARGET_OVERRIDES)).toEqual({ command: { type: 'ripple-delete', startFrame: 100, endFrame: 400 }, seekTo: 100 });
  expect(planTrimNextToPlayhead(withV2(labDocument()), 400, T('v2'), NO_TARGET_OVERRIDES)).toEqual({ command: { type: 'ripple-delete', startFrame: 400, endFrame: 700 } });
  expect([planTrimPrevToPlayhead(labDocument(), 400, T(), ALL_OFF), planTrimNextToPlayhead(labDocument(), 400, T(), ALL_OFF)]).toEqual([{ notice: NO_TARGETS_NOTICE }, { notice: NO_TARGETS_NOTICE }]);
});

describe('既定の対象は媒体だけを数える（第 3 段 a の前と同じ）', () => {
  it('主の映像の段の隙間のテロップの上では、既定（差分なし）の Q・W は何もしない。差分で入れた段ではテロップも数える', () => {
    const doc = withGapTelop(labDocument()), on = new Map([['v1', true]]);
    expect([planTrimPrevToPlayhead(doc, 1350, MAIN, NO_TARGET_OVERRIDES), planTrimNextToPlayhead(doc, 1350, MAIN, NO_TARGET_OVERRIDES)]).toEqual([null, null]);
    expect([planTrimPrevToPlayhead(doc, 1350, MAIN, on), planTrimNextToPlayhead(doc, 1350, MAIN, on)]).toEqual([
      { command: { type: 'ripple-delete', startFrame: 1300, endFrame: 1350 }, seekTo: 1300 }, { command: { type: 'ripple-delete', startFrame: 1350, endFrame: 1400 } }]);
  });
  it('主の記録が無い文書（動画から作った形）の既定: Q（400）は 100〜400、W（400）は 400〜700（BGM・V2 の映像も数える）', () => {
    const doc = withV2(labDocument()), all = T('v1', 'a1', 'v2');
    expect(planTrimPrevToPlayhead(doc, 400, all, NO_TARGET_OVERRIDES)).toEqual({ command: { type: 'ripple-delete', startFrame: 100, endFrame: 400 }, seekTo: 100 });
    expect(planTrimNextToPlayhead(doc, 400, all, NO_TARGET_OVERRIDES)).toEqual({ command: { type: 'ripple-delete', startFrame: 400, endFrame: 700 } });
  });
});

it('主の記録も媒体も無い文書（テロップだけ）: 差分が空なら Q・W は黙って何もしない（前と同じ）。差分があって対象が 1 つも無い時は知らせる', () => {
  const doc = telopOnlyDocument();
  expect([planTrimPrevToPlayhead(doc, 150, T(), NO_TARGET_OVERRIDES), planTrimNextToPlayhead(doc, 150, T(), NO_TARGET_OVERRIDES)]).toEqual([null, null]);
  expect([planTrimPrevToPlayhead(doc, 150, T(), new Map([['v1', false]])), planTrimNextToPlayhead(doc, 150, T(), new Map([['v1', false]]))]).toEqual([{ notice: NO_TARGETS_NOTICE }, { notice: NO_TARGETS_NOTICE }]);
});
