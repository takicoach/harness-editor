import {expect,it} from 'vitest';
import {speechCandidateTimes} from './speechCandidates';

const envelope=(seconds:number,voiced:Array<[number,number]>)=>Float32Array.from({length:seconds*100},(_,i)=>voiced.some(([a,b])=>i>=a*100&&i<b*100)?0.1:0.001);
it('picks the middle of voiced runs and fills the rest evenly away from them',()=>{
  expect(speechCandidateTimes(envelope(10,[[1,2],[5,7]]),10,4)).toEqual([1.5,3.875,6,8.375]);
});
it('shifts inside the runs on the next round and merges short gaps',()=>{
  expect(speechCandidateTimes(envelope(10,[[1,2],[2.2,3]]),10,1,0)).toEqual([2]);
  expect(speechCandidateTimes(envelope(10,[[1,3]]),10,1,1)).toEqual([2.4]);
});
it('falls back to evenly spaced frames without audio',()=>{
  expect(speechCandidateTimes(new Float32Array(0),20,4)).toEqual([3.25,7.75,12.25,16.75]);
});
it('still fills every slot on a short video with regular speech',()=>{
  const voiced=Array.from({length:6},(_,n)=>[n*2,n*2+1] as [number,number]);
  expect(speechCandidateTimes(envelope(12,voiced),12,16)).toHaveLength(16);
});
it('ignores speech after the end of the video (audio longer than the picture)',()=>{
  // 映像 4 秒・音 10 秒。4 秒より後の声は候補の枠を使わない。
  const times=speechCandidateTimes(envelope(10,[[1,2],[5,6],[7,8],[8.5,9.5]]),4,4);
  expect(times).toHaveLength(4);
  expect(times.every(t=>t<4)).toBe(true);
  expect(times).toContain(1.5);
  // 終わりをまたぐ声は映像の終わりで切る（0.6 秒に満たなければ使わない）。
  expect(speechCandidateTimes(envelope(10,[[3.6,6]]),4,1)).toEqual([2]);
});
