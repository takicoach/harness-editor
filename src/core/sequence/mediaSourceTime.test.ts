import { describe, expect, it } from 'vitest';
import { applySequenceCommand } from './commands';
import { fixture } from './fixtures';
import { clipEnd, sourceTimeAt, type SequenceClip } from './model';
import { mediaSourceBoundaryAt, mediaSourceRange, mediaSourceSampleAt, mediaTimelineBoundaryAt } from './mediaSourceTime';
import { rational as r } from './time';
import { silenceSources } from './silenceCutPlan';
import { parseSequence, serializeSequence, validateSourceSelection } from './validate';

const fps = r(30000, 1001);
function clipAt(direction?: 'reverse') {
  const clip = fixture().clips[0]!;
  if (clip.content.kind !== 'video') throw new Error('映像の試験素材が必要です');
  return { ...clip, startFrame: 10, durationFrames: 4,
    content: { ...clip.content, sourceIn: r(3), rate: r(3, 2), ...(direction && { direction }) } };
}

describe('素材の時刻', () => {
  it('保存済み文書の順再生では従来と同じ有理数になり、再保存も一致する', () => {
    const file = serializeSequence(fixture());
    const parsed = parseSequence(file);
    expect(serializeSequence(parsed)).toBe(file);
    for (const clip of [...parsed.clips.filter(item => item.content.kind === 'audio'), clipAt()]) {
      for (const frame of [clip.startFrame, clip.startFrame + 1, clipEnd(clip) - 1]) {
        expect(mediaSourceSampleAt(clip, frame, fps)).toEqual(sourceTimeAt(clip, frame, fps));
        expect(mediaSourceBoundaryAt(clip, frame, fps)).toEqual(sourceTimeAt(clip, frame, fps));
      }
    }
  });

  it('逆再生のコマは順再生の逆順になり、境界では素材の半開区間を保つ', () => {
    const forward = clipAt(), reverse = clipAt('reverse');
    const frames = [10, 11, 12, 13];
    expect(frames.map(frame => mediaSourceSampleAt(reverse, frame, fps)))
      .toEqual(frames.map(frame => sourceTimeAt(forward, frame, fps)).reverse());
    expect(mediaSourceBoundaryAt(reverse, 10, fps)).toEqual(sourceTimeAt(forward, 14, fps));
    expect(mediaSourceBoundaryAt(reverse, 14, fps)).toEqual(r(3));
    expect(mediaSourceRange(reverse, 11, 13, fps))
      .toEqual({ start: sourceTimeAt(forward, 11, fps), end: sourceTimeAt(forward, 13, fps) });
    for (const frame of frames) {
      expect(mediaTimelineBoundaryAt(reverse, mediaSourceBoundaryAt(reverse, frame, fps), fps)).toEqual(r(frame));
    }
  });

  it('分割・先頭トリムで逆再生の素材位置を保つ', () => {
    const doc = fixture();
    doc.fps = fps;
    const original: SequenceClip = clipAt('reverse');
    delete original.linkGroupId;
    doc.clips = [original];
    const split = applySequenceCommand(doc, { type: 'split', clipIds: [original.id], frame: 12 });
    const order = split.clips.sort((a, b) => a.startFrame - b.startFrame);
    expect(order.map(item => mediaSourceSampleAt(item, item.startFrame, fps)))
      .toEqual([10, 12].map(frame => mediaSourceSampleAt(original, frame, fps)));
    const trimmed = applySequenceCommand(doc, { type: 'trim', clipId: original.id, edge: 'start', frame: 11 });
    expect(mediaSourceRange(trimmed.clips[0]!, 11, 14, fps)).toEqual(mediaSourceRange(original, 11, 14, fps));
  });

  it('逆再生の素材区間の終端が素材の長さを越える文書は拒否する', () => {
    const doc = fixture();
    const clip = clipAt('reverse');
    doc.clips = [{ ...clip, content: { ...clip.content, sourceIn: r(60 * 30 - 5, 30) } }];
    expect(() => serializeSequence(doc)).toThrow('逆再生');
  });
});

it('keeps source-anchored subtitles out of reverse playback and refuses analysis explicitly', () => {
  const doc = fixture();
  const audio = doc.clips.find(clip => clip.id === 'audio')!;
  if (audio.content.kind !== 'audio') throw new Error('音声の試験素材が必要です');
  audio.content.direction = 'reverse';
  expect(() => serializeSequence(doc)).toThrow('字幕');
  doc.clips = doc.clips.filter(clip => clip.id !== 'telop');
  expect(() => validateSourceSelection(doc, audio)).toThrow('逆再生');
  expect(() => silenceSources(doc, ['a1'])).toThrow('逆再生');
  expect(() => applySequenceCommand(doc, {type: 'ripple-delete', startFrame: 4, endFrame: 12})).toThrow('逆再生');
  expect(parseSequence(serializeSequence(doc)).clips.find(clip => clip.id === 'audio')?.content)
    .toMatchObject({direction: 'reverse'});
});
