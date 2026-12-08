import {describe,expect,it} from 'vitest';
import {EMPTY_SCOPE_WIRE,FIXED_EMPTY_SCOPE_WIRE,MAIN1_TAIL_CLOCK,MAIN1_GAP59_MAIN20_CLOCK,ZERO_MAIN_ORACLE,GAP_ORACLE,CANONICAL_EMPTY_ORACLE} from './rippleOwnershipV2.fixture';
import {createOwnershipV2IdAllocator} from './rippleOwnershipV2Ids';
import {parseScopeV2Wire,type ScopeV2Wire,type SavedClockV2Wire} from './rippleOwnershipV2Wire';
import {readOwnershipV2Scope} from './rippleOwnershipV2Clock';
import {restrictOwnershipV2Scope,partitionOwnershipV2Scope,projectOwnershipV2Scope,validateOwnershipV2Materialization, type ArchiveMaterialPiece,type ArchiveRestoreFragment} from './rippleOwnershipV2Archive';
const copy=<T>(v:T):T=>structuredClone(v);
const scope=()=>parseScopeV2Wire(EMPTY_SCOPE_WIRE,60);
const bindings=(s:ScopeV2Wire,prefix:string)=>s.owners.filter(o=>o.binding.kind!=='history').map((o,i)=>({ownerId:o.id,material:{binding:{kind:'clip' as const,clipId:prefix+i},trackId:i===0?'V1':'V2',speedAxis:'fixed' as const,own:i===1}}));
const plans=(s:ScopeV2Wire)=>({beforeMaterials:s.owners.filter(o=>o.binding.kind!=='history').map((o,i)=>({binding:copy(o.binding) as OwnershipMaterial['binding'],trackId:i===0?'V1':'V2',speedAxis:'fixed' as const,own:i===1})),restored:bindings(s,'new'),left:bindings(s,'left'),right:bindings(s,'right')});
const ids=(s:ScopeV2Wire)=>createOwnershipV2IdAllocator({domainIds:['rck-1','rco-2','rcc-3'],scopes:[s]});
function tiny(c:unknown):ScopeV2Wire{const s=scope();s.clocks=[copy(c) as SavedClockV2Wire];s.canonicalProjection={kind:'main-clock',clockId:s.clocks[0]!.id,originFrame:0};return s;}
describe('O3 archive restriction and separate materialization',()=>{
 it.each(CANONICAL_EMPTY_ORACLE)('$id retains canonical even with nonparticipant reference and no credits',row=>{
  const ranges:Record<string,[number,number]>={whole:[0,60],partial:[10,40],left:[0,10],right:[40,60]};const [u,v]=ranges[row.id]!;
  const s=restrictOwnershipV2Scope(scope(),60,u,v);
  const reloaded=readOwnershipV2Scope(JSON.stringify(s),v-u);
  expect(projectOwnershipV2Scope(reloaded,v-u,{num:2,den:1}).canonicalLength).toBe(row.q2);
  expect(projectOwnershipV2Scope(reloaded,v-u,{num:1,den:2}).canonicalLength).toBe(row.half);
  expect(s.completion).toEqual([]);expect(s.reference).toEqual(EMPTY_SCOPE_WIRE.reference);
  expect(s.clocks[0]!.input).toEqual(EMPTY_SCOPE_WIRE.clocks[0].input);
  const fixed=restrictOwnershipV2Scope(parseScopeV2Wire(FIXED_EMPTY_SCOPE_WIRE,60),60,u,v);
  expect(projectOwnershipV2Scope(fixed,v-u,{num:2,den:1}).canonicalLength).toBe(row.fixed);
 });
 it('left ancestor inherits, right fresh, restored always fresh, clock-local strings unchanged',()=>{
  const s=scope(), allocator=ids(s);const p=partitionOwnershipV2Scope(s,60,10,40,allocator,plans(s));
  expect(p.left!.scope.clocks[0]!.id).toBe(s.clocks[0]!.id);
  expect(p.right!.scope.clocks[0]!.id).not.toBe(s.clocks[0]!.id);
  expect(p.restored.scope.clocks[0]!.id).not.toBe(s.clocks[0]!.id);
  for(const child of [p.left!,p.right!,p.restored]){expect(child.scope.clocks[0]!.input).toEqual(s.clocks[0]!.input);expect(child.scope.canonicalProjection).toMatchObject({clockId:child.scope.clocks[0]!.id});}
  const noLeft=partitionOwnershipV2Scope(s,60,0,30,ids(s),plans(s));expect(noLeft.right!.scope.clocks[0]!.id).toBe(s.clocks[0]!.id);
 });
 it.each(ZERO_MAIN_ORACLE)('tiny main $id: point/canonical versus selected material',row=>{
  const [u,v]=row.range,s=restrictOwnershipV2Scope(tiny(MAIN1_TAIL_CLOCK),60,u,v),p=projectOwnershipV2Scope(s,v-u,{num:4,den:1});
  expect(p.canonicalLength).toBe(row.canonical);
  const pieces:ArchiveMaterialPiece[]=row.outputMain===null?[{kind:'fixed',id:'tail',startFrame:0,endFrame:v-u}]:[{kind:'main',id:'A',providerId:'main-A',startOffset:{num:0,den:1},endOffset:{num:1,den:1}}];
  if(row.result==='success')expect(validateOwnershipV2Materialization(p,pieces)).toHaveLength(1);else expect(()=>validateOwnershipV2Materialization(p,pieces)).toThrow();
 });
 it.each(GAP_ORACLE)('$id validates selected B without rejecting unselected A0',row=>{
  const [u,v]=row.range,s=restrictOwnershipV2Scope(tiny(MAIN1_GAP59_MAIN20_CLOCK),80,u,v),p=projectOwnershipV2Scope(s,v-u,{num:4,den:1});expect(p.canonicalLength).toBe(row.canonical);
  const pieces:ArchiveMaterialPiece[]=[];
  if(row.mainA!==null)pieces.push({kind:'main',id:'A',providerId:'main-A',startOffset:{num:0,den:1},endOffset:{num:1,den:1}});
  if(row.mainB!==null)pieces.push({kind:'main',id:'B',providerId:'main-B',startOffset:{num:0,den:1},endOffset:{num:20,den:1}});
  if(row.result==='success')expect(()=>validateOwnershipV2Materialization(p,pieces)).not.toThrow();else expect(()=>validateOwnershipV2Materialization(p,pieces)).toThrow();
 });
 it('historical main-only remnant reloads at q4 and materializes at q1',()=>{
  const s=tiny(MAIN1_TAIL_CLOCK),part=partitionOwnershipV2Scope(s,60,1,60,ids(s),plans(s));const left=readOwnershipV2Scope(JSON.stringify(part.left!.scope),1);
  expect(projectOwnershipV2Scope(left,1,{num:4,den:1}).canonicalLength).toBe(0);
  const p=projectOwnershipV2Scope(left,1,{num:1,den:1});expect(validateOwnershipV2Materialization(p,[{kind:'main',id:'A',providerId:'main-A',startOffset:{num:0,den:1},endOffset:{num:1,den:1}}])[0]!.durationFrames).toBe(1);
 });
});

