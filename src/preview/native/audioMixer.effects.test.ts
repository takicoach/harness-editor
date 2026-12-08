import {expect,it} from 'vitest';
import {fixture} from '../../core/sequence/fixtures';
import {rational as r} from '../../core/sequence/time';
import {mixAudioBlock,pcmKey,pcmReadRanges,type WindowedPcm} from './audioMixer';

const rate=48000, key=pcmKey('source',1,r(1));
const signal=Float32Array.from({length:24000},(_,n)=>.25*(Math.sin(n/rate*2*Math.PI*187.5)+Math.sin(n/rate*2*Math.PI*7500)));
const pcm={assetId:'source',streamIndex:1,rate:r(1),sampleRate:rate,channels:[signal,signal]};
const sources=new Map([[key,pcm]]);
const start=8192,count=4096;
const atFrequency=(data:Float32Array,frequency:number)=>{
  let sine=0,cosine=0;
  for(let i=0;i<data.length;i++){
    const phase=(start+i)/rate*2*Math.PI*frequency;
    sine+=data[i]!*Math.sin(phase);cosine+=data[i]!*Math.cos(phase);
  }
  return Math.hypot(sine,cosine)*2/data.length;
};

it('changes the intended bands and produces identical PCM for export and windowed preview chunks',()=>{
  const document=fixture(),clip=document.clips.find(item=>item.id==='audio')!;
  if(clip.content.kind!=='audio')throw new Error('音声が必要です');
  const plan={document,audibleClips:[clip],audioGain:()=>1};
  const plain=mixAudioBlock(plan,sources,start,count);
  clip.content.audioEffects={eq:{bassDb:6,trebleDb:-6}};
  const mixed=mixAudioBlock(plan,sources,start,count);
  expect(atFrequency(mixed[0],187.5)).toBeGreaterThan(atFrequency(plain[0],187.5)*1.45);
  expect(atFrequency(mixed[0],7500)).toBeLessThan(atFrequency(plain[0],7500)*.67);
  for(const [offset,length] of [[0,763],[763,3333]] as const) {
    const ranges=pcmReadRanges(plan,sources,start+offset,length).get(key)!;
    const window:WindowedPcm={...pcm,sampleCount:signal.length,sample(_channel,at){
      if(!ranges.some(range=>range.from<=at&&at<range.to))throw new Error('PCMの窓が不足');
      return signal[at]!;
    }};
    expect(mixAudioBlock(plan,new Map([[key,window]]),start+offset,length))
      .toEqual(mixed.map(channel=>channel.slice(offset,offset+length)));
  }
});

it('applies the ceiling only when the limit is present',()=>{
  const document=fixture(),clip=document.clips.find(item=>item.id==='audio')!;
  if(clip.content.kind!=='audio')throw new Error('音声が必要です');
  const plan={document,audibleClips:[clip],audioGain:()=>1.2};
  const plain=mixAudioBlock(plan,sources,start,count)[0];
  clip.content.audioEffects={ceilingDb:-18};
  const limited=mixAudioBlock(plan,sources,start,count)[0];
  expect(Math.max(...plain)).toBeGreaterThan(.15);
  expect(Math.max(...limited.map(Math.abs))).toBeLessThanOrEqual(10**(-18/20)+1e-8);
  expect(limited.some((value,n)=>value===plain[n])).toBe(true);
});

it.each([[.6,-.15],[-.125,.5]])('limits both channels together when the signal is asymmetric (%f, %f)',(a,b)=>{
  const document=fixture(),clip=document.clips.find(item=>item.id==='audio')!;
  if(clip.content.kind!=='audio')throw new Error('音声が必要です');
  const plan={document,audibleClips:[clip],audioGain:()=>1.2};
  const stereo=new Map([[key,{...pcm,channels:[new Float32Array(signal.length).fill(a),new Float32Array(signal.length).fill(b)]}]]);
  const [dryLeft,dryRight]=mixAudioBlock(plan,stereo,start,1);
  clip.content.audioEffects={ceilingDb:-18};
  const [wetLeft,wetRight]=mixAudioBlock(plan,stereo,start,1);
  expect(Math.max(Math.abs(wetLeft[0]!),Math.abs(wetRight[0]!))).toBeLessThanOrEqual(10**(-18/20)+1e-8);
  expect(wetLeft[0]!/dryLeft[0]!).toBeCloseTo(wetRight[0]!/dryRight[0]!,6);
});

it('applies dialog cleanup and measured gain identically with preview and export boundaries',()=>{
  const document=fixture(),clip=document.clips.find(item=>item.id==='audio')!;
  if(clip.content.kind!=='audio')throw new Error('音声が必要です');
  const wave=Float32Array.from({length:24000},(_,n)=>.2+.08*Math.sin(n/rate*2*Math.PI*1875));
  const own={...pcm,channels:[wave,wave]};
  const input=new Map([[key,own]]);
  const plan={document,audibleClips:[clip],audioGain:()=>1};
  const dry=mixAudioBlock(plan,input,start,count)[0];
  clip.content.audioEffects={enhanceSpeech:true,normalizationDb:6};
  const wet=mixAudioBlock(plan,input,start,count)[0];
  expect(Math.abs(wet.reduce((a,b)=>a+b,0)/count)).toBeLessThan(.02);
  expect(atFrequency(wet,1875)).toBeGreaterThan(atFrequency(dry,1875)*2);
  const ranges=pcmReadRanges(plan,input,start+107,1129).get(key)!;
  const window:WindowedPcm={...own,sampleCount:wave.length,sample(_channel,at){
    if(!ranges.some(range=>range.from<=at&&at<range.to))throw new Error('PCMの窓が不足');
    return wave[at]!;
  }};
  expect(mixAudioBlock(plan,new Map([[key,window]]),start+107,1129)[0]).toEqual(wet.slice(107,1236));
});
