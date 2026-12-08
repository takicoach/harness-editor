import { expect, it } from 'vitest';
import { fixture } from './fixtures';
import { ScenePlan } from './scenePlan';
import { rational } from './time';

it('plans the same source positions in the opposite order for reverse video', () => {
  const doc = fixture();
  const video = doc.clips.find(clip => clip.content.kind === 'video')!;
  if (video.content.kind !== 'video') throw new Error('映像の試験素材が必要です');
  video.content.sourceIn = rational(2);
  video.content.rate = rational(3, 2);
  video.durationFrames = 4;
  const forward = new ScenePlan(doc);
  video.content.direction = 'reverse';
  const reverse = new ScenePlan(doc);
  const view = (plan: ScenePlan, frame: number) => plan.frame(frame).visuals.find(visual => visual.clip.id === video.id)?.sourceTime;
  expect([0, 1, 2, 3].map(frame => view(reverse, frame))).toEqual([3, 2, 1, 0].map(frame => view(forward, frame)));
  expect(reverse.frame(3).visuals[0]?.effectFrame).toBe(3);
});
