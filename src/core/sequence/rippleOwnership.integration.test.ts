import {SequenceSession} from './session';
import {F0} from './rippleScope.fixture';
import {parseSequence as frozenV1Parse} from './__fixtures__/ownership-v1-reader/reader.mjs';
import { expect, it } from 'vitest';
import { ownershipInput, ownershipCut, ownershipMoved, historicalZeroMainInput } from './rippleOwnershipV2.fixture';
import { applySequenceCommand, previewCutRestoration, previewSilenceCuts } from './commands';
import { rational } from './time';
import { parseSequence, serializeSequence, sequenceContentBytes } from './validate';
import { readFileSync } from 'node:fs';
import {fixedHistoricalOwnership,historicalWithNewN,historicalKnown80,zeroCreditClockInput} from './rippleOwnershipO4.fixture';

it('O4-C01 first effective scoped cut publishes known completion2 and scope2', () => {
  const cut = ownershipCut();
  expect(cut.rippleCompletion?.version).toBe(2);
  expect(cut.cutArchive?.entries[0]?.rippleScope?.version).toBe(2);
  expect(serializeSequence(parseSequence(serializeSequence(cut)))).toBe(serializeSequence(cut));
});

it.each([['right', 2, 1, 120], ['right', 1, 2, 180], ['whole', 2, 1, 120], ['whole', 1, 2, 180]] as const)(
  'O4-C02 %s independence then global %i/%i retains E%i', (which, num, den, end) => {
    const before = ownershipMoved(which), bytes = serializeSequence(before);
    const after = applySequenceCommand(before, { type: 'set-native-global-speed', rate: rational(num, den) });
    expect(after.sequenceEndFrame).toBe(end);
    expect(serializeSequence(before)).toBe(bytes);
  },
);

it('O4-C03 actual scope2 full restore consumes its band and preserves closed ownership after reload', () => {
  const cut = parseSequence(serializeSequence(ownershipCut()));
  const restored = applySequenceCommand(cut, { type: 'restore-cut', entryId: cut.cutArchive!.entries[0]!.id });
  expect(restored.sequenceEndFrame).toBe(120);
  expect(restored.cutArchive).toBeUndefined();
  expect(restored.rippleCompletion?.version).toBe(2);
  expect(serializeSequence(parseSequence(serializeSequence(restored)))).toBe(serializeSequence(restored));
});

it('O4-C04 actual partial restore leaves independently closed saved descendants for a second reload/restore', () => {
  const cut = ownershipCut(), entryId = cut.cutArchive!.entries[0]!.id;
  const partial = applySequenceCommand(cut, { type: 'restore-cut', entryId, range: { startFrame: 10, endFrame: 20 } });
  expect(partial.sequenceEndFrame).toBe(100);
  const reloaded = parseSequence(serializeSequence(partial));
  expect(reloaded.cutArchive!.entries.map(e => e.durationFrames)).toEqual([10, 10]);
  const right = reloaded.cutArchive!.entries.find(e => e.origin.startFrame === 50)!;
  const restored = applySequenceCommand(reloaded, { type: 'restore-cut', entryId: right.id });
  expect(restored.sequenceEndFrame).toBe(110);
  expect(serializeSequence(parseSequence(serializeSequence(restored)))).toBe(serializeSequence(restored));
});

it('O4-C05 effective historical scope1 restore retains legacy portions and creates opaque restored coverage', () => {
  const old = parseSequence(readFileSync(new URL('./__fixtures__/ownership-v1-documents/cut.json', import.meta.url), 'utf8'));
  const restored = applySequenceCommand(old, { type: 'restore-cut', entryId: old.cutArchive!.entries[0]!.id });
  expect(restored.sequenceEndFrame).toBe(120);
  expect(restored.rippleCompletion?.version).toBe(2);
  if (restored.rippleCompletion?.version !== 2) throw new Error('missing ownership');
  expect(restored.rippleCompletion.opaqueGroups.length).toBeGreaterThan(0);
  expect(serializeSequence(parseSequence(serializeSequence(restored)))).toBe(serializeSequence(restored));
});

