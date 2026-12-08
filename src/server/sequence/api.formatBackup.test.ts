import { afterEach, beforeEach, expect, it } from 'vitest';
import { chmod, mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { handleApi } from '../plugin';
import { sendApiError } from '../http';
import { labDocument, withMusic, withoutMain } from '../../app/native/trackEditing/__fixtures__/lab';
import { FORMAT3_COPY_NAME } from './formatBackup';
import { SequenceStore } from './store';

let root = '', project = '', server: Server, origin = '';
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'format3-api-')); project = join(root, 'case'); await mkdir(join(project, '.harness'), { recursive: true });
  new SequenceStore(project).save({ expectedSavedRevision: null, executionId: 'seed', document: withoutMain(withMusic(labDocument())) });
  server = createServer((req, res) => { void handleApi(req, res, new URL(req.url!, 'http://localhost'), root).catch(error => { sendApiError(res, error); }); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
  await chmod(join(project, '.harness'), 0o700).catch(() => undefined); await rm(root, { recursive: true, force: true });
});
const post = (route: string, body: unknown) => fetch(`${origin}/api/sequence${route}?id=case`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
async function lockedTrimSession() {
  const session = await (await post('/session', {})).json();
  const sent = await post('/command', { sessionId: session.sessionId, expectedRevision: session.document.revision, executionId: 'trim',
    command: { type: 'ripple-delete', startFrame: 30, endFrame: 60, preserveTrackIds: ['a2'] } });
  expect(sent.status).toBe(200);
  const state = await sent.json();
  expect(state.document?.schemaVersion ?? 3).toBe(3);
  return { sessionId: session.sessionId as string, revision: session.document.revision as number, savedRevision: session.savedRevision as number };
}
it('版 3 の保存の前に写しが出来て、中身は保存前のバイトと一致する', async () => {
  const before = await readFile(join(project, '.harness/project.v2.json'), 'utf8');
  const s = await lockedTrimSession();
  const saved = await post('/save', { sessionId: s.sessionId, executionId: 'save-1', expectedRevision: s.revision + 1, expectedSavedRevision: s.savedRevision });
  expect(saved.status).toBe(200);
  expect(await readFile(join(project, '.harness', FORMAT3_COPY_NAME), 'utf8')).toBe(before);
  expect(JSON.parse(await readFile(join(project, '.harness/project.v2.json'), 'utf8')).document.schemaVersion).toBe(3);
});
it('写しを書けない時は保存を止め、理由を返す。ディスクの文書は版 2 のまま', async () => {
  const before = await readFile(join(project, '.harness/project.v2.json'), 'utf8');
  const s = await lockedTrimSession();
  await chmod(join(project, '.harness'), 0o500);
  const saved = await post('/save', { sessionId: s.sessionId, executionId: 'save-2', expectedRevision: s.revision + 1, expectedSavedRevision: s.savedRevision });
  expect(saved.status).toBeGreaterThanOrEqual(500);
  expect((await saved.json()).error).toContain('保存を止めました');
  expect(await readFile(join(project, '.harness/project.v2.json'), 'utf8')).toBe(before);
});
it('版 3 で保存 → 取り消して版 2 で保存 → やり直して版 3 で保存すると、版 2 で保存した中身が日時つきの写しに残る', async () => {
  const s = await lockedTrimSession();
  const first = await post('/save', { sessionId: s.sessionId, executionId: 'save-a', expectedRevision: s.revision + 1, expectedSavedRevision: s.savedRevision });
  expect(first.status).toBe(200);
  const firstCopy = await readFile(join(project, '.harness', FORMAT3_COPY_NAME), 'utf8');
  let state = await first.json();
  for (const [step, type] of [['undo', 'undo'], ['redo', 'redo']] as const) {
    const sent = await post('/command', { sessionId: s.sessionId, expectedRevision: state.document.revision, executionId: step, command: { type } });
    expect(sent.status).toBe(200);
    state = await sent.json();
    if (type === 'redo') break;
    const saved = await post('/save', { sessionId: s.sessionId, executionId: 'save-b', expectedRevision: state.document.revision, expectedSavedRevision: state.savedRevision });
    expect(saved.status).toBe(200);
    state = await saved.json();
    expect(JSON.parse(await readFile(join(project, '.harness/project.v2.json'), 'utf8')).document.schemaVersion).toBe(2);
  }
  const format2Saved = await readFile(join(project, '.harness/project.v2.json'), 'utf8');
  const last = await post('/save', { sessionId: s.sessionId, executionId: 'save-c', expectedRevision: state.document.revision, expectedSavedRevision: state.savedRevision });
  expect(last.status).toBe(200);
  const dated = (await readdir(join(project, '.harness'))).filter(name => name.includes('before-format3') && name !== FORMAT3_COPY_NAME && !name.startsWith('._'));
  expect(dated).toHaveLength(1);
  expect(dated[0]).toMatch(/^project\.v2\.before-format3\.\d{8}-\d{6}\.json$/);
  expect(await readFile(join(project, '.harness', FORMAT3_COPY_NAME), 'utf8')).toBe(firstCopy);
  expect(await readFile(join(project, '.harness', dated[0]!), 'utf8')).toBe(format2Saved);
});
