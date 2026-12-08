import {F0} from '../../../core/sequence/rippleScope.fixture';
import { NO_TARGET_OVERRIDES } from './trackTargets';
import { describe, expect, it } from 'vitest';
import { applySequenceCommand } from '../../../core/sequence/commands';
import type { SequenceDocument } from '../../../core/sequence/model';
import { GAP_BLOCKED_NOTICE, RIPPLE_BLOCKED_NOTICE, planClear, planRippleDelete } from './deleteOps';
import { gapAt } from './editPoints';
import { NO_MARKS, markIn, markOut, markedRange } from './inOut';
import type { OpCommand, OpPlan } from './opPlan';
import { planLift } from './rangeOps';
import { labDocument, layout, throughServer, withMusic, withV2 } from './__fixtures__/lab';

it('後ろを詰めるときも追従を切った別トラックを動かさない',()=>{
  const doc=withMusic(labDocument());
  const plan=planRippleDelete(doc,['a-v'],null,new Set(),new Set(['a2']));
  expect(plan).toHaveProperty('command');
  if(plan&&'command' in plan){
    const edited=applySequenceCommand(doc,plan.command);
    expect(edited.clips.find(clip=>clip.id==='music')).toEqual(doc.clips.find(clip=>clip.id==='music'));
    expect(edited.clips.find(clip=>clip.id==='b-v')?.startFrame).toBe(0);
  }
  expect(planRippleDelete(doc,['a-v'],null,new Set(),new Set(['a1']))).toMatchObject({notice:expect.stringContaining('追従')});
});

it('後続のリンクした映像と原音の片方の追従を切ると、詰める編集を止める', () => {
  const doc = withMusic(withV2(labDocument()));
  const picture = doc.clips.find(clip => clip.id === 'overlay')!;
  const audio = doc.clips.find(clip => clip.id === 'music')!;
  picture.startFrame = audio.startFrame = 1500;
  audio.durationFrames = picture.durationFrames;
  audio.clock = structuredClone(picture.clock);
  picture.linkGroupId = audio.linkGroupId = 'overlay-pair';
  const locks = new Set<string>();
  const noFollow = new Set([audio.trackId]);
  const before = structuredClone(doc);
  expect(planRippleDelete(doc, ['a-v'], null, locks, noFollow)).toEqual({ notice: expect.stringMatching(/リンク.*(追従|ロック)/) });
  expect(planRippleDelete(doc, ['a-v'], null, locks, new Set([picture.trackId, audio.trackId])))
    .toMatchObject({ command: { type: 'ripple-delete', preserveTrackIds: expect.arrayContaining([picture.trackId, audio.trackId]) } });
  doc.clips = doc.clips.filter(clip => clip.id !== 'a-v' && clip.id !== 'a-a');
  expect(planRippleDelete(doc, [], { startFrame: 0, endFrame: 1200, trackId: 'v1', gap: true }, locks, noFollow))
    .toEqual({ notice: expect.stringMatching(/リンク.*(追従|ロック)/) });
  expect(doc.clips).toEqual(before.clips.filter(clip => clip.id !== 'a-v' && clip.id !== 'a-a'));
});

const sent = (plan: OpPlan): OpCommand => { if (!plan || 'notice' in plan) throw new Error(`命令になっていません: ${JSON.stringify(plan)}`); return plan; };
const splitTwice = (): SequenceDocument => {
  const once = applySequenceCommand(labDocument(), { type: 'split', clipIds: ['a-v'], frame: 300 });
  const middle = once.clips.find(c => c.trackId === 'v1' && c.startFrame === 300)!;
  return applySequenceCommand(once, { type: 'split', clipIds: [middle.id], frame: 450 });
};
const middleOf = (doc: SequenceDocument) => doc.clips.find(c => c.trackId === 'v1' && c.startFrame === 300)!.id;
const lifted = (): SequenceDocument => applySequenceCommand(labDocument(), sent(planLift(labDocument(), markedRange(markOut(markIn(NO_MARKS, 60), 150), 2400), new Set(['v1', 'a1']), NO_TARGET_OVERRIDES)).command);

describe('消して詰める（⌥⌫・⇧⌦・⇧⌫）', () => {
  it('OP04: 300〜450 の V1 を選ぶと、リンクした音声ごと消えて後ろが詰まる', () => {
    const doc = splitTwice();
    const { after, restoredByOneUndo } = throughServer(doc, sent(planRippleDelete(doc, [middleOf(doc)], null)).command);
    const expected = [[0, 300, 0], [300, 1050, 450], [1050, 2250, 0]];
    expect(layout(after, 'v1')).toEqual(expected); expect(layout(after, 'a1')).toEqual(expected);
    expect(after.sequenceEndFrame).toBe(2250); expect(restoredByOneUndo).toBe(true);
  });
  it('離れた 2 つの塊は後ろから詰める（batch 1 件・Undo 1 回）', () => {
    const doc = splitTwice(), plan = sent(planRippleDelete(doc, [middleOf(doc), 'b-v'], null));
    expect(plan.command.type).toBe('batch');
    const { after, restoredByOneUndo } = throughServer(doc, plan.command);
    expect(layout(after, 'v1')).toEqual([[0, 300, 0], [300, 1050, 450]]);
    expect(after.sequenceEndFrame).toBe(1050); expect(restoredByOneUndo).toBe(true);
  });
  it('選んでいないクリップ（音楽）が同じ時間にかかる時は送らずに知らせる', () => {
    const doc = withMusic(splitTwice());
    expect(planRippleDelete(doc, [middleOf(doc)], null)).toEqual({ notice: RIPPLE_BLOCKED_NOTICE });
  });
});

