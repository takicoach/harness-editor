// 常駐の文字化（voiceWorker.ts）を、transcribe.py --serve と同じ受け答えをする偽の Node スクリプトで確かめる。
// 本物の whisper は scripts/transcribe.test.ts の --serve --mock-backend と実機確認で見る。
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VoiceWorker, VoiceWorkerError } from './voiceWorker';

const FAKE = `
const mode = process.argv[2];
if (mode === 'no-backend') { console.log(JSON.stringify({ phase: 'failed', error: { code: 'no-whisper-backend', message: 'whisper が無い' } })); process.exit(1); }
if (mode !== 'never-ready') console.log(JSON.stringify({ phase: 'ready' }));
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line);
  if (request.wav === 'hang') return;
  if (request.wav === 'crash') { process.stderr.write('Traceback: boom\\n'); process.exit(3); }
  if (request.wav === 'bad') { console.log(JSON.stringify({ id: request.id, error: { code: 'unknown', message: 'RuntimeError: bad' } })); return; }
  console.log(JSON.stringify({ id: request.id, text: process.pid + ':' + request.wav, prompt: String(request.params.initial_prompt ?? '') }));
});
`;

let dir: string;
let workers: VoiceWorker[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sme-voice-worker-'));
  writeFileSync(join(dir, 'fake.cjs'), FAKE);
  workers = [];
});
afterEach(async () => {
  await Promise.all(workers.map((worker) => worker.stop()));
  rmSync(dir, { recursive: true, force: true });
});

function worker(mode = 'ok', over: { idleMs?: number; readyTimeoutMs?: number; commandError?: Error } = {}): VoiceWorker {
  const created = new VoiceWorker({
    async command() {
      if (over.commandError) throw over.commandError;
      return { bin: process.execPath, args: [join(dir, 'fake.cjs'), mode] };
    },
    idleMs: over.idleMs ?? 60_000,
    readyTimeoutMs: over.readyTimeoutMs ?? 10_000,
  });
  workers.push(created);
  return created;
}
const signal = () => new AbortController().signal;
const pidOf = (text: string) => Number(text.split(':')[0]);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it('loads once and answers later notes from the same process', async () => {
  const voice = worker();
  const first = await voice.transcribe('a.wav', { initial_prompt: 'ゴルフ' }, signal());
  const second = await voice.transcribe('b.wav', {}, signal());
  expect(first).toEqual({ text: `${pidOf(first.text)}:a.wav`, prompt: 'ゴルフ' });
  expect(pidOf(second.text)).toBe(pidOf(first.text));
});

it('reports loading only until the model is ready', async () => {
  const voice = worker();
  expect(voice.isLoading()).toBe(false);
  voice.warm();
  expect(voice.isLoading()).toBe(true);
  await voice.transcribe('a.wav', {}, signal());
  expect(voice.isLoading()).toBe(false);
  expect(voice.isRunning()).toBe(true);
});

it('starts ahead of the first note when warmed', async () => {
  const voice = worker();
  expect(voice.isRunning()).toBe(false);
  voice.warm();
  expect(voice.isRunning()).toBe(true);
  expect((await voice.transcribe('a.wav', {}, signal())).text).toMatch(/:a\.wav$/);
});

it('gives the memory back after it sits unused, and starts again on the next note', async () => {
  const voice = worker('ok', { idleMs: 50 });
  const pid = pidOf((await voice.transcribe('a.wav', {}, signal())).text);
  await wait(400);
  expect(voice.isRunning()).toBe(false);
  expect(alive(pid)).toBe(false);
  expect(pidOf((await voice.transcribe('b.wav', {}, signal())).text)).not.toBe(pid);
});

it('stops the process and waits for it to exit when a note is abandoned', async () => {
  const voice = worker();
  const pid = pidOf((await voice.transcribe('a.wav', {}, signal())).text);
  const controller = new AbortController();
  const pending = voice.transcribe('hang', {}, controller.signal);
  setTimeout(() => controller.abort(new Error('closed')), 20);
  await expect(pending).rejects.toThrow('closed');
  expect(alive(pid)).toBe(false);
  expect(voice.isRunning()).toBe(false);
});

