import {expect, it} from 'vitest';
import {curvePointAt, curveTable, isColorCurves} from './colorCurves';
import {defaultColorGrade, isIdentityColorGrade} from './colorGrade';
import {fixture} from './sequence/fixtures';
import {applySequenceCommand} from './sequence/commands';
import {parseSequence, serializeSequence} from './sequence/validate';
import {DEFAULT_MAIN_LAYOUT} from './mainLayout';

const lift = [{x:0,y:0}, {x:50,y:75}, {x:100,y:100}];

it('samples the selected channel at the control points and stays within each segment', () => {
  expect(curvePointAt(lift, 50)).toBe(75);
  expect(curvePointAt(lift, 25)).toBeGreaterThan(25);
  expect(curvePointAt(lift, 75)).toBeLessThanOrEqual(100);
  const table = curveTable({red:lift}, 101);
  expect(Array.from(table.slice(50 * 4, 51 * 4))).toEqual([.75, .5, .5, .5]);
  expect(isIdentityColorGrade({...defaultColorGrade(), curves:{red:lift}})).toBe(false);
});

it('accepts ordered finite points and rejects overlapping inputs and unknown channels', () => {
  expect(isColorCurves({luma:lift})).toBe(true);
  expect(isColorCurves({alpha:lift})).toBe(false);
  expect(isColorCurves({red:[lift[0], lift[1], lift[1], lift[2]]})).toBe(false);
  expect(isColorCurves({red:[{x:0,y:NaN}, lift[2]]})).toBe(false);
});

it('round trips the optional field through an existing clip command and rejects an invalid curve', () => {
  const before = fixture();
  expect(serializeSequence(parseSequence(serializeSequence(before)))).toBe(serializeSequence(before));
  const video = before.clips.find(clip => clip.id === 'video')!;
  const visual = {layout:DEFAULT_MAIN_LAYOUT, opacity:1, keyframes:[], colorGrade:{...defaultColorGrade(), curves:{luma:lift}}};
  const next = applySequenceCommand(before, {type:'update-clip', clipId:video.id, patch:{visual}});
  expect(parseSequence(serializeSequence(next)).clips.find(clip => clip.id === 'video')?.visual?.colorGrade?.curves).toEqual({luma:lift});
  expect(() => applySequenceCommand(before, {type:'update-clip', clipId:video.id,
    patch:{visual:{...visual, colorGrade:{...defaultColorGrade(), curves:{red:lift.slice(1)}}}}})).toThrow('カーブ');
});
