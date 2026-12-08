// mcp/notesTools.test.ts のうち、editorNotes を直接呼ぶ検査を写した（道具経由の 2 件は cli/notes.test.ts）。
import { describe, expect, it } from 'vitest';
import { applySequenceCommand } from '../core/sequence/commands';
import { fixture } from '../core/sequence/fixtures';
import type { SequenceDocument } from '../core/sequence/model';
import type { AiScreen } from '../shared/aiFocus';
import { AiFocusRegistry } from './aiFocus';
import { editorNotes } from './editNotesRead';

const AT = '2026-10-16T01:02:03.000Z';
const screen = (projectId: string): AiScreen => ({ projectId, projectName: projectId, mode: 'video', target: null, playheadSec: null, selection: [], materials: '' });
function project(): SequenceDocument {
  let doc = fixture(); doc.main = { videoTrackId: 'v1' };
  for (const frame of [120, 45, 200]) doc = applySequenceCommand(doc, { type: 'add-edit-note', text: `指示 ${frame}`, frame, at: AT });
  for (const note of doc.editNotes!.filter(note => note.frame !== 200))
    doc = applySequenceCommand(doc, { type: 'set-edit-note-status', noteId: note.id, status: 'requested', requestId: 'enr-1', version: 1 });
  return doc;
}
function focusOn(projectId: string): AiFocusRegistry {
  const focus = new AiFocusRegistry(() => 1000, 15000);
  focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen(projectId) });
  focus.noteSubmit();
  return focus;
}

describe('notes read（editorNotes）', () => {
  it('依頼の指示だけを、時刻順の番号・時刻・結び付け・その時刻の字幕とクリップつきで返す', () => {
    const doc = project(), result = editorNotes({ focus: focusOn('p1'), readDocument: id => id === 'p1' ? doc : null }, { requestId: 'enr-1' });
    expect(result).toMatchObject({ requestId: 'enr-1', requestProjectId: 'p1', primaryProjectId: 'p1', sameAsPrimary: true, documentId: 'sequence' });
    expect(result.notes.map(note => [note.number, note.frame, note.seconds, note.resolution, note.fixable, note.caption, note.clip?.id, note.clip?.sourceSeconds]))
      .toEqual([[1, 45, 1.5, 'exact', true, '元の発話に対応', 'video', 1.5], [2, 120, 4, 'exact', true, '元の発話に対応', 'video', 4]]);
  });
  it('ai-done も理由つきで返した open も一覧に残り、全部返すと完了の next になる。取り消し（一言なし）は外れる', () => {
    let doc = project();
    const [first, second] = doc.editNotes!.filter(note => note.status === 'requested');
    doc = applySequenceCommand(doc, { type: 'set-edit-note-status', noteId: first!.id, status: 'ai-done', requestId: 'enr-1', version: 1, summary: '直した' });
    const deps = (d: SequenceDocument) => ({ focus: focusOn('p1'), readDocument: () => d });
    const mid = editorNotes(deps(doc), { requestId: 'enr-1' });
    expect(mid.notes.map(note => [note.status, note.fixable])).toEqual([['requested', true], ['ai-done', true]]);
    expect(mid.next).toContain('requested');
    doc = applySequenceCommand(doc, { type: 'set-edit-note-status', noteId: second!.id, status: 'open', requestId: 'enr-1', version: 1, summary: '候補が 2 つ' });
    const end = editorNotes(deps(doc), { requestId: 'enr-1' });
    expect(end.notes.map(note => [note.status, note.aiSummary])).toEqual([['open', '候補が 2 つ'], ['ai-done', '直した']]);
    // 完了の next は、結果を返す命令を名指しする。
    expect(end.next).toContain('harness-editor report');
    const onlyOpen = applySequenceCommand(project(), { type: 'set-edit-note-status', noteId: first!.id, status: 'open', requestId: 'enr-1', version: 1, summary: '理由' });
    const cancelled = applySequenceCommand(project(), { type: 'set-edit-note-status', noteId: first!.id, status: 'open', requestId: 'enr-1' });
    expect(editorNotes(deps(cancelled), { requestId: 'enr-1' }).notes).toHaveLength(1);
    expect(editorNotes(deps(onlyOpen), { requestId: 'enr-1' }).notes).toHaveLength(2);
  });
  it('fixable は resolution だけで決まる（exact だけ true）', () => {
    const doc = project();
    for (const [resolution, expected] of [['exact', true], ['ambiguous', false], ['lost', false], ['frame-only', false]] as const) {
      const copy = structuredClone(doc); copy.editNotes![0]!.resolution = resolution;
      const note = editorNotes({ focus: focusOn('p1'), readDocument: () => copy }, { requestId: 'enr-1' }).notes.find(item => item.id === copy.editNotes![0]!.id)!;
      expect([resolution, note.fixable]).toEqual([resolution, expected]);
    }
  });
  it('依頼した時点の案件と、今の主画面の案件を分けて返す', () => {
    const focus = focusOn('p1');
    focus.claim({ pageId: 'page-bbbb', seq: 1, screen: screen('p2') });
    expect(editorNotes({ focus, readDocument: () => project() }, { requestId: 'enr-1' }))
      .toMatchObject({ requestProjectId: 'p1', primaryProjectId: 'p2', sameAsPrimary: false });
  });
  it('案件にその依頼の指示が無い時・依頼時点も projectId も無い時は理由を返す', () => {
    expect(() => editorNotes({ focus: focusOn('p1'), readDocument: () => project() }, { requestId: 'enr-9' })).toThrow('EDIT_NOTES_REQUEST_NOT_FOUND');
    expect(() => editorNotes({ focus: new AiFocusRegistry(() => 1000, 15000), readDocument: () => project() }, { requestId: 'enr-1' })).toThrow('projectId');
  });
});