import {snapshotOwnershipV2,planOwnershipV2Restore,planLegacyOwnershipV2Restore} from './rippleOwnershipV2Archive';
import {seedOwnershipV2,type OwnershipMaterial} from './rippleOwnershipV2';
import {MAIN30_CLOCK} from './rippleOwnershipV2.fixture';
const material=(id:string,trackId='V1',speedAxis:'fixed'|'main-offset'='main-offset',own=false):OwnershipMaterial=>({binding:{kind:'clip',clipId:id},trackId,speedAxis,own,ordinaryInterval:{startFrame:0,endFrame:60}});
function fragment(ownerId:string,beforeMaterial:OwnershipMaterial,material:OwnershipMaterial|null,piece?:ArchiveMaterialPiece):ArchiveRestoreFragment{
 if(!material)return {ownerId,beforeMaterial:copy(beforeMaterial),material:null,source:null};
 if(!piece||piece.kind==='transition')throw new Error('test fixture requires a material source');const {id,...source}=copy(piece);void id;
 return {ownerId,beforeMaterial:copy(beforeMaterial),material,source};
}
function seeded(){const m=material('live'),root=seedOwnershipV2({reference:{endFrame:60,speedAxis:'main-offset'},materials:[m]},createOwnershipV2IdAllocator({domainIds:[]}));return {m,root};}
function snapshot(){const {m,root}=seeded(),allocator=createOwnershipV2IdAllocator({domainIds:[],root,graphs:[{trackIds:['V1'],clips:[{id:'live',trackId:'V1'}],captionParts:[]}]});const saved=snapshotOwnershipV2({completion:root,materials:[m],ownEnds:[],trackIds:['V1'],referenceParticipates:true,startFrame:0,endFrame:60,clockInput:copy(MAIN30_CLOCK.input),savedBindings:[{from:m.binding,material:material('saved')}]},allocator);return {root,m,saved};}
function restoreInput(){const {root,m,saved}=snapshot();return {before:root,liveMaterials:[m],ownEnds:[],scope:saved.scope,durationFrames:60,currentRate:{num:2,den:1},fragments:saved.scope.owners.filter(o=>o.binding.kind!=='history').map(o=>({ownerId:o.id,beforeMaterial:copy(saved.materials[0]!),material:material('restored'),source:{kind:'main' as const,providerId:'historical-main',startOffset:{num:0,den:1},endOffset:{num:30,den:1}}})),pieces:[{kind:'main' as const,id:'restored',providerId:'historical-main',startOffset:{num:0,den:1},endOffset:{num:30,den:1}}],destinations:[{savedTrackId:'V1',trackId:'V1',pointFrame:60,deltaFrames:7,insertFrame:100}],referenceDestination:{pointFrame:59,deltaFrames:11,insertFrame:200}};}
function restoreIds(input:ReturnType<typeof restoreInput>){return createOwnershipV2IdAllocator({domainIds:[],root:input.before,scopes:[input.scope],graphs:[{trackIds:['V1'],clips:[{id:'live',trackId:'V1'},{id:'saved',trackId:'V1'}],captionParts:[]}]});}
describe('O3 snapshot/restore plans and legacy adapter',()=>{
 it('O4-A01 same allocator carries issued graph IDs through snapshot, partition and final restore',()=>{
  const {m,root}=seeded(),allocator=createOwnershipV2IdAllocator({domainIds:[],root,graphs:[{trackIds:['V1'],clips:[{id:'live',trackId:'V1'}],captionParts:[]}]});
  allocator.issueMaterial('saved');
  const saved=snapshotOwnershipV2({completion:root,materials:[m],ownEnds:[],trackIds:['V1'],referenceParticipates:true,startFrame:0,endFrame:60,clockInput:copy(MAIN30_CLOCK.input),savedBindings:[{from:m.binding,material:material('saved')}]},allocator);
  for(const id of ['left','middle','right'])allocator.issueMaterial(id);
  const owner=saved.scope.owners.find(o=>o.binding.kind==='clip')!;
  const partition=partitionOwnershipV2Scope(saved.scope,60,10,40,allocator,{beforeMaterials:saved.materials,left:[{ownerId:owner.id,material:material('left')}],restored:[{ownerId:owner.id,material:material('middle')}],right:[{ownerId:owner.id,material:material('right')}]});
  allocator.issueMaterial('final-live');
  const restoredOwner=partition.restored.scope.owners.find(o=>o.binding.kind==='clip')!;
  const input={before:root,liveMaterials:[m],ownEnds:[],scope:partition.restored.scope,durationFrames:30,currentRate:{num:2,den:1},
   fragments:[{ownerId:restoredOwner.id,beforeMaterial:partition.restored.materials[0]!,material:material('final-live'),source:{kind:'main' as const,providerId:'historical-main',startOffset:{num:10,den:1},endOffset:{num:30,den:1}}}],
   pieces:[{kind:'main' as const,id:'final-live',providerId:'historical-main',startOffset:{num:10,den:1},endOffset:{num:30,den:1}}],
   destinations:[{savedTrackId:'V1',trackId:'V1',pointFrame:60,deltaFrames:20,insertFrame:60}],referenceDestination:{pointFrame:60,deltaFrames:20,insertFrame:60}};
  const result=planOwnershipV2Restore(input,allocator);
  expect(result.projection.canonicalLength).toBe(20);expect(result.pieces[0]!.durationFrames).toBe(10);
  expect(result.completion.tracks[0]!.credits.map(c=>c.endFrame)).toEqual([60,80]);
  expect(result.completion.tracks[0]!.credits.every(c=>c.speedAxis==='main-offset')).toBe(true);
  expect(result.completion.owners.every(o=>o.opaqueGroups.length===0)).toBe(true);
  for(const id of ['saved','left','middle','right','final-live']){expect(allocator.has(id)).toBe(true);expect(()=>allocator.claimFreshMaterial(id)).toThrow();}
  const scopes=[partition.left!.scope,partition.right!.scope,result.restored.scope];
  const declarations=scopes.flatMap(s=>[...s.owners.map(o=>o.id),...s.completion.flatMap(t=>t.credits.map(c=>c.id)),...s.clocks.map(c=>c.id)]);
  expect(new Set(declarations).size).toBe(declarations.length);
  for(const s of scopes){expect(s.clocks[0]!.input).toEqual(saved.scope.clocks[0]!.input);expect(s.canonicalProjection).toMatchObject({clockId:s.clocks[0]!.id});}
  expect(result.restored.scope.owners.some(o=>o.binding.kind==='clip'&&o.binding.clipId==='final-live')).toBe(true);
  expect(()=>planOwnershipV2Restore(input,allocator)).toThrow();
 });
 it('snapshot freshens owners/credits/clock, picks projection before main-audio detach',()=>{
  const {m,root}=seeded(),before=JSON.stringify(root);const result=snapshotOwnershipV2({completion:root,materials:[m],ownEnds:[],trackIds:['V1'],referenceParticipates:true,startFrame:0,endFrame:60,clockInput:copy(MAIN30_CLOCK.input),savedBindings:[{from:m.binding,material:material('saved','V1','fixed')}]},createOwnershipV2IdAllocator({domainIds:[],root}));
  expect(result.scope.completion[0]!.credits[0]).toMatchObject({floorFrames:60,speedAxis:'fixed',projection:{kind:'main-clock'}});
  expect(result.scope.owners[0]!.id).not.toBe(root.owners[0]!.id);expect(result.scope.completion[0]!.credits[0]!.id).not.toBe(root.tracks[0]!.credits[0]!.id);expect(JSON.stringify(root)).toBe(before);
 });
 it('snapshots own and latent owners without credits, outside-known contribution becomes history',()=>{
  const {m,root}=seeded(),own=material('own','V2','fixed',true),latent:OwnershipMaterial={binding:{kind:'caption-part',captionId:'caption',partId:'part'},trackId:'V1',speedAxis:'main-offset',own:false,ordinaryInterval:{startFrame:2,endFrame:2}};
  const r=seedOwnershipV2({reference:root.reference,materials:[m,own,latent]},createOwnershipV2IdAllocator({domainIds:[]}));
  const result=snapshotOwnershipV2({completion:r,materials:[m,own,latent],ownEnds:[60],trackIds:['V1','V2'],referenceParticipates:false,startFrame:0,endFrame:60,clockInput:copy(MAIN30_CLOCK.input),savedBindings:[{from:own.binding,material:material('saved-own','V2','fixed',true)},{from:latent.binding,material:{...latent,binding:{kind:'caption-part',captionId:'saved-caption',partId:'saved-part'}}}]},createOwnershipV2IdAllocator({domainIds:[],root:r}));
  expect(result.scope.owners.map(o=>o.binding.kind).sort()).toEqual(['caption-part','clip','history']);expect(result.scope.completion[0]!.credits).toHaveLength(1);expect(result.scope.referenceParticipates).toBe(false);
 });
 it('uses independent P/D/I for each track and reference, strict F=P, adds I+Kp',()=>{
  const input=restoreInput(),before=JSON.stringify(input);const p=planOwnershipV2Restore(input,restoreIds(input));
  expect(p.projection.canonicalLength).toBe(45);expect(p.completion.tracks[0]!.credits.map(c=>c.endFrame)).toEqual([60,145]);expect(p.completion.reference.endFrame).toBe(245);
  expect(p.restored.scope.clocks[0]!.id).not.toBe(input.scope.clocks[0]!.id);expect(p.restored.scope.clocks[0]!.input).toEqual(input.scope.clocks[0]!.input);expect(JSON.stringify(input)).toBe(before);
 });
 it('retains K0 material owners without fabricating credit or reference',()=>{
  const input=restoreInput();input.scope.completion[0]!.credits[0]!.floorFrames=0;input.scope.reference.floorFrames=0;input.scope.referenceParticipates=false;input.scope.reference.projection={kind:'fixed'};
  const p=planOwnershipV2Restore(input,restoreIds(input));expect(p.completion.tracks[0]!.credits).toHaveLength(1);expect(p.completion.owners.some(o=>o.binding.kind==='clip'&&o.binding.clipId==='restored')).toBe(true);expect(p.completion.reference).toEqual(input.before.reference);
 });
 it('snapshot and restore opaque role change refuse atomically',()=>{
  const input=restoreInput();input.before.opaqueGroups=[{id:'rcg-G'}];input.before.owners[0]!.opaqueGroups=['rcg-G'];input.before.tracks[0]!.credits.push({id:'rcc-opaque',endFrame:60,speedAxis:'main-offset',owner:{kind:'opaque',groupId:'rcg-G'}});
  input.scope.owners[0]!.opaqueGroups=['rcg-G'];input.fragments[0]!.material.speedAxis='fixed';const before=JSON.stringify(input);
  expect(()=>planOwnershipV2Restore(input,restoreIds(input))).toThrowError(/所有元/);expect(JSON.stringify(input)).toBe(before);
  expect(()=>snapshotOwnershipV2({completion:input.before,materials:input.liveMaterials,ownEnds:[],trackIds:['V1'],referenceParticipates:true,startFrame:0,endFrame:60,savedBindings:[{from:input.liveMaterials[0]!.binding,material:material('new','V1','fixed')}]},restoreIds(input))).toThrowError(/所有元/);
 });
 it('material errors leave all inputs unchanged, valid latent zero and positive own survive',()=>{
  const input=restoreInput();input.pieces[0]!.endOffset={num:0,den:1};const before=JSON.stringify(input);expect(()=>planOwnershipV2Restore(input,restoreIds(input))).toThrow();expect(JSON.stringify(input)).toBe(before);
  const p=projectOwnershipV2Scope(scope(),60,{num:2,den:1});expect(validateOwnershipV2Materialization(p,[{kind:'caption',id:'latent',startFrame:2,endFrame:2,latent:true},{kind:'own',id:'own',startFrame:4,endFrame:64}]).map(p=>p.durationFrames)).toEqual([0,60]);
 });
 it('legacy no-op reads create nothing; positive old track alone gains group and unknown history',()=>{
  const {root,m}=seeded(),restored=material('old-restored','V1','fixed'),input={before:root,liveMaterials:[m],restoredMaterials:[restored],ownEnds:[],effective:false,tracks:[{savedTrackId:'old-V',trackId:'V1',pointFrame:60,deltaFrames:7,insertFrame:100,portionFrames:30,speedAxis:'fixed' as const}],reference:{pointFrame:60,deltaFrames:5,insertFrame:200,portionFrames:10}};
  expect(planLegacyOwnershipV2Restore(input,createOwnershipV2IdAllocator({domainIds:[],root}))).toBe(root);
  const p=planLegacyOwnershipV2Restore({...input,effective:true},createOwnershipV2IdAllocator({domainIds:[],root}));expect(p.opaqueGroups).toHaveLength(1);const group=p.opaqueGroups[0]!.id;
  expect(p.owners.find(o=>o.binding.kind==='clip'&&o.binding.clipId==='live')!.opaqueGroups).toEqual([]);expect(p.owners.find(o=>o.binding.kind==='clip'&&o.binding.clipId==='old-restored')!.opaqueGroups).toEqual([group]);expect(p.owners.some(o=>o.binding.kind==='history'&&o.opaqueGroups.includes(group))).toBe(true);
  expect(p.tracks[0]!.credits.map(c=>c.endFrame)).toEqual([60,130]);expect(p.reference.endFrame).toBe(210);
  const zero=planLegacyOwnershipV2Restore({...input,effective:true,tracks:[{...input.tracks[0]!,portionFrames:0}]},createOwnershipV2IdAllocator({domainIds:[],root}));expect(zero.opaqueGroups).toEqual([]);expect(zero.reference.endFrame).toBe(210);
 });
});

