// src/preview/native/audioTransport.meter.test.ts
import { afterEach, expect, it, vi, type Mock } from 'vitest';
import { ScenePlan } from '../../core/sequence/scenePlan';
import { rational as r } from '../../core/sequence/time';
import { METER_WINDOW_SAMPLES, NativeAudioTransport } from './audioTransport';

afterEach(() => vi.useRealTimers());
const plan = () => new ScenePlan({ schemaVersion: 2, id: 'meter', name: 'メーター', revision: 0, fps: r(30), resolution: { width: 2, height: 2 }, sequenceEndFrame: 60, background: '#000000',
  assets: [], tracks: [], clips: [], transitions: [], transcripts: [], ducking: { enabled: false, strength: 'mid' } });
interface FakeNode { kind: string; connect: Mock; disconnect: Mock }
interface FakeAnalyser extends FakeNode { fftSize: number; samples: number[]; getFloatTimeDomainData(target: Float32Array): void }
/** 音の節のつなぎ方を記録する AudioContext の代わり。 */
function context() {
  const destination = { kind: 'destination' };
  const gains: FakeNode[] = [], sources: FakeNode[] = [], splitters: FakeNode[] = [], analysers: FakeAnalyser[] = [];
  const fake = (kind: string): FakeNode => ({ kind, connect: vi.fn(), disconnect: vi.fn() });
  const value = { currentTime: 10, sampleRate: 48000, destination, resume: vi.fn(async () => {}),
    createBuffer: vi.fn((_channels: number, count: number) => ({ length: count, copyToChannel: vi.fn() })),
    createBufferSource: vi.fn(() => { const source = { ...fake('source'), buffer: null, onended: null, stop: vi.fn(), start: vi.fn() }; sources.push(source); return source; }),
    createGain: vi.fn(() => { const gain = fake('gain'); gains.push(gain); return gain; }),
    createChannelSplitter: vi.fn(() => { const splitter = fake('splitter'); splitters.push(splitter); return splitter; }),
    createAnalyser: vi.fn(() => {
      const analyser: FakeAnalyser = { ...fake('analyser'), fftSize: 0, samples: [], getFloatTimeDomainData: target => { target.fill(0); target.set(analyser.samples.slice(0, target.length)); } };
      analysers.push(analyser); return analyser;
    }) };
  return { value, destination, gains, sources, splitters, analysers, audio: value as unknown as AudioContext };
}
const started = async () => {
  vi.useFakeTimers();
  const ctx = context(), transport = new NativeAudioTransport(ctx.audio, plan(), new Map(), vi.fn());
  transport.seek(0); await transport.play();
  return { ctx, transport };
};

it('混ぜた音は合流点 1 つを通って出力へつなぐ。測定の節は読むまで作らない（設計 §13-6）', async () => {
  const { ctx, transport } = await started();
  expect(ctx.gains).toHaveLength(1);
  expect(ctx.gains[0]!.connect.mock.calls).toEqual([[ctx.destination]]);
  expect(ctx.sources.length).toBeGreaterThan(0);
  for (const source of ctx.sources) expect(source.connect.mock.calls).toEqual([[ctx.gains[0]]]);
  expect(ctx.value.createChannelSplitter).not.toHaveBeenCalled();
  expect(ctx.value.createAnalyser).not.toHaveBeenCalled();
  transport.dispose();
});

it('meterLevels は左右の測定の節の窓（2048 サンプル＝48 kHz で約 43 ミリ秒）の最大の絶対値。測定の節は出力へつながない', async () => {
  const { ctx, transport } = await started();
  expect(transport.meterLevels()).toEqual({ left: 0, right: 0 });
  const [gain] = ctx.gains, [splitter] = ctx.splitters, [left, right] = ctx.analysers;
  expect(METER_WINDOW_SAMPLES).toBe(2048);
  expect([left!.fftSize, right!.fftSize]).toEqual([2048, 2048]);
  expect(gain!.connect.mock.calls).toEqual([[ctx.destination], [splitter]]);
  expect(splitter!.connect.mock.calls).toEqual([[left, 0], [right, 1]]);
  expect(left!.connect).not.toHaveBeenCalled();
  expect(right!.connect).not.toHaveBeenCalled();
  left!.samples = [0.1, -0.5, 0.25]; right!.samples = [-0.125, 0.0625];
  expect(transport.meterLevels()).toEqual({ left: 0.5, right: 0.125 });
  expect(ctx.value.createAnalyser).toHaveBeenCalledTimes(2);
  transport.dispose();
});

it('止めると測定の節を外し（次に読めば作り直す）、捨てると合流点も出力から外す', async () => {
  const { ctx, transport } = await started();
  transport.meterLevels();
  const [gain] = ctx.gains, [splitter] = ctx.splitters;
  transport.pause();
  expect(gain!.disconnect.mock.calls).toEqual([[splitter]]);
  expect(splitter!.disconnect).toHaveBeenCalledTimes(1);
  transport.meterLevels();
  expect(ctx.value.createChannelSplitter).toHaveBeenCalledTimes(2);
  transport.dispose();
  expect(gain!.disconnect.mock.calls.at(-1)).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});

it('捨てた後の meterLevels は 0 を返し、測定の節を作り直さない', async () => {
  const { ctx, transport } = await started();
  transport.dispose();
  expect(transport.meterLevels()).toEqual({ left: 0, right: 0 });
  expect(ctx.value.createChannelSplitter).not.toHaveBeenCalled();
  expect(ctx.value.createAnalyser).not.toHaveBeenCalled();
});
