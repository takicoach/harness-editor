import {completionTracks,completionView} from './rippleOwnership.testView';
import {describe,expect,it} from 'vitest';
import {F0,F2,F3,F4,F7,F8} from './rippleScope.fixture';
import {planRippleScope} from './rippleScope';
import {ordinaryCompletionFloor,seedRippleCompletion,updateRippleCompletion} from './rippleCompletion';
import {applySequenceCommand,type SequenceCommand} from './commands';
import {parseSequence,serializeSequence,validateSequenceDocument} from './validate';
import {rational as r} from './time';
import {readArchivedCutGraph} from './cutArchive';
import type {SequenceDocument} from './model';

function seeded(make=F0):SequenceDocument {
 const before=make();
 return {...before,schemaVersion:3,rippleCompletion:seedRippleCompletion(before)};
}
function pure(before:SequenceDocument,command:SequenceCommand,plan?:Parameters<typeof updateRippleCompletion>[2],candidate=structuredClone(before)){
 const bytes=serializeSequence(before),next=updateRippleCompletion(before,command,plan,candidate);
 expect(serializeSequence(before)).toBe(bytes);validateSequenceDocument(next);expect(parseSequence(serializeSequence(next))).toEqual(next);return next;
}
describe('ordinary completion is a stored signed axis',()=>{
 it('seeds only actual ordinary intersections; hidden and own tails never contribute',()=>{
  const hidden=seedRippleCompletion(F2());expect(hidden.tracks.map(t=>t.trackId)).toEqual(['v','a','t']);
  const own=seedRippleCompletion(F8());expect(ordinaryCompletionFloor(own)).toBe(120);expect(own.tracks.some(t=>t.trackId==='own')).toBe(false);
  for(const initial of [90,94] as const){const d=F7(initial),seed=seedRippleCompletion(d);expect(seed.tracks).toEqual([]);expect(ordinaryCompletionFloor(seed)).toBe(d.insertOwnSpeed!.endFloor);
   d.tracks.push({id:'empty',name:'空',kind:'audio',enabled:true});expect(seedRippleCompletion(d)).toEqual(seed);}
 });
 it('empty scope and ineffective scoped plans do not introduce schema3',()=>{
  const d=F0();for(const ids of [[],d.tracks.map(t=>t.id)]){const p=planRippleScope(d,ids,{kind:'delete',startFrame:30,endFrame:60});
   const next=updateRippleCompletion(d,{type:'ripple-delete',startFrame:30,endFrame:60},p,d);expect(next).toBe(d);}
 });
 it('cutFloor commutes with max for all-track deletion; push uses strictly greater',()=>{
  const d=seeded();const p=planRippleScope(d,[],{kind:'delete',startFrame:30,endFrame:60});
  const next=pure(d,{type:'ripple-delete',startFrame:30,endFrame:60},p);expect(next.sequenceEndFrame).toBe(90);expect(ordinaryCompletionFloor(next.rippleCompletion!)).toBe(p.mapCompletionFrame(undefined,120));
  for(const atFrame of [119,120]){const p=planRippleScope(d,[],{kind:'push',atFrame,delta:10});const n=pure(d,{type:'trim',clipId:'v1',edge:'end',frame:130,ripple:true},p);expect(n.sequenceEndFrame).toBe(atFrame===120?120:130);}
 });
 it('ordinary delete, split, rename and notes retain all axes',()=>{
  for(const command of [{type:'delete',clipIds:['music']},{type:'split',clipIds:['v1'],frame:60},{type:'update-clip',clipId:'v1',patch:{name:'新しい名前'}},{type:'add-edit-note',text:'確認',frame:1,at:'2026-11-15T00:00:00.000Z'}] as SequenceCommand[]){const d=seeded(),n=applySequenceCommand(d,command);expect(completionView(n)).toEqual(completionView(d));expect(n.sequenceEndFrame).toBe(120);}
 });
 it('grows only explicit ordinary edits, not unchanged hidden material',()=>{
  const d=seeded(F2);const n=applySequenceCommand(d,{type:'move',clipIds:['v1'],linked:true,deltaFrames:10});expect(n.sequenceEndFrame).toBe(130);expect(completionTracks(n).find(t=>t.trackId==='bgm')).toBeUndefined();
 });
 it('removes contributions and detaches a deleted reference owner without later adopting its ID',()=>{
  const d=seeded();d.clips=d.clips.filter(c=>!['v','a','t'].includes(c.trackId));
  const n=applySequenceCommand(d,{type:'remove-track',trackId:'v'});expect(n.rippleCompletion!.reference).toEqual({endFrame:120,speedAxis:'fixed'});expect(completionTracks(n).some(t=>t.trackId==='v')).toBe(false);
  const back=applySequenceCommand(n,{type:'add-track',track:d.tracks[0]!});expect(back.rippleCompletion).toEqual(n.rippleCompletion);
 });
 it('new main selection, empty add/move-track and batch update axes only in children',()=>{
  let d=seeded();const meta=completionView(d);
  d=applySequenceCommand(d,{type:'batch',commands:[{type:'add-track',track:{id:'other',name:'別',kind:'visual',enabled:true}},{type:'set-main-tracks',main:{videoTrackId:'other'}},{type:'move-track',trackId:'other',index:0}]});expect(completionView(d)).toEqual(meta);
 });
 it('reorders the stored ordinary prefix without fabricating clipEnd contributions',()=>{
  const d=seeded(F2),n=applySequenceCommand(d,{type:'reorder-ranges',ranges:[{startFrame:60,endFrame:120},{startFrame:0,endFrame:30}]});expect(n.rippleCompletion!.reference.endFrame).toBe(90);expect(n.sequenceEndFrame).toBe(90);
 });
 it('signed own floor remains separate and final own deletion rejects atomically',()=>{
  const before=F7(),d:SequenceDocument={...before,schemaVersion:3,rippleCompletion:seedRippleCompletion(before)};
  const n=pure(d,{type:'update-clip',clipId:'main',patch:{name:'x'}});expect(n.sequenceEndFrame).toBe(10);expect(n.insertOwnSpeed!.endFloor).toBe(-4);
  const saved=serializeSequence(d);
  expect(()=>applySequenceCommand(d,{type:'delete',clipIds:['iv'],linked:true})).toThrow(/完成尺が負/);
  expect(serializeSequence(d)).toBe(saved);
 });
 it.each([2,3] as const)('schema%s permits final own deletion at ordinary floor zero without exposing hidden main',schemaVersion=>{
  const legacy=F7(94),d:SequenceDocument=schemaVersion===3?{...legacy,schemaVersion:3,rippleCompletion:seedRippleCompletion(legacy)}:legacy,saved=serializeSequence(d);
  const next=applySequenceCommand(d,{type:'delete',clipIds:['iv'],linked:true});
  expect(next.schemaVersion).toBe(schemaVersion);expect(next.sequenceEndFrame).toBe(0);expect(Object.hasOwn(next,'insertOwnSpeed')).toBe(false);
  expect(next.clips.map(c=>c.id)).toEqual(['main']);expect(next.clips.some(c=>c.insertOwnSpeed)).toBe(false);
  const main=d.clips.find(c=>c.id==='main')!,remaining=next.clips[0]!;
  expect({...remaining,speed:undefined}).toEqual({...main,speed:undefined});expect(remaining.speed!.source).toEqual(main.speed!.source);expect(remaining.durationFrames).toBeGreaterThan(next.sequenceEndFrame);
  if(schemaVersion===3){expect(completionView(next)).toEqual(completionView(d));expect(ordinaryCompletionFloor(next.rippleCompletion!)).toBe(0);}
  else expect(Object.hasOwn(next,'rippleCompletion')).toBe(false);
  expect(serializeSequence(d)).toBe(saved);validateSequenceDocument(next);expect(parseSequence(serializeSequence(next))).toEqual(next);
 });
 it('unknown command never silently regenerates an existing completion',()=>{
  expect(()=>updateRippleCompletion(seeded(),{type:'unknown'} as unknown as SequenceCommand,undefined,seeded())).toThrow();
 });
});