describe('O3 graph closure, provenance and order contracts',()=>{
 it('runs ordered source distribution through O2 before snapshot restriction',()=>{
  const {m,root}=seeded(),left={...m,binding:{kind:'clip' as const,clipId:'left-source'},ordinaryInterval:{startFrame:0,endFrame:30}},right={...m,binding:{kind:'clip' as const,clipId:'right-source'},ordinaryInterval:{startFrame:30,endFrame:60}};
  const result=snapshotOwnershipV2({completion:root,materials:[m],ownEnds:[],trackIds:['V1'],referenceParticipates:true,startFrame:30,endFrame:60,sourcePlan:{effects:[{kind:'source',ownerId:root.owners[0]!.id,sourceStart:{num:0,den:1},sourceEnd:{num:2,den:1},children:[{material:left,sourceStart:{num:0,den:1},sourceEnd:{num:1,den:1},projectedStartFrame:0,projectedEndFrame:30},{material:right,sourceStart:{num:1,den:1},sourceEnd:{num:2,den:1},projectedStartFrame:30,projectedEndFrame:60}]}],afterMaterials:[left,right]},savedBindings:[{from:right.binding,material:material('saved-right')}]},createOwnershipV2IdAllocator({domainIds:[],root}));
  expect(result.scope.owners).toHaveLength(1);expect(result.scope.owners[0]!.binding).toEqual({kind:'clip',clipId:'saved-right'});expect(result.scope.completion[0]!.credits.map(c=>c.floorFrames)).toEqual([30]);
 });
 it('real snapshot retains canonical with reference protected, credit empty, main and own',()=>{
  const main=material('M'),own=material('O','V2','fixed',true),root=seedOwnershipV2({reference:{trackId:'protected',endFrame:0,speedAxis:'fixed'},materials:[main,own]},createOwnershipV2IdAllocator({domainIds:[]}));
  const p=snapshotOwnershipV2({completion:root,materials:[main,own],ownEnds:[60],trackIds:['V1','V2'],referenceParticipates:false,startFrame:0,endFrame:60,clockInput:copy(MAIN30_CLOCK.input),savedBindings:[{from:main.binding,material:material('saved-M')},{from:own.binding,material:material('saved-O','V2','fixed',true)}]},createOwnershipV2IdAllocator({domainIds:[],root}));
  expect(p.scope.completion).toEqual([]);expect(p.scope.clocks).toHaveLength(1);expect(p.scope.reference).toEqual(EMPTY_SCOPE_WIRE.reference);expect(projectOwnershipV2Scope(p.scope,60,{num:2,den:1}).canonicalLength).toBe(45);
 });
 it.each(['history','opaque'] as const)('%s uses same historical clock Kp but fresh identities and unchanged coverage group',kind=>{
  const input=restoreInput();input.before.opaqueGroups.push({id:'rcg-history'});const original=input.scope.completion[0]!.credits[0]!;
  input.scope.owners.push({id:'rco-history',binding:{kind:'history'},opaqueGroups:['rcg-history']});input.scope.completion[0]!.credits.push({...copy(original),id:'rcc-history',owner:kind==='history'?{kind:'known',ownerId:'rco-history'}:{kind:'opaque',groupId:'rcg-history'}});
  const plan=planOwnershipV2Restore(input,restoreIds(input));expect(plan.completion.tracks[0]!.credits.map(c=>c.endFrame)).toEqual([60,145,145]);expect(plan.completion.owners.some(o=>o.id!=='rco-history'&&o.binding.kind==='history'&&o.opaqueGroups.includes('rcg-history'))).toBe(true);expect(plan.completion.tracks[0]!.credits.every(c=>c.id!=='rcc-history')).toBe(true);
 });
 it('restored material IDs reject collisions in every reserved domain without changing input',()=>{
  for(const slot of ['asset','entry','consumed','other-remnant','clock-local-unrelated']){const input=restoreInput(),before=JSON.stringify(input);const allocator=createOwnershipV2IdAllocator({domainIds:['restored'],root:input.before,scopes:[input.scope]});expect(()=>planOwnershipV2Restore(input,allocator),slot).toThrow();expect(JSON.stringify(input)).toBe(before);}
 });
 it('finite allocator collision failure never publishes a partially fresh scope',()=>{
  const s=scope(),before=JSON.stringify(s),allocator=createOwnershipV2IdAllocator({domainIds:[],scopes:[s]},()=>s.owners[0]!.id,3);
  expect(()=>partitionOwnershipV2Scope(s,60,10,40,allocator,plans(s))).toThrow();expect(JSON.stringify(s)).toBe(before);
 });
 it('right inherits a vanished-left owner ancestor; ordinary credit location never drives remnant ID',()=>{
  const s=scope(),p=plans(s);p.left[0]!.material=null as never;
  const result=partitionOwnershipV2Scope(s,60,10,40,ids(s),p);expect(result.left!.scope.owners.some(o=>o.id===s.owners[0]!.id)).toBe(false);expect(result.right!.scope.owners.some(o=>o.id===s.owners[0]!.id)).toBe(true);
 });
 it.each([{num:2,den:1,left:5,right:20,total:45},{num:1,den:2,left:20,right:20,total:90}])('reverse restore order preserves canonical, roles, coverage and explicit source correspondence at $num/$den',rate=>{
  const s=scope(),partition=partitionOwnershipV2Scope(s,60,10,40,ids(s),plans(s)),a=partition.left!,b=partition.right!;
  const run=(order:readonly (typeof a)[])=>order.map((entry,i)=>{const saved=readOwnershipV2Scope(JSON.stringify(entry.scope),entry.durationFrames),allocator=createOwnershipV2IdAllocator({domainIds:[`consumed-${i}`],scopes:[saved]});const names=bindings(saved,`restored-${i}-`);const restored=partitionOwnershipV2Scope(saved,entry.durationFrames,0,entry.durationFrames,allocator,{beforeMaterials:entry.materials,restored:names}).restored;
   return {origin:restored.scope.canonicalProjection.kind==='main-clock'?restored.scope.canonicalProjection.originFrame:0,length:projectOwnershipV2Scope(restored.scope,entry.durationFrames,rate).canonicalLength,reference:restored.scope.reference,completion:restored.scope.completion,roles:restored.materials.map(m=>[m.speedAxis,m.own]),coverage:restored.scope.owners.map(o=>o.opaqueGroups),clockInput:restored.scope.clocks[0]!.input,
    // Explicit test-only source correspondence, never persisted into wire.
    sourceMap:names.map((r,j)=>({sourceOwner:entry.scope.owners[j]!.id,restoredBinding:r.material.binding}))};});
  const forward=run([a,b]),reverse=run([b,a]);const semantic=(rows:typeof forward)=>rows.map(({sourceMap,...row})=>({...row,sourceOwners:sourceMap.map(r=>r.sourceOwner)})).sort((x,y)=>x.origin-y.origin);
  expect(semantic(forward)).toEqual(semantic(reverse));expect(forward.map(r=>r.length)).toEqual([rate.left,rate.right]);expect(forward.reduce((n,r)=>n+r.length,projectOwnershipV2Scope(partition.restored.scope,30,rate).canonicalLength)).toBe(rate.total);
 });
 it('all material output is checked even with no ordinary contribution and source intent remains exact',()=>{
  const input=restoreInput();input.scope.completion=[];input.pieces=[];expect(()=>planOwnershipV2Restore(input,restoreIds(input))).toThrow();
  const p=projectOwnershipV2Scope(scope(),60,{num:2,den:1}),sourceIntent={assetId:'historical-main',start:{num:1,den:3},phase:{num:7,den:4}},piece={kind:'fixed' as const,id:'fixed',startFrame:0,endFrame:10,sourceIntent};
  expect(validateOwnershipV2Materialization(p,[piece])[0]!.piece).toEqual(piece);
 });
});

