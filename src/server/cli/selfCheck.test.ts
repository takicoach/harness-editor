import { createServer, type Server } from 'node:http';
import { dirname, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AiFocusRegistry } from '../aiFocus';
import { createInstructionInbox } from '../instructionInbox';
import { cliLastSeen, handleCliApi, noteCliSeen, resetCliSeen } from './api';
import { CLI_COMMANDS, type CliContext } from './commands';
import { cliSelfCheck, resetCliSelfCheck, runCliSelfCheck, selfCheckSpawnOptions } from './selfCheck';

const TOKEN = 'c'.repeat(64);
let server: Server, base: string;
/** 端末に渡すのと同じ形の環境（harness-editor の置き場と node の置き場が PATH にある）。 */
const env = (over: Record<string, string> = {}) => ({ PATH: `${resolve('src/cli/bin')}:${dirname(process.execPath)}:/usr/bin:/bin`, HARNESS_EDITOR_URL: base, HARNESS_EDITOR_TOKEN: TOKEN, ...over });

beforeEach(async () => {
  resetCliSeen(); resetCliSelfCheck();
  const context = { focus: new AiFocusRegistry(() => 1000, 15000), inbox: createInstructionInbox(), editor: undefined, documents: async () => [], readNotesDocument: () => null,
    origin: 'http://origin.test', signal: new AbortController().signal } as unknown as CliContext;
  server = createServer((req, res) => { void handleCliApi(req, res, { commands: CLI_COMMANDS, verifyToken: token => (token === TOKEN ? 'terminal-1' : null), noteSeen: () => noteCliSeen(), context }); });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing port');
  base = `http://127.0.0.1:${address.port}`;
});
afterEach(async () => { await new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }); resetCliSelfCheck(); });

describe('端末を開いた直後の試し打ち', () => {
  it('実物の harness-editor が通れば ok。AI が呼んだ事にはしない', async () => {
    await runCliSelfCheck('terminal-1', env());
    expect(cliSelfCheck()).toEqual({ sessionId: 'terminal-1', state: 'ok', message: null });
    expect(cliLastSeen()).toBeNull();
  });

  it('PATH に harness-editor が無ければ failed で、理由が入る', async () => {
    await runCliSelfCheck('terminal-1', env({ PATH: '/usr/bin:/bin' }));
    expect(cliSelfCheck()).toMatchObject({ state: 'failed' });
    expect(cliSelfCheck()!.message!.length).toBeGreaterThan(0);
  });

  it('合言葉が違えば failed で、断られた理由が入る', async () => {
    await runCliSelfCheck('terminal-1', env({ HARNESS_EDITOR_TOKEN: 'd'.repeat(64) }));
    expect(cliSelfCheck()).toMatchObject({ state: 'failed' });
    expect(cliSelfCheck()!.message).toContain('TOKEN_REQUIRED');
  });

  it('流している間は pending。待っている間に別の端末が開かれたら、古い結果で上書きしない', async () => {
    let finishOld: (value: { code: number; output: string }) => void = () => {};
    const old = runCliSelfCheck('terminal-old', {}, () => new Promise(done => { finishOld = done; }));
    expect(cliSelfCheck()).toEqual({ sessionId: 'terminal-old', state: 'pending', message: null });
    await runCliSelfCheck('terminal-new', {}, async () => ({ code: 0, output: '' }));
    finishOld({ code: 1, output: '古い端末の失敗' });
    await old;
    expect(cliSelfCheck()).toEqual({ sessionId: 'terminal-new', state: 'ok', message: null });
  });

  it('試し打ちの実行が投げても failed にする（投げない）', async () => {
    await runCliSelfCheck('terminal-1', {}, async () => { throw new Error('起動できない'); });
    expect(cliSelfCheck()).toEqual({ sessionId: 'terminal-1', state: 'failed', message: '起動できない' });
  });
  it('Windows では .cmd を起動できるよう、コマンドの解釈役を通す（Mac・Linux では通さない）', () => {
    expect(selfCheckSpawnOptions('win32')).toEqual({ shell: true });
    expect(selfCheckSpawnOptions('darwin')).toEqual({ shell: false });
    expect(selfCheckSpawnOptions('linux')).toEqual({ shell: false });
  });
});
