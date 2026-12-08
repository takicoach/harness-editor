import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SequenceClip, SequenceDocument } from './model';
import { changeCounts, describeChangeCounts, describeChangeSummary, summarizeSequenceChanges } from './versionDiff';
import { createImportedProject, type ImportedProjectFixture } from '../../server/learning/__fixtures__/importedProject';

// 実際の取り込み（旧形式 → 新形式）を通した文書。映像・字幕・効果音・文字起こし・部品を持つ実案件の形。
let fixture: ImportedProjectFixture;
let base: SequenceDocument;
beforeAll(async () => { fixture = await createImportedProject(); base = fixture.document; });
afterAll(() => fixture.cleanup());

const copy = (): SequenceDocument => structuredClone(base);
const firstOf = (doc: SequenceDocument, kind: SequenceClip['content']['kind']) => doc.clips.find(clip => clip.content.kind === kind)!;

describe('summarizeSequenceChanges（版の間で変わった物を種類ごとに数える）', () => {
  it('実案件の形の文書が字幕・音・映像のクリップを全部持つ（前提の確認）', () => {
    expect(base.clips.some(clip => clip.content.kind === 'telop')).toBe(true);
    expect(base.clips.some(clip => clip.content.kind === 'audio')).toBe(true);
    expect(base.clips.some(clip => clip.content.kind === 'video')).toBe(true);
  });
  it('同じ文書なら何も変わっていない（版の番号だけ違っても数えない）', () => {
    const after = { ...copy(), revision: base.revision + 5 };
    const summary = summarizeSequenceChanges(base, after);
    expect(changeCounts(summary)).toEqual({ clips: 0, captions: 0, audio: 0, other: 0 });
    expect(describeChangeCounts(changeCounts(summary))).toBe('変更なし');
    expect(describeChangeSummary(summary)).toEqual([]);
  });
  it('字幕の文字を直す・字幕を消す・映像を動かすを、種類ごとの件数にする', () => {
    const after = copy();
    const captions = after.clips.filter(clip => clip.content.kind === 'telop');
    const first = captions[0]!;
    if (first.content.kind !== 'telop') throw new Error('unreachable');
    first.content = { ...first.content, data: { ...first.content.data, text: '直した字幕' } };
    after.clips = after.clips.filter(clip => clip.id !== captions[1]!.id);
    firstOf(after, 'video').startFrame += 10;
    const summary = summarizeSequenceChanges(base, after);
    expect(summary.captions).toMatchObject({ added: 0, removed: 1, changed: 1 });
    expect(summary.clips).toMatchObject({ added: 0, removed: 0, changed: 1 });
    expect(summary.audio).toMatchObject({ added: 0, removed: 0, changed: 0 });
    expect(changeCounts(summary)).toEqual({ clips: 1, captions: 2, audio: 0, other: 0 });
    expect(describeChangeCounts(changeCounts(summary))).toBe('クリップ 1 · 字幕 2');
  });
  it('音のクリップの追加は「音」に数え、言葉の一覧に名前を添える', () => {
    const after = copy();
    const audio = firstOf(after, 'audio');
    after.clips.push({ ...structuredClone(audio), id: 'added-audio', name: '拍手', startFrame: audio.startFrame + 200 });
    const summary = summarizeSequenceChanges(base, after);
    expect(summary.audio).toMatchObject({ added: 1, removed: 0, changed: 0, names: ['拍手'] });
    expect(describeChangeSummary(summary)).toEqual(['音: 1 件追加（「拍手」）']);
    expect(describeChangeCounts(changeCounts(summary))).toBe('音 1');
  });
  it('クリップ以外（トラック・素材・シーケンスの設定）は「その他」に数える', () => {
    const after = copy();
    after.tracks = [...after.tracks, { id: 'extra', kind: 'visual', name: 'V9', enabled: true }];
    after.background = '#123456';
    const summary = summarizeSequenceChanges(base, after);
    expect(summary.other.changed).toBe(2);
    expect(summary.other.areas).toEqual(['トラック', 'シーケンスの設定']);
    expect(describeChangeSummary(summary)).toEqual(['その他: トラック・シーケンスの設定']);
    expect(describeChangeCounts(changeCounts(summary))).toBe('その他 2');
  });
  it('名前は種類ごとに 3 件まで、残りは「ほか n 件」', () => {
    const after = copy();
    const caption = firstOf(after, 'telop');
    for (let i = 0; i < 5; i++) after.clips.push({ ...structuredClone(caption), id: `c${i}`, name: `字幕${i}` });
    const lines = describeChangeSummary(summarizeSequenceChanges(base, after));
    expect(lines).toEqual(['字幕: 5 件追加（「字幕0」「字幕1」「字幕2」ほか 2 件）']);
  });
});
