import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { HttpError } from './http';
import { dropPromptEcho, handleVoiceNotePost, type VoiceNoteDeps } from './voiceNoteApi';
import { VoiceWorkerError } from './voiceWorker';
import { VoiceNoteSlot } from './voiceNoteSlot';

let root: string;
let tmpRoot: string;
let slot: VoiceNoteSlot;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sme-voice-'));
  tmpRoot = join(root, '.sme-upload-tmp');
  slot = new VoiceNoteSlot();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** ffmpeg と同じく LIST チャンクを挟んだ 16kHz mono の wav。amplitude は 0〜1。 */
function wav(seconds: number, amplitude: number): Buffer {
  const samples = Math.round(16000 * seconds), data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) data.writeInt16LE(Math.round(Math.sin(i / 8) * amplitude * 32767), i * 2);
  const list = Buffer.concat([Buffer.from('LIST'), Buffer.from([4, 0, 0, 0]), Buffer.from('INFO')]);
  const fmt = Buffer.alloc(24);
  fmt.write('fmt ', 0); fmt.writeUInt32LE(16, 4); fmt.writeUInt16LE(1, 8); fmt.writeUInt16LE(1, 10);
  fmt.writeUInt32LE(16000, 12); fmt.writeUInt32LE(32000, 16); fmt.writeUInt16LE(2, 20); fmt.writeUInt16LE(16, 22);
  const head = Buffer.alloc(8); head.write('data', 0); head.writeUInt32LE(data.length, 4);
  const body = Buffer.concat([Buffer.from('WAVE'), fmt, list, head, data]);
  const riff = Buffer.alloc(8); riff.write('RIFF', 0); riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}
const WAV_OK = wav(2, 0.3);
const WAV_SHORT = wav(0.1, 0.3);
const WAV_QUIET = wav(5, 0.002); // 約 -57 dBFS の部屋の雑音

function request(body: Buffer, headers: Record<string, string> = {}): IncomingMessage {
  const req = Readable.from(body.length ? [body] : []) as unknown as IncomingMessage;
  (req as { headers: Record<string, string> }).headers = headers;
  return req;
}
function response() {
  const res = new EventEmitter() as EventEmitter & { status: number; body: unknown; writableEnded: boolean };
  res.status = 0; res.body = undefined; res.writableEnded = false;
  Object.assign(res, {
    writeHead(status: number) { res.status = status; return res; },
    end(text: string) { res.body = JSON.parse(text); res.writableEnded = true; },
  });
  return res;
}
interface RunCall { bin: string; args: string[] }
interface TranscribeCall { wav: string; params: Record<string, unknown>; paramsPath?: string }
const PROMPT = 'ゴルフレッスンの解説動画です。ドリル名: ゆる素振り、零式。専門用語: スイング、テークバック、ハンドファースト、クラブ、重心、加速ポイント、当て感、脱力。';
/** ffmpeg 呼び出しは wav を書き、文字化は常駐の代わりに決まった結果を返す偽物。 */
function fakeDeps(over: {
  wav?: Buffer; text?: string; prompt?: string; ffmpegFails?: boolean; transcribeError?: Error; hang?: boolean;
} = {}, calls: RunCall[] = [], transcribed: TranscribeCall[] = []): Partial<VoiceNoteDeps> {
  return {
    slot,
    gate: () => ({ allowed: true }),
    ffmpeg: () => ({ ok: true, bin: 'ffmpeg' }),
    timeoutMs: 5000,
    run: async (bin, args) => {
      calls.push({ bin, args });
      if (over.ffmpegFails) throw new Error('Invalid data found when processing input');
      writeFileSync(args[args.length - 1]!, over.wav ?? WAV_OK);
    },
    transcribe: async (wavPath, params, signal, paramsPath) => {
      transcribed.push({ wav: wavPath, params, paramsPath });
      if (over.hang) {
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => setTimeout(resolve, 20), { once: true }));
        throw signal.reason;
      }
      if (over.transcribeError) throw over.transcribeError;
      return { text: over.text ?? ' 字幕を直してください ', prompt: over.prompt ?? PROMPT };
    },
  };
}
async function post(body: Buffer, deps: Partial<VoiceNoteDeps>, req = request(body)) {
  const res = response();
  try {
    await handleVoiceNotePost(req, res as unknown as ServerResponse, { projectId: 'p1', tmpRoot, paramsPath: join(root, 'transcribe_params.json') }, deps);
    return { status: res.status, body: res.body as Record<string, unknown> };
  } catch (error) {
    if (error instanceof HttpError) return { status: error.status, body: { error: error.message, reason: error.reason } };
    throw error;
  }
}
function leftovers(): string[] {
  return existsSync(tmpRoot) ? readdirSync(tmpRoot).filter((name) => name.startsWith('voice-')) : [];
}

