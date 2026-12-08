// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceNoteButton } from './VoiceNoteButton';

const state = vi.hoisted(() => ({ voice: vi.fn(), warm: vi.fn() }));
vi.mock('../voiceNoteApi', async (original) => ({
  ...(await original<typeof import('../voiceNoteApi')>()),
  postVoiceNote: (...args: unknown[]) => state.voice(...args),
  warmVoiceNote: () => state.warm(),
}));

class FakeTrack { stopped = false; stop() { this.stopped = true; } }
class FakeRecorder {
  static instances: FakeRecorder[] = [];
  static isTypeSupported = (type: string) => type === 'audio/webm;codecs=opus';
  state: 'inactive' | 'recording' = 'inactive';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(readonly stream: unknown, readonly options: { mimeType: string }) { FakeRecorder.instances.push(this); }
  start() { this.state = 'recording'; }
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['voice'], { type: this.options.mimeType }) });
    this.onstop?.();
  }
}
let track: FakeTrack;
let getUserMedia: ReturnType<typeof vi.fn>;
let texts: string[];
let errors: string[];
beforeEach(() => {
  state.voice.mockReset();
  state.warm.mockReset();
  FakeRecorder.instances = [];
  track = new FakeTrack();
  texts = []; errors = [];
  getUserMedia = vi.fn(async () => ({ getTracks: () => [track] }));
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const button = () => screen.getByRole('button') as HTMLButtonElement;
function show(disabled = false) {
  return render(<VoiceNoteButton disabled={disabled} onText={(text) => texts.push(text)} onError={(message) => errors.push(message)} />);
}
async function click() { await act(async () => { fireEvent.click(button()); }); }

it('records, then hands the recognised text over once', async () => {
  let resolve!: (text: string) => void;
  state.voice.mockImplementation(() => new Promise<string>((r) => { resolve = r; }));
  show();
  expect(button().textContent).toBe('声で入力');
  await click();
  expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
  expect(button().textContent).toBe('録音を止める（0秒）');
  expect(button().getAttribute('aria-pressed')).toBe('true');
  await click();
  expect(button().textContent).toBe('文字にしています…');
  expect(button().disabled).toBe(true);
  expect(track.stopped).toBe(true);
  expect((state.voice.mock.calls[0]![0] as Blob).type).toBe('audio/webm;codecs=opus');
  await act(async () => { resolve('  字幕を大きくして  '); });
  expect(texts).toEqual(['字幕を大きくして']);
  expect(button().textContent).toBe('声で入力');
});

it('stops automatically after 60 seconds', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] });
  state.voice.mockResolvedValue('止まった');
  show();
  await click();
  await act(async () => { vi.advanceTimersByTime(30_000); });
  expect(button().textContent).toBe('録音を止める（30秒）');
  await act(async () => { vi.advanceTimersByTime(30_000); });
  expect(state.voice).toHaveBeenCalledTimes(1);
  expect(texts).toEqual(['止まった']);
});

it('explains a denied microphone', async () => {
  getUserMedia.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
  show();
  await click();
  expect(errors[0]).toMatch(/マイクの使用が許可されていません/);
  expect(button().textContent).toBe('声で入力');
});

it('explains a missing recorder', async () => {
  vi.stubGlobal('MediaRecorder', undefined);
  show();
  await click();
  expect(errors[0]).toBe('この画面では録音できません。');
  expect(getUserMedia).not.toHaveBeenCalled();
});

it('shows the server reason when transcription fails', async () => {
  const { VoiceNoteError } = await import('../voiceNoteApi');
  state.voice.mockRejectedValueOnce(new VoiceNoteError('heavy-busy', '他の重い処理'));
  show();
  await click();
  await click();
  expect(errors[0]).toMatch(/他の処理が動いています/);
  expect(texts).toEqual([]);
});

it('drops the stream that arrives after it was closed during the permission prompt', async () => {
  let grant!: (stream: unknown) => void;
  getUserMedia.mockImplementationOnce(() => new Promise((r) => { grant = r; }));
  const view = show();
  await click();
  expect(button().textContent).toBe('マイクの許可を待っています…');
  view.unmount();
  await act(async () => { grant({ getTracks: () => [track] }); });
  expect(track.stopped).toBe(true);
  expect(FakeRecorder.instances).toHaveLength(0);
  expect(state.voice).not.toHaveBeenCalled();
});

