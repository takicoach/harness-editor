import { expect, it } from 'vitest';
import { applySequenceCommand } from './commands';
import { withoutEditNotes } from './editNotes';
import { fixture } from './fixtures';
import { SequenceSession, type EditRequest } from './session';
import { parseSequence, serializeSequence, validateSequenceDocument } from './validate';

/** Task 1 の Step 2 で、実装前の HEAD（cccb8500）でも通ることを確かめた。旧い版のアプリが指示を持つ文書を開け、保存し直しても指示を消さない証拠。 */
it('最上位の editNotes を持つ文書は検証を通り、読み書きで項目が消えない', () => {
  const editNotes = [{ id: 'note-1', text: '旧い版で開く', createdAt: '2026-10-16T01:02:03.000Z', updatedAt: '2026-10-16T01:02:03.000Z',
    version: 1, status: 'open', frame: 0, resolution: 'frame-only' }];
  const doc = { ...fixture(), editNotes };
  expect(() => validateSequenceDocument(doc)).not.toThrow();
  expect((parseSequence(serializeSequence(doc as never)) as unknown as { editNotes?: unknown }).editNotes).toEqual(editNotes);
});

it('通常の尺編集・Undo・Redo・保存で依頼中の指示とマーカーの情報を保持する', () => {
  const at = '2026-10-16T01:02:03.000Z';
  const marker = { color: 'teal' as const, durationFrames: 12, comment: '元の色と長さ' };
  const doc = applySequenceCommand(fixture(), { type: 'add-edit-note', text: '編集指示', frame: 160, at, marker });
  const id = doc.editNotes![0]!.id;
  const requested = applySequenceCommand(doc, { type: 'set-edit-note-status', noteId: id, status: 'requested', requestId: 'request-1', version: 1 });
  const session = new SequenceSession('plain', parseSequence(serializeSequence(requested)));
  const run = (executionId: string, command: EditRequest['command']) => session.execute({ sessionId: session.id, executionId, expectedRevision: session.revision, command });
  run('cut', { type: 'ripple-delete', startFrame: 100, endFrame: 120 });
  const edited = session.document;
  expect(edited.editNotes?.[0]).toMatchObject({ id, frame: 140, text: '編集指示', status: 'requested', aiRequestId: 'request-1' });
  run('undo', { type: 'undo' });
  expect(session.document.editNotes).toEqual(requested.editNotes);
  run('redo', { type: 'redo' });
  const saved = parseSequence(serializeSequence(session.document));
  expect(saved.editNotes).toEqual(edited.editNotes);
  expect(saved.markerNoteIds).toEqual([id]);
  expect(saved.editNoteMarkerDetails).toEqual({ [id]: marker });
  expect(withoutEditNotes(saved)).not.toHaveProperty('editNotes');
  expect(withoutEditNotes(saved)).not.toHaveProperty('editNoteMarkerDetails');
});