describe('literal tiny-main rows through complete restore plan API',()=>{
 for(const [label,literal,rows,gap] of [['tail',MAIN1_TAIL_CLOCK,ZERO_MAIN_ORACLE,false],['gap',MAIN1_GAP59_MAIN20_CLOCK,GAP_ORACLE,true]] as const){
  it.each(rows.map(row=>({id:row.id,range:row.range,canonical:row.canonical,Kp:row.Kp,result:row.result})))(`${label} $id`,row=>{
   const parent=tiny(literal),duration=literal.extentFrames;
   parent.owners=[{id:'rco-A',binding:{kind:'clip',clipId:'saved-A'},opaqueGroups:[]},{id:'rco-other',binding:{kind:'clip',clipId:'saved-other'},opaqueGroups:[]},{id:'rco-credit-history',binding:{kind:'history'},opaqueGroups:[]}];
   parent.completion=[{trackId:'V1',credits:[{id:'rcc-parent',floorFrames:duration,speedAxis:'main-offset',owner:{kind:'known',ownerId:'rco-credit-history'},projection:copy(parent.canonicalProjection)}]}];
   const [u,v]=row.range,sliced=restrictOwnershipV2Scope(parent,duration,u,v),mainSelected=u===0,otherSelected=gap?v>60:v>1;
   const main=material('saved-A'),other=material('saved-other','V2',gap?'main-offset':'fixed'),restoredMain=material('restored-A'),restoredOther=material('restored-other','V2',gap?'main-offset':'fixed');
   const pieces:ArchiveMaterialPiece[]=[];if(mainSelected)pieces.push({kind:'main',id:'restored-A',providerId:'main-A',startOffset:{num:0,den:1},endOffset:{num:1,den:1}});
   if(otherSelected)pieces.push(gap?{kind:'main',id:'restored-other',providerId:'main-B',startOffset:{num:0,den:1},endOffset:{num:20,den:1}}:{kind:'fixed',id:'restored-other',startFrame:0,endFrame:v-Math.max(1,u)});
   const before={version:2 as const,reference:{endFrame:0,speedAxis:'fixed' as const},opaqueGroups:[],owners:[],tracks:[]};
   const input={before,liveMaterials:[],ownEnds:[],scope:sliced,durationFrames:v-u,currentRate:{num:4,den:1},fragments:[fragment('rco-A',main,mainSelected?restoredMain:null,pieces.find(p=>p.id==='restored-A')),fragment('rco-other',other,otherSelected?restoredOther:null,pieces.find(p=>p.id==='restored-other'))],pieces,destinations:[{savedTrackId:'V1',trackId:'V1',pointFrame:0,deltaFrames:row.canonical,insertFrame:100},{savedTrackId:'V2',trackId:'V2',pointFrame:0,deltaFrames:otherSelected?(gap?5:v-Math.max(1,u)):0,insertFrame:200}]};
   const bytes=JSON.stringify(input),allocator=createOwnershipV2IdAllocator({domainIds:[],root:before,scopes:[sliced]});
   if(row.result==='success'){const plan=planOwnershipV2Restore(input,allocator);expect(plan.projection.canonicalLength).toBe(row.canonical);expect(plan.completion.tracks[0]!.credits[0]!.endFrame).toBe(100+row.Kp);expect(plan.restored.scope.clocks[0]!.input).toEqual(literal.input);}else expect(()=>planOwnershipV2Restore(input,allocator)).toThrow();
   expect(JSON.stringify(input)).toBe(bytes);
  });
 }
});