it.each([false,true])('O4-C06 historical zero main does not invalidate an actual positive tail/gap restore (gap=%s)', gap => {
  const source=historicalZeroMainInput(gap);
  const cut=applySequenceCommand(source,{type:'ripple-delete',startFrame:0,endFrame:gap?80:60,preserveTrackIds:['protected-support']});
  const fast=parseSequence(serializeSequence(applySequenceCommand(cut,{type:'set-native-global-speed',rate:rational(4)})));
  const entry=fast.cutArchive!.entries[0]!,range={startFrame:1,endFrame:60};
  expect(previewCutRestoration(fast,entry.id,range).durationFrames).toBe(59);
  expect(previewCutRestoration(fast,entry.id,{startFrame:10,endFrame:40},0).durationFrames).toBe(30);
  for(const rejected of [{startFrame:0,endFrame:1},{startFrame:0,endFrame:30},{startFrame:0,endFrame:gap?80:60}]){
    expect(()=>previewCutRestoration(fast,entry.id,rejected,0)).toThrow();
    expect(()=>applySequenceCommand(fast,{type:'restore-cut',entryId:entry.id,range:rejected,atFrame:0})).toThrow();
  }
  if(gap){expect(previewCutRestoration(fast,entry.id,{startFrame:1,endFrame:80},0).durationFrames).toBe(64);expect(()=>applySequenceCommand(fast,{type:'restore-cut',entryId:entry.id,range:{startFrame:1,endFrame:80},atFrame:0})).not.toThrow();}
  const restored=applySequenceCommand(fast,{type:'restore-cut',entryId:entry.id,range,atFrame:0});
  expect(serializeSequence(parseSequence(serializeSequence(restored)))).toBe(serializeSequence(restored));
  const tiny=restored.cutArchive!.entries.find(e=>e.origin.startFrame===0)!;
  const bytes=serializeSequence(restored);
  expect(()=>previewCutRestoration(restored,tiny.id)).toThrow();
  expect(()=>applySequenceCommand(restored,{type:'restore-cut',entryId:tiny.id,atFrame:0})).toThrow();
  expect(serializeSequence(restored)).toBe(bytes);
  const slow=parseSequence(serializeSequence(applySequenceCommand(restored,{type:'set-native-global-speed',rate:rational(1)})));
  expect(previewCutRestoration(slow,tiny.id,undefined,0).durationFrames).toBe(1);
  expect(applySequenceCommand(slow,{type:'restore-cut',entryId:tiny.id,atFrame:0}).clips.some(c=>c.speed?.kind==='main'&&c.durationFrames===1)).toBe(true);
  if(gap){
    const right=restored.cutArchive!.entries.find(e=>e.origin.startFrame===60)!;
    expect(previewCutRestoration(restored,right.id).durationFrames).toBe(5);
    const withMain=applySequenceCommand(restored,{type:'restore-cut',entryId:right.id,atFrame:59});
    expect(withMain.clips.some(c=>c.speed?.kind==='main'&&c.speed.source.sourceStart.num===60&&c.durationFrames===5)).toBe(true);
    expect(serializeSequence(parseSequence(serializeSequence(withMain)))).toBe(serializeSequence(withMain));
  }
});

it.each([[2,1,15,60],[1,2,60,240]] as const)('O4-C07 scope2 full restore at %i/%i materializes %i frames and E%i', (num,den,duration,end) => {
  const fast=applySequenceCommand(ownershipCut(),{type:'set-native-global-speed',rate:rational(num,den)}),entry=fast.cutArchive!.entries[0]!;
  expect(previewCutRestoration(fast,entry.id).durationFrames).toBe(duration);
  const restored=applySequenceCommand(fast,{type:'restore-cut',entryId:entry.id});
  expect(restored.sequenceEndFrame).toBe(end);
  expect(serializeSequence(parseSequence(serializeSequence(restored)))).toBe(serializeSequence(restored));
});

