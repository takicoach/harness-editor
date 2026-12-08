import { describe, expect, it } from 'vitest';
import type { SequenceDocument } from '../../../core/sequence/model';
import { clipsAtPlayhead, editPoints, gapAt, nextEditPoint, prevEditPoint } from './editPoints';
import { NO_TARGET_OVERRIDES } from './trackTargets';
import { labDocument, layout, throughServer, telopOnlyDocument, withGapTelop, withMusic, withoutMain, withV2 } from './__fixtures__/lab';
const T = (...ids: string[]): ReadonlySet<string> => new Set(ids), MAIN = T('v1', 'a1');

/** clipB を 1300 へずらし、V1 / A1 の 1200〜1300 を隙間にした文書。 */
const gapDocument = (): SequenceDocument => {
  const doc = labDocument();
  for (const clip of doc.clips) if (clip.id.startsWith('b-')) clip.startFrame = 1300;
  doc.sequenceEndFrame = 2500;
  return doc;
};

describe('実機の BASE 相当の文書', () => {
  it('画面と同じ受け口を通って編集でき、Undo 1 回で戻る', () => {
    const { after, restoredByOneUndo } = throughServer(labDocument(), { type: 'split', clipIds: ['a-v'], frame: 300 });
    expect(layout(after, 'v1')).toEqual([[0, 300, 0], [300, 1200, 300], [1200, 2400, 0]]);
    expect(layout(after, 'a1')).toEqual([[0, 300, 0], [300, 1200, 300], [1200, 2400, 0]]);
    expect(restoredByOneUndo).toBe(true);
  });
});

describe('編集点', () => {
  it('主トラックでない音楽のつなぎ目は数えない', () => {
    const doc = withMusic(labDocument()); doc.clips.find(c => c.id === 'music')!.startFrame = 100;
    expect(editPoints(doc, MAIN, NO_TARGET_OVERRIDES)).toEqual([0, 1200, 2400]);
  });
  it('前後の編集点（OP15: 0 → 1200 → 2400、戻ると 1200）', () => {
    const doc = labDocument();
    expect(nextEditPoint(doc, 0, MAIN, NO_TARGET_OVERRIDES)).toBe(1200); expect(nextEditPoint(doc, 1200, MAIN, NO_TARGET_OVERRIDES)).toBe(2400); expect(nextEditPoint(doc, 2400, MAIN, NO_TARGET_OVERRIDES)).toBeNull();
    expect(prevEditPoint(doc, 2399, MAIN, NO_TARGET_OVERRIDES)).toBe(1200); expect(prevEditPoint(doc, 1200, MAIN, NO_TARGET_OVERRIDES)).toBe(0); expect(prevEditPoint(doc, 0, MAIN, NO_TARGET_OVERRIDES)).toBeNull();
  });
  it('再生位置にかかる主トラックのクリップ（頭ちょうどはかかる、終わりちょうどはかからない）', () => {
    const doc = withMusic(labDocument());
    expect(clipsAtPlayhead(doc, 1350, MAIN, NO_TARGET_OVERRIDES).map(c => c.id)).toEqual(['b-v', 'b-a']);
    expect(clipsAtPlayhead(doc, 1200, MAIN, NO_TARGET_OVERRIDES).map(c => c.id)).toEqual(['b-v', 'b-a']);
    expect(clipsAtPlayhead(doc, 600, MAIN, NO_TARGET_OVERRIDES).map(c => c.id)).toEqual(['a-v', 'a-a']);
  });
});

describe('隙間', () => {
  it('左のクリップの終わりから右のクリップの頭まで', () => {
    expect(gapAt(gapDocument(), 'v1', 1250)).toEqual({ startFrame: 1200, endFrame: 1300 });
    expect(gapAt(gapDocument(), 'v1', 1200)).toEqual({ startFrame: 1200, endFrame: 1300 });
  });
  it('クリップの上・最後のクリップより後ろは隙間ではない', () => {
    expect(gapAt(gapDocument(), 'v1', 100)).toBeNull();
    expect(gapAt(gapDocument(), 'v1', 2450)).toBeNull();
  });
});

it('↑↓ は対象の段のつなぎ目だけ（H10-7）。対象が無ければ動かない', () => {
  const doc = withV2(labDocument());
  expect([editPoints(doc, T('v2'), NO_TARGET_OVERRIDES), nextEditPoint(doc, 0, T('v2'), NO_TARGET_OVERRIDES), prevEditPoint(doc, 1200, T('v2'), NO_TARGET_OVERRIDES)]).toEqual([[100, 700], 100, 700]);
  expect(editPoints(doc, T('v1', 'v2'), NO_TARGET_OVERRIDES)).toEqual([0, 100, 700, 1200, 2400]); expect(nextEditPoint(doc, 0, T(), NO_TARGET_OVERRIDES)).toBeNull();
});

describe('既定の対象の段は媒体だけを数える（第 3 段 a の前と同じ）', () => {
  it('主の映像の段の隙間にテロップがあっても、既定（差分なし）のつなぎ目はテロップを数えない。↓ は 1200 から 1500 へ', () => {
    const doc = withGapTelop(labDocument());
    expect([editPoints(doc, MAIN, NO_TARGET_OVERRIDES), nextEditPoint(doc, 1200, MAIN, NO_TARGET_OVERRIDES), prevEditPoint(doc, 1500, MAIN, NO_TARGET_OVERRIDES), clipsAtPlayhead(doc, 1350, MAIN, NO_TARGET_OVERRIDES)]).toEqual([[0, 1200, 1500, 2700], 1500, 1200, []]);
  });
  it('番号の箱で入れた段（差分が true）では、テロップも数える', () => {
    const doc = withGapTelop(labDocument()), overrides = new Map([['v1', true]]);
    expect([nextEditPoint(doc, 1200, MAIN, overrides), clipsAtPlayhead(doc, 1350, MAIN, overrides).map(c => c.id)]).toEqual([1300, ['tel']]);
    expect(nextEditPoint(doc, 1200, MAIN, NO_TARGET_OVERRIDES)).toBe(1500);
  });
  it('主の記録が無い文書（動画から作った形）の既定は、媒体の載った全部の段。↓ は 0 から 100（V2 の頭）へ', () => {
    const doc = withoutMain(withV2(withMusic(labDocument())));
    expect([nextEditPoint(doc, 0, new Set(['v1', 'a1', 'a2', 'v2']), NO_TARGET_OVERRIDES), editPoints(doc, new Set(['v1', 'a1', 'a2', 'v2']), NO_TARGET_OVERRIDES)]).toEqual([100, [0, 100, 700, 1200, 2400]]);
  });
});

it('主の記録も媒体も無い文書（テロップだけ）: 差分が空なら ↑↓ は動かない（前と同じ）', () => {
  const doc = telopOnlyDocument();
  expect([nextEditPoint(doc, 0, T(), NO_TARGET_OVERRIDES), prevEditPoint(doc, 500, T(), NO_TARGET_OVERRIDES)]).toEqual([null, null]);
});
