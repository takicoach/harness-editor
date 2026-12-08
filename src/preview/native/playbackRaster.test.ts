import { expect, it } from 'vitest';
import { playbackRasterSize } from './playbackRaster';

it('keeps the original size for full quality and scales each raster axis for playback', () => {
  expect(playbackRasterSize(1920, 1080, 1)).toEqual({ width: 1920, height: 1080 });
  expect(playbackRasterSize(1920, 1080, .5)).toEqual({ width: 960, height: 540 });
  expect(playbackRasterSize(1281, 721, .25)).toEqual({ width: 320, height: 180 });
  expect(playbackRasterSize(1, 1, .25)).toEqual({ width: 1, height: 1 });
});