it('O4-C08 saved/reloaded old C and new N on the same track retain opposite role permissions',()=>{
  const before=parseSequence(serializeSequence(historicalWithNewN())),bytes=serializeSequence(before);
  const register=(clipId:string)=>({type:'register-native-speed' as const,groupId:'g',mainClipIds:[clipId],mainAudioBindings:clipId==='v1'?[{audioClipId:'a1',providerId:'v1'}]:[]});
  expect(()=>applySequenceCommand(before,register('v1'))).toThrow(expect.objectContaining({code:'COMPLETION_OWNERSHIP_UNKNOWN'}));
  expect(serializeSequence(before)).toBe(bytes);
  const next=applySequenceCommand(before,register('N'));
  if(next.rippleCompletion?.version!==2)throw new Error('missing ownership');
  const root=next.rippleCompletion,old=root.owners.find(o=>o.binding.kind==='clip'&&o.binding.clipId==='v1')!,fresh=root.owners.find(o=>o.binding.kind==='clip'&&o.binding.clipId==='N')!;
  expect(old.opaqueGroups.length).toBeGreaterThan(0);expect(fresh.opaqueGroups).toEqual([]);
  expect(root.tracks.find(t=>t.trackId==='v')!.credits).toEqual(expect.arrayContaining([
    expect.objectContaining({endFrame:120,speedAxis:'fixed',owner:{kind:'opaque',groupId:old.opaqueGroups[0]}}),
    expect.objectContaining({endFrame:150,speedAxis:'main-offset',owner:{kind:'known',ownerId:fresh.id}}),
  ]));
  expect(serializeSequence(parseSequence(serializeSequence(next)))).toBe(serializeSequence(next));
});

it('O4-C09 ambiguous preview requires the same explicit location as apply and never consumes IDs across calls',()=>{
  const input=ownershipCut();input.cutArchive!.entries[0]!.boundary.ambiguous=true;
  const before=parseSequence(serializeSequence(input)),entry=before.cutArchive!.entries[0]!,bytes=serializeSequence(before);
  expect(()=>previewCutRestoration(before,entry.id)).toThrow();
  expect(()=>previewCutRestoration(before,entry.id,undefined,before.sequenceEndFrame+1)).toThrow();
  const first=applySequenceCommand(before,{type:'restore-cut',entryId:entry.id,atFrame:0});
  expect(previewCutRestoration(before,entry.id,undefined,0)).toEqual({durationFrames:30});
  expect(previewCutRestoration(before,entry.id,undefined,0)).toEqual({durationFrames:30});
  expect(serializeSequence(applySequenceCommand(before,{type:'restore-cut',entryId:entry.id,atFrame:0}))).toBe(serializeSequence(first));
  expect(serializeSequence(before)).toBe(bytes);
});

it('O4-C10 async silence preview shares one command inventory and releases it at every checkpoint',async()=>{
  const before=ownershipCut(),bytes=serializeSequence(before),ranges=[{startFrame:5,endFrame:10},{startFrame:40,endFrame:50}];
  const expected=applySequenceCommand(before,{type:'apply-silence-cut',ranges});
  const independent=applySequenceCommand(before,{type:'split',clipIds:['v1'],frame:15});
  let checkpoints=0;
  const preview=await previewSilenceCuts(before,ranges,async()=>{
    checkpoints++;
    expect(serializeSequence(applySequenceCommand(before,{type:'split',clipIds:['v1'],frame:15}))).toBe(serializeSequence(independent));
    await Promise.resolve();
  });
  expect(checkpoints).toBeGreaterThan(0);
  expect(serializeSequence(preview)).toBe(serializeSequence(expected));
  expect(serializeSequence(before)).toBe(bytes);
});

