import { describe, expect, it } from 'vitest';
import { applySequenceCommand } from '../../../core/sequence/commands';
import type { SequenceDocument } from '../../../core/sequence/model';
import { NO_MARKS, markIn, markOut, markedRange } from './inOut';
import type { OpCommand, OpPlan } from './opPlan';
import { NO_TARGETS_NOTICE, NO_TARGET_OVERRIDES } from './trackTargets';
import { NO_MARKS_NOTICE, planExtract, planLift, planTargetedExtract } from './rangeOps';
import { labDocument, layout, throughServer, withGapTelop, withMusic } from './__fixtures__/lab';
const T = (...ids: string[]): ReadonlySet<string> => new Set(ids), MAIN = T('v1', 'a1');

const marked = (inFrame: number, outFrame: number) => markedRange(markOut(markIn(NO_MARKS, inFrame), outFrame), 2400);
const sent = (plan: OpPlan): OpCommand => { if (!plan || 'notice' in plan) throw new Error(`命令になっていません: ${JSON.stringify(plan)}`); return plan; };
const splitTwice = (): SequenceDocument => {
  const once = applySequenceCommand(labDocument(), { type: 'split', clipIds: ['a-v'], frame: 300 });
  const middle = once.clips.find(c => c.trackId === 'v1' && c.startFrame === 300)!;
  return applySequenceCommand(once, { type: 'split', clipIds: [middle.id], frame: 450 });
};

describe('抽出（:）', () => {
  it('OP02: イン 60・アウト 150 で 91 コマ詰まり、映像と音声が同じ並び。再生位置はインへ、印は消す', () => {
    const plan = sent(planExtract(marked(60, 150)));
    expect(plan.seekTo).toBe(60); expect(plan.clearMarks).toBe(true);
    const { after, restoredByOneUndo } = throughServer(labDocument(), plan.command);
    const expected = [[0, 60, 0], [60, 1109, 151], [1109, 2309, 0]];
    expect(layout(after, 'v1')).toEqual(expected); expect(layout(after, 'a1')).toEqual(expected);
    expect(after.sequenceEndFrame).toBe(2309); expect(restoredByOneUndo).toBe(true);
  });
  it('印が無ければ送らずに知らせる', () => { expect(planExtract(null)).toEqual({ notice: NO_MARKS_NOTICE }); });
  it('extracts targeted video without cutting, moving or relinking its untargeted audio partner',()=>{
    const doc=labDocument();
    const plan=sent(planTargetedExtract(doc,marked(60,150),T('v1'),new Map([['a1',false]]),new Set()));
    const {after,restoredByOneUndo}=throughServer(doc,plan.command);
    expect(after.clips.filter(clip=>clip.trackId==='a1')).toEqual(doc.clips.filter(clip=>clip.trackId==='a1'));
    expect(layout(after,'v1')).toEqual([[0,60,0],[60,1109,151],[1109,2309,0]]);
    expect(plan.afterNotice).toContain('対象外のA1');
    expect(restoredByOneUndo).toBe(true);
  });
  it('leaves untargeted audio in place when the user set track targets',()=>{
    const doc=withMusic(labDocument());
    const scope=new Map([['a2',false]]);
    const plan=sent(planTargetedExtract(doc,marked(60,150),MAIN,scope,new Set()));
    const {after,restoredByOneUndo}=throughServer(doc,plan.command);
    expect(layout(after,'a2')).toEqual(layout(doc,'a2'));
    expect(layout(after,'v1')).toEqual([[0,60,0],[60,1109,151],[1109,2309,0]]);
    expect(restoredByOneUndo).toBe(true);
    expect(plan.afterNotice).toContain('対象外');
    expect(planTargetedExtract(doc,marked(60,150),T(),scope,new Set())).toEqual({notice:NO_TARGETS_NOTICE});
  });
});

describe('リフト（;）', () => {
  it('OP01: イン 60・アウト 150 が隙間になり、尺は変わらない（batch 1 件・Undo 1 回）', () => {
    const plan = sent(planLift(labDocument(), marked(60, 150), MAIN, NO_TARGET_OVERRIDES));
    expect(plan.command.type).toBe('batch'); expect(plan.seekTo).toBe(60); expect(plan.clearMarks).toBe(true);
    const { after, restoredByOneUndo } = throughServer(labDocument(), plan.command);
    const expected = [[0, 60, 0], [151, 1200, 151], [1200, 2400, 0]];
    expect(layout(after, 'v1')).toEqual(expected); expect(layout(after, 'a1')).toEqual(expected);
    expect(after.sequenceEndFrame).toBe(2400); expect(restoredByOneUndo).toBe(true);
  });
  it('つなぎ目をまたぐ範囲は、左の終わりと右の頭を削る', () => {
    const { after } = throughServer(labDocument(), sent(planLift(labDocument(), marked(1150, 1249), MAIN, NO_TARGET_OVERRIDES)).command);
    const expected = [[0, 1150, 0], [1250, 2400, 50]];
    expect(layout(after, 'v1')).toEqual(expected); expect(layout(after, 'a1')).toEqual(expected);
  });
  it('範囲に収まるクリップは消える', () => {
    const doc = splitTwice();
    const { after } = throughServer(doc, sent(planLift(doc, marked(300, 449), MAIN, NO_TARGET_OVERRIDES)).command);
    const expected = [[0, 300, 0], [450, 1200, 450], [1200, 2400, 0]];
    expect(layout(after, 'v1')).toEqual(expected); expect(layout(after, 'a1')).toEqual(expected);
  });
  it('印が無ければ送らずに知らせる', () => { expect(planLift(labDocument(), null, MAIN, NO_TARGET_OVERRIDES)).toEqual({ notice: NO_MARKS_NOTICE }); });
});

