import { afterEach, describe, expect, it, vi } from 'vitest';
import { applySequenceCommand } from './commands';
import { captionLedgers } from './speedCaptionLedger';
import type { SequenceDocument } from './model';
import { F0 } from './rippleScope.fixture';
import { rational as r } from './time';

/**
 * C1 M-4: 字幕の分割・結合の追加の後処理は、クリップの数の 2 乗にしない。
 * 時間ではなく、配列の find が要素を調べた回数で見る（クリップが 4 倍なら、調べる回数も 4 倍程度）。
 */
function registeredWithExtraClips(extra: number): SequenceDocument {
  const registered = applySequenceCommand(F0(), { type: 'register-native-speed', groupId: 'g', mainClipIds: ['v1'], mainAudioBindings: [{ audioClipId: 'a1', providerId: 'v1' }] });
  const document = applySequenceCommand(registered, { type: 'upgrade-native-speed' });
  const filler = structuredClone(document);
  // 1 段に 100 個ずつ、重ならないように並べる。
  for (let index = 0; index < extra; index++) {
    const trackId = `filler-track-${Math.floor(index / 100)}`;
    if (index % 100 === 0) filler.tracks.push({ id: trackId, kind: 'visual', name: '追加', enabled: true });
    filler.clips.push({ id: `filler-${index}`, name: '追加', trackId, startFrame: index % 100, durationFrames: 1,
      clock: { offset: r(0), rate: r(1), duration: r(1) }, content: { kind: 'telop', data: { text: '追加' } } });
  }
  return filler;
}

function findVisits(run: () => void): number {
  let visits = 0;
  const original = Array.prototype.find;
  vi.spyOn(Array.prototype, 'find').mockImplementation(function (this: unknown[], predicate: (value: unknown, index: number, array: unknown[]) => unknown, thisArg?: unknown) {
    return original.call(this, (value: unknown, index: number, array: unknown[]) => {
      visits++;
      return predicate.call(thisArg, value, index, array);
    });
  });
  try { run(); } finally { vi.restoreAllMocks(); }
  return visits;
}

afterEach(() => { vi.restoreAllMocks(); });

describe('字幕の分割・結合は、クリップ数に比例する手間で済む', () => {
  it('登録した字幕の分割', () => {
    const visitsFor = (extra: number) => {
      const document = registeredWithExtraClips(extra);
      expect(captionLedgers(document).length).toBeGreaterThan(0);
      return findVisits(() => applySequenceCommand(document, { type: 'split-caption', clipId: 't1', frame: 30, leftText: '左', rightText: '右' }));
    };
    const small = visitsFor(200), large = visitsFor(800);
    expect(large).toBeLessThan(small * 6);
  });
  it('登録した字幕の結合', () => {
    const visitsFor = (extra: number) => {
      const split = applySequenceCommand(registeredWithExtraClips(extra), { type: 'split-caption', clipId: 't1', frame: 30, leftText: '左', rightText: '右' });
      const right = split.clips.find(c => c.trackId === 't' && c.startFrame === 30)!;
      return findVisits(() => applySequenceCommand(split, { type: 'merge-captions', firstClipId: 't1', secondClipId: right.id }));
    };
    const small = visitsFor(200), large = visitsFor(800);
    expect(large).toBeLessThan(small * 6);
  });
});