it('O4-C11 a rejected async checkpoint restores ambient IDs before later commands',async()=>{
  const before=ownershipCut(),ranges=[{startFrame:5,endFrame:10}],command={type:'split' as const,clipIds:['v1'],frame:15};
  const expected=serializeSequence(applySequenceCommand(before,command));
  await expect(previewSilenceCuts(before,ranges,async()=>{throw new Error('cancelled checkpoint');})).rejects.toThrow('cancelled checkpoint');
  expect(serializeSequence(applySequenceCommand(before,command))).toBe(expected);
});

it.each([[2,1,20,5,20],[1,2,50,20,20]] as const)('O4-C12 empty-credit independent canonical clock q%i/%i survives both remnant orders', (num,den,middle,leftLength,rightLength)=>{
  const source=zeroCreditClockInput(),cut=applySequenceCommand(source,{type:'ripple-delete',startFrame:0,endFrame:60,preserveTrackIds:['reference']});
  const fast=parseSequence(serializeSequence(applySequenceCommand(cut,{type:'set-native-global-speed',rate:rational(num,den)})));
  const entry=fast.cutArchive!.entries[0]!,scope=entry.rippleScope;
  expect(scope).toMatchObject({version:2,referenceParticipates:false,reference:{floorFrames:0,speedAxis:'fixed',projection:{kind:'fixed'}},completion:[],canonicalProjection:{kind:'main-clock',originFrame:0}});
  expect(previewCutRestoration(fast,entry.id,{startFrame:10,endFrame:40},0).durationFrames).toBe(middle);
  const partial=parseSequence(serializeSequence(applySequenceCommand(fast,{type:'restore-cut',entryId:entry.id,range:{startFrame:10,endFrame:40},atFrame:0})));
  const left=partial.cutArchive!.entries.find(e=>e.origin.startFrame===0)!,right=partial.cutArchive!.entries.find(e=>e.origin.startFrame===40)!;
  expect(left.rippleScope).toMatchObject({completion:[],canonicalProjection:{kind:'main-clock',originFrame:0}});
  expect(right.rippleScope).toMatchObject({completion:[],canonicalProjection:{kind:'main-clock',originFrame:40}});
  if(scope?.version!==2||left.rippleScope?.version!==2||right.rippleScope?.version!==2)throw new Error('scope missing');
  expect(left.rippleScope.clocks[0]!.id).toBe(scope.clocks[0]!.id);
  expect(right.rippleScope.clocks[0]!.id).not.toBe(scope.clocks[0]!.id);
  expect(right.rippleScope.clocks[0]!.input).toEqual(scope.clocks[0]!.input);
  for(const reverse of [false,true]){
    let current=partial;
    for(const side of reverse?['right','left']:['left','right']){
      const id=side==='left'?left.id:right.id,at=side==='left'?0:reverse?30:num===2?40:50;
      expect(previewCutRestoration(current,id,undefined,at).durationFrames).toBe(side==='left'?leftLength:rightLength);
      current=parseSequence(serializeSequence(applySequenceCommand(current,{type:'restore-cut',entryId:id,atFrame:at})));
      expect(current.rippleCompletion).toMatchObject({reference:{endFrame:0,speedAxis:'fixed'},tracks:[]});
    }
    expect(current.sequenceEndFrame).toBe(num===2?60:70);
    expect(current.clips.filter(c=>c.insertOwnSpeed).sort((a,b)=>a.startFrame-b.startFrame).map(c=>c.content.kind==='video'?c.content.sourceIn:null)).toEqual([rational(0),rational(10),rational(40)]);
    expect(current.clips.filter(c=>c.insertOwnSpeed).sort((a,b)=>a.startFrame-b.startFrame).map(c=>[c.startFrame,c.durationFrames])).toEqual(num===2?[[0,10],[10,30],[40,20]]:[[0,10],[20,30],[50,20]]);
  }
});
it('O4-C13 original fixed own band uses fixed canonical length after global speed',()=>{
  const cut=applySequenceCommand(zeroCreditClockInput(true),{type:'ripple-delete',startFrame:0,endFrame:60,preserveTrackIds:['reference']});
  const fast=applySequenceCommand(cut,{type:'set-native-global-speed',rate:rational(2)}),entry=fast.cutArchive!.entries[0]!;
  expect(entry.rippleScope).toMatchObject({canonicalProjection:{kind:'fixed'},clocks:[],completion:[]});
  expect(previewCutRestoration(fast,entry.id,{startFrame:10,endFrame:40},0).durationFrames).toBe(30);
  const partial=parseSequence(serializeSequence(applySequenceCommand(fast,{type:'restore-cut',entryId:entry.id,range:{startFrame:10,endFrame:40},atFrame:0})));
  expect(partial.cutArchive!.entries.map(e=>previewCutRestoration(partial,e.id,undefined,0).durationFrames)).toEqual([10,20]);
});