it('registered source-caption tracks share main-offset while independent music remains fixed',()=>{
 const d=F4(),m=seedRippleCompletion(d);expect(m.reference.speedAxis).toBe('main-offset');
 expect(m.tracks.filter(t=>['v','a','t'].includes(t.trackId)).map(t=>t.speedAxis)).toEqual(['main-offset','main-offset','main-offset']);
 expect(m.tracks.find(t=>t.trackId==='bgm')!.speedAxis).toBe('fixed');
});
it('existing signed axes follow speed delta and return exactly, with own end independent',()=>{
 for(const initial of [90,94] as const){const before=F7(initial),d:SequenceDocument={...before,schemaVersion:3,rippleCompletion:seedRippleCompletion(before)};
 const slow=applySequenceCommand(d,{type:'set-native-global-speed',rate:r(1)});expect(slow.rippleCompletion!.reference.endFrame).toBe(initial);expect(slow.insertOwnSpeed!.endFloor).toBe(initial);expect(slow.sequenceEndFrame).toBe(initial);
 const fast=applySequenceCommand(slow,{type:'set-native-global-speed',rate:r(16)});expect(completionView(fast)).toEqual(completionView(d));expect(fast.sequenceEndFrame).toBe(10);}
});
it('registration refuses active opaque role coverage and preserves numeric floors for known owners',()=>{
 const d=seeded(),saved=serializeSequence(d),command:SequenceCommand={type:'register-native-speed',groupId:'g',mainClipIds:['v1'],mainAudioBindings:[{audioClipId:'a1',providerId:'v1'}]};
 expect(()=>applySequenceCommand(d,command)).toThrow(/所有元/);expect(serializeSequence(d)).toBe(saved);
 const known=applySequenceCommand(F0(),{type:'ripple-delete',startFrame:110,endFrame:120,preserveTrackIds:['bgm']});
 const next=applySequenceCommand(known,command);
 expect(next.rippleCompletion!.reference).toEqual({...known.rippleCompletion!.reference,speedAxis:'main-offset'});
 expect(completionTracks(next).find(t=>t.trackId==='t')!.speedAxis).toBe('main-offset');expect(next.sequenceEndFrame).toBe(120);
});
it('internal archive/window graphs strip live completion and never downgrade the live root',()=>{
 const d=seeded(),saved=serializeSequence(d),cut=applySequenceCommand(d,{type:'ripple-delete',startFrame:30,endFrame:60});
 expect(cut.schemaVersion).toBe(3);expect(cut.rippleCompletion!.reference.endFrame).toBe(90);validateSequenceDocument(cut);
 const graph=readArchivedCutGraph(cut,cut.cutArchive!.entries[0]!);expect(graph.schemaVersion).toBe(2);expect(graph.rippleCompletion).toBeUndefined();validateSequenceDocument(graph);
 expect(serializeSequence(d)).toBe(saved);expect(parseSequence(serializeSequence(cut))).toEqual(cut);
 const cutBytes=serializeSequence(cut),restored=applySequenceCommand(cut,{type:'restore-cut',entryId:cut.cutArchive!.entries[0]!.id});
 expect(restored.schemaVersion).toBe(3);expect(completionView(restored)).toEqual(completionView(d));expect(restored.sequenceEndFrame).toBe(120);
 expect(restored.cutArchive).toBeUndefined();expect(serializeSequence(cut)).toBe(cutBytes);expect(parseSequence(serializeSequence(restored))).toEqual(restored);
});
it('the actual legacy restore coordinator retains schema3 and its original numeric contribution',()=>{
 const legacy=applySequenceCommand(F0(),{type:'ripple-delete',startFrame:30,endFrame:60});
 const d:SequenceDocument={...legacy,schemaVersion:3,rippleCompletion:seedRippleCompletion(legacy)};
 const n=applySequenceCommand(d,{type:'restore-cut',entryId:legacy.cutArchive!.entries[0]!.id});
 expect(n.schemaVersion).toBe(3);expect(n.cutArchive?.entries??[]).toEqual([]);
 expect(n.rippleCompletion?.version).toBe(2);expect(n.rippleCompletion!.reference.endFrame).toBe(120);expect(n.sequenceEndFrame).toBe(120);
});
it('aggregate-only restoration plans cannot bypass the owned restore coordinator',()=>{
 const base=F0();base.sequenceEndFrame=30;const d:SequenceDocument={...base,schemaVersion:3,rippleCompletion:seedRippleCompletion(base)};
 expect(()=>pure(d,{type:'restore-cut',entryId:'saved'},{mode:'scoped',hasEffect:true,mapCompletionFrame:(_track,f)=>f>30?f+30:f,restored:{reference:60,tracks:[{trackId:'v',endFrame:60}]}})).toThrow(/所有計画/);
});
it('saved reference ownership and per-track floors determine scope effect after main changes',()=>{
 const d=seeded();d.main={videoTrackId:'t'};d.clips=[];d.transitions=[];
 const p=planRippleScope(d,['v','a','t'],{kind:'delete',startFrame:100,endFrame:110});expect(p.hasEffect).toBe(true);
 const all=planRippleScope(d,['v','a','t','bgm'],{kind:'delete',startFrame:100,endFrame:110});expect(all.hasEffect).toBe(false);
});
it('parse rejects own floor mismatch while preserving lawful signed floor bytes',()=>{
 const before=F7(),d:SequenceDocument={...before,schemaVersion:3,rippleCompletion:seedRippleCompletion(before)};
 expect(parseSequence(serializeSequence(d)).rippleCompletion).toEqual(d.rippleCompletion);
 const wire=structuredClone(d);wire.insertOwnSpeed!.endFloor=-3;expect(()=>parseSequence(JSON.stringify(wire))).toThrow();
});

