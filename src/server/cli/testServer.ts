/**
 * harness-editor コマンドの受け口（/api/cli）を、試験の中で本物の HTTP で叩くための補助。
 * 本物の EditorAgentService・AiFocusRegistry・依頼の台帳・受け箱を使う。スライドとサムネのエージェントは差し替えられる。
 * 試験専用（製品のコードからは使わない）。作りは api.test.ts の beforeEach と call に合わせてある。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiScreen } from '../../shared/aiFocus';
import { AiFocusRegistry } from '../aiFocus';
import { AiRequestLedger } from '../aiRequests';
import { EditorAgentService } from '../editorAgentService';
import { EditorOperationStore } from '../editorOperationStore';
import { createInstructionInbox, type InstructionInbox } from '../instructionInbox';
import { CLI_TOKEN_HEADER, handleCliApi, noteCliSeen, resetCliSeen } from './api';
import { CLI_COMMANDS, type CliContext } from './commands';

export const CLI_TEST_TOKEN = 'a'.repeat(64);
export const cliTestScreen = (projectId: string, mode: AiScreen['mode'] = 'video'): AiScreen =>
  ({ projectId, projectName: `名前-${projectId}`, mode, target: null, playheadSec: null, selection: [], materials: '' });
/** 編集画面 window の見本。案件 a・版 r1・字幕 1 つ。 */
export const CLI_TEST_SNAPSHOT = { status: 'ready', projectId: 'a', revision: 'r1', dirty: false, saving: false, humanBusy: false,
  elements: [{ id: 'caption', text: 'before', sourceFrameRange: { start: 0, end: 90 } }] };
/** 字幕 caption を書き換える編集案。operationId は毎回変わる。 */
export const cliTestRequest = (projectId: string) => ({ schemaVersion: 1, projectId, operationId: `op-${projectId}-${Math.random().toString(36).slice(2)}`, baseRevision: 'r1',
  changes: [{ type: 'set_telop_text', elementId: 'caption', before: 'before', after: 'after', sourceFrameRange: { start: 0, end: 90 } }] });

/** 差し替えなかったエージェントは、呼ばれたら落ちる（試験が想定外の命令を叩いたと分かるように）。 */
function missingAgent(name: string): never {
  return new Proxy({}, { get: (_target, key) => () => { throw new Error(`${name}.${String(key)} はこの試験で用意していません`); } }) as never;
}

export interface CliTestServerOptions {
  slides?: CliContext['slides'];
  thumbnail?: CliContext['thumbnail'];
  style?: CliContext['style'];
  paidPlugins?: CliContext['paidPlugins'];
  documents?: CliContext['documents'];
  readNotesDocument?: CliContext['readNotesDocument'];
  /** 編集画面 window の見本を変える。null は heartbeat を送らない（画面なし）。 */
  snapshot?: Record<string, unknown> | null;
  origin?: string;
}

export interface CliTestServer {
  base: string;
  directory: string;
  focus: AiFocusRegistry;
  /** 依頼の台帳（端末の世代 terminal-1 を始めてある）。 */
  requests: AiRequestLedger;
  inbox: InstructionInbox;
  /** 試験の途中で差し替え・外す（undefined にする）ことがあるので、要求のたびに今の値を読む。 */
  service: EditorAgentService | undefined;
  call(path: string, body?: { args?: Record<string, unknown>; input?: unknown }, token?: string | null): Promise<{ status: number; json: Record<string, any> }>;
  /** 利用者が案件 projectId のモード mode で AI タブを開き、依頼を送った（送信のフックで番号を渡した）状態にする。依頼の番号を返す。 */
  requestProject(projectId: string, mode?: AiScreen['mode']): string;
  close(): Promise<void>;
}

export async function startCliTestServer(options: CliTestServerOptions = {}): Promise<CliTestServer> {
  const directory = mkdtempSync(join(tmpdir(), 'he-cli-test-'));
  const handle = {
    directory,
    focus: new AiFocusRegistry(() => 1000, 15000),
    requests: new AiRequestLedger(() => 1000),
    inbox: createInstructionInbox(),
    service: new EditorAgentService(new EditorOperationStore(join(directory, 'runs.json'), 'instance-a'), () => {}) as EditorAgentService | undefined,
  };
  // 合言葉 CLI_TEST_TOKEN の端末（terminal-1）の起動の世代。
  handle.requests.startGeneration('terminal-1');
  const snapshot = options.snapshot === undefined ? CLI_TEST_SNAPSHOT : options.snapshot;
  if (snapshot) handle.service!.heartbeat({ sessionId: 'window', sessionKey: 's'.repeat(32), sequence: 1, snapshot });
  resetCliSeen();
  const slides = options.slides ?? missingAgent('slides'), thumbnail = options.thumbnail ?? missingAgent('thumbnail'), style = options.style ?? missingAgent('style');
  const server = createServer((req, res) => {
    void handleCliApi(req, res, { commands: CLI_COMMANDS, verifyToken: token => (token === CLI_TEST_TOKEN ? 'terminal-1' : null), noteSeen: () => noteCliSeen(5000),
      context: { focus: handle.focus, requests: handle.requests, inbox: handle.inbox, get editor() { return handle.service; }, documents: options.documents ?? (async () => []),
        readNotesDocument: options.readNotesDocument ?? (() => null), slides, thumbnail, style, paidPlugins: options.paidPlugins,
        origin: options.origin ?? 'http://origin.test', signal: new AbortController().signal } })
      .then(handled => { if (!handled) { res.writeHead(404); res.end(); } });
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing port');
  const base = `http://127.0.0.1:${address.port}`;
  let claimSeq = 0;
  return Object.assign(handle, {
    base,
    async call(path: string, body: { args?: Record<string, unknown>; input?: unknown } = {}, token: string | null = CLI_TEST_TOKEN) {
      const response = await fetch(`${base}/api/cli/${path}`, { method: 'POST',
        headers: { 'content-type': 'application/json', ...(token === null ? {} : { [CLI_TOKEN_HEADER]: token }) }, body: JSON.stringify(body) });
      return { status: response.status, json: await response.json() as Record<string, any> };
    },
    requestProject(projectId: string, mode: AiScreen['mode'] = 'video') {
      claimSeq += 1;
      handle.focus.claim({ pageId: 'page-0001', seq: claimSeq, screen: cliTestScreen(projectId, mode) });
      handle.focus.noteSubmit();
      return handle.requests.create({ projectId, projectName: `名前-${projectId}`, mode, source: 'terminal', handed: true }).id;
    },
    async close() {
      await new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); });
      rmSync(directory, { recursive: true, force: true });
    },
  });
}
