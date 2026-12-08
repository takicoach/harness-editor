import { describe, expect, it } from 'vitest';
import { applySequenceCommand } from './commands';
import { fixture } from './fixtures';
import { mediaSourceSampleAt } from './mediaSourceTime';
import type { SequenceDocument } from './model';
import { ScenePlan } from './scenePlan';
import { multiplyTime, rational as r, timeNumber } from './time';
import { planTransition, transitionHandles } from './transitions';
import { validateSequenceDocument } from './validate';

const KEY = 'join:v1:video:video2';
type Media = { sourceIn: ReturnType<typeof r>; direction?: 'reverse' };

/** 0..150 と 150..300 の 2 本。素材は 60 秒（1800 コマ）。向きは引数で決める。 */
function joined(reverseOut: boolean, reverseIn: boolean, rate = r(1)): SequenceDocument {
  const doc = fixture();
  const first = doc.clips.find(c => c.id === 'video')!;
  first.durationFrames = 150; first.clock.duration = r(150);
  doc.clips.push({ ...structuredClone(first), id: 'video2', name: '映像2', startFrame: 150, linkGroupId: undefined,
    clock: { offset: r(0), rate: r(1), duration: r(150) },
    content: { kind: 'video', assetId: 'source', streamIndex: 0, sourceIn: r(20), rate: r(1) } });
  doc.clips = doc.clips.filter(c => c.id !== 'telop' && c.id !== 'audio');
  const out = doc.clips.find(c => c.id === 'video')!, incoming = doc.clips.find(c => c.id === 'video2')!;
  (out.content as Media).sourceIn = r(10);
  if (reverseOut) (out.content as Media).direction = 'reverse';
  if (reverseIn) (incoming.content as Media).direction = 'reverse';
  for (const clip of [out, incoming]) {
    (clip.content as unknown as { rate: unknown }).rate = rate;
    clip.clock = { offset: r(0), rate, duration: multiplyTime(r(150), rate) };
  }
  return doc;
}
const speeds = [['200%', r(2)], ['50%', r(1, 2)]] as const;
const sample = (doc: SequenceDocument, id: string, frame: number) =>
  timeNumber(mediaSourceSampleAt(doc.clips.find(c => c.id === id)!, frame, doc.fps));
const apply = (doc: SequenceDocument, kind: 'crossfade' | 'wipeLeft' | 'slideLeft' = 'crossfade') => {
  const plan = planTransition(doc, KEY, kind, 20);
  if (!('transition' in plan)) throw new Error('plan');
  return applySequenceCommand(doc, { type: 'set-transition', joinKey: KEY, transition: plan.transition });
};

describe.each([['前だけ逆再生', true, false], ['後ろだけ逆再生', false, true], ['両方逆再生', true, true]] as const)('逆再生と転換: %s', (_name, rOut, rIn) => {
  it('転換を付けられ、検証を通る', () => {
    const next = apply(joined(rOut, rIn));
    expect(() => validateSequenceDocument(next)).not.toThrow();
    expect(next.transitions).toHaveLength(1);
  });
  it('重なりの各コマが前後それぞれのクリップの素材コマになる（元のコマは動かず、重なりは素材の余りへ連続する）', () => {
    const doc = joined(rOut, rIn), next = apply(doc);
    const step = (id: string, reverse: boolean, from: number, to: number) => {
      for (let f = from; f < to; f++) expect(sample(next, id, f + 1) - sample(next, id, f)).toBeCloseTo((reverse ? -1 : 1) / 30, 6);
    };
    // 前のクリップ: 0..160、後ろのクリップ: 140..300
    step('video', rOut, 0, 159); step('video2', rIn, 140, 299);
    for (let f = 0; f < 150; f++) expect(sample(next, 'video', f)).toBeCloseTo(sample(doc, 'video', f), 6);
    for (let f = 150; f < 300; f++) expect(sample(next, 'video2', f)).toBeCloseTo(sample(doc, 'video2', f), 6);
  });
  it('転換区間のコマ計画が前後 2 枚の素材コマと進み具合を持つ', () => {
    const next = apply(joined(rOut, rIn)), plan = new ScenePlan(next);
    const t = next.transitions[0]!;
    for (let f = t.startFrame; f < t.startFrame + t.durationFrames; f++) {
      const frame = plan.frame(f);
      const out = frame.visuals.find(v => v.clip.id === 'video'), incoming = frame.visuals.find(v => v.clip.id === 'video2');
      expect(timeNumber(out!.sourceTime!)).toBeCloseTo(sample(next, 'video', f), 6);
      expect(timeNumber(incoming!.sourceTime!)).toBeCloseTo(sample(next, 'video2', f), 6);
      expect(frame.transitions[0]!.progress).toBeCloseTo((f - t.startFrame) / t.durationFrames, 9);
    }
  });
  it('解除すると元のクリップへ戻る', () => {
    const doc = joined(rOut, rIn);
    expect(applySequenceCommand(apply(doc), { type: 'set-transition', joinKey: KEY, transition: null }).clips).toEqual(doc.clips);
  });
  it('付け直しても素材位置がずれない', () => {
    const once = apply(joined(rOut, rIn));
    expect(apply(once).clips).toEqual(once.clips);
  });
  it('ワイプ・スライドも付けられる', () => {
    for (const kind of ['wipeLeft', 'slideLeft'] as const) expect(() => validateSequenceDocument(apply(joined(rOut, rIn), kind))).not.toThrow();
  });
});