describe('消去（⌫・⌦）', () => {
  it('クリップを選んでいれば、リンクした音声ごと消して隙間を残す', () => {
    const doc = splitTwice();
    const { after } = throughServer(doc, sent(planClear(doc, [middleOf(doc)], null)).command);
    const expected = [[0, 300, 0], [450, 1200, 450], [1200, 2400, 0]];
    expect(layout(after, 'v1')).toEqual(expected); expect(layout(after, 'a1')).toEqual(expected);
    expect(after.sequenceEndFrame).toBe(2400);
  });
  it('OP14: リフトの後に隙間を選んで消去すると、抽出（OP02）と同じ並びになる', () => {
    const doc = lifted(), gap = gapAt(doc, 'v1', 100)!;
    expect(gap).toEqual({ startFrame: 60, endFrame: 151 });
    const { after } = throughServer(doc, sent(planClear(doc, [], { ...gap, trackId: 'v1', gap: true })).command);
    const expected = [[0, 60, 0], [60, 1109, 151], [1109, 2309, 0]];
    expect(layout(after, 'v1')).toEqual(expected); expect(layout(after, 'a1')).toEqual(expected);
  });
  it('ほかのトラックのクリップが隙間にかかる時は送らずに知らせる', () => {
    const doc = withMusic(lifted()), gap = gapAt(doc, 'v1', 100)!;
    expect(planClear(doc, [], { ...gap, trackId: 'v1', gap: true })).toEqual({ notice: GAP_BLOCKED_NOTICE });
  });
  it('なぞった範囲（隙間でない）は従来どおり全トラックから詰めて消す', () => {
    expect(sent(planClear(labDocument(), [], { startFrame: 60, endFrame: 151, trackId: null })).command).toEqual({ type: 'ripple-delete', startFrame: 60, endFrame: 151 });
  });
  it('何も選んでいなければ何もしない', () => { expect(planClear(labDocument(), [], null)).toBeNull(); });
});

it('保護BGMをまたぐ隙間は障害にせず、全保護選択をリンク相手へ差し替えない', () => {
  const doc = withMusic(lifted()), gap = gapAt(doc, 'v1', 100)!;
  expect(planClear(doc, [], { ...gap, trackId: 'v1', gap: true }, new Set(['a2']))).toMatchObject({command:{type:'ripple-delete',preserveTrackIds:['a2']}});
  expect(planRippleDelete(doc, ['music'], null, new Set(['a2']))).toMatchObject({notice: expect.stringContaining('何も変えていません')});
});

it('選択ripple batchのspanは未ロック側だけから作り、長い保護リンク相手へ広げない',()=>{
  const doc=F0();doc.clips=doc.clips.filter(c=>c.trackId!=='t');
  const left=doc.clips.find(c=>c.id==='v1')!;left.durationFrames=30;
  doc.clips.push({...structuredClone(left),id:'v2',startFrame:60,linkGroupId:'separate'});
  const locks=new Set(['a','bgm']),before=structuredClone(doc);
  const plan=sent(planRippleDelete(doc,['v1','v2'],null,locks));
  expect(plan.command).toEqual({type:'batch',commands:[
    {type:'ripple-delete',startFrame:60,endFrame:90,preserveTrackIds:['a','bgm']},
    {type:'ripple-delete',startFrame:0,endFrame:30,preserveTrackIds:['a','bgm']},
  ]});
  const {after,restoredByOneUndo}=throughServer(doc,plan.command);
  expect(restoredByOneUndo).toBe(true);
  expect(after.clips.filter(c=>locks.has(c.trackId))).toEqual(before.clips.filter(c=>locks.has(c.trackId)));
  expect(after.clips.filter(c=>c.trackId==='v')).toEqual([]);expect(doc).toEqual(before);
  expect(planRippleDelete(doc,['a1'],null,locks)).toMatchObject({notice:expect.stringContaining('何も変えていません')});
});
it('F0の保護BGMを跨ぐgap clearを実際の核へ送り、保護snapshotを保って後ろを詰める',()=>{
  const doc=F0();doc.clips=doc.clips.filter(c=>c.trackId!=='t');
  for(const c of [...doc.clips.filter(c=>c.trackId==='v'||c.trackId==='a')]){
    c.durationFrames=30;
    doc.clips.push({...structuredClone(c),id:`${c.id}-tail`,startFrame:60,durationFrames:60});
  }
  const before=structuredClone(doc),plan=sent(planClear(doc,[],{startFrame:30,endFrame:60,trackId:'v',gap:true},new Set(['bgm'])));
  const {after}=throughServer(doc,plan.command);
  expect(after.clips.filter(c=>c.trackId==='bgm')).toEqual(before.clips.filter(c=>c.trackId==='bgm'));
  expect(after.clips.filter(c=>c.id.endsWith('-tail')).map(c=>c.startFrame)).toEqual([30,30]);
  expect(doc).toEqual(before);
});