it('O4-C14 known80 does not erase old coverage while new N80 remains transferable',()=>{
  const d=parseSequence(serializeSequence(historicalKnown80()));
  if(d.rippleCompletion?.version!==2)throw new Error('ownership missing');
  const root=d.rippleCompletion,old=root.owners.find(o=>o.binding.kind==='clip'&&o.binding.clipId==='v1')!,fresh=root.owners.find(o=>o.binding.kind==='clip'&&o.binding.clipId==='N')!;
  expect(old.opaqueGroups.length).toBeGreaterThan(0);expect(fresh.opaqueGroups).toEqual([]);
  expect(root.tracks.find(t=>t.trackId==='v')!.credits).toEqual(expect.arrayContaining([
    expect.objectContaining({endFrame:90,speedAxis:'fixed',owner:{kind:'opaque',groupId:old.opaqueGroups[0]}}),
    expect.objectContaining({endFrame:80,speedAxis:'fixed',owner:{kind:'known',ownerId:fresh.id}}),
  ]));
  const register=(id:string)=>({type:'register-native-speed' as const,groupId:'g',mainClipIds:[id],mainAudioBindings:[]});
  const old80=parseSequence(serializeSequence(historicalKnown80(false)));
  if(old80.rippleCompletion?.version!==2)throw new Error('old ownership missing');
  const old80Owner=old80.rippleCompletion.owners.find(o=>o.binding.kind==='clip'&&o.binding.clipId==='v1')!;
  expect(old80.rippleCompletion.tracks.find(t=>t.trackId==='v')!.credits).toEqual(expect.arrayContaining([expect.objectContaining({endFrame:80,speedAxis:'fixed',owner:{kind:'known',ownerId:old80Owner.id}})]));
  expect(()=>applySequenceCommand(old80,register('v1'))).toThrow(expect.objectContaining({code:'COMPLETION_OWNERSHIP_UNKNOWN'}));
  expect(()=>applySequenceCommand(d,register('v1'))).toThrow(expect.objectContaining({code:'COMPLETION_OWNERSHIP_UNKNOWN'}));
  const next=applySequenceCommand(d,register('N'));
  expect(next.rippleCompletion?.version===2&&next.rippleCompletion.tracks.find(t=>t.trackId==='v')!.credits.find(c=>c.owner.kind==='known'&&c.owner.ownerId===fresh.id)?.speedAxis).toBe('main-offset');
});

