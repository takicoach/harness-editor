import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { fixture } from '../core/sequence/fixtures';
import { applySequenceCommand } from '../core/sequence/commands';
import { sendApiError } from './http';
import { handleSequenceApi } from './sequence/api';
import { SequenceService } from './sequence/service';
import { SequenceStore } from './sequence/store';
import { cliTestRequest, startCliTestServer } from './cli/testServer';
import { CLI_COMMANDS } from './cli/commands';

function isEditNotesPart(file: string | undefined): boolean {
  return file !== undefined && win32.basename(file) === 'editNotesServerPart.ts';
}

vi.mock('./startupPart', async load => {
  const actual = await load<typeof import('./startupPart')>();
  return { ...actual, packagedFile: (file: string | undefined) =>
    isEditNotesPart(file) ? { state: 'missing' } : actual.packagedFile(file) };
});

it.each(['/app/src/server/editNotesServerPart.ts', String.raw`C:\app\src\server\editNotesServerPart.ts`])('未同梱を模擬する部品をパス %s から識別する', file => {
  expect(isEditNotesPart(file)).toBe(true);
  expect(isEditNotesPart(file.replace('editNotesServerPart', 'other-editNotesServerPart'))).toBe(false);
});

it('指示の無い版では混在バッチを丸ごと断り、通常編集と保存で元の指示を保持する', async () => {
  const root = await mkdtemp(join(tmpdir(),'notes-off-'));
  const project = join(root,'example');
  await mkdir(project);
  const original = applySequenceCommand(fixture(),{ type:'add-edit-note', text:'保持する', frame:42,
    at:'2026-11-25T00:00:00.000Z', marker:{color:'teal',durationFrames:12} });
  const note = original.editNotes![0]!;
  const storage = new SequenceStore(project);
  storage.save({ document:original, executionId:'initial', expectedSavedRevision:null });
  const sessions = new SequenceService();
  const initial = sessions.open(project);
  const server = createServer((req,res)=>void handleSequenceApi(req,res,new URL(req.url!,'http://localhost'),root,sessions).catch(error=>sendApiError(res,error))).listen(0,'127.0.0.1');
  await once(server,'listening');
  const post = (route:string, body:object) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/sequence/${route}?id=example`,
    { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body) });
  try {
    const owner = { sessionId:initial.sessionId, expectedRevision:original.revision };
    const edit = { type:'set-ducking', patch:{enabled:true,strength:'strong'} };
    const response = await post('command',{...owner,executionId:'mixed',command:{type:'batch',commands:[edit,
      {type:'batch',commands:[{type:'set-edit-note-status',noteId:note.id,status:'confirmed'}]}]}});
    expect(response.status).toBe(404);
    expect(sessions.open(project).document).toEqual(original);
    const accepted = await post('command',{...owner,executionId:'plain',command:edit});
    expect(accepted.status).toBe(200);
    const {document} = await accepted.json() as {document:typeof original};
    expect((await post('save',{...owner,expectedRevision:document.revision,expectedSavedRevision:original.revision,executionId:'save'})).status).toBe(200);
    expect(storage.load()?.document).toMatchObject({editNotes:original.editNotes,markerNoteIds:original.markerNoteIds,editNoteMarkerDetails:original.editNoteMarkerDetails});
  } finally { server.closeAllConnections(); await new Promise<void>(done=>server.close(()=>done())); await rm(root,{recursive:true,force:true}); }
});

it('CLI の直接要求・命令一覧・案内は未同梱に揃い、通常の検証は通る', async () => {
  const cli = await startCliTestServer();
  try {
    const request = cli.requestProject('a');
    expect(CLI_COMMANDS.map(command => command.name)).not.toContain('notes read');
    const missing = await cli.call('notes/read',{args:{requestId:'enr-1'}});
    expect(missing.status).toBe(404);
    expect(missing.json.error.code).toBe('EDIT_NOTES_UNAVAILABLE');
    expect(await cli.call('notes/read/extra')).toMatchObject({ status: 404, json: { error: { code: 'EDIT_NOTES_UNAVAILABLE' } } });
    expect(await cli.call('notes%20read')).toMatchObject({ status: 404, json: { error: { code: 'EDIT_NOTES_UNAVAILABLE' } } });
    expect(await cli.call('notes/other')).toMatchObject({ status: 404, json: { error: { code: 'UNKNOWN_COMMAND' } } });
    expect((await cli.call('agent-context')).json.commands.map((item:{name:string})=>item.name)).not.toContain('notes read');
    expect((await cli.call('context',{args:{request}})).json.tools).not.toContain('harness-editor notes read');
    expect((await cli.call('guide/video')).json.guide).not.toContain('harness-editor notes read');
    expect((await cli.call('video/validate',{args:{sessionId:'window'},input:cliTestRequest('a')})).status).toBe(200);
    const edit = {schemaVersion:1,projectId:'a',operationId:'special',baseRevision:'r1',changes:[],sequence:{documentId:'d1',commands:[
      {type:'set-track-enabled',trackId:'v1',enabled:false},
      {type:'set-edit-note-status',noteId:'n1',requestId:'enr-1',version:1,status:'ai-done',summary:'x'},
    ]}};
    for (const sessionId of ['window',undefined]) {
      const target = sessionId ? {sessionId} : {project:'a'};
      expect(await cli.call('video/validate',{args:target,input:edit})).toMatchObject({ status: 404, json: { error: { code: 'EDIT_NOTES_UNAVAILABLE' } } });
      expect(await cli.call('video/apply',{args:{...target,request},input:edit})).toMatchObject({ status: 404, json: { error: { code: 'EDIT_NOTES_UNAVAILABLE' } } });
    }
    expect(cli.service?.list()).toEqual([]);
  } finally { await cli.close(); }
});
