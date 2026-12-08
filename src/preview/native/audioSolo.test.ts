// src/preview/native/audioSolo.test.ts
import { describe, expect, it } from 'vitest';
import { ScenePlan } from '../../core/sequence/scenePlan';
import type { SequenceClip, SequenceDocument, SequenceTrack } from '../../core/sequence/model';
import { rational as r } from '../../core/sequence/time';
import { NO_SOLO, liveSoloTracks, soloAudioPlan, soundingAudioTracks, toggleSolo } from './audioSolo';

const track = (id: string, kind: 'audio' | 'visual' = 'audio', enabled = true): SequenceTrack => ({ id, kind, name: id, enabled });
/** v1 映像・a1・a2 音声・a3 音声（ミュート中）。 */
const TRACKS = [track('v1', 'visual'), track('a1'), track('a2'), track('a3', 'audio', false)];
const set = (...ids: string[]) => new Set(ids);

describe('ソロの集合（設計 §13-5）', () => {
  it('toggleSolo: 無ければ足し、あれば外す。新しい集合を返し、元は変えない。空になったら NO_SOLO', () => {
    const one = toggleSolo(NO_SOLO, 'a1');
    expect([...one]).toEqual(['a1']); expect(NO_SOLO.size).toBe(0);
    const two = toggleSolo(one, 'a2');
    expect([...two].sort()).toEqual(['a1', 'a2']); expect([...one]).toEqual(['a1']);
    expect([...toggleSolo(two, 'a1')]).toEqual(['a2']);
    expect(toggleSolo(one, 'a1')).toBe(NO_SOLO);
  });
  it('liveSoloTracks: 今ある音声トラックだけ残す（消えたトラック・映像のトラックは外す）。変わらなければ同じ集合、全部消えたら NO_SOLO', () => {
    const solo = set('a1', 'a2');
    expect(liveSoloTracks(TRACKS, solo)).toBe(solo);
    expect([...liveSoloTracks(TRACKS, set('a1', 'gone', 'v1'))]).toEqual(['a1']);
    expect(liveSoloTracks(TRACKS, set('gone'))).toBe(NO_SOLO);
    expect(liveSoloTracks(TRACKS, NO_SOLO)).toBe(NO_SOLO);
  });
});

describe('ソロの時の鳴らす段の決め方（設計 §6・§11・§13-5）', () => {
  it.each([
    ['ソロなし: 有効な音声トラック全部（ミュートの a3 は鳴らない）', [], ['a1', 'a2']],
    ['a2 だけソロ: a2 だけ', ['a2'], ['a2']],
    ['a1 と a2 をソロ（複数可）: 両方', ['a1', 'a2'], ['a1', 'a2']],
    ['ミュートの a3 と a1 をソロ: a1 だけ（ミュートが優先）', ['a1', 'a3'], ['a1']],
    ['ミュートの a3 だけをソロ: どれも鳴らない（ソロでない段は鳴らさず、a3 はミュートが優先）', ['a3'], []],
    ['消えたトラックだけのソロはソロなしと同じ', ['gone'], ['a1', 'a2']],
  ] as const)('%s', (_name, solo, expected) => {
    expect([...soundingAudioTracks(TRACKS, set(...solo))].sort()).toEqual(expected);
  });
});

describe('再生の混ぜ方をソロの段に絞る（soloAudioPlan）', () => {
  const clip = (id: string, trackId: string): SequenceClip => ({ id, trackId, name: id, startFrame: 0, durationFrames: 30, clock: { offset: r(0), rate: r(1), duration: r(30) },
    content: { kind: 'audio', assetId: 'm', streamIndex: 0, sourceIn: r(0), rate: r(1), role: 'music', loop: false, settings: { gainDb: -6, muted: false, fadeInFrames: 0, fadeOutFrames: 0 } } });
  const doc = (): SequenceDocument => ({ schemaVersion: 2, id: 'solo', name: 'ソロ', revision: 0, fps: r(30), resolution: { width: 2, height: 2 }, sequenceEndFrame: 30, background: '#000000',
    assets: [{ id: 'm', kind: 'media', name: 'm', file: 'm.wav', fingerprint: 'm', streams: [{ index: 0, kind: 'audio', duration: r(1), codec: 'pcm', sampleRate: 48000, channels: 2 }] }],
    tracks: TRACKS.map(item => ({ ...item })), clips: [clip('c1', 'a1'), clip('c2', 'a2'), clip('c3', 'a3')], transitions: [], transcripts: [], ducking: { enabled: false, strength: 'mid' } });
  it('ソロなし（今ある段に当たらない時も）は計画をそのまま返す（Harness の配置・仕上げタブの再生は変わらない）', () => {
    const plan = new ScenePlan(doc());
    expect(soloAudioPlan(plan, plan.document.tracks, NO_SOLO)).toBe(plan);
    expect(soloAudioPlan(plan, plan.document.tracks, set('gone'))).toBe(plan);
  });
  it('ソロの段のクリップだけを混ぜる。音量は元の計画のまま（ScenePlan のメソッドを外さずに呼ぶ）', () => {
    const plan = new ScenePlan(doc()), solo = soloAudioPlan(plan, plan.document.tracks, set('a2'));
    expect(plan.audibleClips.map(item => item.id)).toEqual(['c1', 'c2']);
    expect(solo.audibleClips.map(item => item.id)).toEqual(['c2']);
    expect(solo.document).toBe(plan.document);
    const c2 = solo.audibleClips[0]!;
    expect(solo.audioGain(c2, 10)).toBeCloseTo(10 ** (-6 / 20), 9);
    expect(solo.audioGain(c2, 10)).toBe(plan.audioGain(c2, 10));
  });
});
