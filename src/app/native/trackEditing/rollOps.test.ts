import { describe, expect, it } from 'vitest';
import { applySequenceCommand } from '../../../core/sequence/commands';
import type { OpCommand, OpPlan } from './opPlan';
import { ROLL_LIMIT_NOTICE, ROLL_MEDIA_NOTICE, planRoll } from './rollOps';
import { labDocument, layout, throughServer } from './__fixtures__/lab';

const sent = (plan: OpPlan): OpCommand => { if (!plan || 'notice' in plan) throw new Error(`命令になっていません: ${JSON.stringify(plan)}`); return plan; };
const split600 = () => applySequenceCommand(labDocument(), { type: 'split', clipIds: ['a-v'], frame: 600 });

describe('つなぎ目を動かす（N）', () => {
  it('600 のつなぎ目を 630 へ: 左が延びて右が縮み、尺は変わらない（リンクした音声も同じ・Undo 1 回）', () => {
    const doc = split600(), plan = sent(planRoll(doc, 'a-v', 'end', 630));
    expect(plan.command.type).toBe('batch');
    const { after, restoredByOneUndo } = throughServer(doc, plan.command);
    const expected = [[0, 630, 0], [630, 1200, 630], [1200, 2400, 0]];
    expect(layout(after, 'v1')).toEqual(expected); expect(layout(after, 'a1')).toEqual(expected);
    expect(after.sequenceEndFrame).toBe(2400); expect(restoredByOneUndo).toBe(true);
  });
  it('前へ（570）動かすのも、右のクリップの頭をつかむのも同じ計算', () => {
    const doc = split600(), right = doc.clips.find(c => c.trackId === 'v1' && c.startFrame === 600)!;
    const expected = [[0, 570, 0], [570, 1200, 570], [1200, 2400, 0]];
    for (const plan of [planRoll(doc, 'a-v', 'end', 570), planRoll(doc, right.id, 'start', 570)])
      expect(layout(throughServer(doc, sent(plan).command).after, 'v1')).toEqual(expected);
  });
  it('OP08: clipA の後ろに素材の余白が無いので 1200 → 1230 は送らずに知らせる（文書は変わらない）', () => {
    expect(planRoll(labDocument(), 'a-v', 'end', 1230)).toEqual({ notice: ROLL_MEDIA_NOTICE });
  });
  it('C12: 素材の外へ出るつなぎ目は動かさない（hold / silence の付いた主トラックでも）', () => {
    const doc = labDocument();
    for (const c of doc.clips) if (c.content.kind === 'video') c.content.endBehavior = 'hold'; else if (c.content.kind === 'audio') c.content.endBehavior = 'silence';
    expect(planRoll(doc, 'a-v', 'end', 1231)).toEqual({ notice: ROLL_MEDIA_NOTICE });
    expect(planRoll(doc, 'b-v', 'start', 1169)).toEqual({ notice: ROLL_MEDIA_NOTICE });
    expect(planRoll(doc, 'b-v', 'start', 1170)).toEqual({ notice: ROLL_MEDIA_NOTICE });
    expect(planRoll(doc, 'b-v', 'end', 2401)).toEqual({ notice: ROLL_MEDIA_NOTICE });
    expect(planRoll(doc, 'a-v', 'start', -1)).toEqual({ notice: ROLL_MEDIA_NOTICE });
  });
  it('C12: 余白の中なら今までどおり動く（clipA を 1170 まで縮めた後、1170 → 1200 は余白いっぱい、1201 は断る）', () => {
    const doc = applySequenceCommand(labDocument(), { type: 'trim', clipId: 'a-v', edge: 'end', frame: 1170 });
    expect(doc.clips.find(c => c.id === 'a-v')!.durationFrames).toBe(1170);
    expect(layout(doc, 'v1')).toEqual([[0, 1170, 0], [1200, 2400, 0]]);
    expect(layout(throughServer(doc, sent(planRoll(doc, 'a-v', 'end', 1200)).command).after, 'v1')).toEqual([[0, 1200, 0], [1200, 2400, 0]]);
    expect(planRoll(doc, 'a-v', 'end', 1201)).toEqual({ notice: ROLL_MEDIA_NOTICE });
  });
  it('C12: 隣と接した切れ目で、縮む側ではなく延びる側の余白で決める（600 の切れ目は 630 へ動く）', () => {
    expect(planRoll(split600(), 'a-v', 'end', 630)).not.toHaveProperty('notice');
  });
  it('隣を越える位置は送らずに知らせ、隣が無い端はふつうの端の調整、動かなければ何もしない', () => {
    const doc = split600();
    expect(planRoll(doc, 'a-v', 'end', 1200)).toEqual({ notice: ROLL_LIMIT_NOTICE });
    const trimmed = throughServer(labDocument(), sent(planRoll(labDocument(), 'b-v', 'end', 2300)).command).after;
    expect(layout(trimmed, 'v1')).toEqual([[0, 1200, 0], [1200, 2300, 0]]); expect(layout(trimmed, 'a1')).toEqual([[0, 1200, 0], [1200, 2300, 0]]);
    expect(planRoll(doc, 'a-v', 'end', 600)).toBeNull();
  });
});