it('リフト: 差分が空の間は全部の段（音楽も）、差分がある時だけ対象の段のみ（H10-7）。V1 だけなら A1 に切れ目も入らない。対象が無ければ送らずに Q・W と同じ文で知らせる（U19）', () => {
  const doc = withMusic(labDocument()), untouched = throughServer(doc, sent(planLift(doc, marked(60, 150), MAIN, NO_TARGET_OVERRIDES)).command);
  const mainOnly = throughServer(doc, sent(planLift(doc, marked(60, 150), MAIN, new Map([['v1', true]]))).command);
  const v1 = throughServer(labDocument(), sent(planLift(labDocument(), marked(60, 150), T('v1'), new Map([['a1', false]]))).command);
  const lifted = [[0, 60, 0], [151, 1200, 151], [1200, 2400, 0]];
  expect([layout(untouched.after, 'v1'), layout(untouched.after, 'a2'), untouched.restoredByOneUndo]).toEqual([lifted, [[0, 60, 0], [151, 1200, 151]], true]);
  expect([layout(mainOnly.after, 'v1'), layout(mainOnly.after, 'a2')]).toEqual([lifted, [[0, 1200, 0]]]);
  expect([layout(v1.after, 'v1'), layout(v1.after, 'a1')]).toEqual([lifted, [[0, 1200, 0], [1200, 2400, 0]]]);
  expect(planLift(labDocument(), marked(60, 150), T(), new Map([['a1', false], ['v1', false]]))).toEqual({ notice: NO_TARGETS_NOTICE });
});

describe('リフトの対象（第 3 段 a の前と同じ結果）', () => {
  const crossing = () => { const doc = labDocument(); doc.tracks.push({ id: 'a2', kind: 'audio', name: 'A2', enabled: true }); doc.clips.find(c => c.id === 'b-a')!.trackId = 'a2'; return doc; };
  const splitOf = (plan: OpPlan) => { const batch = sent(plan).command; if (batch.type !== 'batch') throw new Error('batch ではありません'); return batch.commands.find(c => c.type === 'split'); };
  it('I-3: アウトをまたぐリンクの相手が別の段にあっても、利用者が切にしていなければ split に linked を付けない。切にした時だけ linked:false', () => {
    expect(splitOf(planLift(crossing(), marked(1300, 1400), MAIN, NO_TARGET_OVERRIDES))).toEqual({ type: 'split', clipIds: ['b-v', 'b-a'], frame: 1401 });
    expect(splitOf(planLift(crossing(), marked(1300, 1400), T('v1'), new Map([['a2', false]])))).toEqual({ type: 'split', clipIds: ['b-v'], frame: 1401, linked: false });
  });
  it('3b・I-2: 差分が空なら主の映像の段の隙間のテロップも消える（前と同じ全部の段）。差分があれば、既定の段では媒体だけ（テロップは数えず何もしない）、差分で入れた段では数える', () => {
    const doc = withGapTelop(labDocument()), clipIds = (plan: OpPlan) => { const b = sent(plan).command; return b.type === 'batch' ? b.commands.flatMap(c => c.type === 'delete' ? c.clipIds : []) : []; };
    expect(clipIds(planLift(doc, marked(1320, 1380), MAIN, NO_TARGET_OVERRIDES))).toEqual([]);
    expect(planLift(doc, marked(1300, 1400), MAIN, NO_TARGET_OVERRIDES)).toEqual({ command: { type: 'batch', commands: [{ type: 'delete', clipIds: ['tel'], linked: false }] }, seekTo: 1300, clearMarks: true });
    expect(planLift(doc, marked(1300, 1400), MAIN, new Map([['a1', false]]))).toBeNull();
    expect(clipIds(planLift(doc, marked(1300, 1400), MAIN, new Map([['v1', true]])))).toEqual(['tel']);
  });
});