describe('final identity and destination boundaries',()=>{
 it('remnant credit inherits left even when its original closing F lies in the right descendant',()=>{
  const {saved}=snapshot(),s=saved.scope,owner=s.owners[0]!,credit=s.completion[0]!.credits[0]!;
  const binding=(name:string)=>[{ownerId:owner.id,material:material(name)}];const p=partitionOwnershipV2Scope(s,60,10,40,createOwnershipV2IdAllocator({domainIds:[],scopes:[s]}),{beforeMaterials:saved.materials,left:binding('L'),right:binding('R'),restored:binding('M')});
  expect(p.left!.scope.completion[0]!.credits[0]!.id).toBe(credit.id);expect(p.right!.scope.completion[0]!.credits[0]!.id).not.toBe(credit.id);expect(p.restored.scope.completion[0]!.credits[0]!.id).not.toBe(credit.id);
  expect(p.left!.scope.completion[0]!.credits[0]!.floorFrames).toBe(10);expect(p.right!.scope.completion[0]!.credits[0]!.floorFrames).toBe(20);
 });
 it('provider/evaluation/source strings equal live IDs stay in the clock-local namespace',()=>{
  const input=restoreInput(),p=input.scope.clocks[0]!.input.providers[0]!;p.id='live';p.basis.evaluationOwnerId='live';p.basis.source.assetId='restored';input.pieces[0]!.providerId='live';input.fragments[0]!.source.providerId='live';
  const expected=copy(input.scope.clocks[0]!.input);const result=planOwnershipV2Restore(input,restoreIds(input));expect(result.restored.scope.clocks[0]!.input).toEqual(expected);expect(result.restored.scope.canonicalProjection).toMatchObject({clockId:result.restored.scope.clocks[0]!.id});
 });
 it('caption/part identity collision rejects even if both string fields match',()=>{
  const s=scope(),plan=plans(s);plan.restored[0]!.material.binding={kind:'caption-part',captionId:'same',partId:'same'} as never;
  expect(()=>partitionOwnershipV2Scope(s,60,10,40,ids(s),plan)).toThrow();
 });
 it('different track D and strict P remain independent; nonparticipants and added tracks retain IDs/F/payload',()=>{
  const input=restoreInput();input.before.owners.push({id:'rco-fixed',binding:{kind:'clip',clipId:'fixed'},opaqueGroups:[]},{id:'rco-protected',binding:{kind:'clip',clipId:'protected'},opaqueGroups:[]});
  input.before.tracks.push({trackId:'V2',credits:[{id:'rcc-fixed',endFrame:61,speedAxis:'fixed',owner:{kind:'known',ownerId:'rco-fixed'}}]},{trackId:'protected-track',credits:[{id:'rcc-protected',endFrame:1000,speedAxis:'fixed',owner:{kind:'known',ownerId:'rco-protected'}}]});
  input.liveMaterials.push(material('fixed','V2','fixed'),material('protected','protected-track','fixed'));input.scope.trackIds.push('V2');input.destinations.push({savedTrackId:'V2',trackId:'V2',pointFrame:60,deltaFrames:29,insertFrame:300});
  const protectedBefore=copy(input.before.tracks[2]!);const result=planOwnershipV2Restore(input,restoreIds(input));expect(result.completion.tracks.find(t=>t.trackId==='V2')!.credits[0]!.endFrame).toBe(90);expect(result.completion.tracks.find(t=>t.trackId==='protected-track')).toEqual(protectedBefore);expect(result.completion.tracks[0]!.credits.map(c=>c.endFrame)).toEqual([60,145]);
 });
});

describe('O3 fresh review reproductions',()=>{
 it.each(['caption','fixed','own'] as const)('I-1 rejects tiny-main output disguised as %s',kind=>{
  const original=restoreInput();original.scope.clocks=tiny(MAIN1_TAIL_CLOCK).clocks;original.scope.canonicalProjection={kind:'main-clock',clockId:'rck-tiny',originFrame:0};original.scope.reference.projection=copy(original.scope.canonicalProjection);original.scope.completion[0]!.credits[0]!.projection=copy(original.scope.canonicalProjection);original.currentRate={num:4,den:1};original.fragments[0]!.source={kind:'main',providerId:'main-A',startOffset:{num:0,den:1},endOffset:{num:1,den:1}};
  const fake:ArchiveMaterialPiece=kind==='caption'?{kind,id:'restored',startFrame:0,endFrame:0,latent:true}:{kind,id:'restored',startFrame:0,endFrame:1};
  const input={...original,pieces:[fake]},before=JSON.stringify(input);expect(()=>{const actual=planOwnershipV2Restore(input,restoreIds(original));console.info('I-1 unexpected success',{kind,durations:actual.pieces.map(p=>p.durationFrames),credits:actual.completion.tracks[0]!.credits.map(c=>c.endFrame)});}).toThrow();expect(JSON.stringify(input)).toBe(before);
 });
 it('I-2 rejects role-changing partition instead of losing before role',()=>{
  const {saved}=snapshot(),s=saved.scope;s.owners[0]!.opaqueGroups=['rcg-G'];s.completion[0]!.credits.push({...copy(s.completion[0]!.credits[0]!),id:'rcc-opaque-G',owner:{kind:'opaque',groupId:'rcg-G'}});
  const plan=(id:string)=>[{ownerId:s.owners[0]!.id,material:material(id,'V1','fixed')}];const input={beforeMaterials:saved.materials,left:plan('left'),restored:plan('middle'),right:plan('right')},before=JSON.stringify({s,input});
  expect(()=>{const actual=partitionOwnershipV2Scope(s,60,10,40,createOwnershipV2IdAllocator({domainIds:[],scopes:[s]}),input);console.info('I-2 unexpected success',{role:actual.restored.materials[0]!.speedAxis,creditAxes:actual.restored.scope.completion[0]!.credits.map(c=>c.speedAxis)});}).toThrow();expect(JSON.stringify({s,input})).toBe(before);
 });
});

