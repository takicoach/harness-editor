// mcp/notesTools.test.ts の道具経由の 2 件を、/api/cli の notes read で見る。
import { afterEach, describe, expect, it } from 'vitest';
import { applySequenceCommand } from '../../core/sequence/commands';
import { fixture } from '../../core/sequence/fixtures';
import type { SequenceDocument } from '../../core/sequence/model';
import { EDITOR_REQUEST_WORKFLOW, VIDEO_TARGET_GUIDE, STYLE_RESTYLE_GUIDE } from '../../shared/agentPrompts';
import { CLI_HOWTO } from '../../shared/cliGuide';
import { EDIT_NOTES_WORKFLOW } from '../editNoteRequests';
import { startCliTestServer, type CliTestServer } from './testServer';

const AT = '2026-10-16T01:02:03.000Z';
/** editNotesRead.test.ts と同じ見本: 指示 3 つのうち 2 つを依頼 enr-1 に入れる。 */
function project(): SequenceDocument {
  let doc = fixture(); doc.main = { videoTrackId: 'v1' };
  for (const frame of [120, 45, 200]) doc = applySequenceCommand(doc, { type: 'add-edit-note', text: `指示 ${frame}`, frame, at: AT });
  for (const note of doc.editNotes!.filter(note => note.frame !== 200))
    doc = applySequenceCommand(doc, { type: 'set-edit-note-status', noteId: note.id, status: 'requested', requestId: 'enr-1', version: 1 });
  return doc;
}
let cli: CliTestServer | undefined;
afterEach(async () => { await cli?.close(); cli = undefined; });

describe('notes read', () => {
  it('同梱時は従来の位置・説明・引数で命令一覧に載る', async () => {
    cli = await startCliTestServer();
    const list = (await cli.call('agent-context')).json.commands as { name: string }[];
    const index = list.findIndex(command => command.name === 'notes read');
    expect(list.slice(index - 1, index + 2).map(command => command.name)).toEqual(['video import-cancel', 'notes read', 'report']);
    expect(list[index]).toEqual({ name: 'notes read', summary: '編集指示の依頼を読む', access: 'read', options: [
      { name: 'requestId', type: 'string', help: '依頼文の「編集指示の依頼 enr-…」の ID' },
      { name: 'projectId', type: 'string', help: '案件の ID' },
    ] });
  });
  it('同梱時は従来の動画案内と context の位置で編集指示を案内する', async () => {
    cli = await startCliTestServer();
    const request = cli.requestProject('p1');
    expect((await cli.call('guide/video')).json.guide).toBe(CLI_HOWTO + VIDEO_TARGET_GUIDE + EDITOR_REQUEST_WORKFLOW + STYLE_RESTYLE_GUIDE + EDIT_NOTES_WORKFLOW);
    const context = (await cli.call('context', { args: { request } })).json;
    expect(context.tools.slice(-4)).toEqual(['harness-editor notes read', 'harness-editor context', 'harness-editor guide', 'harness-editor report']);
  });
  it('失敗は理由の名前（code）と文を返す', async () => {
    cli = await startCliTestServer({ readNotesDocument: () => project() });
    cli.requestProject('p1');
    const result = await cli.call('notes/read', { args: { requestId: 'enr-9' } });
    expect(result.status).toBe(409);
    expect(result.json.error).toMatchObject({ code: 'EDIT_NOTES_REQUEST_NOT_FOUND', message: expect.stringContaining('enr-9') });
  });
  it('命令として呼べ、依頼した時点の案件の文書から指示を返す', async () => {
    const asked: string[] = [];
    cli = await startCliTestServer({ readNotesDocument: id => { asked.push(id); return project(); } });
    cli.requestProject('p1');
    const result = await cli.call('notes/read', { args: { requestId: 'enr-1' } });
    expect(result.status).toBe(200);
    expect(result.json.notes).toHaveLength(2);
    expect(asked).toEqual(['p1']);
  });
});
