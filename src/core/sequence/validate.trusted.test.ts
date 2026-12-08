import { describe, expect, it } from 'vitest';
import { applySequenceCommand } from './commands';
import { fixture } from './fixtures';
import { rational as r } from './time';
import { sequenceContentBytes, validateSequenceDocument } from './validate';

/** 第3弾の差分検証: 検証済み文書（trusted）と同じ参照の部分は再検査を省くが、変わった部分と、参照先が変わった部分は従来どおり落とす。 */
const message = (fn: () => void) => { try { fn(); return null; } catch (error) { return (error as Error).message; } };

describe('validateSequenceDocument with a trusted sibling', () => {
  const base = () => { const doc = fixture(); return { doc, next: applySequenceCommand(doc, { type: 'delete', clipIds: ['music'] }) }; };
  it('accepts the result of a command and yields the same content bytes as a full validation', () => {
    const { doc, next } = base();
    expect(() => validateSequenceDocument(next, doc)).not.toThrow();
    expect(sequenceContentBytes(next, doc)).toBe(sequenceContentBytes(next));
  });
  it('still rejects a changed clip', () => {
    const { doc, next } = base();
    const bad = { ...next, clips: next.clips.map(c => c.id === 'video' ? { ...c, durationFrames: 0 } : c) };
    expect(message(() => validateSequenceDocument(bad, doc))).toBe(message(() => validateSequenceDocument(bad)));
    expect(message(() => validateSequenceDocument(bad, doc))).toContain('クリップの形式が不正です');
  });
  it('re-checks unchanged clips when the assets they point at changed', () => {
    const { next } = base();
    const bad = { ...next, assets: [] };
    expect(message(() => validateSequenceDocument(bad, next))).toBe(message(() => validateSequenceDocument(bad)));
    expect(message(() => validateSequenceDocument(bad, next))).not.toBeNull();
  });
  it('re-checks unchanged clips when the frame rate changed', () => {
    const { next } = base();
    const bad = { ...next, fps: r(1) };
    expect(message(() => validateSequenceDocument(bad, next))).toBe(message(() => validateSequenceDocument(bad)));
    expect(message(() => validateSequenceDocument(bad, next))).toContain('終端');
  });
  it('re-checks unchanged clips when the tracks changed', () => {
    const { next } = base();
    const bad = { ...next, tracks: next.tracks.filter(t => t.id !== 'v1') };
    expect(message(() => validateSequenceDocument(bad, next))).toBe(message(() => validateSequenceDocument(bad)));
    expect(message(() => validateSequenceDocument(bad, next))).toContain('トラック');
  });
  it('still rejects a changed transcript and an unchanged transcript whose asset disappeared', () => {
    const doc = fixture();
    doc.transcripts = [{ assetId: 'source', streamIndex: 1, words: [{ id: 'w1', text: '発話', start: r(0), end: r(1) }] }];
    const next = applySequenceCommand(doc, { type: 'delete', clipIds: ['music'] });
    expect(next.transcripts).toBe(doc.transcripts);
    const changed = { ...next, transcripts: [{ ...next.transcripts[0]!, words: [{ id: 'w1', text: '発話', start: r(2), end: r(1) }] }] };
    expect(message(() => validateSequenceDocument(changed, doc))).toContain('単語の時刻が不正です');
    const noClips = { ...next, clips: [], transitions: [] };
    validateSequenceDocument(noClips, next);
    const orphan = { ...noClips, assets: [] };
    expect(message(() => validateSequenceDocument(orphan, noClips))).toContain('文字起こしの素材参照が不正です');
  });
  it('still rejects malformed values hidden in a changed section', () => {
    const { doc, next } = base();
    const bad = { ...next, clips: [...next.clips, { ...next.clips[0]!, id: 'nan', startFrame: Number.NaN }] };
    expect(message(() => validateSequenceDocument(bad, doc))).toBe(message(() => validateSequenceDocument(bad)));
    expect(message(() => validateSequenceDocument(bad, doc))).not.toBeNull();
  });
});