function tinyRestoreInput(gap=false){
 const input=restoreInput(),clock=tiny(gap?MAIN1_GAP59_MAIN20_CLOCK:MAIN1_TAIL_CLOCK).clocks[0]!;
 input.scope.clocks=[clock];input.scope.canonicalProjection={kind:'main-clock',clockId:clock.id,originFrame:0};input.scope.reference.projection=copy(input.scope.canonicalProjection);input.scope.completion[0]!.credits[0]!.projection=copy(input.scope.canonicalProjection);input.currentRate={num:4,den:1};
 input.fragments[0]!.source={kind:'main',providerId:'main-A',startOffset:{num:0,den:1},endOffset:{num:1,den:1}};
 input.pieces=[{...copy(input.fragments[0]!.source),id:'restored'}];return input;
}
describe('I-1 complete fragment-to-output correspondence',()=>{
 it.each([30,60])('rejects all output kind substitutions in a tiny main-containing %iframe restore',duration=>{
  const input=tinyRestoreInput();input.scope=restrictOwnershipV2Scope(input.scope,60,0,duration);input.durationFrames=duration;
  expect(()=>planOwnershipV2Restore(input,restoreIds(input))).toThrow();
  const fakes:ArchiveMaterialPiece[]=[{kind:'fixed',id:'restored',startFrame:0,endFrame:1},{kind:'own',id:'restored',startFrame:0,endFrame:1},{kind:'caption',id:'restored',startFrame:0,endFrame:0,latent:true},{kind:'audio',id:'restored',providerId:'main-A',startOffset:{num:0,den:1},endOffset:{num:1,den:1}}];
  for(const fake of fakes){const bad={...input,pieces:[fake]},bytes=JSON.stringify(bad);expect(()=>planOwnershipV2Restore(bad,restoreIds(input))).toThrowError(/correspondence/);expect(JSON.stringify(bad)).toBe(bytes);}
 });
 it('rejects a different valid provider before its positive duration can replace the selected collapsed main',()=>{
  const input=tinyRestoreInput(true),bad={...input,pieces:[{kind:'main' as const,id:'restored',providerId:'main-B',startOffset:{num:0,den:1},endOffset:{num:20,den:1}}]};
  expect(validateOwnershipV2Materialization(projectOwnershipV2Scope(input.scope,60,input.currentRate),bad.pieces)[0]!.durationFrames).toBe(5);
  expect(()=>planOwnershipV2Restore(bad,restoreIds(input))).toThrowError(/provider\/source interval/);
 });
 it.each(['main','audio'] as const)('%s provider and both exact interval endpoints are fixed by the source plan',kind=>{
  const input=restoreInput(),source={...input.fragments[0]!.source,kind},base={...input,fragments:[fragment(input.fragments[0]!.ownerId,input.fragments[0]!.beforeMaterial,input.fragments[0]!.material,{...source,id:'restored'})],pieces:[{...source,id:'restored'}]};
  expect(planOwnershipV2Restore(base,restoreIds(input)).pieces[0]!.durationFrames).toBe(15);
  for(const change of [{startOffset:{num:1,den:1}},{endOffset:{num:29,den:1}},{providerId:'other'}])expect(()=>planOwnershipV2Restore({...base,pieces:[{...base.pieces[0]!,...change}]},restoreIds(input))).toThrowError(/provider\/source interval/);
  const exact={...base,pieces:[{...base.pieces[0]!,endOffset:{num:60,den:2}}]};expect(planOwnershipV2Restore(exact,restoreIds(input)).pieces[0]!.durationFrames).toBe(15);
 });
 it('rejects missing, extra, duplicate and unplanned transition pieces',()=>{
  const input=restoreInput();for(const pieces of [[],[...input.pieces,{kind:'fixed' as const,id:'extra',startFrame:0,endFrame:1}],[...input.pieces,...input.pieces],[...input.pieces,{kind:'transition' as const,id:'fade',durationFrames:1,fromDurationFrames:10,toDurationFrames:10}]])expect(()=>planOwnershipV2Restore({...input,pieces},restoreIds(input))).toThrow();
  const transition={kind:'transition' as const,id:'fade',durationFrames:1,fromDurationFrames:10,toDurationFrames:10};expect(planOwnershipV2Restore({...input,transitions:[transition],pieces:[...input.pieces,copy(transition)]},restoreIds(input)).pieces).toHaveLength(2);
  expect(()=>planOwnershipV2Restore({...input,transitions:[transition],pieces:[...input.pieces,{...transition,durationFrames:2}]},restoreIds(input))).toThrowError(/output transition/);
 });
 it.each(['fixed','own','caption'] as const)('accepts a genuine %s fragment including legal caption latent0',kind=>{
  const input=restoreInput(),old=input.fragments[0]!,before=copy(old.beforeMaterial),after=copy(old.material);after.speedAxis='fixed';after.own=kind==='own';
  const id=kind==='caption'?'restored-part':'restored';
  if(kind==='caption'){before.binding={kind:'caption-part',captionId:'saved-caption',partId:'saved-part'};input.scope.owners[0]!.binding=copy(before.binding);after.binding={kind:'caption-part',captionId:'restored-caption',partId:id};}
  const piece:ArchiveMaterialPiece=kind==='caption'?{kind,id,startFrame:2,endFrame:2,latent:true}:{kind,id,startFrame:2,endFrame:12};
  const plan=planOwnershipV2Restore({...input,ownEnds:kind==='own'?[12]:[],fragments:[fragment(old.ownerId,before,after,piece)],pieces:[piece]},restoreIds(input));expect(plan.pieces[0]!.durationFrames).toBe(kind==='caption'?0:10);
  if(kind!=='own')expect(plan.completion.tracks[0]!.credits.at(-1)!.speedAxis).toBe('fixed');
  const bad=kind==='caption'?{kind:'fixed' as const,id,startFrame:2,endFrame:3}:{kind:'caption' as const,id,startFrame:2,endFrame:2,latent:true};expect(()=>planOwnershipV2Restore({...input,fragments:[fragment(old.ownerId,before,after,piece)],pieces:[bad]},restoreIds(input))).toThrow();
 });
 it('rejects source-kind/material-role mismatch even when both output arrays share the mistaken kind',()=>{
  const input=restoreInput(),old=input.fragments[0]!;for(const fake of [{kind:'own' as const,id:'restored',startFrame:0,endFrame:1},{kind:'caption' as const,id:'restored',startFrame:0,endFrame:0,latent:true}])expect(()=>planOwnershipV2Restore({...input,fragments:[fragment(old.ownerId,old.beforeMaterial,old.material,fake)],pieces:[fake]},restoreIds(input))).toThrowError(/fragment material kind/);
 });
});

