import {afterEach,beforeEach,expect,it} from 'vitest';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {readSequenceWaveform,type WaveformRequest} from '../../server/sequence/waveform';
import type {PreparedAudioFile} from '../../server/sequence/media';
import {rational as r} from '../../core/sequence/time';
import {clipWaveformBins} from './timelineTiles';

// タイルはクリップの終わりを越えて頼む。サーバは区間の全サンプル数で割るので、終わりを跨ぐ最後の区間はクリップの外の分だけ薄くなる。
// 手元でクリップの中のサンプル数で割り直す（数え方はサーバと同じ有理数の床）。一定の振幅の音なら、クリップの中の区間はどれも同じ rms になる。
let directory:string;
beforeEach(async()=>{directory=await mkdtemp(join(tmpdir(),'tile-clip-edge-'));});
afterEach(async()=>{await rm(directory,{recursive:true,force:true});});
async function constant(amplitude:number,sampleCount:number):Promise<PreparedAudioFile>{
  const data=Buffer.alloc(sampleCount*8);for(let i=0;i<sampleCount*2;i++)data.writeFloatLE(amplitude,i*4);
  const file=join(directory,'audio.f32le');await writeFile(file,data);return {file,sampleCount,sampleRate:48000,channels:2 as const,rate:r(1)};
}
const request=(extra:Partial<WaveformRequest>):WaveformRequest=>({assetId:'a',streamIndex:0,rate:r(1),sourceIn:r(0),fps:r(30),startFrame:0,frameCount:400,clipFrames:125,bins:4,loop:true,...extra});

it('the bin that crosses the clip end is normalized by its in-clip samples; bins past the end are empty',async()=>{
  const pcm=await constant(.5,4800),input=request({}),response=await readSequenceWaveform(pcm,input);
  // 100 コマの区間に 25 コマだけクリップがある: サーバの値は半分。
  expect(response.bins[1]!.rms).toBeCloseTo(.25,12);
  const bins=clipWaveformBins(input,response.sampleRate,response.bins);
  expect(bins.map(bin=>bin.samples)).toEqual([160000,40000,0,0]);
  expect(bins[0]!.rms).toBeCloseTo(.5,12);expect(bins[1]!.rms).toBeCloseTo(.5,12);
  expect(bins[1]!.peak).toBe(.5);expect(bins.slice(2)).toEqual([{peak:0,rms:0,samples:0},{peak:0,rms:0,samples:0}]);
  // 渡した配列は変えない。
  expect(response.bins[1]!.rms).toBeCloseTo(.25,12);
});

it('uses the same sample floor as the server with fractional fps, speed and a tile that starts mid clip',async()=>{
  const pcm=await constant(.5,9601),input=request({fps:r(30000,1001),rate:r(2),sourceIn:r(1,96000),startFrame:66,frameCount:33,clipFrames:79,bins:317});
  const response=await readSequenceWaveform({...pcm,rate:r(2)},input),bins=clipWaveformBins(input,response.sampleRate,response.bins);
  const inside=bins.filter(bin=>bin.samples>0);
  expect(inside.length).toBeGreaterThan(100);expect(inside.length).toBeLessThan(317);
  for(const bin of inside)expect(bin.rms).toBeCloseTo(.5,12);
  for(const bin of bins.slice(inside.length))expect(bin).toEqual({peak:0,rms:0,samples:0});
});

it('bins entirely inside the clip come back unchanged (same objects)',async()=>{
  const pcm=await constant(.25,4800),input=request({clipFrames:400}),response=await readSequenceWaveform(pcm,input);
  const bins=clipWaveformBins(input,response.sampleRate,response.bins);
  bins.forEach((bin,i)=>expect(bin).toBe(response.bins[i]));
});
