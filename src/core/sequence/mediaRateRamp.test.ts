import { expect, it } from 'vitest';
import { applySequenceCommand } from './commands';
import { fixture } from './fixtures';
import { mediaSourceBoundaryAt, mediaSourceSampleAt, rampRateAtFrame } from './mediaSourceTime';
import { rational as r } from './time';
import {seedRippleCompletion} from './rippleCompletion';
import { parseSequence, serializeSequence } from './validate';

it.each([false,true])('keeps the smooth source map across splits (reverse=%s)', reverse => {
  const doc=fixture(),clip=doc.clips[0]!;
  if(clip.content.kind!=='video')throw new Error('映像が必要です');
  clip.durationFrames=120;
  delete clip.linkGroupId;
  if(reverse)clip.content.direction='reverse';
  doc.clips=[clip];
  const changed=applySequenceCommand(doc,{type:'set-media-ramp',clipId:clip.id,rates:{start:r(1,2),end:r(3,2)}});
  const ramp=parseSequence(serializeSequence(changed)).clips[0]!;
  expect(mediaSourceBoundaryAt(ramp,60,doc.fps)).toEqual(reverse?r(21,8):r(11,8));
  expect(mediaSourceBoundaryAt(ramp,reverse?0:120,doc.fps)).toEqual(r(4));
  const pieces=applySequenceCommand(changed,{type:'split',clipIds:[clip.id],frame:40}).clips.sort((a,b)=>a.startFrame-b.startFrame);
  for(const frame of [0,11,39,40,61,119]){
    const piece=pieces[frame<40?0:1]!;
    expect(mediaSourceSampleAt(piece,frame,doc.fps)).toEqual(mediaSourceSampleAt(ramp,frame,doc.fps));
  }
  const cleared=applySequenceCommand(changed,{type:'set-media-ramp',clipId:clip.id,rates:null});
  expect(cleared.clips[0]!.content).not.toHaveProperty('rateRamp');
  expect(mediaSourceBoundaryAt(cleared.clips[0]!,reverse?0:120,doc.fps)).toEqual(r(4));
});

it('keeps steady rates before and after two placed control points',()=>{
  const doc=fixture(),clip=doc.clips[0]!;
  delete clip.linkGroupId;
  clip.durationFrames=120;
  doc.clips=[clip];
  const command={type:'set-media-ramp' as const,clipId:clip.id,rates:{start:r(1,2),end:r(3,2),firstFrame:30,lastFrame:90}};
  const result=applySequenceCommand(doc,command).clips[0]!;
  expect([30,60,90,120].map(frame=>mediaSourceBoundaryAt(result,frame,doc.fps))).toEqual([r(1,2),r(19,16),r(5,2),r(4)]);
});

it('reverses the complete speed curve, including unevenly placed points, and restores it on a second flip',()=>{
  const doc=fixture(),clip=doc.clips[0]!;
  delete clip.linkGroupId;
  clip.durationFrames=120;
  doc.clips=[clip];
  const forward=applySequenceCommand(doc,{type:'set-media-ramp',clipId:clip.id,
    rates:{start:r(1,2),end:r(3,2),firstFrame:20,lastFrame:85}});
  const reverse=applySequenceCommand(forward,{type:'set-media-direction',clipId:clip.id,reverse:true});
  const a=forward.clips[0]!,b=reverse.clips[0]!;
  if(a.content.kind!=='video'||b.content.kind!=='video')throw new Error('映像が必要です');
  expect(b.content.rateRamp).toEqual(a.content.rateRamp);
  for(let frame=0;frame<120;frame++)expect(mediaSourceSampleAt(b,frame,doc.fps))
    .toEqual(mediaSourceSampleAt(a,119-frame,doc.fps));
  const speed=rampRateAtFrame(b.content.rateRamp!);
  expect([0,35,100,120].map(at=>speed(120-at))).toEqual([1.5,1.5,.5,.5]);
  expect(speed(120-67.5)).toBeCloseTo(1);
  expect(applySequenceCommand(reverse,{type:'set-media-direction',clipId:clip.id,reverse:false}).clips).toEqual(forward.clips);
});

it('preserves version 3 completion ownership and canonical bytes through reverse and speed points',()=>{
  const doc=fixture();
  doc.clips=doc.clips.filter(item=>item.id!=='telop');
  const original={...doc,schemaVersion:3 as const,rippleCompletion:seedRippleCompletion(doc)};
  const baseline=applySequenceCommand(original,{type:'set-track-enabled',trackId:'v1',enabled:false});
  const reverse=applySequenceCommand(baseline,{type:'set-media-direction',clipId:'video',reverse:true});
  const ramp=applySequenceCommand(reverse,{type:'set-media-ramp',clipId:'video',rates:{start:r(1,2),end:r(3,2)}});
  for(const doc of [reverse,ramp]){
    expect(doc.schemaVersion).toBe(3);
    expect(doc.rippleCompletion).toEqual(baseline.rippleCompletion);
    expect(parseSequence(serializeSequence(doc))).toEqual(doc);
  }
});