function roleRestore(opaque:boolean){const input=restoreInput();if(opaque){input.before.opaqueGroups.push({id:'rcg-G'});input.scope.owners[0]!.opaqueGroups=['rcg-G'];input.scope.completion[0]!.credits.push({...copy(input.scope.completion[0]!.credits[0]!),id:'rcc-G',owner:{kind:'opaque',groupId:'rcg-G'}});}return input;}
function partitionThenRestore(original:ReturnType<typeof restoreInput>,axis:'fixed'|'main-offset',own=false){
 const saved=original.fragments[0]!.beforeMaterial,ownerId=original.scope.owners[0]!.id,rename=(id:string)=>({...copy(saved),binding:{kind:'clip' as const,clipId:id}}),allocator=restoreIds(original);
 const part=partitionOwnershipV2Scope(original.scope,60,10,40,allocator,{beforeMaterials:[saved],left:[{ownerId,material:rename('left-fragment')}],restored:[{ownerId,material:rename('selected-fragment')}],right:[{ownerId,material:rename('right-fragment')}]});
 const before=part.restored.materials[0]!,after={...copy(before),binding:{kind:'clip' as const,clipId:'final-restored'},speedAxis:axis,own};
 const piece:ArchiveMaterialPiece=own?{kind:'own',id:'final-restored',startFrame:0,endFrame:30}:{kind:'main',id:'final-restored',providerId:'historical-main',startOffset:{num:10,den:1},endOffset:{num:30,den:1}};
 return {part,allocator,input:{...original,scope:part.restored.scope,durationFrames:30,fragments:[fragment(part.restored.scope.owners[0]!.id,before,after,piece)],pieces:[piece]}};
}
describe('I-2 role-preserving partition followed by the shared O2 role gate',()=>{
 it.each(['fixed','own'] as const)('direct and normal partition→restore both refuse opaque transition to %s',target=>{
  const original=roleRestore(true),next=partitionThenRestore(original,target==='fixed'?'fixed':'main-offset',target==='own');
  const directScope=restrictOwnershipV2Scope(original.scope,60,10,40),before=original.fragments[0]!.beforeMaterial,after={...copy(next.input.fragments[0]!.material!),binding:{kind:'clip' as const,clipId:'final-restored'}},piece=next.input.pieces[0]!;
  const direct={...original,scope:directScope,durationFrames:30,fragments:[fragment(original.scope.owners[0]!.id,before,after,piece)],pieces:[piece]},bytes=JSON.stringify(next);
  for(const [input,allocator] of [[direct,restoreIds(original)],[next.input,next.allocator]] as const){let error:unknown;try{planOwnershipV2Restore(input,allocator);}catch(e){error=e;}expect(error).toMatchObject({code:'COMPLETION_OWNERSHIP_UNKNOWN'});}
  expect(JSON.stringify(next)).toBe(bytes);for(const remnant of [next.part.left!,next.part.right!]){expect(remnant.materials[0]!.speedAxis).toBe('main-offset');expect(remnant.materials[0]!.own).toBe(false);expect(remnant.scope.owners[0]!.opaqueGroups).toEqual(['rcg-G']);expect(remnant.scope.completion[0]!.credits.map(c=>c.speedAxis)).toEqual(['main-offset','main-offset']);}
 });
 it('known-only transition after partition transfers its credit class through O2',()=>{
  const original=roleRestore(false),next=partitionThenRestore(original,'fixed'),result=planOwnershipV2Restore(next.input,next.allocator);
  expect(result.restored.materials[0]!.speedAxis).toBe('fixed');expect(result.completion.tracks[0]!.credits.at(-1)).toMatchObject({endFrame:120,speedAxis:'fixed'});
  const direct={...original,scope:restrictOwnershipV2Scope(original.scope,60,10,40),durationFrames:30,fragments:[fragment(original.scope.owners[0]!.id,original.fragments[0]!.beforeMaterial,next.input.fragments[0]!.material,next.input.pieces[0]!)],pieces:next.input.pieces};expect(planOwnershipV2Restore(direct,restoreIds(original)).completion.tracks[0]!.credits.at(-1)).toMatchObject({endFrame:120,speedAxis:'fixed'});
  for(const remnant of [next.part.left!,next.part.right!])expect(remnant.materials[0]!.speedAxis).toBe('main-offset');
 });
 it('same-class opaque restoration succeeds and retains coverage',()=>{
  const next=partitionThenRestore(roleRestore(true),'main-offset'),result=planOwnershipV2Restore(next.input,next.allocator);expect(result.completion.tracks[0]!.credits.slice(-2).map(c=>[c.endFrame,c.speedAxis])).toEqual([[120,'main-offset'],[120,'main-offset']]);expect(result.completion.owners.find(o=>o.binding.kind==='clip'&&o.binding.clipId==='final-restored')!.opaqueGroups).toEqual(['rcg-G']);
 });
 it('known normal→own is handled after partition, retaining normal credit only as history',()=>{
  const next=partitionThenRestore(roleRestore(false),'main-offset',true),result=planOwnershipV2Restore(next.input,next.allocator),owner=result.completion.owners.find(o=>o.binding.kind==='clip'&&o.binding.clipId==='final-restored')!;
  expect(result.restored.materials[0]!.own).toBe(true);expect(result.completion.tracks[0]!.credits.some(c=>c.owner.kind==='known'&&c.owner.ownerId===owner.id)).toBe(false);const credit=result.completion.tracks[0]!.credits.at(-1)!;expect(result.completion.owners.find(o=>credit.owner.kind==='known'&&o.id===credit.owner.ownerId)!.binding.kind).toBe('history');
 });
 it.each(['axis','own','track'] as const)('partition refuses %s change on any descendant before allocating IDs',field=>{
  const original=roleRestore(false),saved=original.fragments[0]!.beforeMaterial,ownerId=original.scope.owners[0]!.id;
  for(const side of ['left','restored','right'] as const){const row=(id:string)=>[{ownerId,material:{...copy(saved),binding:{kind:'clip' as const,clipId:id}}}],plan={beforeMaterials:[saved],left:row('L'),restored:row('M'),right:row('R')},m=plan[side][0]!.material;
   if(field==='axis')m.speedAxis='fixed';else if(field==='own')m.own=true;else m.trackId='another-track';const allocator=restoreIds(original);expect(()=>partitionOwnershipV2Scope(original.scope,60,10,40,allocator,plan)).toThrowError(/preserve material role/);expect(allocator.has('L')).toBe(false);
  }
 });
 it('requires complete unique before-material correspondence instead of trusting changed fragments',()=>{
  const original=roleRestore(false),saved=original.fragments[0]!.beforeMaterial,ownerId=original.scope.owners[0]!.id,row={ownerId,material:{...copy(saved),binding:{kind:'clip' as const,clipId:'M'}}};
  for(const beforeMaterials of [[],[saved,saved],[{...saved,binding:{kind:'clip' as const,clipId:'wrong'}}]])expect(()=>partitionOwnershipV2Scope(original.scope,60,0,60,restoreIds(original),{beforeMaterials,restored:[row]})).toThrow();
 });
});

function fixedRestoreInput(endFrame:number){
 const original=restoreInput(),old=original.fragments[0]!,piece={kind:'fixed' as const,id:'restored',startFrame:0,endFrame};
 return {...original,fragments:[fragment(old.ownerId,old.beforeMaterial,{...copy(old.material),speedAxis:'fixed'},piece)],pieces:[piece]};
}
describe('O3 recheck1 closed-shape reproductions',()=>{
 it.each([0,1])('rejects fixed[0,%i) with spread main-provider fields',end=>{
  const original=fixedRestoreInput(end),extra={providerId:'historical-main',startOffset:{num:0,den:1},endOffset:{num:30,den:1}},input={...original,pieces:[{...original.pieces[0]!,...extra}]},bytes=JSON.stringify(input);
  expect(()=>{const actual=planOwnershipV2Restore(input,restoreIds(restoreInput()));console.info('fix2 unexpected success',{declaredFixedEnd:end,actual:actual.pieces.map(p=>[p.startFrame,p.endFrame,p.durationFrames])});}).toThrow();expect(JSON.stringify(input)).toBe(bytes);
 });
});

