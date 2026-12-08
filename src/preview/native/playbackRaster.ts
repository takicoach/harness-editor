export type PlaybackRasterScale = 1 | 0.5 | 0.25;

export function playbackRasterSize(width: number, height: number, scale: PlaybackRasterScale) {
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}
