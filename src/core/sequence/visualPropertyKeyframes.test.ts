import { expect, it } from 'vitest';
import { DEFAULT_MAIN_LAYOUT } from '../mainLayout';
import { applySequenceCommand } from './commands';
import { fixture } from './fixtures';
import { rational as r } from './time';
import { editVisualProperty, sampleVisualTransform, togglePropertyKeyframes } from './visualTransform';
import { parseSequence, serializeSequence } from './validate';

it('records separate clocks at the playhead, evaluates them independently and keeps their time across a split', () => {
  const doc = fixture();
  const clip = doc.clips.find(item => item.id === 'video')!;
  clip.visual = { layout: structuredClone(DEFAULT_MAIN_LAYOUT), opacity: 0.8, keyframes: [] };
  clip.visual = togglePropertyKeyframes(clip, 10, 'opacity', true);
  expect(clip.visual.propertyKeyframes?.opacity).toEqual([{ frame: r(10), value: { opacity: .8 } }]);
  clip.visual = editVisualProperty(clip, 30, 'opacity', () => .2);
  clip.visual = togglePropertyKeyframes(clip, 20, 'scale', true);
  clip.visual = editVisualProperty(clip, 40, 'scale', () => 2);
  expect(sampleVisualTransform(clip, 20)).toMatchObject({ opacity: .5, scale: 1 });
  expect(sampleVisualTransform(clip, 30)).toMatchObject({ opacity: .2, scale: 1.5 });
  clip.visual = editVisualProperty(clip, 30, 'opacity', () => .4);
  expect(clip.visual.propertyKeyframes?.opacity).toHaveLength(2);
  const split = applySequenceCommand(doc, { type: 'split', clipIds: ['video'], frame: 25 });
  const later = parseSequence(serializeSequence(split)).clips.find(item => item.content.kind === 'video' && item.startFrame === 25)!;
  expect(sampleVisualTransform(later, 30)).toMatchObject({ opacity: .4, scale: 1.5 });
  expect(later.visual?.propertyKeyframes?.opacity).toEqual(clip.visual.propertyKeyframes?.opacity);
});

it('turning one clock off freezes its sampled value and keeps the other clock and the older keys', () => {
  const clip = fixture().clips[0]!;
  clip.visual = { layout: structuredClone(DEFAULT_MAIN_LAYOUT), opacity: 1,
    keyframes: [{ frame: r(0), value: { opacity: .5, rotation: 20 } }, { frame: r(40), value: { opacity: 1, rotation: 40 } }] };
  const original = structuredClone(clip.visual);
  clip.visual = togglePropertyKeyframes(clip, 20, 'opacity', true);
  expect(clip.visual.propertyKeyframes?.opacity?.[0]?.value.opacity).toBe(.75);
  clip.visual = editVisualProperty(clip, 40, 'opacity', () => .25);
  clip.visual = togglePropertyKeyframes(clip, 20, 'scale', true);
  clip.visual = togglePropertyKeyframes(clip, 30, 'opacity', false);
  expect(clip.visual.opacity).toBe(.5);
  expect(clip.visual.propertyKeyframes?.opacity).toBeUndefined();
  expect(clip.visual.propertyKeyframes?.scale).toHaveLength(1);
  expect(sampleVisualTransform(clip, 10)).toMatchObject({ opacity: .5, rotation: 25 });
  expect(original.keyframes[0]!.value).toEqual({ opacity: .5, rotation: 20 });
});

it('declines an edit outside the selected clip and leaves its original values intact', () => {
  const clip = fixture().clips[0]!;
  expect(() => togglePropertyKeyframes(clip, 300, 'rotation', true)).toThrow('再生位置');
  expect(clip.visual).toBeUndefined();
});

