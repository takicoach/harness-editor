import { expect, it } from 'vitest';
import { ScenePlan } from '../../core/sequence/scenePlan';
import { fixture } from '../../core/sequence/fixtures';
import { rational as r } from '../../core/sequence/time';
import type { SequenceDocument } from '../../core/sequence/model';
import { mixAudioBlock, pcmReadRanges, pcmKey, type WindowedPcm, type PreparedPcm } from './audioMixer';

it('windowed reads preserve exact mixing through NTSC boundaries, resampling, offsets and repeated loops', () => {
  const doc: SequenceDocument = { schemaVersion:2,id:'audio-window',name:'音声窓',revision:0,fps:r(30000,1001),resolution:{width:2,height:2},sequenceEndFrame:60,background:'#000000',
    assets:[{id:'audio',kind:'media',name:'原音',file:'source.wav',fingerprint:'fixture',streams:[{index:0,kind:'audio',duration:r(10),codec:'pcm',sampleRate:44100,channels:2}]}],
    tracks:[{id:'a',kind:'audio',name:'音声',enabled:true}],clips:[{id:'clip',trackId:'a',name:'音声',startFrame:1,durationFrames:59,clock:{offset:r(0),rate:r(1),duration:r(59)},
      content:{kind:'audio',assetId:'audio',streamIndex:0,sourceIn:r(7,100),rate:r(3,2),role:'music',loop:true,settings:{gainDb:-3,muted:false,fadeInFrames:4,fadeOutFrames:8}}}],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'} };
  const key = pcmKey('audio',0,r(3,2)), channels = [Float32Array.from({length:1470},(_,i)=>Math.sin(i*.027)),Float32Array.from({length:1470},(_,i)=>Math.cos(i*.04))];
  const pcm: PreparedPcm = {assetId:'audio',streamIndex:0,rate:r(3,2),sampleRate:44100,channels};
  for (const loop of [true,false]) {
    if(doc.clips[0]!.content.kind==='audio') doc.clips[0]!.content.loop=loop;
    const plan = new ScenePlan(doc), full = new Map([[key,pcm]]);
    for(const start of [0,1601,1684,2300,3999,20000,93000]) {
      const ranges = pcmReadRanges(plan,full,start,4096).get(key) ?? [];
      const window:WindowedPcm = {...pcm,sampleCount:1470,sample(channel,index) {
        expect(ranges.some(range=>range.from<=index && index<range.to)).toBe(true); return channels[channel]![index]!;
      }};
      expect(mixAudioBlock(plan,new Map([[key,window]]),start,4096)).toEqual(mixAudioBlock(plan,full,start,4096));
    }
  }
});

it('reverses only the adopted PCM samples and keeps stereo channels and seek windows exact', () => {
  const doc: SequenceDocument = {
    schemaVersion: 2, id: 'pcm-reverse', name: '逆再生', revision: 0, fps: r(30000, 1001),
    resolution: {width: 2, height: 2}, sequenceEndFrame: 5, background: '#000000',
    ducking: {enabled: false, strength: 'mid'}, transcripts: [], transitions: [],
    assets: [{id: 'audio', kind: 'media', file: 'source.wav', name: '原音', fingerprint: 'fixture',
      streams: [{index: 0, kind: 'audio', duration: r(1), codec: 'pcm', sampleRate: 1000, channels: 2}]}],
    tracks: [{id: 'a', kind: 'audio', name: '音声', enabled: true}],
    clips: [{id: 'clip', trackId: 'a', name: '音声', startFrame: 1, durationFrames: 4,
      clock: {offset: r(0), rate: r(1), duration: r(4)},
      content: {kind: 'audio', assetId: 'audio', streamIndex: 0, sourceIn: r(13, 1000), rate: r(3, 2),
        role: 'speech', loop: false, settings: {gainDb: 0, muted: false, fadeInFrames: 0, fadeOutFrames: 0}}}],
  };
  const content = doc.clips[0]!.content;
  if (content.kind !== 'audio') throw new Error('音声の試験素材が必要です');
  const channels = [Float32Array.from({length: 500}, (_, i) => i / 500), Float32Array.from({length: 500}, (_, i) => -i / 800)];
  const pcm = {assetId: 'audio', streamIndex: 0, rate: r(3, 2), sampleRate: 1000, channels};
  const key = pcmKey(pcm.assetId, pcm.streamIndex, pcm.rate), sources = new Map([[key, pcm]]);
  const outputRate = 1200, start = 41, end = 201;
  const forward = mixAudioBlock(new ScenePlan(doc), sources, 0, end, outputRate);
  content.direction = 'reverse';
  const plan = new ScenePlan(doc), reverse = mixAudioBlock(plan, sources, 0, end, outputRate);
  for (let channel = 0; channel < 2; channel++) {
    expect(reverse[channel]!.slice(0, start)).toEqual(forward[channel]!.slice(0, start));
    expect(reverse[channel]!.slice(start)).toEqual(forward[channel]!.slice(start).reverse());
  }
  const ranges = pcmReadRanges(plan, sources, 64, 73, outputRate).get(key)!;
  const window: WindowedPcm = {...pcm, sampleCount: 500, sample(channel, index) {
    expect(ranges.some(range => range.from <= index && index < range.to)).toBe(true);
    return channels[channel]![index]!;
  }};
  expect(mixAudioBlock(plan, new Map([[key, window]]), 64, 73, outputRate))
    .toEqual(reverse.map(channel => channel.slice(64, 137)));
});

it('mixes a smooth speed ramp against raw PCM on the same source clock as video',()=>{
  const doc:SequenceDocument={
    schemaVersion:2,id:'speed-ramp-pcm',name:'速度点',revision:0,fps:r(4),resolution:{width:2,height:2},sequenceEndFrame:4,
    background:'#000000',ducking:{enabled:false,strength:'mid'},transcripts:[],transitions:[],
    assets:[{id:'audio',kind:'media',file:'source.wav',name:'原音',fingerprint:'fixture',
      streams:[{index:0,kind:'audio',duration:r(12),codec:'pcm',sampleRate:8,channels:2}]}],
    tracks:[{id:'a',kind:'audio',name:'A1',enabled:true}],
    clips:[{id:'a',trackId:'a',name:'音声',startFrame:0,durationFrames:4,clock:{offset:r(0),rate:r(1),duration:r(4)},
      content:{kind:'audio',assetId:'audio',streamIndex:0,sourceIn:r(25,4),rate:r(2),
        rateRamp:{start:r(1),end:r(3),lengthFrames:4,offsetFrames:0},role:'speech',loop:false,
        settings:{gainDb:0,muted:false,fadeInFrames:0,fadeOutFrames:0}}}],
  };
  const channels=[Float32Array.from({length:96},(_,i)=>(i-50)/16),Float32Array.from({length:96},(_,i)=>-(i-50)/32)];
  const pcm:PreparedPcm={assetId:'audio',streamIndex:0,rate:r(1),sampleRate:8,channels};
  const key=pcmKey('audio',0,r(1)),sources=new Map([[key,pcm]]),plan=new ScenePlan(doc);
  const mixed=mixAudioBlock(plan,sources,0,8,8);
  expect(mixed[0][4]).toBeCloseTo(.34375,4);
  expect(mixed[1][4]).toBeCloseTo(-.171875,4);
  const spans=pcmReadRanges(plan,sources,3,3,8).get(key)!;
  const window:WindowedPcm={...pcm,sampleCount:96,sample(channel,index){
    expect(spans.some(span=>span.from<=index&&index<span.to)).toBe(true);
    return channels[channel]![index]!;
  }};
  expect(mixAudioBlock(plan,new Map([[key,window]]),3,3,8)).toEqual(mixed.map(channel=>channel.slice(3,6)));
});

it('rejects frequencies that would fold at high ramp speeds and keeps the same bounded PCM across blocks',()=>{
  const doc=fixture(),clip=doc.clips.find(item=>item.id==='audio')!;
  if(clip.content.kind!=='audio')throw new Error('音声が必要です');
  clip.durationFrames=60;
  clip.content.rateRamp={start:r(1,2),end:r(4),lengthFrames:15,offsetFrames:0};
  const plan={document:doc,audibleClips:[clip],audioGain:()=>1};
  const sampleCount=384000, sampleRate=48000;
  const channels=[.03,.39].map(frequency=>Float32Array.from({length:sampleCount},(_,i)=>Math.sin(2*Math.PI*i*frequency)));
  const pcm={assetId:'source',streamIndex:1,rate:r(1),sampleRate,channels};
  const key=pcmKey('source',1,r(1)),sources=new Map([[key,pcm]]);
  const rms=(data:Float32Array)=>Math.sqrt(data.reduce((sum,value)=>sum+value*value,0)/data.length);
  const slow=mixAudioBlock(plan,sources,400,1024);
  expect(rms(slow[1])).toBeGreaterThan(.4);
  const fastStart=32000, size=2048, fast=mixAudioBlock(plan,sources,fastStart,size);
  expect(rms(fast[0])).toBeGreaterThan(.65);
  expect(rms(fast[1])).toBeLessThan(.02);
  const middle=fastStart+512,count=1024,spans=pcmReadRanges(plan,sources,middle,count).get(key)!;
  const window:WindowedPcm={...pcm,sampleCount,sample(channel,index){
    if(!spans.some(span=>span.from<=index&&index<span.to))throw new Error(`missing prefilter input ${index}`);
    return channels[channel]![index]!;
  }};
  expect(mixAudioBlock(plan,new Map([[key,window]]),middle,count)).toEqual(fast.map(channel=>channel.slice(512,1536)));
});
