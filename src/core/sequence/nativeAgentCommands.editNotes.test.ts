// src/core/sequence/nativeAgentCommands.editNotes.test.ts
import { describe, expect, it } from 'vitest';
import { nativeEditorEditSchema } from '../../shared/nativeEditorCommands';
import { applySequenceCommand } from './commands';
import { fixture } from './fixtures';
import type { SequenceDocument } from './model';
import { editorChangeSetSchema } from '../../shared/editorCommands';
import { sequenceEditorCommand, sequenceEditorRevision } from './editorCommands';
import { applyNativeAgentEdit, buildNativeAgentCommand } from './nativeAgentCommands';
import { SequenceSession } from './session';
import { sequenceContentBytes, serializeSequence } from './validate';

const AT = '2026-10-16T01:02:03.000Z', STALE = 'harness-editor notes read で読み直して';
function requested(): { doc: SequenceDocument; noteId: string } {
  let doc = fixture(); doc.main = { videoTrackId: 'v1' };
  doc = applySequenceCommand(doc, { type: 'add-edit-note', text: 'ここを明るく', frame: 45, at: AT });
  const noteId = doc.editNotes![0]!.id;
  doc = applySequenceCommand(doc, { type: 'set-edit-note-status', noteId, status: 'requested', requestId: 'enr-1', version: 1 });
  return { doc, noteId };
}
const edit = (commands: unknown[]) => ({ documentId: 'sequence', commands });
const done = (noteId: string, extra: Record<string, unknown> = {}) =>
  ({ type: 'set-edit-note-status', noteId, requestId: 'enr-1', version: 1, status: 'ai-done', summary: '明るさを上げました', ...extra });
const visual = { type: 'update-clip-visual', clipId: 'video', patch: { opacity: 0.8 } };

describe('harness-editor video apply の set-edit-note-status', () => {
  it('編集と「対応済み」の記録が同じ 1 回の適用（Undo 1 回）に入り、operationId が aiRunId に残る', () => {
    const { doc, noteId } = requested(), session = new SequenceSession('s', doc);
    const command = buildNativeAgentCommand(doc, edit([visual, done(noteId)]), { operationId: 'op-1' });
    session.execute({ sessionId: 's', executionId: 'ai', expectedRevision: doc.revision, command });
    expect(session.document.revision).toBe(doc.revision + 1);
    expect(session.document.editNotes![0]).toMatchObject({ status: 'ai-done', aiSummary: '明るさを上げました', aiRunId: 'op-1' });
    expect(session.document.clips.find(clip => clip.id === 'video')!.visual!.opacity).toBe(0.8);
    session.execute({ sessionId: 's', executionId: 'undo', expectedRevision: doc.revision + 1, command: { type: 'undo' } });
    expect(session.document.editNotes![0]!.status).toBe('requested');
    expect(session.document.clips.find(clip => clip.id === 'video')!.visual).toEqual(doc.clips.find(clip => clip.id === 'video')!.visual);
  });
  it('依頼に入っていない・版が違う・人が「済」にした指示には書けず、同じ適用の編集も入らない', () => {
    const { doc, noteId } = requested(), before = serializeSequence(doc);
    expect(() => applyNativeAgentEdit(doc, edit([visual, done(noteId, { requestId: 'enr-2' })]))).toThrow(STALE);
    expect(() => applyNativeAgentEdit(doc, edit([visual, done(noteId, { version: 2 })]))).toThrow(STALE);
    const confirmed = applySequenceCommand(applyNativeAgentEdit(doc, edit([done(noteId)])), { type: 'set-edit-note-status', noteId, status: 'confirmed' });
    expect(() => applyNativeAgentEdit(confirmed, edit([visual, done(noteId)]))).toThrow(STALE);
    expect(serializeSequence(doc)).toBe(before);
  });
  it('依頼の後に書き直した指示には harness-editor video apply の経路で書けない', () => {
    const { doc, noteId } = requested();
    const rewritten = applySequenceCommand(doc, { type: 'update-edit-note', noteId, text: '書き直し', at: AT });
    expect(rewritten.editNotes![0]!.status).toBe('open');
    expect(() => applyNativeAgentEdit(rewritten, edit([visual, done(noteId)]))).toThrow(STALE);
  });
  it('harness-editor video apply の 2 つの道（sequenceEditorCommand と applyNativeAgentEdit）で同じ内容になり、aiRunId は operationId', () => {
    const { doc, noteId } = requested(), sequence = edit([visual, done(noteId)]), operationId = 'op-9';
    const viaCommand = applySequenceCommand(doc, sequenceEditorCommand(doc, 'p1', 'sess', editorChangeSetSchema.parse({
      schemaVersion: 1, projectId: 'p1', operationId, baseRevision: sequenceEditorRevision('sess', doc.revision), changes: [], sequence })));
    const viaAdapter = applyNativeAgentEdit(doc, sequence, { operationId });
    expect(sequenceContentBytes(viaCommand)).toBe(sequenceContentBytes(viaAdapter));
    expect(viaCommand.editNotes![0]!.aiRunId).toBe(operationId);
  });
  it('直せない指示は理由つきで open に返せる。AI は「済」を付けられず、一言は省けない', () => {
    const { doc, noteId } = requested();
    const back = applyNativeAgentEdit(doc, edit([{ type: 'set-edit-note-status', noteId, requestId: 'enr-1', version: 1, status: 'open', summary: '候補が 2 つあり特定できません' }]));
    expect(back.editNotes![0]).toMatchObject({ status: 'open', aiSummary: '候補が 2 つあり特定できません' });
    expect(() => nativeEditorEditSchema.parse(edit([{ ...done(noteId), status: 'confirmed' }]))).toThrow();
    expect(() => nativeEditorEditSchema.parse(edit([{ ...done(noteId), summary: '' }]))).toThrow();
  });
});