it('ripple push never promotes an implicitly shifted hidden tail to ordinary contribution',()=>{
 const base=F3(true),music=base.clips.find(c=>c.id==='music')!;music.startFrame=130;music.durationFrames=20;
 const d:SequenceDocument={...base,schemaVersion:3,rippleCompletion:seedRippleCompletion(base)};
 const n=applySequenceCommand(d,{type:'trim',clipId:'v1',edge:'end',frame:70,ripple:true});
 expect(completionTracks(n).some(t=>t.trackId==='bgm')).toBe(false);expect(n.sequenceEndFrame).toBe(130);
});
it('wire speedAxis must be a literal string, never a coercible array',()=>{
 const d=seeded() as unknown as {rippleCompletion:{reference:{speedAxis:unknown}}};d.rippleCompletion.reference.speedAxis=['fixed'];expect(()=>parseSequence(JSON.stringify(d))).toThrow();
});

it('operation references reconnect before one completion callback and timing reads final E once',async()=>{
 const {rebindOperationBasis,operationBasis}=await import('./speedOperationBasis');
 const timing=await import('./speedTimingBasis'),{vi}=await import('vitest');
 const before=F4(),d:SequenceDocument={...before,schemaVersion:3,rippleCompletion:seedRippleCompletion(before),rendering:{telopBottomOffset:null,telopFontSize:null}},candidate=structuredClone(d),saved=serializeSequence(d);
 const original=timing.rebindSpeedTiming,ends:number[]=[];
 const spy=vi.spyOn(timing,'rebindSpeedTiming').mockImplementation((previous,next,basis,fresh)=>{ends.push(next.sequenceEndFrame);return original(previous,next,basis,fresh);});
 let calls=0;
 try{
  const next=rebindOperationBasis(d,candidate,current=>{
   calls++;expect(operationBasis(current)!.order.filter(id=>current.clips.some(c=>c.id===id))).toEqual(current.clips.map(c=>c.id));
   const completed=updateRippleCompletion(d,{type:'ripple-delete',startFrame:0,endFrame:0},{mode:'scoped',hasEffect:true,mapCompletionFrame:(_track,f)=>f+30,ownershipTimeMaps:[{kind:'push',trackDeltas:d.tracks.map(t=>({trackId:t.id,pointFrame:0,deltaFrames:30})),referenceParticipates:true,referenceShift:{pointFrame:0,deltaFrames:30}}]},current);
   delete completed.rendering;return completed;
  });
  expect(calls).toBe(1);expect(ends).toEqual([90]);expect(next).toBe(candidate);expect(Object.hasOwn(next,'rendering')).toBe(false);expect(next.sequenceEndFrame).toBe(90);expect(serializeSequence(d)).toBe(saved);
 }finally{spy.mockRestore();}
});
it('completion callback failure cannot mutate the operation input or publish a candidate',async()=>{
 const {rebindOperationBasis}=await import('./speedOperationBasis');const d=F4(),saved=serializeSequence(d);
 expect(()=>rebindOperationBasis(d,structuredClone(d),()=>{throw new Error('completion rejected');})).toThrow('completion rejected');expect(serializeSequence(d)).toBe(saved);
});

