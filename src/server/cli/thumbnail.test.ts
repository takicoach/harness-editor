// thumbnail/mcpTools.test.ts（と mcp/thumbnailRegistration.test.ts の begin の照合）の検査を、本物の ThumbnailAgent をつないだ /api/cli の thumbnail の命令で見る。
// CLI には「外からの接続（照合なし）」が無いので、その検査は写さない。
import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SequenceAsset, SequenceDocument } from '../../core/sequence/model';
import { VIDEO_ASSET } from '../../core/thumbnail/fixtures';
import { SequenceStore } from '../sequence/store';
import { ThumbnailAgent } from '../thumbnail/agent';
import { ThumbnailService } from '../thumbnail/service';
import { startCliTestServer, type CliTestServer } from './testServer';

type Json = { [key: string]: any };
const roots: string[] = [];
let cli: CliTestServer | undefined;
afterEach(async () => {
  await cli?.close(); cli = undefined;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
/** 字幕は音声のストリームにしか付けられない（validate.ts の文字起こしの検査）ので、見本の動画に音声を足す。 */
const AV_ASSET: SequenceAsset = { ...VIDEO_ASSET, streams: [...VIDEO_ASSET.streams, { index: 1, kind: 'audio', codec: 'aac', duration: { num: 3, den: 1 }, sampleRate: 48000, channels: 2 }] };
const text = (args: Record<string, unknown>) => Object.fromEntries(Object.entries(args).map(([key, value]) => [key, typeof value === 'number' ? String(value) : value]));

async function connect() {
  const root = mkdtempSync(join(tmpdir(), 'thumb-cli-')); roots.push(root);
  const service = new ThumbnailService(), agent = new ThumbnailAgent({ root: () => root, service });
  for (const projectId of ['a', 'b']) {
    const directory = join(root, projectId); mkdirSync(directory);
    const video: SequenceDocument = { schemaVersion: 2, id: projectId, name: projectId, revision: 0, fps: { num: 30, den: 1 }, resolution: { width: 1920, height: 1080 }, sequenceEndFrame: 30,
      background: '#000000', assets: [AV_ASSET], tracks: [], clips: [], transitions: [], transcripts: [
        { assetId: AV_ASSET.id, streamIndex: 1, words: [{ id: 'w1', text: '飛距離が', start: { num: 1, den: 2 }, end: { num: 3, den: 2 } }, { id: 'w2', text: '伸びる。', start: { num: 3, den: 2 }, end: { num: 5, den: 2 } }] }],
      ducking: { enabled: false, strength: 'mid' } };
    new SequenceStore(directory).save({ expectedSavedRevision: null, executionId: 'v', document: video });
    service.create(directory, `c-${projectId}`);
  }
  const server = await startCliTestServer({ thumbnail: agent, origin: 'http://127.0.0.1:1' });
  cli = server;
  // AI は、頼まれた依頼の番号を書き込みに付けて送る。試験では直前に頼んだ依頼（requestProject）の番号を付ける（照合しない命令では捨てられる）。
  let asked: string | undefined;
  const requestProject = server.requestProject.bind(server);
  server.requestProject = (projectId, mode) => (asked = requestProject(projectId, mode));
  const call = async (path: string, args: Record<string, unknown>, input?: unknown) => {
    const result = await server.call(path, { args: text({ ...(asked === undefined ? {} : { request: asked }), ...args }), ...(input === undefined ? {} : { input }) });
    return { status: result.status, json: result.json as Json };
  };
  return { cli: server, call };
}

describe('thumbnail の命令（本物の ThumbnailAgent）', () => {
  it('thumbnail cutout: 切り抜き「なし」の依頼は OUT_OF_REQUEST、frameId と秒の両方は INVALID_INPUT（どちらも撮らない）', async () => {
    const { cli, call } = await connect();
    cli.requestProject('a', 'thumbnail');
    const no = await call('thumbnail/begin', { projectId: 'a', kind: 'new', cutout: 'no' });
    expect(await call('thumbnail/cutout', { projectId: 'a', requestId: no.json.requestId, frameId: 'f1' })).toMatchObject({ status: 409, json: { error: { code: 'OUT_OF_REQUEST' } } });
    const auto = await call('thumbnail/begin', { projectId: 'a', kind: 'new' });
    expect(await call('thumbnail/cutout', { projectId: 'a', requestId: auto.json.requestId, frameId: 'f1', assetId: AV_ASSET.id, seconds: 1 }))
      .toMatchObject({ status: 409, json: { error: { code: 'INVALID_INPUT' } } });
  });
  it('依頼がまだ無い時は begin を断る', async () => {
    const { call } = await connect();
    expect(await call('thumbnail/begin', { projectId: 'a', kind: 'new' })).toMatchObject({ status: 409, json: { error: { code: 'REQUEST_REQUIRED' } } });
  });
  it('端末から直接の依頼: 依頼の番号が別の案件なら begin を断り、サムネの画面で頼まれた依頼でなければ断る', async () => {
    const { cli, call } = await connect();
    cli.requestProject('b', 'thumbnail');
    expect((await call('thumbnail/begin', { projectId: 'a', kind: 'new' })).json.error.code).toBe('REQUEST_PROJECT_MISMATCH');
    cli.requestProject('a', 'video');
    expect((await call('thumbnail/begin', { projectId: 'a', kind: 'new' })).json.error.code).toBe('REQUEST_MODE_MISMATCH');
    cli.requestProject('a', 'thumbnail');
    expect((await call('thumbnail/begin', { projectId: 'a', kind: 'new' })).json.requestId).toMatch(/^d-/);
  });
  it('A で依頼 → B を開いて端末で答える（B の依頼ができる）→ A への確定は通る。begin 以外は依頼の番号を見ない', async () => {
    const { cli, call } = await connect();
    const forA = cli.requestProject('a', 'thumbnail');
    const { requestId } = (await call('thumbnail/begin', { projectId: 'a', kind: 'new', request: forA })).json;
    cli.requestProject('b', 'thumbnail');
    const read = (await call('thumbnail/read', { projectId: 'a', requestId })).json;
    const applied = await call('thumbnail/apply', { projectId: 'a', requestId, operationId: 'op-1', baseRevision: read.document.revision },
      [{ type: 'add-layer', pageId: 'new', layer: { id: 't1', content: { kind: 'text', text: '飛ぶ' } } }]);
    expect(applied.json.status).toBe('saved');
    expect((await call('thumbnail/apply', { projectId: 'b', requestId, operationId: 'op-2', baseRevision: 0 }, [])).json.error.code).toBe('NOT_FOUND');
  });
  it('失敗は code・message・recovery を返す（知らない依頼番号は NOT_FOUND）', async () => {
    const { call } = await connect();
    const result = await call('thumbnail/runs', { projectId: 'a', requestId: 'inst-999' });
    expect(result.status).toBe(409);
    expect(result.json.error).toEqual({ code: 'NOT_FOUND', message: expect.any(String), recovery: expect.stringContaining('依頼番号') });
  });
});