it('O4-C15 real linked fixed restore has P30 I35 D35 versus canonical30 with strict F=P',()=>{
  let source=ownershipInput();
  for(const [original,id,track,kind] of [['v1','bv','bv-track','visual'],['a1','ba','ba-track','audio']] as const){
    const clip=structuredClone(source.clips.find(c=>c.id===original)!);clip.id=id;clip.trackId=track;clip.linkGroupId='B';delete clip.speed;
    source=applySequenceCommand(source,{type:'add-track',track:{id:track,kind,name:id,enabled:true}});
    source=applySequenceCommand(source,{type:'insert',clips:[clip]});
  }
  let d=applySequenceCommand(source,{type:'ripple-delete',startFrame:30,endFrame:60,preserveTrackIds:['bgm']});
  d=applySequenceCommand(d,{type:'move',clipIds:d.clips.filter(c=>c.trackId==='bv-track').map(c=>c.id),deltaFrames:5,linked:false});
  d=parseSequence(serializeSequence(d));
  const entry=d.cutArchive!.entries[0]!,oldIds=new Set(d.clips.map(c=>c.id));
  expect(previewCutRestoration(d,entry.id).durationFrames).toBe(30);
  const next=parseSequence(serializeSequence(applySequenceCommand(d,{type:'restore-cut',entryId:entry.id})));
  const audio=next.clips.filter(c=>c.trackId==='ba-track').sort((a,b)=>a.startFrame-b.startFrame);
  expect(audio.map(c=>[c.startFrame,c.durationFrames])).toEqual([[0,30],[35,30],[65,60]]);
  expect(next.clips.find(c=>!oldIds.has(c.id)&&c.trackId==='bv-track')!.startFrame).toBe(35);
  // The still-linked live component shares max D35: video F95 becomes130,
  // while audio F90 becomes125. The saved AV pair itself is aligned at I35.
  expect(next.sequenceEndFrame).toBe(130);
  if(next.rippleCompletion?.version!==2)throw new Error('ownership missing');
  expect(next.rippleCompletion.reference.endFrame).toBe(120);
  const credits=next.rippleCompletion.tracks.find(t=>t.trackId==='ba-track')!.credits;
  // Snapshot retains K30 for the saved source piece and the source-right
  // history; each independently contributes I35+K30, without coalescing.
  if(entry.rippleScope?.version!==2)throw new Error('scope missing');
  expect(entry.rippleScope.completion.find(t=>t.trackId==='ba-track')!.credits.map(c=>c.floorFrames)).toEqual([30,30]);
  expect(credits.map(c=>c.endFrame).sort((a,b)=>a-b)).toEqual([30,30,65,65,125]);
  expect(credits.every(c=>c.speedAxis==='fixed')).toBe(true);
  expect(next.clips.find(c=>c.id==='music')).toEqual(source.clips.find(c=>c.id==='music'));
});