it('uses the base outside each separate track without taking a value from old keys of the same property', () => {
  const clip = fixture().clips[0]!;
  clip.visual = { layout: structuredClone(DEFAULT_MAIN_LAYOUT), opacity: .9, keyframesOutside: 'base',
    keyframes: [{ frame: r(0), value: { opacity: .4, rotation: 20 } }, { frame: r(70), value: { opacity: .4, rotation: 40 } }],
    propertyKeyframes: { opacity: [{ frame: r(20), value: { opacity: .2 } }, { frame: r(40), value: { opacity: .6 } }] } };
  expect(sampleVisualTransform(clip, 10).opacity).toBe(.9);
  expect(sampleVisualTransform(clip, 20).opacity).toBe(.2);
  expect(sampleVisualTransform(clip, 30).opacity).toBeCloseTo(.4);
  expect(sampleVisualTransform(clip, 40).opacity).toBe(.6);
  expect(sampleVisualTransform(clip, 50).opacity).toBe(.9);
  expect(sampleVisualTransform(clip, 35).rotation).toBe(30);
  delete clip.visual.keyframesOutside;
  expect(sampleVisualTransform(clip, 50).opacity).toBe(.6);
});

it('can turn off an active clock with the playhead beyond its clip', () => {
  const clip = fixture().clips[0]!;
  clip.visual = { layout: structuredClone(DEFAULT_MAIN_LAYOUT), opacity: 1, keyframes: [],
    propertyKeyframes: { opacity: [{ frame: r(5), value: { opacity: .2 } }, { frame: r(15), value: { opacity: .6 } }] } };
  expect(togglePropertyKeyframes(clip, -10, 'opacity', false)).toMatchObject({ opacity: .2 });
  const off = togglePropertyKeyframes(clip, clip.startFrame + clip.durationFrames, 'opacity', false);
  expect(off.opacity).toBe(.6);
  expect(off.propertyKeyframes).toBeUndefined();
});

it.each(['forward', 'reverse'] as const)('keeps a retimed %s clip’s independent point anchored after trimming', direction => {
  const doc = fixture(), clip = doc.clips[0]!;
  if (clip.content.kind !== 'video') throw new Error('Expected a video clip');
  doc.clips = [clip];
  delete clip.linkGroupId;
  clip.durationFrames = 100;
  clip.clock = { offset: r(15), rate: r(3, 2), duration: r(150) };
  clip.content.rate = r(2);
  if (direction === 'reverse') clip.content.direction = 'reverse';
  clip.visual = togglePropertyKeyframes(clip, 20, 'opacity', true);
  clip.visual = editVisualProperty(clip, 30, 'opacity', () => .6);
  expect(clip.visual.propertyKeyframes?.opacity?.[1]?.frame).toEqual(r(60));
  const { clips: [trimmed] } = applySequenceCommand(doc, { type: 'trim', clipId: clip.id, edge: 'start', frame: 25, linked: false });
  expect(trimmed!.startFrame).toBe(25);
  expect(sampleVisualTransform(trimmed!, 30).opacity).toBeCloseTo(.6);
  expect(trimmed!.visual!.propertyKeyframes).toEqual(clip.visual.propertyKeyframes);
});

it('holds a newly clocked single point while keeping the older keys on base outside their interval',()=>{
  const clip=fixture().clips[0]!;
  clip.visual={layout:structuredClone(DEFAULT_MAIN_LAYOUT),opacity:1,keyframesOutside:'base',
    keyframes:[{frame:r(20),value:{scale:2}},{frame:r(40),value:{scale:3}}]};
  clip.visual=togglePropertyKeyframes(clip,30,'opacity',true);
  clip.visual=editVisualProperty(clip,30,'opacity',()=>.4);
  expect(clip.visual.keyframesOutside).toBe('base');
  expect(sampleVisualTransform(clip,10)).toMatchObject({opacity:.4,scale:1});
  expect(sampleVisualTransform(clip,30)).toMatchObject({opacity:.4,scale:2.5});
  expect(sampleVisualTransform(clip,50)).toMatchObject({opacity:.4,scale:1});
});
