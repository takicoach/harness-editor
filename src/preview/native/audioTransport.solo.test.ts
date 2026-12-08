// src/preview/native/audioTransport.solo.test.ts
import { afterEach, expect, it, vi } from 'vitest';
import { ScenePlan } from '../../core/sequence/scenePlan';
import type { SequenceClip, SequenceDocument } from '../../core/sequence/model';
import { rational as r } from '../../core/sequence/time';
import { pcmKey, type PreparedPcm } from './audioMixer';
import { NativeAudioTransport } from './audioTransport';

afterEach(() => vi.useRealTimers());
// 2 つの音声の段に 1 秒のクリップを 1 本ずつ。a1 の素材は 0.25、a2 の素材は 0.5 の一定値（混ぜた値で、どの段が鳴ったか分かる）。
const clip = (id: string, trackId: string, assetId: string): SequenceClip => ({ id, trackId, name: id, startFrame: 0, durationFrames: 30, clock: { offset: r(0), rate: r(1), duration: r(30) },
  content: { kind: 'audio', assetId, streamIndex: 0, sourceIn: r(0), rate: r(1), role: 'music', loop: false, settings: { gainDb: 0, muted: false, fadeInFrames: 0, fadeOutFrames: 0 } } });
function plan(): ScenePlan {
  const document: SequenceDocument = { schemaVersion: 2, id: 'solo', name: 'ソロ', revision: 0, fps: r(30), resolution: { width: 2, height: 2 }, sequenceEndFrame: 30, background: '#000000',
    assets: ['p1', 'p2'].map(id => ({ id, kind: 'media' as const, name: id, file: `${id}.wav`, fingerprint: id, streams: [{ index: 0, kind: 'audio' as const, duration: r(1), codec: 'pcm', sampleRate: 48000, channels: 1 }] })),
    tracks: [{ id: 'a1', kind: 'audio', name: '原音', enabled: true }, { id: 'a2', kind: 'audio', name: 'BGM', enabled: true }],
    clips: [clip('c1', 'a1', 'p1'), clip('c2', 'a2', 'p2')], transitions: [], transcripts: [], ducking: { enabled: false, strength: 'mid' } };
  return new ScenePlan(document);
}
const pcm = (assetId: string, value: number): PreparedPcm => ({ assetId, streamIndex: 0, rate: r(1), sampleRate: 48000, channels: [new Float32Array(48000).fill(value)] });
const sources = new Map([[pcmKey('p1', 0, r(1)), pcm('p1', .25)], [pcmKey('p2', 0, r(1)), pcm('p2', .5)]]);
/** 再生して、最初に予約した断片の左の 100 番目の標本を返す。solo を渡さない時は 5 引数で作る（今の呼び方）。 */
async function firstSample(solo?: ReadonlySet<string>): Promise<number> {
  vi.useFakeTimers();
  const left: Float32Array[] = [];
  const context = { currentTime: 10, sampleRate: 48000, destination: {}, resume: vi.fn(async () => {}),
    createBuffer: vi.fn((_channels: number, count: number) => ({ length: count, copyToChannel: (data: Float32Array, channel: number) => { if (channel === 0) left.push(data.slice()); } })),
    createGain: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() })),
    createBufferSource: vi.fn(() => ({ buffer: null, onended: null, connect: vi.fn(), disconnect: vi.fn(), stop: vi.fn(), start: vi.fn() })) };
  const audio = context as unknown as AudioContext;
  const transport = solo ? new NativeAudioTransport(audio, plan(), sources, vi.fn(), 1, solo) : new NativeAudioTransport(audio, plan(), sources, vi.fn());
  transport.seek(0); await transport.play(); transport.dispose();
  return left[0]![100]!;
}

it('ソロを渡さなければ両方の段を混ぜる（今のまま）', async () => {
  expect(await firstSample()).toBeCloseTo(.75, 6);
});
it('作った時のソロの段だけを混ぜる（a2 だけ → 0.5、a1 と a2 → 0.75）', async () => {
  expect(await firstSample(new Set(['a2']))).toBeCloseTo(.5, 6);
  expect(await firstSample(new Set(['a1', 'a2']))).toBeCloseTo(.75, 6);
});