describe.each(speeds)('速さ %s の逆再生と転換', (_label, rate) => {
  it('付ける・解除しても転換の外のコマが動かず、重なりの素材コマが連続する', () => {
    const doc = joined(true, true, rate), next = apply(doc);
    expect(() => validateSequenceDocument(next)).not.toThrow();
    const step = timeNumber(rate) / 30;
    for (let f = 0; f < 159; f++) expect(sample(next, 'video', f) - sample(next, 'video', f + 1)).toBeCloseTo(step, 6);
    for (let f = 140; f < 299; f++) expect(sample(next, 'video2', f) - sample(next, 'video2', f + 1)).toBeCloseTo(step, 6);
    for (let f = 0; f < 140; f++) expect(sample(next, 'video', f)).toBeCloseTo(sample(doc, 'video', f), 6);
    for (let f = 160; f < 300; f++) expect(sample(next, 'video2', f)).toBeCloseTo(sample(doc, 'video2', f), 6);
    for (let f = 140; f < 150; f++) expect(sample(next, 'video', f)).toBeCloseTo(sample(doc, 'video', f), 6);
    for (let f = 150; f < 160; f++) expect(sample(next, 'video2', f)).toBeCloseTo(sample(doc, 'video2', f), 6);
    expect(applySequenceCommand(next, { type: 'set-transition', joinKey: KEY, transition: null }).clips).toEqual(doc.clips);
  });
});

describe('逆再生の素材の余り（取っ手）の向き', () => {
  it('逆再生では頭の余りが素材の後ろ側、尻の余りが素材の前側', () => {
    const forward = transitionHandles(joined(false, false), KEY), reversed = transitionHandles(joined(true, true), KEY);
    // 前のクリップ: sourceIn 10 秒・150 コマ使用。順方向の尻の余り＝1800-300-150、逆再生の尻の余り＝sourceIn の 300 コマ
    expect(forward.outHandle).toBe(1800 - 300 - 150);
    expect(reversed.outHandle).toBe(300);
    // 後ろのクリップ: sourceIn 20 秒（600 コマ）。順方向の頭の余り＝600、逆再生の頭の余り＝1800-600-150
    expect(forward.inHandle).toBe(600);
    expect(reversed.inHandle).toBe(1800 - 600 - 150);
  });
  it('余りが足りなければ短くする・付けられない（順方向と同じ決まりを逆向きに当てはめる）', () => {
    const none = joined(true, true);
    (none.clips.find(c => c.id === 'video')!.content as Media).sourceIn = r(0);                // 尻の余り 0
    (none.clips.find(c => c.id === 'video2')!.content as Media).sourceIn = r(1800 - 150, 30);  // 頭の余り 0
    expect(planTransition(none, KEY, 'crossfade', 20)).toEqual({ error: 'NO_HANDLES' });
    const half = joined(true, true);
    (half.clips.find(c => c.id === 'video')!.content as Media).sourceIn = r(5, 30);            // 尻の余り 5 コマ
    (half.clips.find(c => c.id === 'video2')!.content as Media).sourceIn = r(1800 - 150, 30);
    const plan = planTransition(half, KEY, 'crossfade', 20);
    expect(plan).toMatchObject({ clamped: true });
    expect('transition' in plan && plan.transition.durationFrames).toBe(5);
  });
});

describe('逆再生の切り替えと転換', () => {
  it('転換のあるクリップを逆再生にでき、戻せる', () => {
    const on = apply(joined(false, false));
    const flipped = applySequenceCommand(on, { type: 'set-media-direction', clipId: 'video2', reverse: true });
    expect(() => validateSequenceDocument(flipped)).not.toThrow();
    expect(flipped.transitions).toEqual(on.transitions);
    expect(applySequenceCommand(flipped, { type: 'set-media-direction', clipId: 'video2', reverse: false }).clips).toEqual(on.clips);
  });
  it('速度も同時に変える切り替えは、転換の重なりが追従できないので断る', () => {
    const on = apply(joined(false, false));
    expect(() => applySequenceCommand(on, { type: 'set-media-direction', clipId: 'video2', reverse: true, rate: r(2) })).toThrow('転換があるクリップは速度を変えられません');
  });
  it('途中の速度変更と転換は今までどおり断られる', () => {
    const on = apply(joined(true, false));
    expect(() => applySequenceCommand(on, { type: 'set-media-ramp', clipId: 'video', rates: { start: r(1), end: r(2) } })).toThrow('転換があるクリップは速度を変えられません');
    const doc = joined(false, false);
    (doc.clips.find(c => c.id === 'video')!.content as unknown as { rateRamp: unknown }).rateRamp = { start: r(1), end: r(2), lengthFrames: 150, offsetFrames: 0 };
    doc.transitions.push({ id: 't', trackId: 'v1', kind: 'crossfade', outClipId: 'video', inClipId: 'video2', startFrame: 150, durationFrames: 10 } as never);
    expect(() => validateSequenceDocument(doc)).toThrow('途中の速度変更を使うクリップに転換は使えません');
  });
});
