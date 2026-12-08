import type {AudioTrackMix} from './model';

export const DEFAULT_AUDIO_TRACK_MIX:Readonly<AudioTrackMix>={gainDb:0,pan:0};

export function isAudioTrackMix(value:unknown):value is AudioTrackMix {
  if(typeof value!=='object'||value===null||Array.isArray(value))return false;
  const mix=value as Record<string,unknown>;
  return Object.keys(mix).length===2&&typeof mix.gainDb==='number'&&mix.gainDb>=-60&&mix.gainDb<=12
    &&typeof mix.pan==='number'&&mix.pan>=-1&&mix.pan<=1;
}