it('stops waiting, but keeps loading for the next note, when abandoned during start-up', async () => {
  const voice = worker();
  const controller = new AbortController();
  controller.abort(new Error('closed'));
  await expect(voice.transcribe('a.wav', {}, controller.signal)).rejects.toThrow('closed');
  const late = new AbortController();
  const pending = voice.transcribe('a.wav', {}, late.signal);
  late.abort(new Error('closed again'));
  await expect(pending).rejects.toThrow('closed again');
  expect(voice.isRunning()).toBe(true);
  expect((await voice.transcribe('b.wav', {}, signal())).text).toMatch(/:b\.wav$/);
});

it('fails the waiting note when the process dies, then starts a fresh one', async () => {
  const voice = worker();
  const pid = pidOf((await voice.transcribe('a.wav', {}, signal())).text);
  await expect(voice.transcribe('crash', {}, signal())).rejects.toMatchObject({ code: 'transcribe-failed', message: 'Traceback: boom' });
  expect(pidOf((await voice.transcribe('b.wav', {}, signal())).text)).not.toBe(pid);
});

it('keeps the process when only one note fails', async () => {
  const voice = worker();
  const pid = pidOf((await voice.transcribe('a.wav', {}, signal())).text);
  await expect(voice.transcribe('bad', {}, signal())).rejects.toMatchObject({ code: 'transcribe-failed', message: 'RuntimeError: bad' });
  expect(pidOf((await voice.transcribe('b.wav', {}, signal())).text)).toBe(pid);
});

it('passes on why it could not start', async () => {
  await expect(worker('no-backend').transcribe('a.wav', {}, signal())).rejects.toMatchObject({ code: 'no-whisper-backend' });
  const noPython = worker('ok', { commandError: new VoiceWorkerError('python-missing', 'Python が見つかりません') });
  await expect(noPython.transcribe('a.wav', {}, signal())).rejects.toMatchObject({ code: 'python-missing' });
  expect(noPython.isRunning()).toBe(false);
});

it('hands the transcription settings to the process it starts', async () => {
  const seen: Array<string | undefined> = [];
  const voice = new VoiceWorker({
    async command(_signal, paramsPath) { seen.push(paramsPath); return { bin: process.execPath, args: [join(dir, 'fake.cjs'), 'ok'] }; },
    idleMs: 60_000, readyTimeoutMs: 10_000,
  });
  workers.push(voice);
  voice.warm('/root/transcribe_params.json');
  await voice.transcribe('a.wav', {}, signal(), '/other/transcribe_params.json');
  expect(seen).toEqual(['/root/transcribe_params.json']); // 起動済みのプロセスはそのまま使う
});

it('forgets the remembered command after a failed start', async () => {
  let failures = 0;
  const voice = new VoiceWorker({
    async command() { return { bin: process.execPath, args: [join(dir, 'fake.cjs'), 'no-backend'] }; },
    onStartFailed: () => { failures++; },
    idleMs: 60_000, readyTimeoutMs: 10_000,
  });
  workers.push(voice);
  await expect(voice.transcribe('a.wav', {}, signal())).rejects.toMatchObject({ code: 'no-whisper-backend' });
  expect(failures).toBe(1);
});

it('gives up on a start-up that never finishes', async () => {
  const voice = worker('never-ready', { readyTimeoutMs: 100 });
  await expect(voice.transcribe('a.wav', {}, signal())).rejects.toMatchObject({ code: 'timeout' });
  await wait(50);
  expect(voice.isRunning()).toBe(false);
});

it('stops on request and waits for the exit', async () => {
  const voice = worker();
  const pid = pidOf((await voice.transcribe('a.wav', {}, signal())).text);
  await voice.stop();
  expect(alive(pid)).toBe(false);
  expect(voice.isRunning()).toBe(false);
});
