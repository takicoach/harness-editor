import {scopeView} from './rippleOwnership.testView';
import {describe,expect,it} from 'vitest';
import {applySequenceCommand,extractSequenceWindow} from './commands';
import {archiveReservedIds,readArchivedCutGraph,resolveCutBoundary,validateCutArchive} from './cutArchive';
import type {CutArchiveEntry,SequenceDocument} from './model';
import {F0,F1,F2,F7,F8,sample,scopedCut} from './rippleScope.fixture';
import {parseSequence,serializeSequence,validateSequenceDocument} from './validate';
import {lockedSnapshot} from '../../app/native/trackEditing/trackLock';

const first=(d:SequenceDocument)=>d.cutArchive!.entries[0]!;
const scope=(e:CutArchiveEntry)=>e.rippleScope;
const v2=(e:CutArchiveEntry)=>{if(e.rippleScope?.version!==2)throw new Error('missing scope2');return e.rippleScope;};
function roundtrip(d:SequenceDocument){validateSequenceDocument(d);expect(parseSequence(serializeSequence(d))).toEqual(d);}

describe('scoped archive graph and ordinary portions',()=>{
 it('saves only editable tracks including empty tracks and closes caption source dependencies',()=>{
  const original=F2(),bytes=serializeSequence(original),d=scopedCut(original,30,60,['bgm']),e=first(d);
  expect(scopeView(e)).toEqual({version:2,trackIds:['v','a','t','empty'],referenceParticipates:true,completion:[{trackId:'v',floorFrames:30},{trackId:'a',floorFrames:30},{trackId:'t',floorFrames:30}],referenceFloorFrames:30});
  expect(e.tracks.map(t=>t.id)).toEqual(['v','a','t','empty']);expect(e.trackBoundaries!.map(t=>t.trackId)).toEqual(['v','a','t','empty']);
  expect(e.clips.some(c=>c.trackId==='bgm')).toBe(false);
  const caption=e.clips.find(c=>c.trackId==='t')!;expect(caption.anchor?.kind).toBe('source');
  const anchor=caption.anchor;if(anchor?.kind==='source')expect(e.clips.some(c=>c.id===anchor.clipOccurrenceId)).toBe(true);
  expect(e.boundary.references.every(ref=>d.clips.find(c=>c.id===ref.clipId)?.trackId==='v')).toBe(true);
  expect(serializeSequence(original)).toBe(bytes);roundtrip(d);
 });
 it('records ordinary tail whitespace even without archived media',()=>{
  const d=scopedCut(F1(),90,120,['bgm']),e=first(d);
  expect(e.clips).toEqual([]);expect(e.durationFrames).toBe(30);expect(scopeView(e).referenceFloorFrames).toBe(30);
  expect(scopeView(e).completion).toEqual([]);roundtrip(d);
 });
 it('rejects a saved source fragment requiring a protected provider atomically',()=>{
  const d=F0(),bytes=serializeSequence(d);
  expect(()=>scopedCut(d,20,80,['a'])).toThrow(expect.objectContaining({code:'PROTECTED_DEPENDENCY',targets:['t1','a1']}));expect(serializeSequence(d)).toBe(bytes);
 });
 it.each([[F7,0,1,[]],[F8,120,150,[]]] as const)('saves zero K without inventing absent completion axes', (make,start,end,completion)=>{
  const d=scopedCut(make(),start,end,make===F7?['v','a']:['bgm']);expect(scopeView(first(d)).referenceFloorFrames).toBe(0);expect(scopeView(first(d)).completion).toEqual(completion);roundtrip(d);
 });
 it('records a nonparticipating reference as zero and witnesses only an editable axis',()=>{
  const d=scopedCut(F0(),90,100,['v','a','t']),e=first(d);
  expect(scopeView(e).referenceParticipates).toBe(false);expect(scopeView(e).referenceFloorFrames).toBe(0);
  expect(e.boundary.references.every(ref=>d.clips.find(c=>c.id===ref.clipId)?.trackId==='bgm')).toBe(true);roundtrip(d);
 });
 it('keeps internal graphs schema2 metadata-free and the ordinary window all-track',()=>{
  const d=scopedCut(F0(),30,60,['bgm']),graph=readArchivedCutGraph(d,first(d));
  expect(graph.schemaVersion).toBe(2);expect(graph.rippleCompletion).toBeUndefined();validateSequenceDocument(graph);
  validateCutArchive(d,value=>{const internal=value as SequenceDocument;expect(internal.schemaVersion).toBe(2);expect(internal.rippleCompletion).toBeUndefined();validateSequenceDocument(internal);});
  const window=extractSequenceWindow(d,0,20);expect(window.tracks.some(t=>t.id==='bgm')).toBe(true);expect(window.clips.some(c=>c.trackId==='bgm')).toBe(true);
  expect(d.schemaVersion).toBe(3);roundtrip(d);
 });
 it('keeps same-scope consecutive cuts in original source order',()=>{
  const original=F0(),a=scopedCut(original,30,60,['bgm']),b=scopedCut(a,30,45,['bgm']);
  const entries=b.cutArchive!.groups![0]!.entryIds.map(id=>b.cutArchive!.entries.find(e=>e.id===id)!);
  expect(entries.map(e=>e.durationFrames)).toEqual([30,15]);
  for(const [index,e] of entries.entries())for(let f=0;f<e.durationFrames;f++)expect(sample(readArchivedCutGraph(b,e),'v',f)).toEqual(sample(original,'v',(index?60:30)+f));roundtrip(b);
 });
 it('does not group different scopes and maps each track hint independently',()=>{
  const a=scopedCut(F2(),70,80,['bgm']),b=scopedCut(a,30,40,['bgm','empty']),old=b.cutArchive!.entries.find(e=>e.id===first(a).id)!;
  expect(old.trackBoundaries!.find(t=>t.trackId==='v')!.boundary.hintFrame).toBe(60);
  expect(old.trackBoundaries!.find(t=>t.trackId==='empty')!.boundary.hintFrame).toBe(70);
  const c=scopedCut(a,70,80,['bgm','empty']);expect(c.cutArchive!.groups).toBeUndefined();roundtrip(b);roundtrip(c);
 });
 it('maps existing tail-gap references as well as hints after a second whitespace cut',()=>{
  const original=F1(),originalBytes=serializeSequence(original),a=scopedCut(original,105,110,['bgm']),bytes=serializeSequence(a),oldId=first(a).id;
  expect(first(a).boundary).toMatchObject({hintFrame:105,ambiguous:false,references:[{clipId:'v1',edge:'end',offsetFrames:15}]});
  const b=scopedCut(a,95,100,['bgm']),old=b.cutArchive!.entries.find(e=>e.id===oldId)!;
  expect(old.boundary).toEqual({hintFrame:100,ambiguous:false,references:[{clipId:'v1',edge:'end',offsetFrames:10}]});
  for(const [trackId,clipId,offset] of [['v','v1',10],['a','a1',10],['t','t1',20]] as const){
   const boundary=old.trackBoundaries!.find(t=>t.trackId===trackId)!.boundary;
   expect(boundary).toEqual({hintFrame:100,ambiguous:false,references:[{clipId,edge:'end',offsetFrames:offset}]});
   expect(resolveCutBoundary(b,{...old,boundary}).frame).toBe(100);
  }
  expect(resolveCutBoundary(b,old).frame).toBe(100);expect(resolveCutBoundary(b,old).frame).toBe(old.boundary.hintFrame);roundtrip(b);
  const loaded=parseSequence(serializeSequence(b));expect(resolveCutBoundary(loaded,loaded.cutArchive!.entries.find(e=>e.id===oldId)!).frame).toBe(100);
  expect(serializeSequence(a)).toBe(bytes);expect(serializeSequence(original)).toBe(originalBytes);
  expect(lockedSnapshot(b,new Set(['bgm']))).toEqual(lockedSnapshot(original,new Set(['bgm'])));
  expect(b.clips.filter(c=>c.trackId==='bgm')).toEqual(original.clips.filter(c=>c.trackId==='bgm'));
 });
 it('retains surviving material edges when a later cut rebinds both sides of the seam',()=>{
  const a=scopedCut(F0(),70,80,['bgm']),b=scopedCut(a,30,40,['bgm']),old=first(b);
  expect(old.boundary).toMatchObject({hintFrame:60,ambiguous:false});
  expect(old.boundary.references.map(ref=>ref.offsetFrames)).toEqual([0,0]);
  expect(resolveCutBoundary(b,old).frame).toBe(60);
  for(const binding of old.trackBoundaries!)expect(resolveCutBoundary(b,{...old,boundary:binding.boundary}).frame).toBe(60);
  roundtrip(b);
 });
 it('follows the resolved material position rather than replacing it with a stale hint',()=>{
  const a=scopedCut(F1(),105,110,['bgm']),moved=applySequenceCommand(a,{type:'move',clipIds:['v1','a1'],deltaFrames:5});
  expect(first(moved).boundary.hintFrame).toBe(105);expect(resolveCutBoundary(moved,first(moved)).frame).toBe(110);
  const b=scopedCut(moved,100,105,['bgm']),old=first(b);
  expect(old.boundary).toEqual({hintFrame:100,ambiguous:false,references:[{clipId:'v1',edge:'end',offsetFrames:10}]});
  expect(resolveCutBoundary(b,old).frame).toBe(105);roundtrip(b);
 });
 it('keeps protected nonzero offsets identical in an old all-track entry',()=>{
  const original=F1();original.clips.find(c=>c.trackId==='bgm')!.durationFrames=90;
  const a=applySequenceCommand(original,{type:'ripple-delete',startFrame:105,endFrame:110}),bytes=serializeSequence(a),protectedBoundary=structuredClone(first(a).trackBoundaries!.find(t=>t.trackId==='bgm')!.boundary);
  expect(protectedBoundary.references).toEqual([{clipId:'music',edge:'end',offsetFrames:15}]);
  const b=scopedCut(a,95,100,['bgm']),old=first(b);
  expect(scope(old)).toBeUndefined();expect(old.trackBoundaries!.find(t=>t.trackId==='bgm')!.boundary).toEqual(protectedBoundary);
  expect(old.trackBoundaries!.find(t=>t.trackId==='v')!.boundary.references).toEqual([{clipId:'v1',edge:'end',offsetFrames:10}]);
  expect(old.boundary.references.find(ref=>ref.clipId==='music')!.offsetFrames).toBe(15);
  expect(old.boundary.references.find(ref=>ref.clipId==='v1')!.offsetFrames).toBe(10);
  expect(old.boundary.ambiguous).toBe(true);expect(resolveCutBoundary(b,old).frame).toBeNull();
  expect(b.clips.filter(c=>c.trackId==='bgm')).toEqual(a.clips.filter(c=>c.trackId==='bgm'));expect(serializeSequence(a)).toBe(bytes);roundtrip(b);
 });
 it('clamps gap offsets without clearing ambiguity or replacing lost reference evidence',()=>{
  const a=scopedCut(F1(),105,110,['bgm']),b=scopedCut(a,100,110,['bgm','t']),old=first(b);
  expect(old.boundary).toEqual({hintFrame:100,ambiguous:true,references:[{clipId:'v1',edge:'end',offsetFrames:10}]});
  expect(old.trackBoundaries!.find(t=>t.trackId==='t')!.boundary).toEqual(first(a).trackBoundaries!.find(t=>t.trackId==='t')!.boundary);
  expect(resolveCutBoundary(b,old).frame).toBeNull();roundtrip(b);
  const removed=scopedCut(a,0,95,['bgm']),lost=first(removed);
  expect(lost.boundary).toEqual({hintFrame:10,ambiguous:true,references:[]});expect(resolveCutBoundary(removed,lost).frame).toBeNull();roundtrip(removed);
 });
 it('keeps legacy all-track meaning and marks a divergent canonical boundary ambiguous',()=>{
  const a=applySequenceCommand(F0(),{type:'ripple-delete',startFrame:70,endFrame:80}),b=scopedCut(a,30,40,['bgm']),old=first(b);
  expect(scope(old)).toBeUndefined();expect(old.trackBoundaries!.find(t=>t.trackId==='bgm')!.boundary.hintFrame).toBe(70);
  expect(old.trackBoundaries!.find(t=>t.trackId==='v')!.boundary.hintFrame).toBe(60);expect(resolveCutBoundary(b,old).frame).toBeNull();roundtrip(b);
 });
 it('keeps an empty canonical reference distinct from other participating empty tracks',()=>{
  const original=F1();original.clips=original.clips.filter(c=>c.trackId==='bgm');
  const a=scopedCut(original,90,100,['bgm']),b=scopedCut(a,80,85,['bgm','t']),old=first(b);
  expect(old.boundary.references).toEqual([]);expect(old.boundary.hintFrame).toBe(85);expect(resolveCutBoundary(b,old).frame).toBe(85);roundtrip(b);
 });
 it('clamps a removed hint on the editable axis and keeps protected hints fixed',()=>{
  const a=scopedCut(F2(),70,80,['bgm']),b=scopedCut(a,60,80,['bgm','empty']),old=first(b);
  expect(old.trackBoundaries!.find(t=>t.trackId==='v')!.boundary).toMatchObject({hintFrame:60,ambiguous:true});
  expect(old.trackBoundaries!.find(t=>t.trackId==='empty')!.boundary).toMatchObject({hintFrame:70,ambiguous:false});roundtrip(b);
 });
 it('reserves saved empty track IDs after removal',()=>{
  let d=scopedCut(F2(),30,40,['bgm']);d=applySequenceCommand(d,{type:'remove-track',trackId:'empty'});
  expect(()=>applySequenceCommand(d,{type:'add-track',track:{id:'empty',kind:'visual',name:'再利用',enabled:true}})).toThrow();roundtrip(d);
 });
 it('avoids existing saved track and archive identities when registering another cut',()=>{
  const d=F2();d.tracks.find(t=>t.id==='empty')!.id='cut-1';
  const a=scopedCut(d,30,40,['bgm']),reserved=new Set(archiveReservedIds(a)),b=scopedCut(a,30,40,['bgm']);
  expect(first(a).id).not.toBe('cut-1');expect(b.cutArchive!.entries.filter(e=>!a.cutArchive!.entries.some(old=>old.id===e.id)).every(e=>!reserved.has(e.id))).toBe(true);roundtrip(b);
 });
});

