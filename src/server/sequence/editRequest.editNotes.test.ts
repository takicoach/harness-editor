import { describe, expect, it } from 'vitest';
import { editRequest } from './editRequest';

const AT = '2026-10-16T01:02:03.000Z';
const body = (command: Record<string, unknown>) => ({ sessionId: 's1', expectedRevision: 0, executionId: 'e1', command });
describe('/command の指示の命令', () => {
  it('accepts optional marker details and rejects malformed lengths', () => {
    const command={type:'add-edit-note',text:'x',frame:0,at:AT,marker:{color:'teal',durationFrames:12,comment:'memo'}};
    expect(editRequest(body(command)).command).toEqual(command);
    expect(()=>editRequest(body({...command,marker:{durationFrames:-1}}))).toThrow('マーカーの設定が不正');
  });
  it('画面の命令（追加・書き直し・削除・済・未対応に戻す）は通す', () => {
    for (const command of [{ type: 'add-edit-note', text: 'x', frame: 0, at: AT }, { type: 'update-edit-note', noteId: 'note-1', text: 'y', at: AT },
      { type: 'remove-edit-note', noteId: 'note-1' }, { type: 'set-edit-note-status', noteId: 'note-1', status: 'confirmed' },
      { type: 'set-edit-note-status', noteId: 'note-1', status: 'open' }])
      expect(editRequest(body(command)).command).toEqual(command);
  });
  it('依頼中・AI 対応済みへの変更と、依頼 ID・版・一言の付いた命令は画面から受けない', () => {
    expect(() => editRequest(body({ type: 'set-edit-note-status', noteId: 'note-1', status: 'requested' }))).toThrow('画面から変えられるのは');
    expect(() => editRequest(body({ type: 'set-edit-note-status', noteId: 'note-1', status: 'ai-done' }))).toThrow('画面から変えられるのは');
    expect(() => editRequest(body({ type: 'set-edit-note-status', noteId: 'note-1', status: 'open', requestId: 'enr-1' }))).toThrow('未対応の項目');
    expect(() => editRequest(body({ type: 'add-edit-note', text: 'x', frame: 0, at: AT, anchor: {} }))).toThrow('未対応の項目');
    expect(() => editRequest(body({ type: 'remove-edit-note', noteId: '../x' }))).toThrow('要求のIDが不正です');
  });
});