function captionOwner(d:import('./model').SequenceDocument,id:string){
  if(d.rippleCompletion?.version!==2)throw new Error('completion2 missing');
  const root=d.rippleCompletion,owner=root.owners.find(o=>o.binding.kind==='clip'&&o.binding.clipId===id)!;
  return {owner,credits:root.tracks.flatMap(t=>t.credits).filter(c=>c.owner.kind==='known'&&c.owner.ownerId===owner.id)};
}
function plainCaptionInput(){const d=F0();d.clips.find(c=>c.id==='t1')!.anchor={kind:'timeline'};return applySequenceCommand(d,{type:'ripple-delete',startFrame:100,endFrame:110,preserveTrackIds:['bgm']});}
it.each([false,true])('O4-F1 plain caption split is one source transaction with exact owner/credit inheritance (registered media=%s)',registered=>{
  const plain=plainCaptionInput(),input=registered?applySequenceCommand(plain,{type:'register-native-speed',groupId:'caption-background',mainClipIds:['v1'],mainAudioBindings:[{audioClipId:'a1',providerId:'v1'}]}):plain,bytes=serializeSequence(input),parent=captionOwner(input,'t1');
  const command={type:'split-caption' as const,clipId:'t1',frame:30,leftText:'left',rightText:'right'};
  const control=applySequenceCommand(input,{type:'split',clipIds:['t1'],frame:30,linked:false});
  const result=parseSequence(serializeSequence(applySequenceCommand(input,command))),right=result.clips.find(c=>c.trackId==='t'&&c.startFrame===30)!;
  const leftOwner=captionOwner(result,'t1'),rightOwner=captionOwner(result,right.id);
  expect([leftOwner.credits.map(c=>c.endFrame),rightOwner.credits.map(c=>c.endFrame)]).toEqual([[30],[80]]);
  expect(leftOwner.owner.id).toBe(parent.owner.id);expect(rightOwner.credits[0]!.id).toBe(parent.credits[0]!.id);
  expect(leftOwner.credits[0]!.id).not.toBe(parent.credits[0]!.id);
  expect([leftOwner.owner.opaqueGroups,rightOwner.owner.opaqueGroups]).toEqual([[],[]]);
  expect([...leftOwner.credits,...rightOwner.credits].map(c=>c.speedAxis)).toEqual(['fixed','fixed']);
  expect(result.rippleCompletion).toEqual(control.rippleCompletion);expect(result.revision).toBe(input.revision+1);expect(serializeSequence(input)).toBe(bytes);
});
it('O4-F2 plain caption merge retains both credit IDs on the source-first owner',()=>{
  const base=plainCaptionInput(),caption=structuredClone(base.clips.find(c=>c.id==='t1')!);caption.id='t2';caption.startFrame=80;caption.durationFrames=20;caption.clock.duration=rational(20);
  const input=applySequenceCommand(base,{type:'insert',clips:[caption]}),bytes=serializeSequence(input),first=captionOwner(input,'t1'),second=captionOwner(input,'t2');
  const result=parseSequence(serializeSequence(applySequenceCommand(input,{type:'merge-captions',firstClipId:'t1',secondClipId:'t2'}))),merged=captionOwner(result,'t1');
  expect(merged.owner.id).toBe(first.owner.id);expect(merged.owner.opaqueGroups).toEqual([]);
  expect(merged.credits.map(c=>[c.id,c.endFrame,c.speedAxis])).toEqual([...first.credits,...second.credits].map(c=>[c.id,c.endFrame,c.speedAxis]));
  expect(merged.credits.map(c=>c.endFrame)).toEqual([80,100]);expect(result.revision).toBe(input.revision+1);expect(serializeSequence(input)).toBe(bytes);
});
it.each(['split','merge'] as const)('O4-F3 historical v1 same-class plain caption %s migrates conservatively',kind=>{
  const input=fixedHistoricalOwnership();
  if(kind==='merge'){input.clips.find(c=>c.id==='t1')!.anchor={kind:'timeline'};const second=structuredClone(input.clips.find(c=>c.id==='t1')!);second.id='t2';second.startFrame=80;second.durationFrames=20;second.clock.duration=rational(20);input.clips.push(second);}
  const bytes=serializeSequence(input);expect(()=>frozenV1Parse(bytes)).not.toThrow();
  const command=kind==='split'?{type:'split-caption' as const,clipId:'t1',frame:30,leftText:'left',rightText:'right'}:{type:'merge-captions' as const,firstClipId:'t1',secondClipId:'t2'};
  const result=parseSequence(serializeSequence(applySequenceCommand(input,command)));
  if(result.rippleCompletion?.version!==2)throw new Error('missing migration');
  const owners=result.rippleCompletion.owners.filter(o=>o.binding.kind==='clip'&&result.clips.some(c=>o.binding.kind==='clip'&&c.id===o.binding.clipId&&c.trackId==='t'));
  expect(owners).toHaveLength(kind==='split'?2:1);
  const opaque=result.rippleCompletion.tracks.find(t=>t.trackId==='t')!.credits[0]!.owner;if(opaque.kind!=='opaque')throw new Error('opaque credit missing');
  expect(owners.map(o=>o.opaqueGroups)).toEqual(Array.from({length:kind==='split'?2:1},()=>[opaque.groupId]));
  expect(result.rippleCompletion.tracks.find(t=>t.trackId==='t')!.credits.map(c=>[c.endFrame,c.speedAxis,c.owner.kind])).toEqual([[80,'fixed','opaque']]);
  expect(serializeSequence(input)).toBe(bytes);expect(result.revision).toBe(input.revision+1);
});
it('O4-F4 default allocation handles a real 301-owner zero-credit document after reload',()=>{
  let d=F0();const template=d.clips.find(c=>c.id==='v1')!;
  d.clips=Array.from({length:300},(_,i)=>{const c=structuredClone(template);c.id='video'+i;c.startFrame=100+i*3;c.durationFrames=3;c.clock={offset:rational(0),rate:rational(1),duration:rational(3)};delete c.linkGroupId;return c;});
  d.tracks.push({id:'own',kind:'visual',name:'own',enabled:true});const own=structuredClone(template);own.id='ownclip';own.trackId='own';own.startFrame=0;own.durationFrames=60;own.clock={offset:rational(0),rate:rational(1),duration:rational(60)};delete own.linkGroupId;d.clips.push(own);d.sequenceEndFrame=60;
  d=applySequenceCommand(d,{type:'register-native-insert-own-speed',clipId:'ownclip',linked:false});
  const input=parseSequence(serializeSequence(applySequenceCommand(d,{type:'ripple-delete',startFrame:0,endFrame:60,preserveTrackIds:['own']}))),bytes=serializeSequence(input);
  if(input.rippleCompletion?.version!==2)throw new Error('missing root');expect(input.rippleCompletion.owners.map(o=>o.id)).toEqual(Array.from({length:301},(_,i)=>'rco-'+(i+1)));expect(input.rippleCompletion.tracks).toEqual([]);
  let next=parseSequence(serializeSequence(applySequenceCommand(input,{type:'split',clipIds:['video2'],frame:47,linked:false})));
  expect(next.clips).toHaveLength(302);next=parseSequence(serializeSequence(applySequenceCommand(next,{type:'split',clipIds:['video3'],frame:50,linked:false})));
  if(next.rippleCompletion?.version!==2)throw new Error('missing root');expect(next.rippleCompletion.owners).toHaveLength(303);expect(new Set(next.rippleCompletion.owners.map(o=>o.id)).size).toBe(303);expect(serializeSequence(input)).toBe(bytes);
});

