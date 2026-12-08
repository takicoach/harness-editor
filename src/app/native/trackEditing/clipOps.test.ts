import { NO_TARGET_OVERRIDES } from './trackTargets';
import { describe, expect, it } from 'vitest';
import { planAddEdit, planAddEditAll } from './clipOps';
import type { OpCommand, OpPlan } from './opPlan';
import { labDocument, layout, throughServer, telopOnlyDocument, withGapTelop, withMusic, withoutMain, withV2 } from './__fixtures__/lab';
const T = (...ids: string[]): ReadonlySet<string> => new Set(ids), MAIN = T('v1', 'a1'), A_OFF = new Map([['a1', false]]), ALL_OFF = new Map([['v1', false], ['a1', false]]);

const sent = (plan: OpPlan): OpCommand => { if (!plan || 'notice' in plan) throw new Error(`命令になっていません: ${JSON.stringify(plan)}`); return plan; };

describe('再生位置で切る（⌘K）', () => {
  it('OP03: 選択が無ければ主トラック（V1・A1）を再生位置で切る', () => {
    const { after, restoredByOneUndo } = throughServer(labDocument(), sent(planAddEdit(labDocument(), 300, [], MAIN, NO_TARGET_OVERRIDES)).command);
    const expected = [[0, 300, 0], [300, 1200, 300], [1200, 2400, 0]];
    expect(layout(after, 'v1')).toEqual(expected); expect(layout(after, 'a1')).toEqual(expected); expect(restoredByOneUndo).toBe(true);
  });
  it('主トラックでない音楽は切らない', () => {
    const doc = withMusic(labDocument());
    expect(layout(throughServer(doc, sent(planAddEdit(doc, 300, [], MAIN, NO_TARGET_OVERRIDES)).command).after, 'a2')).toEqual([[0, 1200, 0]]);
  });
  it('選んだクリップが再生位置にかかればそれとリンクした音声を切り、かからなければ主トラックを切る', () => {
    const expected = [[0, 1200, 0], [1200, 1500, 0], [1500, 2400, 300]];
    for (const selected of [['b-v'], ['a-v']]) {
      const { after } = throughServer(labDocument(), sent(planAddEdit(labDocument(), 1500, selected, MAIN, NO_TARGET_OVERRIDES)).command);
      expect(layout(after, 'v1')).toEqual(expected); expect(layout(after, 'a1')).toEqual(expected);
    }
  });
  it('つなぎ目ちょうど・クリップの外では何もしない', () => {
    expect(planAddEdit(labDocument(), 1200, [], MAIN, NO_TARGET_OVERRIDES)).toBeNull();
    expect(planAddEdit(labDocument(), 2400, [], MAIN, NO_TARGET_OVERRIDES)).toBeNull();
  });
});

describe('再生位置で全トラックを切る（⌘⇧K）', () => {
  it('主トラックでない音楽も切る（Undo 1 回で戻る）', () => {
    const doc = withMusic(labDocument());
    const { after, restoredByOneUndo } = throughServer(doc, sent(planAddEditAll(doc, 300)).command);
    expect(layout(after, 'v1')).toEqual([[0, 300, 0], [300, 1200, 300], [1200, 2400, 0]]);
    expect(layout(after, 'a2')).toEqual([[0, 300, 0], [300, 1200, 300]]);
    expect(restoredByOneUndo).toBe(true);
  });
});

