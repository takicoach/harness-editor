// /api/voice-note の配線（メソッド・ID の検査と、処理本体へ渡す一時フォルダ・設定の場所）。
// 処理本体は voiceNoteApi.test.ts、実音声の通しは Task 6 の実機確認で見る。
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const calls = vi.hoisted(() => [] as Array<{ projectId: string; tmpRoot: string; paramsPath: string }>);
vi.mock('./voiceNoteApi', () => ({
  handleVoiceNotePost: async (_req: IncomingMessage, res: ServerResponse, input: { projectId: string; tmpRoot: string; paramsPath: string }) => {
    calls.push(input);
    res.writeHead(200);
    res.end(JSON.stringify({ text: 'ok' }));
  },
}));
const warmed = vi.hoisted(() => ({ count: 0, running: false, heavyAllowed: true, paramsPath: '' as string | undefined }));
vi.mock('./voiceWorker', () => ({ voiceWorker: {
  warm: (paramsPath?: string) => { warmed.count++; warmed.paramsPath = paramsPath; }, stop: async () => undefined, isRunning: () => warmed.running, isLoading: () => false,
} }));
vi.mock('./systemLoad', async (load) => ({
  ...(await load<typeof import('./systemLoad')>()),
  heavyJobGate: () => ({ allowed: warmed.heavyAllowed }),
}));
const { handleApi } = await import('./plugin');
const { HttpError } = await import('./http');

const SAMPLE = join(dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'sample-project');
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sme-voice-route-'));
  cpSync(SAMPLE, join(root, 'proj'), { recursive: true });
  calls.length = 0;
  warmed.count = 0;
  warmed.running = false;
  warmed.heavyAllowed = true;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function call(method: string, path: string): Promise<{ status: number; body: unknown }> {
  let status = 0, body: unknown;
  const res = { writeHead(s: number) { status = s; return this; }, end(text?: string) { body = text ? JSON.parse(text) : undefined; } } as unknown as ServerResponse;
  const req = { method, headers: {}, url: path, async *[Symbol.asyncIterator]() {} } as unknown as IncomingMessage;
  try { await handleApi(req, res, new URL(`http://localhost${path}`), root); }
  catch (error) { if (error instanceof HttpError) return { status: error.status, body: { error: error.message } }; throw error; }
  return { status, body };
}

it('passes the project to the voice note handler with the shared upload folder and settings', async () => {
  expect(await call('POST', '/api/voice-note?id=proj')).toEqual({ status: 200, body: { text: 'ok' } });
  expect(calls).toEqual([{ projectId: 'proj', tmpRoot: join(root, '.sme-upload-tmp'), paramsPath: join(root, 'transcribe_params.json') }]);
});

it('accepts only POST', async () => {
  expect((await call('GET', '/api/voice-note?id=proj')).status).toBe(405);
});

it('accepts a note without a project, because the AI terminal is shared across projects', async () => {
  expect((await call('POST', '/api/voice-note')).status).toBe(200);
  expect(calls).toEqual([{ projectId: '', tmpRoot: join(root, '.sme-upload-tmp'), paramsPath: join(root, 'transcribe_params.json') }]);
});

it('rejects an escaping project id before reading the recording', async () => {
  expect((await call('POST', '/api/voice-note?id=..%2Fescape')).status).toBe(400);
  expect(calls).toEqual([]);
});

it('starts loading the transcriber when recording begins, without touching a recording', async () => {
  expect(await call('POST', '/api/voice-note/warm')).toEqual({ status: 202, body: { warming: true } });
  expect(warmed.count).toBe(1);
  expect(warmed.paramsPath).toBe(join(root, 'transcribe_params.json'));
  expect(calls).toEqual([]);
  expect((await call('GET', '/api/voice-note/warm')).status).toBe(405);
});

it('does not start loading while heavy jobs are at the limit, unless it is already loaded', async () => {
  warmed.heavyAllowed = false;
  expect(await call('POST', '/api/voice-note/warm')).toEqual({ status: 202, body: { warming: false } });
  expect(warmed.count).toBe(0);
  warmed.running = true;
  expect(await call('POST', '/api/voice-note/warm')).toEqual({ status: 202, body: { warming: true } });
  expect(warmed.count).toBe(1);
});

