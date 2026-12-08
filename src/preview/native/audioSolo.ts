// src/preview/native/audioSolo.ts
import type { SequenceTrack } from '../../core/sequence/model';
import type { AudioMixPlan } from './audioMixer';

/**
 * ソロで鳴らす段を絞る。ソロは複数の段に設定できる。
 * ソロは画面の状態で、文書には入らない（書き出しは保存した文書から混ぜるので効かない）。
 */
/** ソロの段が無い時の集合（共有の空集合。書き換えない）。 */
export const NO_SOLO: ReadonlySet<string> = new Set<string>();

/** S を押した時: 無ければ足し、あれば外す。新しい集合を返す（空なら NO_SOLO）。 */
export function toggleSolo(solo: ReadonlySet<string>, trackId: string): ReadonlySet<string> {
  const next = new Set(solo);
  if (!next.delete(trackId)) next.add(trackId);
  return next.size ? next : NO_SOLO;
}

/** ソロの集合のうち、今ある音声トラックだけを残す（消えたトラックは外す）。変わらなければ同じ集合を返す。 */
export function liveSoloTracks(tracks: readonly SequenceTrack[], solo: ReadonlySet<string>): ReadonlySet<string> {
  if (!solo.size) return solo;
  const audio = new Set(tracks.filter(track => track.kind === 'audio').map(track => track.id));
  const live = [...solo].filter(id => audio.has(id));
  if (live.length === solo.size) return solo;
  return live.length ? new Set(live) : NO_SOLO;
}

/** 鳴らす音声トラック: 有効（ミュートでない）かつ、今あるソロが無いか、ソロの中。ミュートが優先（ミュート中の段はソロでも鳴らない）。 */
export function soundingAudioTracks(tracks: readonly SequenceTrack[], solo: ReadonlySet<string>): ReadonlySet<string> {
  return soundingFromLive(tracks, liveSoloTracks(tracks, solo));
}
/** soundingAudioTracks の本体。ソロの集合は liveSoloTracks を通した物を渡す（二重に計算しない）。 */
function soundingFromLive(tracks: readonly SequenceTrack[], live: ReadonlySet<string>): ReadonlySet<string> {
  return new Set(tracks.filter(track => track.kind === 'audio' && track.enabled && (!live.size || live.has(track.id))).map(track => track.id));
}

/**
 * 再生の混ぜ方をソロの段に絞る。今あるソロが無ければ元の計画をそのまま返す。
 * 混ぜるクリップを絞るだけで、音量（フェード・ダッキング）は元の計画のまま
 * ScenePlan は audioGain がメソッドなので、広げて写さずに元の計画を通して呼ぶ。
 */
export function soloAudioPlan(plan: AudioMixPlan, tracks: readonly SequenceTrack[], solo: ReadonlySet<string>): AudioMixPlan {
  const live = liveSoloTracks(tracks, solo);
  if (!live.size) return plan;
  const sounding = soundingFromLive(tracks, live);
  return { document: plan.document, audibleClips: plan.audibleClips.filter(clip => sounding.has(clip.trackId)), audioGain: (clip, frame) => plan.audioGain(clip, frame), audioPan:clip=>plan.audioPan?.(clip)??0 };
}