import type {RestoreOwnershipV2Input,ArchiveMaterialSource} from './rippleOwnershipV2Archive';
const pieceKinds=['main','audio','fixed','own','caption','transition'] as const;
function closedShapeCase(kind:ArchiveMaterialPiece['kind']):RestoreOwnershipV2Input{
 const base=restoreInput();
 if(kind==='transition'){const transition:ArchiveMaterialPiece={kind,id:'transition',durationFrames:1,fromDurationFrames:15,toDurationFrames:15};return {...base,transitions:[transition],pieces:[...base.pieces,copy(transition)]};}
 const before=copy(base.fragments[0]!.beforeMaterial),after=copy(base.fragments[0]!.material);after.own=kind==='own';
 if(kind==='fixed'||kind==='own'||kind==='caption')after.speedAxis='fixed';
 if(kind==='caption'){before.binding={kind:'caption-part',captionId:'saved-caption',partId:'saved-part'};base.scope.owners[0]!.binding=copy(before.binding);after.binding={kind:'caption-part',captionId:'new-caption',partId:'restored'};}
 const sourceIntent={asset:'original',sourceRange:[{num:1,den:3},{num:4,den:3}],extraOpaquePayload:{retained:true}};
 const piece:ArchiveMaterialPiece=kind==='main'||kind==='audio'?{kind,id:'restored',providerId:'historical-main',startOffset:{num:0,den:1},endOffset:{num:30,den:1},sourceIntent}:kind==='caption'?{kind,id:'restored',startFrame:0,endFrame:0,latent:true,sourceIntent}:{kind,id:'restored',startFrame:0,endFrame:1,sourceIntent};
 return {...base,ownEnds:kind==='own'?[1]:[],fragments:[fragment(base.fragments[0]!.ownerId,before,after,piece)],pieces:[piece]};
}
function closedShapeIds(input:RestoreOwnershipV2Input){return createOwnershipV2IdAllocator({domainIds:[],root:input.before,scopes:[input.scope]});}
function freezeDeep<T>(value:T):T{if(value&&typeof value==='object'){Object.values(value).forEach(freezeDeep);Object.freeze(value);}return value;}
function alienFields(kind:ArchiveMaterialPiece['kind']):Record<string,unknown>{return kind==='main'||kind==='audio'?{startFrame:0,endFrame:1,latent:false,durationFrames:1}:{providerId:'historical-main',startOffset:{num:0,den:1},endOffset:{num:30,den:1},...(kind==='caption'?{durationFrames:1}:{latent:false})};}
describe('fix2 kind-closed source and piece shapes',()=>{
 it.each(pieceKinds)('%s valid shape succeeds with frozen input and preserves optional sourceIntent',kind=>{
  const input=freezeDeep(closedShapeCase(kind)),bytes=JSON.stringify(input),result=planOwnershipV2Restore(input,closedShapeIds(input));
  expect(result.pieces.map(p=>p.durationFrames)).toEqual(kind==='transition'?[15,1]:[kind==='main'||kind==='audio'?15:kind==='caption'?0:1]);expect(result.pieces.map(p=>p.piece)).toEqual(input.pieces);expect(JSON.stringify(input)).toBe(bytes);
 });
 it('fixed0 remains invalid without provider rescue',()=>{const input=freezeDeep(fixedRestoreInput(0));expect(()=>planOwnershipV2Restore(input,closedShapeIds(input))).toThrow();});
 it.each(pieceKinds)('%s output rejects every foreign own field, including undefined spread leftovers',kind=>{
  for(const extra of [alienFields(kind),...Object.keys(alienFields(kind)).map(key=>({[key]:undefined}))]){
   const input=closedShapeCase(kind),index=input.pieces.length-1;input.pieces=input.pieces.map((p,i)=>i===index?{...p,...extra}:p);freezeDeep(input);const bytes=JSON.stringify(input);
   expect(()=>planOwnershipV2Restore(input,closedShapeIds(input))).toThrowError(/archive piece shape/);expect(()=>validateOwnershipV2Materialization(projectOwnershipV2Scope(input.scope,input.durationFrames,input.currentRate),input.pieces)).toThrowError(/archive piece shape/);expect(JSON.stringify(input)).toBe(bytes);
  }
 });
 it.each(pieceKinds)('%s expected source/transition rejects foreign fields independently from actual pieces',kind=>{
  const input=closedShapeCase(kind),extra=alienFields(kind);
  if(kind==='transition')input.transitions=[{...input.transitions![0]!,...extra}];else {const row=input.fragments[0]!;if(!row.material)throw new Error('fixture');row.source={...row.source,...extra} as ArchiveMaterialSource;}
  freezeDeep(input);const bytes=JSON.stringify(input);expect(()=>planOwnershipV2Restore(input,closedShapeIds(input))).toThrowError(/archive piece shape/);expect(JSON.stringify(input)).toBe(bytes);
 });
 it.each(['piece','source'] as const)('unknown %s kind is rejected',where=>{
  const input=closedShapeCase('fixed');if(where==='piece')input.pieces=[{...input.pieces[0]!,kind:'unknown'} as unknown as ArchiveMaterialPiece];else {const row=input.fragments[0]!;if(!row.material)throw new Error('fixture');row.source={...row.source,kind:'unknown'} as unknown as ArchiveMaterialSource;}
  freezeDeep(input);const bytes=JSON.stringify(input);expect(()=>planOwnershipV2Restore(input,closedShapeIds(input))).toThrowError(/archive piece kind/);expect(JSON.stringify(input)).toBe(bytes);
 });
 it('non-enumerable and symbol extras are rejected on source and piece without invoking accessors',()=>{
  for(const where of ['piece','source'] as const)for(const variant of ['hidden','hidden-known','symbol','accessor'] as const){
   const input=closedShapeCase('fixed'),target=where==='piece'?input.pieces[0]!:input.fragments[0]!.source!;let reads=0;
   if(variant==='hidden')Object.defineProperty(target,'providerId',{value:'historical-main',enumerable:false});else if(variant==='hidden-known')Object.defineProperty(target,'endFrame',{value:1,enumerable:false});else if(variant==='symbol')Object.defineProperty(target,Symbol('providerId'),{value:'historical-main'});else Object.defineProperty(target,'providerId',{get(){reads++;return 'historical-main';}});
   const descriptors=Object.getOwnPropertyDescriptors(target);expect(()=>planOwnershipV2Restore(input,closedShapeIds(input))).toThrowError(/archive piece shape/);expect(reads).toBe(0);expect(Object.getOwnPropertyDescriptors(target)).toEqual(descriptors);
  }
 });
});

const hiddenRationals=(['piece','source'] as const).flatMap(where=>(['startOffset','endOffset'] as const).flatMap(endpoint=>(['num','den'] as const).map(field=>({where,endpoint,field}))));
describe('M1 nested Rational enumeration',()=>{
 it.each(hiddenRationals)('rejects non-enumerable $where $endpoint $field',({where,endpoint,field})=>{
  const input=restoreInput(),target=where==='piece'?input.pieces[0]!:input.fragments[0]!.source;
  Object.defineProperty(target[endpoint],field,{value:target[endpoint][field],enumerable:false});const descriptors=Object.getOwnPropertyDescriptors(target[endpoint]);
  expect(()=>{const accepted=planOwnershipV2Restore(input,restoreIds(input));let recheck='success';try{validateOwnershipV2Materialization(accepted.projection,accepted.pieces.map(p=>p.piece));}catch(error){recheck=(error as {code:string}).code;}
   console.info('M1 unexpected acceptance',{where,endpoint,field,duration:accepted.pieces[0]!.durationFrames,returned:accepted.pieces[0]!.piece,recheck});
  }).toThrowError(/output source rational/);
  expect(Object.getOwnPropertyDescriptors(target[endpoint])).toEqual(descriptors);
 });
 it.each(['main','audio'] as const)('%s frozen equivalent Rational survives returned-piece revalidation',kind=>{
  const input=closedShapeCase(kind),piece=input.pieces[0]!;if(piece.kind!=='main'&&piece.kind!=='audio')throw new Error('fixture');piece.endOffset={num:60,den:2};freezeDeep(input);const bytes=JSON.stringify(input);
  const result=planOwnershipV2Restore(input,closedShapeIds(input)),returned=result.pieces[0]!.piece;expect(result.pieces[0]!.durationFrames).toBe(15);expect(returned).toEqual(piece);
  expect(validateOwnershipV2Materialization(result.projection,result.pieces.map(p=>p.piece))[0]!.durationFrames).toBe(15);expect(JSON.stringify(input)).toBe(bytes);
 });
});
