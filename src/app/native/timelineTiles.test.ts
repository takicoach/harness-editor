import {expect,it} from 'vitest';
import {TIMELINE_TILE_PX,tileGrid,tileRange,tileStageKey,visibleRulerTicks,waveformColumns,waveformTileRuns,waveformTileViewport} from './timelineTiles';

it('a tile is a fixed number of frames for one zoom stage (about TIMELINE_TILE_PX wide) and its waveform bins cover it at least 1 per px',()=>{
  expect(TIMELINE_TILE_PX).toBe(320);
  expect(tileGrid(8)).toEqual({frames:40,bins:320});
  expect(tileGrid(.25)).toEqual({frames:1280,bins:320});
  expect(tileGrid(7.9)).toEqual({frames:40,bins:316});
  // さらに拡大しても 1 枚は 1 コマ以上。分割数はサーバの上限（2400）を越えない。
  expect(tileGrid(1000)).toEqual({frames:1,bins:1000});
  expect(tileGrid(5000)).toEqual({frames:1,bins:2400});
  expect(tileGrid(0)).toBeNull();expect(tileGrid(Number.NaN)).toBeNull();
});

it('scrolling inside the same tiles keeps the key; another zoom stage changes it',()=>{
  // クリップ（表示 0 コマ目から 18000 コマ・8px/コマ）。送り量 28600 と 28700 は同じタイル（40 コマ＝320px ごと）の組を見る。
  const a=tileRange(0,18000,8,28600,2668+132,132)!,b=tileRange(0,18000,8,28620,2668+132,132)!;
  expect(a).toEqual({first:89,last:97,from:3560,to:3920});
  expect(b.first).toBe(a.first);expect(b.last).toBe(a.last);
  expect(tileStageKey(tileGrid(8)!,a.first)).toBe(tileStageKey(tileGrid(8)!,b.first));
  expect(tileStageKey(tileGrid(8)!,90)).not.toBe(tileStageKey(tileGrid(8)!,91));
  expect(tileStageKey(tileGrid(8*1.2)!,90)).not.toBe(tileStageKey(tileGrid(8)!,90));
});

it('tiles are anchored to the clip start, clamp to the clip end and hide behind the labels like the visible range',()=>{
  // 表示 100 コマ目から 1000 コマ・2px/コマ（1 枚 160 コマ）。見える範囲は 200〜700 コマ。
  expect(tileRange(100,1000,2,600,1132,132)).toEqual({first:1,last:4,from:160,to:800});
  // 終わりの欠けたタイルはクリップの終わりで切る
  expect(tileRange(100,1000,2,1800,1132,132)).toEqual({first:5,last:6,from:800,to:1000});
  // 名前欄の下に隠れた・右の外のクリップは無し（waveformViewport と同じ）
  expect(tileRange(0,60,2,120,1000,132)).toBeNull();
  expect(tileRange(500,60,2,0,1000,132)).toBeNull();
  expect(tileRange(0,60,2,0,132,132)).toBeNull();
});

it('missing tiles next to each other are asked for in one request, never more bins than the server accepts',()=>{
  expect(waveformTileRuns([1,2,3,5,6,9],320)).toEqual([[1,3],[5,6],[9,9]]);
  // 320 分割のタイルは 1 要求に 7 枚まで（2400 / 320）
  expect(waveformTileRuns([0,1,2,3,4,5,6,7,8,9],320)).toEqual([[0,6],[7,9]]);
  expect(waveformTileRuns([4,5],2400)).toEqual([[4,4],[5,5]]);
  expect(waveformTileRuns([],320)).toEqual([]);
});

it('ruler ticks: only the indices inside the drawn range (plus one step on each side), all of them when the screen is not measured',()=>{
  // 1 目盛り 30 コマ・2px/コマ（60px ごと）。描く範囲 600〜1200px → 10〜20、前後に 1 つずつ。
  expect(visibleRulerTicks(30,2,600,1200,100)).toEqual({first:9,last:21});
  expect(visibleRulerTicks(30,2,0,300,100)).toEqual({first:0,last:6});
  expect(visibleRulerTicks(30,2,5000,9000,100)).toEqual({first:82,last:99});
  expect(visibleRulerTicks(30,2,0,0,100)).toEqual({first:0,last:99});
});

it('the waveform canvas covers whole tiles: the same while scrolling inside them, at most 2400 columns',()=>{
  const a=waveformTileViewport(0,18000,8,28600,2800,132)!;
  expect(a).toEqual({startFrame:3560,frameCount:360,left:28480,width:2880,bins:2400,tiles:{frames:40,bins:320,first:89,last:97}});
  expect(waveformTileViewport(0,18000,8,28620,2800,132)).toEqual(a);
  // 収まる時は 1 列 = 1 分割。終わりの欠けたタイルは要る分だけ（端数は切り上げ）。
  expect(waveformTileViewport(0,120,8,0,1600,132)).toEqual({startFrame:0,frameCount:120,left:0,width:960,bins:960,tiles:{frames:40,bins:320,first:0,last:2}});
  expect(waveformTileViewport(0,90,7.9,0,1600,132)).toEqual({startFrame:0,frameCount:90,left:0,width:711,bins:711,tiles:{frames:40,bins:316,first:0,last:2}});
  expect(waveformTileViewport(0,90,7.7,0,1600,132)).toEqual({startFrame:0,frameCount:90,left:0,width:693,bins:694,tiles:{frames:41,bins:316,first:0,last:2}});
  expect(waveformTileViewport(0,60,2,120,1000,132)).toBeNull();
});

it('canvas columns: tile bins side by side, a missing tile leaves its columns empty, and over 2400 they merge (peak max, rms by samples)',()=>{
  const b=(peak:number,rms:number,samples=10)=>({peak,rms,samples});
  const t0=[b(.1,.05),b(.2,.1)],t1=[b(.3,.2),b(.4,.3)];
  expect(waveformColumns([t0,t1],2,3,3)).toEqual([{peak:.1,rms:.05},{peak:.2,rms:.1},{peak:.3,rms:.2}]);
  expect(waveformColumns([t0,undefined],2,4,4)).toEqual([{peak:.1,rms:.05},{peak:.2,rms:.1},null,null]);
  const merged=waveformColumns([[b(.5,.3,10),b(.2,.1,30)]],2,2,1);
  expect(merged[0]!.peak).toBe(.5);expect(merged[0]!.rms).toBeCloseTo(Math.sqrt((.09*10+.01*30)/40));
  expect(waveformColumns([[b(.5,0,0),b(.2,0,0)]],2,2,1)).toEqual([{peak:.5,rms:0}]);
  // 列の範囲に少しでも掛かる分割は全部入れる（3 分割を 2 列: 0〜1.5 と 1.5〜3）。縮めた列でも短い山を落とさない。
  expect(waveformColumns([[b(0,0),b(.9,.5),b(0,0)]],3,3,2).map(column=>column!.peak)).toEqual([.9,.9]);
});
