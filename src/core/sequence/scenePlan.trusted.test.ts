import { expect, it } from 'vitest';
import { applySequenceCommand } from './commands';
import { fixture } from './fixtures';
import { ScenePlan } from './scenePlan';

/** 第3弾: ScenePlan は直前に計画した文書を差分検証の基準にするが、変わった部分の不正は従来どおり落とす。 */
it('plans the result of a command after planning its input, and still rejects a broken changed clip', () => {
  const doc = fixture();
  const first = new ScenePlan(doc);
  const next = applySequenceCommand(doc, { type: 'delete', clipIds: ['music'] });
  const second = new ScenePlan(next);
  expect(second.document.clips.map(c => c.id)).toEqual(['video', 'audio', 'telop']);
  expect(second.document.revision).toBe(first.document.revision + 1);
  const broken = { ...next, clips: next.clips.map(c => c.id === 'video' ? { ...c, durationFrames: 0 } : c) };
  expect(() => new ScenePlan(broken)).toThrow('クリップの形式が不正です');
  // 基準の文書と無関係な文書も従来どおり検証される。
  expect(() => new ScenePlan({ ...fixture(), fps: { num: 0, den: 1 } })).toThrow();
});
