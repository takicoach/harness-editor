import { describe, expect, it } from 'vitest';
import { applySequenceCommand } from './commands';
import { fixture } from './fixtures';
import type { SequenceDocument } from './model';

/** 第3弾: rebuild は触っていないクリップと transcripts・assets・tracks を複製せず同じ参照で返す。入力は書き換えない。 */
const byId = (doc: SequenceDocument, id: string) => doc.clips.find(c => c.id === id)!;

describe('rebuild keeps untouched objects by reference and never mutates the input', () => {
  it('delete: untouched clips, transcripts, assets and tracks are the same objects', () => {
    const doc = fixture(); const snapshot = structuredClone(doc);
    const next = applySequenceCommand(doc, { type: 'delete', clipIds: ['music'] });
    expect(next).not.toBe(doc);
    expect(next.clips.map(c => c.id)).toEqual(['video', 'audio', 'telop']);
    expect(byId(next, 'video')).toBe(byId(doc, 'video'));
    expect(byId(next, 'audio')).toBe(byId(doc, 'audio'));
    // source 追従の字幕も、追従先（audio）を触っていなければ同じオブジェクト。
    expect(byId(next, 'telop')).toBe(byId(doc, 'telop'));
    expect(next.transcripts).toBe(doc.transcripts);
    expect(next.assets).toBe(doc.assets);
    expect(next.tracks).toBe(doc.tracks);
    expect(doc).toEqual(snapshot);
  });
  it('move: only the moved (and linked) clips are new objects', () => {
    const doc = fixture(); const snapshot = structuredClone(doc);
    const next = applySequenceCommand(doc, { type: 'move', clipIds: ['video'], deltaFrames: 10 });
    expect(byId(next, 'video')).not.toBe(byId(doc, 'video'));
    expect(byId(next, 'video').startFrame).toBe(10);
    expect(byId(next, 'audio').startFrame).toBe(10);
    expect(byId(next, 'music')).toBe(byId(doc, 'music'));
    expect(doc).toEqual(snapshot);
  });
  it('a caption whose source occurrence is deleted or split is re-made, and the input keeps its anchor', () => {
    const doc = fixture(); const snapshot = structuredClone(doc);
    const detached = applySequenceCommand(doc, { type: 'delete', clipIds: ['audio'], linked: false });
    expect(byId(detached, 'telop')).not.toBe(byId(doc, 'telop'));
    expect(byId(detached, 'telop').anchor).toEqual({ kind: 'timeline' });
    const split = applySequenceCommand(doc, { type: 'split', clipIds: ['audio'], frame: 100, linked: false });
    expect(split.clips.filter(c => c.trackId === 'v2')).toHaveLength(2);
    expect(byId(split, 'telop')).not.toBe(byId(doc, 'telop'));
    expect(doc).toEqual(snapshot);
  });
  it('split: the other clips keep their identity and the input stays intact', () => {
    const doc = fixture(); const snapshot = structuredClone(doc);
    const next = applySequenceCommand(doc, { type: 'split', clipIds: ['music'], frame: 100 });
    expect(next.clips.filter(c => c.trackId === 'a2')).toHaveLength(2);
    expect(byId(next, 'video')).toBe(byId(doc, 'video'));
    expect(doc).toEqual(snapshot);
  });
  it('cut archive: the archive is copied before the next edit rewrites its references', () => {
    const doc = fixture();
    const archived = applySequenceCommand(doc, { type: 'ripple-delete', startFrame: 100, endFrame: 110 });
    expect(archived.cutArchive?.entries.length).toBeGreaterThan(0);
    const snapshot = structuredClone(archived);
    const next = applySequenceCommand(archived, { type: 'delete', clipIds: ['music'] });
    expect(next.cutArchive).not.toBe(archived.cutArchive);
    expect(archived).toEqual(snapshot);
    expect(byId(next, 'video')).toBe(byId(archived, 'video'));
  });
  it('main tracks: the record is copied so releasing a track never touches the input', () => {
    const doc = fixture();
    const withMain = applySequenceCommand(doc, { type: 'set-main-tracks', main: { videoTrackId: 'v1', audioTrackId: 'a1' } });
    const snapshot = structuredClone(withMain);
    const next = applySequenceCommand(withMain, { type: 'delete', clipIds: ['music'] });
    expect(next.main).toEqual(withMain.main);
    expect(next.main).not.toBe(withMain.main);
    expect(withMain).toEqual(snapshot);
  });
  it('edit notes: relocation returns a new list while the input notes stay as they were', () => {
    const doc = fixture();
    const noted = applySequenceCommand(doc, { type: 'add-edit-note', at: '2026-10-17T00:00:00.000Z', frame: 150, text: '指示' } as never);
    const snapshot = structuredClone(noted);
    const next = applySequenceCommand(noted, { type: 'ripple-delete', startFrame: 0, endFrame: 30 });
    expect(next.editNotes).toHaveLength(1);
    expect(noted).toEqual(snapshot);
  });
});
