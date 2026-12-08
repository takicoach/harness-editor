import type { SequenceClip, SequenceTrack } from './model';

export function enabledClipFilter(tracks:readonly SequenceTrack[]):(clip:Pick<SequenceClip,'trackId'|'enabled'>)=>boolean {
  const enabled=new Set(tracks.filter(track=>track.enabled).map(track=>track.id));
  return clip=>clip.enabled!==false&&enabled.has(clip.trackId);
}
