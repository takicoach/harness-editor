import {expect,it} from 'vitest';
import {waveformViewport} from './waveformViewport';

it('excludes clips hidden behind the sticky labels or beyond the right edge',()=>{
  expect(waveformViewport(0,60,2,120,1000,132)).toBeNull();
  expect(waveformViewport(500,60,2,0,1000,132)).toBeNull();
  expect(waveformViewport(0,60,2,0,132,132)).toBeNull();
});
it('keeps the visible source position after horizontal scrolling',()=>{
  expect(waveformViewport(100,1000,2,600,1132,132)).toEqual({startFrame:200,frameCount:500,left:400,width:1000,bins:1000});
});
it('rounds visible edges outward by less than a frame without growing with the full clip',()=>{
  const result=waveformViewport(0,1_000_000,8,1003,1600,132)!;
  expect(result).toEqual({startFrame:125,frameCount:184,left:1000,width:1472,bins:1472});
  expect(result.left).toBeLessThanOrEqual(1003);expect(result.left+result.width).toBeGreaterThanOrEqual(2471);
  expect(result.width).toBeLessThan(1600-132+16);
});
it('caps backing data on large monitors and represents the complete visible interval',()=>{
  const result=waveformViewport(0,18000,.2,0,8000,132)!;
  expect(result).toEqual({startFrame:0,frameCount:18000,left:0,width:3600,bins:2400});
});
it('shortens the visible right edge by 72px when the labels are 204px wide (the optional layouts)',()=>{
  // pixels 1, scroll 0, viewport 1204: Harness shows up to 1204-132=1072, the optional layout 1204-204=1000.
  expect(waveformViewport(0,5000,1,0,1204,132)).toEqual({startFrame:0,frameCount:1072,left:0,width:1072,bins:1072});
  expect(waveformViewport(0,5000,1,0,1204,204)).toEqual({startFrame:0,frameCount:1000,left:0,width:1000,bins:1000});
  expect(waveformViewport(0,60,2,0,204,204)).toBeNull();
  expect(waveformViewport(0,60,2,0,205,204)).not.toBeNull();
});
