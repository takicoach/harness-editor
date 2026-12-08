import { expect, it } from 'vitest';
import { clipSpeedEdit } from '../NativeClipSpeedDialog';
import { labDocument, throughServer } from './__fixtures__/lab';
import { rational as r } from '../../../core/sequence/time';

it('reverses both streams from the speed dialog and restores them with one undo', () => {
  const doc = labDocument(), clip = doc.clips[0]!;
  const edit = clipSpeedEdit(doc, clip, new Set())!;
  const result = throughServer(doc, edit.operation(r(2), true));
  for (const clip of result.after.clips.slice(0, 2)) {
    expect(clip.durationFrames).toBe(600);
    expect(clip.content).toMatchObject({direction:'reverse',sourceIn:r(0),rate:r(2)});
  }
  expect(result.restoredByOneUndo).toBe(true);
  const reversed = result.after.clips[0]!;
  const resumed = throughServer(result.after, clipSpeedEdit(result.after, reversed, new Set())!.operation(r(2), false));
  expect(resumed.after.clips[0]!.content).not.toHaveProperty('direction');
  expect(resumed.after.clips[1]!.content).not.toHaveProperty('direction');
});

it('uses the same lock protection for linked reverse and speed edits', () => {
  const doc = labDocument();
  expect(clipSpeedEdit(doc, doc.clips[0]!, new Set(['a1']))).toBeNull();
});