it('O4-F7 plain caption inside batch publishes one revision and one undo entry, and rolls back later failure',()=>{
  const input=plainCaptionInput(),bytes=sequenceContentBytes(input),session=new SequenceSession('plain-compound',input);
  const split={type:'split-caption' as const,clipId:'t1',frame:30,leftText:'left',rightText:'right'},expected=applySequenceCommand(input,split);
  const request={sessionId:session.id,expectedRevision:input.revision,executionId:'caption',command:{type:'batch' as const,commands:[split,{type:'set-track-enabled' as const,trackId:'bgm',enabled:false}]}};
  const result=session.execute(request).document,after=sequenceContentBytes(result);expect(result.revision).toBe(input.revision+1);expect(result.rippleCompletion).toEqual(expected.rippleCompletion);
  session.execute({sessionId:session.id,expectedRevision:result.revision,executionId:'undo',command:{type:'undo'}});expect(sequenceContentBytes(session.document)).toBe(bytes);expect(session.canUndo).toBe(false);
  session.execute({sessionId:session.id,expectedRevision:session.document.revision,executionId:'redo',command:{type:'redo'}});expect(sequenceContentBytes(session.document)).toBe(after);
  const failed=new SequenceSession('failed-compound',input);
  expect(()=>failed.execute({sessionId:failed.id,expectedRevision:input.revision,executionId:'fail',command:{type:'batch',commands:[split,{type:'remove-track',trackId:'missing'}]}})).toThrow();expect(failed.canUndo).toBe(false);expect(sequenceContentBytes(failed.document)).toBe(bytes);
});