describe('対象トラック（設計 §4(a)）', () => {
  const doc = () => withV2(withMusic(labDocument()));
  it('既定の対象（主の映像と原音）では今と同じ命令（linked を付けない）。OP43: V2 だけ対象なら V2 だけ切れる', () => {
    expect(planAddEdit(doc(), 300, [], MAIN, NO_TARGET_OVERRIDES)).toEqual({ command: { type: 'split', clipIds: ['a-v', 'a-a'], frame: 300 } });
    const { after, restoredByOneUndo } = throughServer(doc(), sent(planAddEdit(doc(), 300, [], T('v2'), NO_TARGET_OVERRIDES)).command);
    expect([layout(after, 'v2'), layout(after, 'v1'), layout(after, 'a2'), restoredByOneUndo]).toEqual([[[100, 300, 0], [300, 700, 200]], [[0, 1200, 0], [1200, 2400, 0]], [[0, 1200, 0]], true]);
  });
  it('H10-8: V1 だけ対象（選択なし）なら V1 だけ切れ、リンクした A1 は切れない（命令は linked:false）', () => {
    const plan = sent(planAddEdit(doc(), 300, [], T('v1'), A_OFF)), { after, restoredByOneUndo } = throughServer(doc(), plan.command);
    expect(plan.command).toEqual({ type: 'split', clipIds: ['a-v'], frame: 300, linked: false });
    expect([layout(after, 'v1'), layout(after, 'a1'), restoredByOneUndo]).toEqual([[[0, 300, 0], [300, 1200, 300], [1200, 2400, 0]], [[0, 1200, 0], [1200, 2400, 0]], true]);
  });
  it('H13-R2: V1 だけ対象でも、かかる V1 を選べばリンクした A1 も切れる。H13-R3: 対象が無ければ全段（⌘⇧K と同じ計画）', () => {
    expect(layout(throughServer(doc(), sent(planAddEdit(doc(), 300, ['a-v'], T('v1'), NO_TARGET_OVERRIDES)).command).after, 'a1')).toEqual([[0, 300, 0], [300, 1200, 300], [1200, 2400, 0]]);
    expect(planAddEdit(doc(), 300, [], T(), ALL_OFF)).toEqual(planAddEditAll(doc(), 300));
    expect(layout(throughServer(doc(), sent(planAddEdit(doc(), 300, [], T(), ALL_OFF)).command).after, 'a2')).toEqual([[0, 300, 0], [300, 1200, 300]]);
  });
  it('かからない選択は無視して対象の段を切る。対象の段に何もかからなければ何もしない', () => {
    expect(sent(planAddEdit(doc(), 1500, ['a-v'], T('v1'), A_OFF)).command).toEqual({ type: 'split', clipIds: ['b-v'], frame: 1500, linked: false });
    expect(planAddEdit(doc(), 1500, [], T('a2'), NO_TARGET_OVERRIDES)).toBeNull();
  });
});

describe('既定の対象は第 3 段 a の前と同じ結果（番号の箱に触るまで）', () => {
  it('主の記録が無い文書（動画から作った形）の既定の ⌘K は、BGM・V2 の映像も含めて 4 本とも切る', () => {
    const doc = withoutMain(withV2(withMusic(labDocument())));
    expect(planAddEdit(doc, 300, [], new Set(['v1', 'a1', 'a2', 'v2']), NO_TARGET_OVERRIDES)).toEqual({ command: { type: 'split', clipIds: ['a-v', 'a-a', 'music', 'overlay'], frame: 300 } });
  });
  it('主の映像の段の隙間のテロップは既定では切らない（1350 で何もしない）。差分で入れた段では切る', () => {
    const doc = withGapTelop(labDocument());
    expect([planAddEdit(doc, 1350, [], MAIN, NO_TARGET_OVERRIDES), sent(planAddEdit(doc, 1350, [], MAIN, new Map([['v1', true]]))).command]).toEqual([null, { type: 'split', clipIds: ['tel'], frame: 1350 }]);
  });
  it('I-3: リンクの相手が別の段へ移っていても、利用者が切にしていなければ linked を付けず一緒に切る。切にした時だけ linked:false', () => {
    const doc = labDocument(); doc.tracks.push({ id: 'a2', kind: 'audio', name: 'A2', enabled: true }); doc.clips.find(c => c.id === 'b-a')!.trackId = 'a2';
    expect(planAddEdit(doc, 1500, [], MAIN, NO_TARGET_OVERRIDES)).toEqual({ command: { type: 'split', clipIds: ['b-v'], frame: 1500 } });
    expect(planAddEdit(doc, 1500, [], T('v1'), new Map([['a2', false]]))).toEqual({ command: { type: 'split', clipIds: ['b-v'], frame: 1500, linked: false } });
  });
});

describe('主の記録も媒体も無い文書（テロップだけ）', () => {
  it('差分が空なら ⌘K は何もしない（前と同じ）。差分があって対象が 1 つも無ければ全段を切る', () => {
    const doc = telopOnlyDocument();
    expect(planAddEdit(doc, 150, [], T(), NO_TARGET_OVERRIDES)).toBeNull();
    expect(planAddEdit(doc, 150, [], T(), new Map([['v1', false]]))).toEqual({ command: { type: 'split', clipIds: ['t1'], frame: 150 } });
  });
});