it('batch and silence-cut update each time child exactly once',()=>{
 const d=seeded(),ranges=[{startFrame:10,endFrame:20},{startFrame:30,endFrame:40}];
 const silence=applySequenceCommand(d,{type:'apply-silence-cut',ranges}),batch=applySequenceCommand(d,{type:'batch',commands:[...ranges].reverse().map(range=>({type:'ripple-delete',...range}))});
 for(const next of [silence,batch]){expect(next.rippleCompletion!.reference.endFrame).toBe(100);expect(next.sequenceEndFrame).toBe(100);expect(next.revision).toBe(d.revision+1);expect(parseSequence(serializeSequence(next))).toEqual(next);}
});
it('completion cloning preserves rebuilt fragment identity in the timing ledger',async()=>{
 const {rebindOperationBasis,operationBasis}=await import('./speedOperationBasis');
 const {rememberTimingFragments}=await import('./speedTimingBasis');
 const raw=F0();raw.clips=raw.clips.filter(c=>c.id!=='t1');
 raw.clips.push({id:'color',trackId:'t',name:'色面',startFrame:20,durationFrames:80,clock:{offset:r(-2),rate:r(1),duration:r(80)},content:{kind:'scene-fade',phase:'join',color:'#000000'}});
 let legacy=applySequenceCommand(raw,{type:'register-native-speed',groupId:'g',mainClipIds:['v1'],mainAudioBindings:[{audioClipId:'a1',providerId:'v1'}]});legacy=applySequenceCommand(legacy,{type:'upgrade-native-speed-operations'});
 const d:SequenceDocument={...legacy,schemaVersion:3,rippleCompletion:seedRippleCompletion(legacy)},candidate=structuredClone(d),original=d.clips.find(c=>c.id==='color')!,saved=serializeSequence(d);
 const child=candidate.clips.find(c=>c.id==='color')!;child.id='color-child';child.startFrame=40;child.durationFrames=60;child.clock.offset=r(18);
 rememberTimingFragments(candidate,new Map([['color',[{original,slice:{from:40,to:100,start:40},clip:child}]]]));
 const next=rebindOperationBasis(d,candidate,current=>updateRippleCompletion(d,{type:'trim',clipId:'color',edge:'start',frame:40},undefined,current));
 expect(next).toBe(candidate);
 const record=operationBasis(next)!.timing!.clips.find(c=>c.original.id==='color-child')!;expect(record.logicalId).toBe('color');expect(serializeSequence(d)).toBe(saved);
 validateSequenceDocument(next);expect(parseSequence(serializeSequence(next))).toEqual(next);
});
it('main speed/reset moves only main-offset floors and own speed moves only the temporary end',()=>{
 const base=F4(),d:SequenceDocument={...base,schemaVersion:3,rippleCompletion:seedRippleCompletion(base)};
 const fast=applySequenceCommand(d,{type:'set-native-main-speed',clipId:'v1',rate:r(4)});
 expect(fast.rippleCompletion!.reference.endFrame).toBe(30);expect(completionTracks(fast).find(t=>t.trackId==='bgm')!.endFrame).toBe(60);expect(fast.sequenceEndFrame).toBe(60);
 const reset=applySequenceCommand(fast,{type:'reset-native-main-speed',clipId:'v1'});expect(completionView(reset)).toEqual(completionView(d));
 const owned=seeded(F8),short=applySequenceCommand(owned,{type:'set-native-insert-own-speed',clipId:'own1',linked:true,rate:r(2)});
 expect(completionView(short)).toEqual(completionView(owned));expect(short.sequenceEndFrame).toBe(120);expect(short.insertOwnSpeed!.endFloor).toBe(120);
});
it('negative stored contributions are lawful and never clamped by reorder or parsing',()=>{
 const base=F7(),d:SequenceDocument={...base,schemaVersion:3,rippleCompletion:seedRippleCompletion(base)};
 d.rippleCompletion!.tracks=[{trackId:'main-track',endFrame:-6,speedAxis:'main-offset'}];
 expect(parseSequence(serializeSequence(d)).rippleCompletion).toEqual(d.rippleCompletion);
 const n=pure(d,{type:'reorder-ranges',ranges:[{startFrame:0,endFrame:10}]});expect(completionView(n)).toEqual(completionView(d));
});
it('an already upgraded document is an exact no-op without recapturing baseline objects',()=>{
 const base=F4(),d:SequenceDocument={...base,schemaVersion:3,rippleCompletion:seedRippleCompletion(base)},saved=serializeSequence(d);
 const baseline=d.clips.find(c=>c.speed?.captionBaselines)?.speed?.captionBaselines;
 const next=applySequenceCommand(d,{type:'upgrade-native-speed'});expect(next).toBe(d);expect(serializeSequence(d)).toBe(saved);
 expect(d.clips.find(c=>c.speed?.captionBaselines)?.speed?.captionBaselines).toBe(baseline);
});

it('same-name updates do not recapture history or increment revision',()=>{
 const base=F4(),d:SequenceDocument={...base,schemaVersion:3,rippleCompletion:seedRippleCompletion(base)},saved=serializeSequence(d);
 expect(applySequenceCommand(d,{type:'update-clip',clipId:'v1',patch:{name:d.clips.find(c=>c.id==='v1')!.name}})).toBe(d);expect(serializeSequence(d)).toBe(saved);
});
