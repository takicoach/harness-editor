import {expect,it} from 'vitest';
import {SCOPES_LEVELS,SCOPES_COLUMNS,frameScopes} from './frameScopes';

it('accumulates luminance by image column and three separate RGB histograms',()=>{
  const rgba=Uint8ClampedArray.from([
    0,0,0,255, 255,255,255,255,
    255,0,0,255, 0,0,255,255,
  ]);
  const result=frameScopes(rgba,2,2);
  const bright=SCOPES_LEVELS-1, right=SCOPES_COLUMNS/2;
  expect(result.waveform[0]).toBe(1);
  expect(result.waveform[right*SCOPES_LEVELS+bright]).toBe(1);
  expect(result.waveform[Math.round(.2126*bright)]).toBe(1);
  expect(result.waveform[right*SCOPES_LEVELS+Math.round(.0722*bright)]).toBe(1);
  expect(result.histogram.map(channel=>[channel[0],channel[bright]])).toEqual([[2,2],[3,1],[2,2]]);
});
