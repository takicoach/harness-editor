import {expect,it} from 'vitest';
import {editRequest} from '../../../server/sequence/editRequest';
import {audioPlanIdentity} from '../../../preview/native/audioPlanIdentity';
import {mixAudioBlock,pcmKey} from '../../../preview/native/audioMixer';
import {applySequenceCommand} from '../../../core/sequence/commands';
import {seedRippleCompletion} from '../../../core/sequence/rippleCompletion';
import {ScenePlan} from '../../../core/sequence/scenePlan';
import {labDocument,throughServer} from './__fixtures__/lab';

it('sets track gain and pan in one edit and mixes the same PCM after save',()=>{
  const before=labDocument();
  const run=throughServer(before,{type:'set-track-mix',trackId:'a1',mix:{gainDb:-6,pan:1}});
  expect(run.restoredByOneUndo).toBe(true);
  expect(audioPlanIdentity(run.after)).not.toBe(audioPlanIdentity(before));
  const clip=run.after.clips.find(item=>item.id==='a-a')!;
  const content=clip.content;
  if(content.kind!=='audio')throw new Error('expected audio');
  const sources=new Map([[pcmKey(content.assetId,content.streamIndex,content.rate),{
    assetId:content.assetId,streamIndex:content.streamIndex,rate:content.rate,sampleRate:48000,
    channels:[new Float32Array(8).fill(.5),new Float32Array(8).fill(.25)],
  }]]);
  const plan=new ScenePlan(run.after),[left,right]=mixAudioBlock(plan,sources,0,4);
  expect([...left]).toEqual([0,0,0,0]);
  for(const value of right)expect(value).toBeCloseTo(.25*10**(-.3));
});

it('refuses invalid track mix settings at the server boundary',()=>{
  expect(()=>editRequest({sessionId:'lab',executionId:'example',expectedRevision:0,command:{type:'set-track-mix',trackId:'a1',mix:{gainDb:0,pan:2}}})).toThrow();
  expect(()=>throughServer(labDocument(),{type:'set-track-mix',trackId:'v1',mix:{gainDb:0,pan:.5}})).toThrow();
});

it('preserves ordinary completion ownership on a version 3 track mix edit',()=>{
  const original=labDocument();
  const before=applySequenceCommand({...original,schemaVersion:3,rippleCompletion:seedRippleCompletion(original)},
    {type:'set-track-enabled',trackId:'a1',enabled:false});
  const run=throughServer(before,{type:'set-track-mix',trackId:'a1',mix:{gainDb:3,pan:-1}});
  expect(run.after.sequenceEndFrame).toBe(before.sequenceEndFrame);
  expect(run.after.rippleCompletion).toEqual(before.rippleCompletion);
  expect(run.restoredByOneUndo).toBe(true);
});