it('aborts the request and ignores its result after it was closed', async () => {
  let resolve!: (text: string) => void;
  let signal!: AbortSignal;
  state.voice.mockImplementation((_audio: Blob, s: AbortSignal) => { signal = s; return new Promise<string>((r) => { resolve = r; }); });
  const view = show();
  await click();
  await click();
  view.unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => { resolve('遅れて届いた'); });
  expect(texts).toEqual([]);
  expect(errors).toEqual([]);
});

it('discards a recording in progress when it is closed', async () => {
  const view = show();
  await click();
  view.unmount();
  expect(track.stopped).toBe(true);
  expect(state.voice).not.toHaveBeenCalled();
});

it('cannot start while disabled, but a running recording can still be stopped', async () => {
  const view = show(true);
  expect(button().disabled).toBe(true);
  view.rerender(<VoiceNoteButton disabled={false} onText={(text) => texts.push(text)} onError={(message) => errors.push(message)} />);
  state.voice.mockResolvedValue('止めた');
  await click();
  view.rerender(<VoiceNoteButton disabled onText={(text) => texts.push(text)} onError={(message) => errors.push(message)} />);
  expect(button().disabled).toBe(false);
  await click();
  expect(texts).toEqual(['止めた']);
});

it('asks the server to get ready as soon as recording starts', async () => {
  show();
  await click();
  expect(state.warm).toHaveBeenCalledTimes(1);
});

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  closed = false;
  connected = false;
  read = 0;
  constructor() { FakeAudioContext.instances.push(this); }
  createAnalyser() {
    return { fftSize: 0, getByteTimeDomainData: (samples: Uint8Array) => { this.read++; samples.fill(200); } };
  }
  createMediaStreamSource() { return { connect: () => { this.connected = true; } }; }
  async close() { this.closed = true; }
}

describe('waveform', () => {
  let strokes: number;
  beforeEach(() => {
    FakeAudioContext.instances = [];
    strokes = 0;
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() { strokes++; }, lineWidth: 1, strokeStyle: '',
    } as unknown as CanvasRenderingContext2D);
  });
  afterEach(() => vi.restoreAllMocks());

  it('draws the microphone while recording and closes it after stopping', async () => {
    state.voice.mockResolvedValue('字幕');
    show();
    await click();
    const audio = FakeAudioContext.instances[0]!;
    expect(screen.getByRole('img', { name: 'マイクの音の波形' })).toBeTruthy();
    expect(audio.connected).toBe(true);
    expect(audio.read).toBeGreaterThan(0);
    expect(strokes).toBeGreaterThan(0);
    await click();
    expect(screen.queryByRole('img', { name: 'マイクの音の波形' })).toBeNull();
    expect(audio.closed).toBe(true);
  });

  it('closes the waveform when it is closed mid-recording', async () => {
    const view = show();
    await click();
    view.unmount();
    expect(FakeAudioContext.instances[0]!.closed).toBe(true);
  });

  it('keeps recording without a waveform where audio analysis is unavailable', async () => {
    vi.stubGlobal('AudioContext', undefined);
    state.voice.mockResolvedValue('字幕');
    show();
    await click();
    expect(screen.queryByRole('img', { name: 'マイクの音の波形' })).toBeNull();
    await click();
    expect(texts).toEqual(['字幕']);
  });
});


describe('onStart', () => {
  it('録音を始めた瞬間に onStart を 1 回呼ぶ（入力先と位置を固定するため）', async () => {
    const onStart = vi.fn();
    state.voice.mockResolvedValue('声');
    render(<VoiceNoteButton onStart={onStart} onText={(text) => texts.push(text)} onError={(message) => errors.push(message)} />);
    await click();
    expect(onStart).toHaveBeenCalledTimes(1);
    await click();
    expect(onStart).toHaveBeenCalledTimes(1);
  });
});
