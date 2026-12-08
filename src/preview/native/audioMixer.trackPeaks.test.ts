import {expect,it} from 'vitest';
import {fixture} from '../../core/sequence/fixtures';
import {rational} from '../../core/sequence/time';
import {mixAudioBlock,pcmKey,type AudioTrackPeak} from './audioMixer';

it('reports the track PCM after gain and pan without changing the summed preview/export PCM', () => {
  const document=fixture(), clip=document.clips.find(item=>item.id==='audio')!;
  const sources=new Map([[pcmKey('source',1,rational(1)),{
    assetId:'source',streamIndex:1,rate:rational(1),sampleRate:48000,
    channels:[new Float32Array(64).fill(.5),new Float32Array(64).fill(-.25)],
  }]]);
  const plan={document,audibleClips:[clip],audioGain:()=>.5,audioPan:()=>.6};
  const peaks=new Map<string,AudioTrackPeak>();
  expect(mixAudioBlock(plan,sources,0,32,48000,peaks)).toEqual(mixAudioBlock(plan,sources,0,32,48000));
  expect(peaks.size).toBe(1);
  expect(peaks.get(clip.trackId)?.left).toBeCloseTo(.1);
  expect(peaks.get(clip.trackId)?.right).toBeCloseTo(.125);
  mixAudioBlock({...plan,audibleClips:[]},sources,0,32,48000,peaks);
  expect(peaks.size).toBe(0);
});
