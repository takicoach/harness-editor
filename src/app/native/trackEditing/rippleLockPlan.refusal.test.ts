import { expect, it } from 'vitest';
import { F0 } from '../../../core/sequence/rippleScope.fixture';
import { dependencyRefusalNotice, scopedRipplePlan, scopedTrimPlan } from './rippleLockPlan';
const cut = { type: 'ripple-delete' as const, startFrame: 30, endFrame: 60 };
const EXPECTED = 'ロック中の字幕のクリップ「字幕」とつながっているクリップ「原音」があるため、この編集はできません。字幕のロックを外してから、もう一度操作してください。';
it('ロック中の段のクリップとつながるクリップがあって詰められない時は、利用者の言葉で名前と解き方を出す（内部の言葉を出さない）', () => {
  const plan = scopedRipplePlan(F0(), { command: cut }, new Set(['t', 'bgm']));
  expect(plan).toEqual({ notice: EXPECTED });
  expect(JSON.stringify(plan)).not.toMatch(/参照|時間編集しない段|scope|owner/);
});
it('詰めるトリムの下見でも同じ文になる（ドラッグ・端のキーと同じ入口の文）', () => {
  const doc = F0(); doc.clips.find(c => c.id === 'a1')!.durationFrames = 80; doc.clips.find(c => c.id === 'v1')!.durationFrames = 80;
  const plan = scopedTrimPlan(doc, { type: 'trim', clipId: 'a1', edge: 'end', frame: 60, ripple: true }, new Set(['t', 'bgm']));
  expect(plan.kind).toBe('reject');
  expect(plan.kind === 'reject' && dependencyRefusalNotice(doc, new Set(['t', 'bgm']), plan.targets ?? [])).toBe(EXPECTED);
});
it('どのクリップか分からない時も、ロックを外す案内つきの文を出す', () => {
  expect(dependencyRefusalNotice(F0(), new Set(['bgm']), [])).toBe('ロック中の段とつながっているクリップがあるため、この編集はできません。その段のロックを外してから、もう一度操作してください。');
});
it('つながる先の名前は 3 件までで、それより多い時は「ほか」を付ける', () => {
  const doc = F0(), ids = doc.clips.map(c => c.id);
  expect(doc.clips.length).toBeGreaterThan(3);
  const text = dependencyRefusalNotice(doc, new Set(), ids);
  expect(text).toMatch(/」ほか/);expect((text.match(/「/g) ?? []).length).toBe(3);
});
it('断られた理由が今のロックと関係ない時（つながる先がロック中の段に無い・鍵が無い）は、ロックを外す案内も内部の言葉も出さず、次にする事を 1 つ添える', () => {
  const doc = F0(), clips = doc.clips.slice(0, 2);
  for (const locks of [new Set<string>(), new Set(['no-such-track'])]) {
    const text = dependencyRefusalNotice(doc, locks, clips.map(c => c.id));
    expect(text).toBe(`クリップ「${clips[0]!.name}」「${clips[1]!.name}」がつながっているため、この編集はできません。位置か範囲を変えて、もう一度操作してください。`);
    expect(text).not.toMatch(/ロック|時間編集しない段/);
  }
  expect(dependencyRefusalNotice(doc, new Set(), [])).toBe('つながっているクリップがあるため、この編集はできません。位置か範囲を変えて、もう一度操作してください。');
});
