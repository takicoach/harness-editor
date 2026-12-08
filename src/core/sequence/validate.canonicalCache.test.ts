import { describe, expect, it } from 'vitest';
import { applySequenceCommand } from './commands';
import { fixture } from './fixtures';
import { canonicalSequence, sequenceContentBytes, serializeSequence } from './validate';

/** 第4弾: 正規形の写しは、検証済みの兄弟文書（trusted）と同じ参照の部分だけ以前の写しを共有する。trusted を渡さない呼び手は毎回作る。 */
const deepFreeze = (value: unknown): void => { if (value && typeof value === 'object') { Object.freeze(value); for (const child of Object.values(value)) deepFreeze(child); } };

describe('canonical copies are shared only through a trusted sibling', () => {
  it('reuses the copies of untouched clips and transcripts when the previous document is trusted', () => {
    const doc = fixture(); doc.transcripts = [{ assetId: 'source', streamIndex: 1, words: [{ id: 'w1', text: '発話', start: { num: 0, den: 1 }, end: { num: 1, den: 1 } }] }];
    const next = applySequenceCommand(doc, { type: 'delete', clipIds: ['music'] });
    const a = canonicalSequence(doc), b = canonicalSequence(next, doc);
    expect(a.clips.find(c => c.id === 'video')).toBe(b.clips.find(c => c.id === 'video'));
    expect(a.transcripts).toBe(b.transcripts);
    expect(a.clips.find(c => c.id === 'video')).not.toBe(doc.clips.find(c => c.id === 'video'));
    expect(b.clips.map(c => c.id)).toEqual(['video', 'audio', 'telop']);
    // trusted 無しなら共有しない（途中で書き換えた文書を直列化する呼び手の安全）。
    expect(canonicalSequence(next).clips.find(c => c.id === 'video')).not.toBe(a.clips.find(c => c.id === 'video'));
  });
  it('a document mutated after an earlier copy still serializes its current content when no trusted sibling is given', () => {
    const doc = fixture();
    const before = serializeSequence(doc);
    doc.clips[0]!.name = '書き換え後';
    expect(serializeSequence(doc)).not.toBe(before);
    expect(serializeSequence(doc)).toContain('書き換え後');
  });
  it('produces the same bytes as a fresh computation', () => {
    const doc = fixture();
    const next = applySequenceCommand(doc, { type: 'delete', clipIds: ['music'] });
    expect(sequenceContentBytes(next, doc)).toBe(sequenceContentBytes(structuredClone(next)));
  });
  it('keeps working after a consumer freezes a copy (ScenePlan does): inputs stay unfrozen and later copies are correct', () => {
    const doc = fixture();
    const frozen = canonicalSequence(doc); deepFreeze(frozen);
    // 同じ節を持つ別の文書オブジェクトなら共有する（自分自身は基準にならない）。
    const shared = canonicalSequence({ ...doc }, doc);
    expect(shared.clips.find(c => c.id === 'video')).toBe(frozen.clips.find(c => c.id === 'video'));
    expect(canonicalSequence(doc, doc).clips.find(c => c.id === 'video')).not.toBe(frozen.clips.find(c => c.id === 'video'));
    const next = applySequenceCommand(doc, { type: 'move', clipIds: ['music'], deltaFrames: 10 });
    const copy = canonicalSequence(next, doc);
    expect(copy.clips.find(c => c.id === 'video')).toEqual(frozen.clips.find(c => c.id === 'video'));
    expect(Object.isFrozen(copy.clips.find(c => c.id === 'music'))).toBe(false);
    expect(copy.clips.find(c => c.id === 'music')!.startFrame).toBe(10);
    expect(Object.isFrozen(doc.clips[0])).toBe(false);
    expect(Object.isFrozen(next.clips.find(c => c.id === 'video'))).toBe(false);
  });
  it('a call without a trusted sibling recomputes and refreshes the remembered copies', () => {
    const doc = fixture();
    const first = canonicalSequence(doc);
    doc.clips[0]!.name = '書き換え後';
    const fresh = canonicalSequence(doc);
    expect(fresh.clips[0]!.name).toBe('書き換え後');
    expect(canonicalSequence({ ...doc }, doc).clips[0]).toBe(fresh.clips[0]);
    expect(first.clips[0]!.name).toBe('映像');
  });
  it('reduces rationals in copies without touching the input', () => {
    const doc = fixture(); doc.fps = { num: 60, den: 2 };
    const copy = canonicalSequence(doc);
    expect(copy.fps).toEqual({ den: 1, num: 30 });
    expect(doc.fps).toEqual({ num: 60, den: 2 });
  });
});
