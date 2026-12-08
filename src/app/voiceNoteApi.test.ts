import { afterEach, expect, it, vi } from 'vitest';
import { postVoiceNote, VoiceNoteError } from './voiceNoteApi';

afterEach(() => vi.unstubAllGlobals());
const reply = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
async function code(promise: Promise<unknown>): Promise<string> {
  try { await promise; return 'resolved'; } catch (error) { return error instanceof VoiceNoteError ? error.code : String(error); }
}

it('posts the recording as the body with its type and returns the text', async () => {
  const fetch = reply(200, { text: '字幕を直す' });
  vi.stubGlobal('fetch', fetch);
  const audio = new Blob(['x'], { type: 'audio/webm' });
  expect(await postVoiceNote(audio, new AbortController().signal)).toBe('字幕を直す');
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe('/api/voice-note');
  expect(init).toMatchObject({ method: 'POST', body: audio, headers: { 'Content-Type': 'audio/webm' } });
});

it('maps server failures to stable codes', async () => {
  vi.stubGlobal('fetch', reply(413, { error: '上限' }));
  expect(await code(postVoiceNote(new Blob(['x']), new AbortController().signal))).toBe('too-large');
  vi.stubGlobal('fetch', reply(409, { error: '進行中', reason: 'voice-busy' }));
  expect(await code(postVoiceNote(new Blob(['x']), new AbortController().signal))).toBe('voice-busy');
  vi.stubGlobal('fetch', reply(500, { error: '?', reason: 'something-new' }));
  expect(await code(postVoiceNote(new Blob(['x']), new AbortController().signal))).toBe('transcribe-failed');
});

it('reports an unreachable server as network, but keeps an abort as an abort', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
  expect(await code(postVoiceNote(new Blob(['x']), new AbortController().signal))).toBe('network');
  const controller = new AbortController();
  vi.stubGlobal('fetch', vi.fn(async () => { controller.abort(); throw new DOMException('aborted', 'AbortError'); }));
  expect(await code(postVoiceNote(new Blob(['x']), controller.signal))).toContain('AbortError');
});