describe('scoped archive load validation',()=>{
 const invalid:(readonly [string,(e:CutArchiveEntry)=>void])[]=[
  ['version',e=>{(v2(e) as {version:number}).version=3;}],['unknown',e=>{Object.assign(v2(e),{extra:1});}],
  ['duplicate tracks',e=>{v2(e).trackIds.push('v');}],['missing saved track',e=>{v2(e).trackIds.pop();}],
  ['unknown completion',e=>{v2(e).completion.push({trackId:'bgm',credits:[]});}],['duplicate completion',e=>{v2(e).completion.push({...v2(e).completion[0]!});}],
  ['fraction',e=>{v2(e).completion[0]!.credits[0]!.floorFrames=0.5;}],['oversize',e=>{v2(e).completion[0]!.credits[0]!.floorFrames=31;}],
  ['reference absent',e=>{v2(e).referenceParticipates=false;}],['extra clip',e=>{e.clips[0]!.trackId='bgm';}],
  ['extra boundary',e=>{e.trackBoundaries!.push({trackId:'bgm',boundary:structuredClone(e.boundary)});}],
 ];
 it.each(invalid)('rejects %s',(_name,mutate)=>{const d=scopedCut(F0(),30,60,['bgm']);mutate(first(d));expect(()=>parseSequence(JSON.stringify(d))).toThrow();});
 it('rejects heterogeneous scope groups',()=>{
  const a=scopedCut(F2(),30,40,['bgm']),d=scopedCut(a,30,40,['bgm','empty']);
  d.cutArchive!.groups=[{id:'bad-group',entryIds:d.cutArchive!.entries.map(e=>e.id)}];expect(()=>parseSequence(JSON.stringify(d))).toThrow();
 });
});
