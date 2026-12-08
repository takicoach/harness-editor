import { MAIN_AUDIO_GAIN_DB_MIN } from '../mainAudio';
import {interpolatedProgress} from './keyframeInterpolation';
import type { SequenceClip, VolumePoint } from './model';
import { timeNumber } from './time';

export const MAX_VOLUME_POINTS = 2048;
export const MAX_VOLUME_LEVEL = 3.98;
// Stored keys are relative to the clip gain. Round up to preserve the legacy range at -60 dB.
export const MAX_RELATIVE_VOLUME_LEVEL = Math.ceil(MAX_VOLUME_LEVEL) / (10 ** (MAIN_AUDIO_GAIN_DB_MIN / 20));

export function clampVolumeLevel(level: number): number {
  return Math.max(0, Math.min(MAX_VOLUME_LEVEL, level));
}

/** Gain multipliers on the effect clock. Keep the end values outside the keys. */
export function volumeMultiplier(points: readonly VolumePoint[] | undefined, at: number): number {
  if (!points?.length) return 1;
  let low=0, high=points.length;
  while(low<high){
    const mid=(low+high)>>>1;
    if(points[mid]!.at<at)low=mid+1;else high=mid;
  }
  const before=points[low-1],after=points[low];
  if(!before)return after!.level;
  if(!after)return before.level;
  return before.level+(after.level-before.level)*interpolatedProgress((at-before.at)/(after.at-before.at),before.interpolation);
}

export function volumePointFrame(clip:SequenceClip,at:number):number {
  return clip.startFrame+(at-timeNumber(clip.clock.offset))/timeNumber(clip.clock.rate);
}

export function volumeClockAt(clip:SequenceClip,frame:number):number {
  return timeNumber(clip.clock.offset)+(frame-clip.startFrame)*timeNumber(clip.clock.rate);
}
