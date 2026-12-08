import {describe, expect, it} from 'vitest';
import {planRippleScope, validatePreserveTrackIds, type RippleTimeEdit} from './rippleScope';
import {F0, F1, F2, F6} from './rippleScope.fixture';
import {serializeSequence} from './validate';

const cut = {kind:'delete',startFrame:30,endFrame:60} as const;
describe('pure ripple scope planning',()=>{
  it('normalizes omitted and empty scope to the legacy route',()=>{
    expect(validatePreserveTrackIds(undefined)).toBeUndefined();
    expect(validatePreserveTrackIds([])).toBeUndefined();
    expect(planRippleScope(F0(),undefined,cut).mode).toBe('legacy');
    expect(planRippleScope(F0(),[],cut).mode).toBe('legacy');
  });
  it('keeps BGM identity and maps AV/captions at half-open boundaries without changing input',()=>{
    const doc=F0(),before=serializeSequence(doc),plan=planRippleScope(doc,['bgm'],cut);
    expect(plan.editableTrackIds).toEqual(['v','a','t']);
    expect(plan.preserveTrackIds).toEqual(['bgm']);
    for(const id of ['v','a','t'])expect([29,30,59,60,120].map(f=>plan.mapFrame(id,f))).toEqual([29,30,30,30,90]);
    expect([29,30,59,60,120].map(f=>plan.mapFrame('bgm',f))).toEqual([29,30,59,60,120]);
    expect(plan.clipEdits.map(c=>c.clipId)).toEqual(['v1','a1','t1']);
    expect(plan.conflicts).toEqual([]);expect(plan.hasEffect).toBe(true);
    expect(serializeSequence(doc)).toBe(before);
  });
  it('all protected is no-op but an empty protected track leaves other tracks editable',()=>{
    const all=planRippleScope(F0(),['v','a','t','bgm'],cut);
    expect(all.hasEffect).toBe(false);expect(all.clipEdits).toEqual([]);
    expect(all.mapFrame('v',60)).toBe(60);expect(all.mapCompletionFrame('v',120)).toBe(120);
    const empty=planRippleScope(F2(),['empty'],cut);expect(empty.hasEffect).toBe(true);
    expect(empty.clipEdits.map(c=>c.clipId)).toContain('music');
  });
  it('returns document-order scope and exact original slice windows',()=>{
    const doc=F0(),plan=planRippleScope(doc,['bgm','v'],cut);
    expect(plan.preserveTrackIds).toEqual(['v','bgm']);
    expect(plan.clipEdits.find(c=>c.clipId==='a1')!.slices).toEqual([{from:0,to:30,start:0},{from:60,to:120,start:30}]);
    expect(plan.clipEdits.find(c=>c.clipId==='t1')!.slices).toEqual([{from:20,to:30,start:20},{from:60,to:80,start:30}]);
    expect(doc.revision).toBe(0);expect(doc.cutArchive).toBeUndefined();
  });
  it('identifies editable transition changes and leaves protected transitions outside the target set',()=>{
    const edited=F6(),protectedDoc=F6(true);
    expect(planRippleScope(edited,['bgm'],cut).changedTransitionIds).toEqual(edited.transitions.map(t=>t.id));
    const before=serializeSequence(protectedDoc);
    expect(planRippleScope(protectedDoc,['fixed','bgm'],cut).changedTransitionIds).toEqual([]);
    expect(serializeSequence(protectedDoc)).toBe(before);
  });
  it('retains trailing-blank-only effects and excludes clips that cannot change',()=>{
    const doc=F1();doc.clips=doc.clips.filter(c=>c.trackId==='bgm');
    const plan=planRippleScope(doc,['bgm'],cut);expect(plan.clipEdits).toEqual([]);expect(plan.hasEffect).toBe(true);
    doc.sequenceEndFrame=20;expect(planRippleScope(doc,['bgm'],cut).hasEffect).toBe(false);
    expect(planRippleScope(F0(),['bgm'],{kind:'delete',startFrame:30,endFrame:30}).hasEffect).toBe(false);
  });
  it('does not manufacture a blank edit when the reference owner is protected and only empty tracks remain editable',()=>{
    const doc=F0();doc.clips=doc.clips.filter(c=>c.trackId==='v');
    expect(planRippleScope(doc,['v'],cut).hasEffect).toBe(false);
    delete doc.main;
    expect(planRippleScope(doc,['v'],cut).hasEffect).toBe(true);
  });
  it('separates push clip starts from signed completion end boundaries',()=>{
    const plan=planRippleScope(F0(),['bgm'],{kind:'push',atFrame:60,delta:10});
    expect([59,60,61].map(f=>plan.mapFrame('v',f))).toEqual([59,70,71]);
    expect([-4,59,60,61].map(f=>plan.mapCompletionFrame('v',f))).toEqual([-4,59,60,71]);
    expect(plan.mapCompletionFrame('bgm',120)).toBe(120);
    expect(plan.mapCompletionFrame(undefined,-4)).toBe(-4);
    expect(planRippleScope(F0(),['bgm'],cut).mapCompletionFrame('v',-4)).toBe(-4);
    expect(plan.clipEdits[0]!.slices).toEqual([{from:0,to:60,start:0},{from:60,to:120,start:70}]);
  });
  it('reports both source dependency directions without rejecting ordinary links',()=>{
    for(const ids of [['t'],['a']]){
      const plan=planRippleScope(F0(),ids,cut);
      expect(plan.conflicts).toEqual([{code:'PROTECTED_DEPENDENCY',clipId:'t1',providerId:'a1',targets:['t1','a1']}]);
    }
    expect(planRippleScope(F0(),['v'],cut).conflicts).toEqual([]);
  });
  it('allows cross-scope source references whose retained source window and placement are unchanged',()=>{
    expect(planRippleScope(F0(),['t'],{kind:'delete',startFrame:90,endFrame:120}).conflicts).toEqual([]);
    expect(planRippleScope(F0(),['a'],{kind:'push',atFrame:90,delta:10}).conflicts).toEqual([]);
  });
  it.each([
    {edit:{kind:'push',atFrame:90,delta:10},slices:[{from:0,to:90,start:0},{from:90,to:120,start:100}]},
    {edit:{kind:'delete',startFrame:90,endFrame:100},slices:[{from:0,to:90,start:0},{from:100,to:120,start:90}]},
    {edit:{kind:'push',atFrame:80,delta:10},slices:[{from:0,to:80,start:0},{from:80,to:120,start:90}]},
    {edit:{kind:'delete',startFrame:80,endFrame:90},slices:[{from:0,to:80,start:0},{from:90,to:120,start:80}]},
  ] satisfies {edit:RippleTimeEdit;slices:{from:number;to:number;start:number}[]}[])(
    'allows a protected caption entirely in the original-ID first provider fragment: $edit',({edit,slices})=>{
      const doc=F0(),before=structuredClone(doc),bytes=serializeSequence(doc);
      const plan=planRippleScope(doc,['t'],edit);
      expect(plan.conflicts).toEqual([]);
      expect(plan.clipEdits.find(c=>c.clipId==='a1')!.slices).toEqual(slices);
      expect(plan.clipEdits.some(c=>c.clipId==='t1')).toBe(false);
      expect(plan.hasEffect).toBe(true);
      expect([20,79,80].map(f=>plan.mapFrame('t',f))).toEqual([20,79,80]);
      expect(doc).toEqual(before);
      expect(serializeSequence(doc)).toBe(bytes);
    });
  it.each([
    {kind:'push',atFrame:79,delta:10},
    {kind:'delete',startFrame:79,endFrame:90},
    {kind:'push',atFrame:10,delta:10},
    {kind:'delete',startFrame:0,endFrame:10},
  ] satisfies RippleTimeEdit[])(
    'rejects protected caption window splitting, provider ID rebinding, or placement changes: %j',edit=>{
      const doc=F0(),before=structuredClone(doc);
      const plan=planRippleScope(doc,['t'],edit);
      expect(plan.conflicts).toEqual([{code:'PROTECTED_DEPENDENCY',clipId:'t1',providerId:'a1',targets:['t1','a1']}]);
      expect(plan.clipEdits.some(c=>c.clipId==='t1')).toBe(false);
      expect(doc).toEqual(before);
    });
  it.each([null,'bgm',{},['bgm','bgm'],[1],[''],['bad/id'],['a'.repeat(129)],Array(10001).fill('v'),Array(1)].map(value=>[value]))('rejects malformed scope case %#',value=>{
    expect(()=>validatePreserveTrackIds(value)).toThrow();
  });
  it('accepts 10000 distinct legal IDs but resolves IDs against the live document',()=>{
    expect(validatePreserveTrackIds(Array.from({length:10000},(_,i)=>`t${i}`))).toHaveLength(10000);
    expect(()=>planRippleScope(F0(),['gone'],cut)).toThrow(expect.objectContaining({code:'MISSING_TARGET',targets:['gone']}));
    const plan=planRippleScope(F0(),['bgm'],cut);
    expect(()=>plan.mapFrame('gone',1)).toThrow(expect.objectContaining({code:'MISSING_TARGET'}));
  });
  it('rejects invalid frame ranges and unsafe mapping without rounding',()=>{
    for(const edit of [{kind:'delete',startFrame:1,endFrame:0},{kind:'delete',startFrame:0.5,endFrame:2},{kind:'push',atFrame:1,delta:-1}])
      expect(()=>planRippleScope(F0(),['bgm'],edit as typeof cut)).toThrow();
    const plan=planRippleScope(F0(),['bgm'],{kind:'push',atFrame:1,delta:1});
    expect(()=>plan.mapFrame('v',Number.MAX_SAFE_INTEGER)).toThrow(expect.objectContaining({code:'TIME_OVERFLOW'}));
    expect(()=>plan.mapFrame('v',.5)).toThrow();
  });
});
