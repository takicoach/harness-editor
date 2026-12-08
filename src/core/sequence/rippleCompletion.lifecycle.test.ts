import {describe,expect,it} from 'vitest';
import {applySequenceCommand,type SequenceCommand} from './commands';
import {clipEnd,type SequenceDocument} from './model';
import {F0,sample,scopedCut} from './rippleScope.fixture';
import {inspectNativeSourceGaps} from './sourceGapRecovery';
import {parseSequence,serializeSequence,validateSequenceDocument} from './validate';
import {rational as r} from './time';
import {SequenceSession} from './session';
import {editRequest} from '../../server/sequence/editRequest';

function saved(d:SequenceDocument){validateSequenceDocument(d);return parseSequence(serializeSequence(d));}
function leadingGap(){
 const d=F0();d.clips=d.clips.filter(c=>c.trackId!=='t');
 // 現実の BGM は話し声と別の素材（素材置場の bgm は別ファイル）。同じ素材だと頭の赤から差し引かれる（設計 §3.3）。
 d.assets.push({id:'music-file',kind:'media',file:'media/music.m4a',name:'音楽',fingerprint:'music',streams:[{kind:'audio',index:0,codec:'aac',duration:r(10),sampleRate:48000,channels:2}]});
 const music=d.clips.find(c=>c.id==='music')!;if(music.content.kind==='audio'){music.content.assetId='music-file';music.content.streamIndex=0;}
 for(const c of d.clips.filter(c=>c.trackId==='v'||c.trackId==='a')){
  c.continuationGroupId=c.id;c.durationFrames=110;c.clock.offset=r(10);
  if(c.content.kind==='video'||c.content.kind==='audio')c.content.sourceIn=r(1,3);
 }
 validateSequenceDocument(d);return d;
}
function adoption(d:SequenceDocument):SequenceCommand {
 const gap=inspectNativeSourceGaps(d).candidates.find(c=>c.media.some(m=>m.source.start.num===0))!;
 expect(gap).toBeDefined();expect(gap.ownerChoices[0]!.durationFrames).toBe(10);
 return {type:'adopt-source-gap',candidateId:gap.id,ownerClipId:gap.ownerChoices[0]!.ownerClipId,atFrame:0};
}

describe('ripple completion command lifecycle',()=>{
 it.each([false,true])('registers source-gap archive without inserting time (schema3=%s), then restores with legacy all-track semantics',scoped=>{
  const raw=leadingGap(),before=scoped?scopedCut(raw,50,60,['bgm']):raw;
  const bytes=serializeSequence(before),command=adoption(before);
  const adopted=applySequenceCommand(before,command);
  expect(serializeSequence(before)).toBe(bytes);
  const live=structuredClone(adopted);live.revision=before.revision;
  if(before.cutArchive)live.cutArchive=before.cutArchive;else delete live.cutArchive;
  expect(live).toEqual(before);
  expect(adopted.clips).toEqual(before.clips);expect(adopted.sequenceEndFrame).toBe(120);
  expect(adopted.rippleCompletion).toEqual(before.rippleCompletion);expect(adopted.schemaVersion).toBe(scoped?3:2);
  expect(adopted.cutArchive!.entries).toHaveLength((before.cutArchive?.entries.length??0)+1);
  expect(adopted.cutArchive!.entries.slice(0,-1)).toEqual(before.cutArchive?.entries??[]);
  const entry=adopted.cutArchive!.entries.at(-1)!;expect(entry.rippleScope).toBeUndefined();
  const session=new SequenceSession('adopt',before),invalid={...command,ownerClipId:'missing'} as SequenceCommand;
  const request={sessionId:'adopt',expectedRevision:before.revision,executionId:'adopt',command};
  expect(()=>session.execute(editRequest({...request,command:invalid}))).toThrow('使用箇所');
  expect(serializeSequence(session.document)).toBe(bytes);expect(session.canUndo).toBe(false);expect(session.canRedo).toBe(false);
  const remote=session.execute(editRequest(request)).document;
  expect(serializeSequence(remote)).toBe(serializeSequence(adopted));
  const restored=saved(applySequenceCommand(saved(adopted),{type:'restore-cut',entryId:entry.id}));
  expect(restored.sequenceEndFrame).toBe(130);
  expect(restored.clips.find(c=>c.id==='music')).toEqual({...before.clips.find(c=>c.id==='music')!,startFrame:10});
  for(const track of ['v','a']){
   expect(Math.max(...restored.clips.filter(c=>c.trackId===track).map(clipEnd))).toBe(scoped?110:120);
   for(let f=0;f<10;f++){
    const actual=sample(restored,track,f)[0]!;expect(actual.source).toEqual(r(f,30));expect(actual.effect).toEqual(r(f));
   }
   for(let f=0;f<(scoped?100:110);f++)expect(sample(restored,track,f+10)).toEqual(sample(before,track,f));
  }
  const adoptedBytes=serializeSequence(adopted);
  expect(()=>session.execute(editRequest({...request,expectedRevision:adopted.revision,executionId:'stale'}))).toThrow('使用範囲');
  expect(serializeSequence(session.document)).toBe(adoptedBytes);expect(session.canUndo).toBe(true);expect(session.canRedo).toBe(false);
  expect(()=>applySequenceCommand(adopted,invalid)).toThrow('使用範囲');expect(serializeSequence(adopted)).toBe(adoptedBytes);
 });
});
