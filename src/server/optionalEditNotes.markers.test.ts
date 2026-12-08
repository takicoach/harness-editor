import { describe, expect, it, vi } from 'vitest';

// 編集指示の部品が無い版（OSS）。startPart が「無い」を返す。
vi.mock('./startupPart', () => ({
  packagedFile: (file: string) => file,
  partHasFunctions: () => true,
  startPart: async () => ({ state: 'missing' }),
  partFailure: (_part: unknown, message: string, code: string) => Object.assign(new Error(message), { code }),
}));

const { requireEditNotesFor, requireEditNotesForScreen } = await import('./optionalEditNotes');
const marker = { type: 'add-edit-note', text: '山場', frame: 30, at: '2026-11-29T00:00:00.000Z', marker: {} };

describe('マーカーの印は編集指示の部品が無くても画面から付けられる（持ち主の決定: 印だけ無料・2026-11-29）', () => {
  it('画面の命令の口は、付ける・名前を変える・消す（束の中も）を通す', () => {
    expect(() => requireEditNotesForScreen([marker])).not.toThrow();
    const markers = () => ['n1'];
    expect(() => requireEditNotesForScreen([{ type: 'update-edit-note', noteId: 'n1', text: '山', marker: {} }], markers)).not.toThrow();
    expect(() => requireEditNotesForScreen([{ type: 'batch', commands: [{ type: 'remove-edit-note', noteId: 'n1' }] }], markers)).not.toThrow();
  });
  it('名前を変える・消すは、対象が印の時だけ通す（印でない編集指示は部品が要る）', () => {
    const markers = () => ['n1'];
    for (const command of [{ type: 'update-edit-note', noteId: 'n2', text: 'x' }, { type: 'batch', commands: [{ type: 'remove-edit-note', noteId: 'n2' }] }])
      expect(() => requireEditNotesForScreen([command], markers)).toThrow(expect.objectContaining({ code: 'EDIT_NOTES_UNAVAILABLE' }));
    expect(() => requireEditNotesForScreen([{ type: 'remove-edit-note', noteId: 'n1' }])).toThrow(expect.objectContaining({ code: 'EDIT_NOTES_UNAVAILABLE' }));
  });
  it('marker の無いメモ（ただの編集指示）は、画面の口でも部品が要る', () => {
    const { marker: _marker, ...plain } = marker;
    expect(() => requireEditNotesForScreen([plain])).toThrow(expect.objectContaining({ code: 'EDIT_NOTES_UNAVAILABLE' }));
    expect(() => requireEditNotesForScreen([{ type: 'batch', commands: [plain] }])).toThrow(expect.objectContaining({ code: 'EDIT_NOTES_UNAVAILABLE' }));
  });
  it('編集指示の状態を変える命令は、画面の口でも部品が要る', () => {
    expect(() => requireEditNotesForScreen([{ type: 'set-edit-note-status', noteId: 'n1', status: 'done' }])).toThrow(expect.objectContaining({ code: 'EDIT_NOTES_UNAVAILABLE' }));
  });
  it('CLI・AI の口はマーカーの命令も今までどおり断る', () => {
    expect(() => requireEditNotesFor([marker])).toThrow(expect.objectContaining({ code: 'EDIT_NOTES_UNAVAILABLE' }));
  });
});