describe('POST /api/voice-note', () => {
  afterEach(() => {
    expect(leftovers()).toEqual([]);
    expect(slot.activeCount()).toBe(0);
  });

  it('converts with fixed arguments and hands the wav to the resident transcriber', async () => {
    const calls: RunCall[] = [], transcribed: TranscribeCall[] = [];
    const result = await post(Buffer.from('webm-bytes'), fakeDeps({}, calls, transcribed));
    expect(result).toEqual({ status: 200, body: { text: '字幕を直してください' } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args).toEqual(expect.arrayContaining(['-nostdin', '-t', '65', '-ac', '1', '-ar', '16000']));
    expect(transcribed[0]!.wav).toBe(calls[0]!.args[calls[0]!.args.length - 1]);
  });

  it('turns off word timestamps on top of the project transcription settings', async () => {
    writeFileSync(join(root, 'transcribe_params.json'), JSON.stringify({ model: 'tiny', word_timestamps: true }));
    const transcribed: TranscribeCall[] = [];
    await post(Buffer.from('x'), fakeDeps({}, [], transcribed));
    expect(transcribed[0]!.params).toEqual({ model: 'tiny', word_timestamps: false });
    // 常駐の文字化を起動する時に、turbo が無ければこの設定のモデルを使う。
    expect(transcribed[0]!.paramsPath).toBe(join(root, 'transcribe_params.json'));
  });

  it('removes the transcription prompt that whisper echoes when it hears almost nothing', async () => {
    const echo = 'ドリル名は、スイング、テークバック、ハンド、クラブ、重心、加速ポイント、当て感、脱力。';
    expect((await post(Buffer.from('x'), fakeDeps({ text: `${echo}${echo}はい` }))).body).toEqual({ text: 'はい' });
    expect((await post(Buffer.from('x'), fakeDeps({ text: echo + echo }))).body).toMatchObject({ reason: 'empty-transcript' });
  });

  it('rejects a declared body over 10MB before reading it', async () => {
    const result = await post(Buffer.from('x'), fakeDeps(), request(Buffer.from('x'), { 'content-length': String(10 * 1024 * 1024 + 1) }));
    expect(result.status).toBe(413);
  });

  it('stops reading a body that grows past 10MB', async () => {
    const result = await post(Buffer.alloc(10 * 1024 * 1024 + 1), fakeDeps());
    expect(result.status).toBe(413);
  });

  it('reports an empty upload and a too-short recording as empty audio', async () => {
    expect((await post(Buffer.alloc(0), fakeDeps())).body.reason).toBe('empty-audio');
    expect((await post(Buffer.from('x'), fakeDeps({ wav: WAV_SHORT }))).body.reason).toBe('empty-audio');
  });

  it('does not hand silence or quiet room noise to whisper (it invents text for them)', async () => {
    const transcribed: TranscribeCall[] = [];
    expect((await post(Buffer.from('x'), fakeDeps({ wav: WAV_QUIET }, [], transcribed))).body.reason).toBe('empty-audio');
    expect((await post(Buffer.from('x'), fakeDeps({ wav: wav(3, 0) }, [], transcribed))).body.reason).toBe('empty-audio');
    expect(transcribed).toEqual([]);
  });

  it('drops the stock phrases whisper invents for silence', async () => {
    expect((await post(Buffer.from('x'), fakeDeps({ text: 'ご視聴ありがとうございました。' }))).body).toMatchObject({ reason: 'empty-transcript' });
    expect((await post(Buffer.from('x'), fakeDeps({ text: '字幕を大きくして。ご視聴ありがとうございました' }))).body).toEqual({ text: '字幕を大きくして。' });
    expect((await post(Buffer.from('x'), fakeDeps({ text: 'ご視聴ありがとうございましたの字幕を消して' }))).body).toEqual({ text: 'ご視聴ありがとうございましたの字幕を消して' });
  });

  it('distinguishes a missing ffmpeg from an unreadable recording', async () => {
    const missing = fakeDeps();
    missing.ffmpeg = () => ({ ok: false, code: 'ffmpeg-not-found', message: 'ffmpeg が見つかりません' });
    expect((await post(Buffer.from('x'), missing)).body.reason).toBe('ffmpeg-missing');
    expect((await post(Buffer.from('x'), fakeDeps({ ffmpegFails: true }))).body).toMatchObject({ reason: 'convert-failed' });
  });

  it('distinguishes a missing python from a missing whisper backend', async () => {
    const reason = async (error: Error) => (await post(Buffer.from('x'), fakeDeps({ transcribeError: error }))).body;
    expect(await reason(new VoiceWorkerError('python-missing', 'Python 3.10 以上の実行環境が見つかりません'))).toMatchObject({ reason: 'python-missing' });
    expect(await reason(new VoiceWorkerError('no-whisper-backend', 'mlx-whisper も openai-whisper も import できません'))).toMatchObject({ reason: 'no-whisper-backend' });
    expect(await reason(new VoiceWorkerError('unknown', 'RuntimeError: x'))).toMatchObject({ reason: 'transcribe-failed', error: 'RuntimeError: x' });
    expect(await reason(new Error('boom'))).toMatchObject({ reason: 'transcribe-failed' });
  });

  it('reports an empty transcript separately', async () => {
    expect((await post(Buffer.from('x'), fakeDeps({ text: '  ' }))).body).toMatchObject({ reason: 'empty-transcript' });
  });

  it('allows only one voice note at a time and respects the heavy-job budget', async () => {
    const held = slot.acquire('other')!;
    expect((await post(Buffer.from('x'), fakeDeps())).body.reason).toBe('voice-busy');
    slot.release(held);
    const busy = fakeDeps();
    busy.gate = () => ({ allowed: false });
    expect((await post(Buffer.from('x'), busy)).body.reason).toBe('heavy-busy');
  });

  it('times out a recording whose upload stalls, and frees the slot for the next note', async () => {
    const stalled = new Readable({ read() {} }) as unknown as IncomingMessage;
    (stalled as unknown as Readable).push(Buffer.from('partial'));
    (stalled as { headers: Record<string, string> }).headers = {};
    const deps = fakeDeps();
    deps.timeoutMs = 50;
    expect(await post(Buffer.alloc(0), deps, stalled)).toMatchObject({ status: 504, body: { reason: 'timeout' } });
    expect(slot.activeCount()).toBe(0);
    expect((await post(Buffer.from('x'), fakeDeps())).status).toBe(200);
  });

  it('times out, waits for the transcriber to stop, then cleans up', async () => {
    const deps = fakeDeps({ hang: true });
    deps.timeoutMs = 20;
    const result = await post(Buffer.from('x'), deps);
    expect(result).toMatchObject({ status: 504, body: { reason: 'timeout' } });
  });

  it('stops the transcriber and cleans up when the client goes away', async () => {
    const req = request(Buffer.from('x'));
    const deps = fakeDeps({ hang: true });
    const transcribe = deps.transcribe!;
    let exited = false;
    deps.transcribe = async (wavPath, params, signal, paramsPath) => {
      setTimeout(() => req.emit('aborted'), 5);
      try { return await transcribe(wavPath, params, signal, paramsPath); } finally { exited = true; }
    };
    const result = await post(Buffer.from('x'), deps, req);
    expect(exited).toBe(true);
    expect(result.body.reason).toBe('aborted');
  });
});

describe('dropPromptEcho', () => {
  it('keeps instructions that mention a few golf terms', () => {
    expect(dropPromptEcho('スイング、テークバック、クラブの字幕を大きくして', PROMPT)).toBe('スイング、テークバック、クラブの字幕を大きくして');
    expect(dropPromptEcho('重心の字幕を消して', PROMPT)).toBe('重心の字幕を消して');
  });
  it('leaves text alone when there is no prompt', () => {
    expect(dropPromptEcho('スイング、テークバック、クラブ、重心', '')).toBe('スイング、テークバック、クラブ、重心');
  });
});

