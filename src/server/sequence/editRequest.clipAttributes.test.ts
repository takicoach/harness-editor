import { expect, it } from 'vitest';
import { MAX_CLIP_ATTRIBUTE_TARGETS } from '../../core/sequence/commandTypes';
import { editRequest } from './editRequest';

const request = (command: unknown) => editRequest({
  sessionId: 's', executionId: 'e', expectedRevision: 0, command,
});

it('limits attribute targets across nested edits while keeping the ordinary command budget', () => {
  const updates = Array.from({length: MAX_CLIP_ATTRIBUTE_TARGETS}, (_, index) => ({
    clipId: `audio-${index}`, gainDb: -8,
  }));
  const command = {type: 'update-clip-attributes', updates};
  expect(request(command).command).toBe(command);
  const extra = {type: 'update-clip-attributes', updates: [{clipId: 'extra', gainDb: -2}]};
  expect(() => request({type: 'batch', commands: [command, {type: 'batch', commands: [extra]}]}))
    .toThrow(expect.objectContaining({status: 400}));
  expect(() => request({type: 'batch', commands: Array(51).fill(extra)}))
    .toThrow('まとめる編集操作が多すぎます');
});

it('rejects duplicate targets and patches that include unrelated fields', () => {
  const first = {clipId: 'clip', gainDb: -8};
  for (const updates of [[first, first], [{...first, startFrame: 20}], [{...first, gainDb: Infinity}]]) {
    expect(() => request({type: 'update-clip-attributes', updates}))
      .toThrow(expect.objectContaining({status: 400}));
  }
});
