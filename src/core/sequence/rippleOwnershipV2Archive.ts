import {SequenceError} from './errors';
import {compareTime,isRational,type Rational} from './time';
import {buildOwnershipV2Clock,readOwnershipV2Scope,normalizeOwnershipV2ClockInput,type OwnershipV2Clock} from './rippleOwnershipV2Clock';
import {type SpeedBasisProjectionInput} from './speedBasisProjection';
import {type OwnershipV2IdAllocator} from './rippleOwnershipV2Ids';
import {applyOwnershipV2,mapOwnershipV2,migrateOwnershipV1,effectiveOwnershipEnd,type OwnershipMaterial,type OwnershipEffect} from './rippleOwnershipV2';
import {parseCompletionV2Wire,type ScopeV2Wire,type SavedProjectionV2Wire,type SavedCreditV2Wire,type CompletionV2Wire,type OwnershipBindingV2Wire,type OwnershipAxisV2Wire} from './rippleOwnershipV2Wire';
function fail(reason:string):never{throw new SequenceError('INVALID_RANGE',`保存所有計画が不正です: ${reason}`);}
const integer=(n:number,min=0):number=>{if(!Number.isSafeInteger(n)||n<min)fail('integer');return n;};
function sum(a:number,b:number):number{integer(a,Number.MIN_SAFE_INTEGER);integer(b,Number.MIN_SAFE_INTEGER);const n=BigInt(a)+BigInt(b),limit=BigInt(Number.MAX_SAFE_INTEGER);if(n>limit||n< -limit)throw new SequenceError('TIME_OVERFLOW','保存所有計画の整数範囲を超えます');return Number(n);}
const key=(b:OwnershipBindingV2Wire):string=>b.kind==='clip'?JSON.stringify(['clip',b.clipId]):b.kind==='caption-part'?JSON.stringify(['part',b.captionId,b.partId]):'history';
function range(duration:number,u:number,v:number):void{integer(duration,1);integer(u);integer(v,1);if(u>=v||v>duration)fail('slice');}
/** Shared K/Ks formula; negative F remains meaningful until this nonnegative portion operation. */
export function ownershipV2Portion(F:number,s:number,e:number):number{integer(F,Number.MIN_SAFE_INTEGER);integer(s);integer(e);if(e<s)fail('portion');return F<=s?0:sum(Math.min(F,e),-s);}
function projections(scope:ScopeV2Wire):SavedProjectionV2Wire[]{return [scope.canonicalProjection,scope.reference.projection,...scope.completion.flatMap(t=>t.credits.map(c=>c.projection))];}
/** Coordinate restriction alone: graph/source distribution is supplied explicitly by the partition caller. */
export function restrictOwnershipV2Scope(value:ScopeV2Wire,duration:number,u:number,v:number):ScopeV2Wire{
 range(duration,u,v);const s=readOwnershipV2Scope(value,duration);
 s.reference.floorFrames=ownershipV2Portion(s.reference.floorFrames,u,v);
 s.completion.forEach(t=>t.credits.forEach(c=>{c.floorFrames=ownershipV2Portion(c.floorFrames,u,v);}));
 for(const p of projections(s))if(p.kind==='main-clock')p.originFrame=sum(p.originFrame,u);
 return readOwnershipV2Scope(s,v-u);
}
export interface ArchiveOwnerBinding {ownerId:string;material:OwnershipMaterial|null}
export interface ArchiveFragment {scope:ScopeV2Wire;durationFrames:number;materials:OwnershipMaterial[]}
/** All saved live owners must have an explicit selected-material or disappearance correspondence. */
function distributeBindings(s:ScopeV2Wire,bindings:readonly ArchiveOwnerBinding[]):OwnershipMaterial[]{
 const rows=new Map(bindings.map(b=>[b.ownerId,b]));if(rows.size!==bindings.length)fail('duplicate binding correspondence');const materials:OwnershipMaterial[]=[];
 for(const o of s.owners){if(o.binding.kind==='history')continue;const row=rows.get(o.id);if(!row)fail('missing binding correspondence');rows.delete(o.id);
  if(row.material){if(!s.trackIds.includes(row.material.trackId))fail('material track');o.binding=structuredClone(row.material.binding);materials.push(structuredClone(row.material));}else o.binding={kind:'history'};
 }
 if(rows.size)fail('unknown binding correspondence');
 const known=new Set(s.completion.flatMap(t=>t.credits.filter(c=>c.floorFrames>0&&c.owner.kind==='known').map(c=>c.owner.kind==='known'?c.owner.ownerId:'')));
 s.owners=s.owners.filter(o=>o.binding.kind!=='history'||o.opaqueGroups.length||known.has(o.id));
 const remaining=new Set(s.owners.map(o=>o.id));s.completion=s.completion.map(t=>({...t,credits:t.credits.filter(c=>c.owner.kind==='opaque'||remaining.has(c.owner.ownerId))})).filter(t=>t.credits.length);
 if(new Set(materials.map(m=>key(m.binding))).size!==materials.length)fail('duplicate output material');return materials;
}
function freshScope(s:ScopeV2Wire,ids:OwnershipV2IdAllocator):void{
 const owners=new Map(s.owners.map(o=>[o.id,ids.fresh('owner')]));for(const o of s.owners)o.id=owners.get(o.id)!;
 for(const c of s.completion.flatMap(t=>t.credits)){c.id=ids.fresh('credit');if(c.owner.kind==='known')c.owner.ownerId=owners.get(c.owner.ownerId)??fail('credit owner');}
 const clocks=new Map(s.clocks.map(c=>[c.id,ids.fresh('clock')]));s.clocks.forEach(c=>{c.id=clocks.get(c.id)!;});for(const p of projections(s))if(p.kind==='main-clock')p.clockId=clocks.get(p.clockId)??fail('clock reference');
}
function reserveBindings(bindings:readonly ArchiveOwnerBinding[],ids:OwnershipV2IdAllocator):void{
 for(const {material:m} of bindings)if(m){const values=m.binding.kind==='clip'?[m.trackId,m.binding.clipId]:[m.trackId,m.binding.captionId,m.binding.partId];for(const id of values)if(!ids.has(id))ids.reserve(id);}
}
function materialIds(m:OwnershipMaterial):string[]{return m.binding.kind==='clip'?[m.binding.clipId]:[m.binding.captionId,m.binding.partId];}
function reserveKnownMaterials(materials:readonly OwnershipMaterial[],ids:OwnershipV2IdAllocator):void{
 for(const m of materials)for(const id of [m.trackId,...materialIds(m)])if(!ids.has(id))ids.reserve(id);
}
function reserveFreshMaterials(materials:readonly OwnershipMaterial[],ids:OwnershipV2IdAllocator):void{
 const captions=new Set<string>(),declared=new Set<string>();
 for(const m of materials){if(!ids.has(m.trackId))ids.reserve(m.trackId);for(const [index,id] of materialIds(m).entries()){
  const caption=m.binding.kind==='caption-part'&&index===0;
  if(caption&&captions.has(id))continue;
  if(declared.has(id))fail('fresh material identity collision');ids.claimFreshMaterial(id);declared.add(id);if(caption)captions.add(id);
 }}
}
function reserveScope(s:ScopeV2Wire,ids:OwnershipV2IdAllocator):void{
 for(const id of [...s.owners.map(o=>o.id),...s.completion.flatMap(t=>t.credits.map(c=>c.id)),...s.clocks.map(c=>c.id)])if(!ids.has(id))ids.reserve(id);
}
/** Before role is explicit source-plan data, never reconstructed from credits or IDs. */
function savedMaterialCorrespondence(scope:ScopeV2Wire,materials:readonly OwnershipMaterial[]):Map<string,OwnershipMaterial>{
 if(!Array.isArray(materials))fail('missing before materials');
 const byBinding=new Map<string,OwnershipMaterial>();for(const m of materials){
  if(!m||!m.binding||!['clip','caption-part'].includes(m.binding.kind)||!['main-offset','fixed'].includes(m.speedAxis)||typeof m.own!=='boolean'||!scope.trackIds.includes(m.trackId)||byBinding.has(key(m.binding)))fail('before material correspondence');
  byBinding.set(key(m.binding),m);
 }
 const result=new Map<string,OwnershipMaterial>();for(const o of scope.owners)if(o.binding.kind!=='history'){const before=byBinding.get(key(o.binding))??fail('missing before material');result.set(o.id,before);byBinding.delete(key(o.binding));}
 if(byBinding.size)fail('extra before material');return result;
}
export interface ArchivePartitionBindings {
 /** Complete original saved-graph materials. Partition preserves roles; it never
  * accepts an already-detached role as the before state of a later restore. */
 beforeMaterials:readonly OwnershipMaterial[];
 restored:readonly ArchiveOwnerBinding[];left?:readonly ArchiveOwnerBinding[];right?:readonly ArchiveOwnerBinding[]}
/** Source slice correspondences are explicit. The same ancestor's saved identity goes
 * to its left remaining descendant (right if absent), independently of F's location. */
export function partitionOwnershipV2Scope(value:ScopeV2Wire,duration:number,u:number,v:number,ids:OwnershipV2IdAllocator,bindings:ArchivePartitionBindings):{restored:ArchiveFragment;left?:ArchiveFragment;right?:ArchiveFragment}{
 range(duration,u,v);readOwnershipV2Scope(value,duration);
 const beforeByOwner=savedMaterialCorrespondence(value,bindings.beforeMaterials);
 for(const plan of [bindings.restored,bindings.left??[],bindings.right??[]])for(const row of plan){
  const before=beforeByOwner.get(row.ownerId)??fail('partition source owner');
  if(row.material&&(row.material.speedAxis!==before.speedAxis||row.material.own!==before.own||row.material.trackId!==before.trackId||row.material.binding.kind!==before.binding.kind))fail('partition must preserve material role and track');
 }
 reserveScope(value,ids);
 const used=new Set<string>();for(const [label,plan] of [['left',bindings.left??[]],['right',bindings.right??[]],['restored',bindings.restored]] as const){
  const captions=new Set<string>();for(const row of plan)if(row.material){const original=value.owners.find(o=>o.id===row.ownerId);for(const [index,id] of materialIds(row.material).entries()){const caption=row.material.binding.kind==='caption-part'&&index===0;if(caption&&captions.has(id))continue;
   const inherited=label!=='restored'&&original&&original.binding.kind!=='history'&&(original.binding.kind==='clip'?[original.binding.clipId]:[original.binding.captionId,original.binding.partId]).includes(id);
   if(used.has(id))fail('fragment entity collision');used.add(id);if(inherited){if(!ids.has(id))ids.reserve(id);}else ids.claimFreshMaterial(id);if(caption)captions.add(id);
  }if(!ids.has(row.material.trackId))ids.reserve(row.material.trackId);}
 }
 const make=(a:number,b:number,plan:readonly ArchiveOwnerBinding[]|undefined,fresh:boolean):ArchiveFragment=>{
  if(!plan)fail('missing fragment plan');const scope=restrictOwnershipV2Scope(value,duration,a,b),materials=distributeBindings(scope,plan);if(fresh)freshScope(scope,ids);return {scope:readOwnershipV2Scope(scope,b-a),durationFrames:b-a,materials};
 };
 const left=u>0?make(0,u,bindings.left,false):undefined;
 const right=v<duration?make(v,duration,bindings.right,false):undefined;
 // Inherit per ancestor, not merely per entry: if it vanished on the left, right keeps it.
 if(right&&left){const inheritedOwners=new Set(left.scope.owners.map(o=>o.id)),ownerMap=new Map<string,string>();for(const o of right.scope.owners)if(inheritedOwners.has(o.id)){const old=o.id;o.id=ids.fresh('owner');ownerMap.set(old,o.id);}
  const inheritedCredits=new Set(left.scope.completion.flatMap(t=>t.credits.map(c=>c.id)));for(const c of right.scope.completion.flatMap(t=>t.credits)){if(inheritedCredits.has(c.id))c.id=ids.fresh('credit');if(c.owner.kind==='known')c.owner.ownerId=ownerMap.get(c.owner.ownerId)??c.owner.ownerId;}
  const inheritedClocks=new Set(left.scope.clocks.map(c=>c.id)),clockMap=new Map<string,string>();for(const c of right.scope.clocks)if(inheritedClocks.has(c.id)){const old=c.id;c.id=ids.fresh('clock');clockMap.set(old,c.id);}for(const p of projections(right.scope))if(p.kind==='main-clock')p.clockId=clockMap.get(p.clockId)??p.clockId;
 }
 const restored=make(u,v,bindings.restored,true);return {restored,...(left?{left}:{}),...(right?{right}:{})};
}
export interface ProjectedArchiveScope {scope:ScopeV2Wire;durationFrames:number;canonicalLength:number;referencePortion:number;credits:{trackId:string;credit:SavedCreditV2Wire;portionFrames:number}[];clock?:OwnershipV2Clock}
export function projectOwnershipV2Scope(value:ScopeV2Wire,duration:number,q?:Rational):ProjectedArchiveScope{
 const scope=readOwnershipV2Scope(value,duration),clock=scope.clocks[0]?buildOwnershipV2Clock(scope.clocks[0],q):undefined;
 const project=(p:SavedProjectionV2Wire,K:number):number=>p.kind==='fixed'?K:clock?.portion(p.originFrame,K)??fail('clock');
 return {scope,durationFrames:duration,canonicalLength:project(scope.canonicalProjection,duration),referencePortion:scope.referenceParticipates?project(scope.reference.projection,scope.reference.floorFrames):0,
  credits:scope.completion.flatMap(t=>t.credits.map(credit=>({trackId:t.trackId,credit,portionFrames:project(credit.projection,credit.floorFrames)}))),...(clock?{clock}:{})};
}
export type ArchiveMaterialPiece=
 | {kind:'main'|'audio';id:string;providerId:string;startOffset:Rational;endOffset:Rational;sourceIntent?:unknown}
 | {kind:'fixed'|'own';id:string;startFrame:number;endFrame:number;sourceIntent?:unknown}
 | {kind:'caption';id:string;startFrame:number;endFrame:number;latent:boolean;sourceIntent?:unknown}
 | {kind:'transition';id:string;durationFrames:number;fromDurationFrames:number;toDurationFrames:number};
/** Closed ephemeral shapes are shared by correspondence checking and evaluation.
 * All own keys (including non-enumerable and symbol keys) are checked; accessors
 * cannot change the discriminator or geometry between the two stages. Only
 * enumerable data properties survive the output clone contract. Frozen
 * data objects and the optional opaque sourceIntent payload remain supported. */
function archiveShape(value:unknown,withId:boolean):void{
 if(!value||typeof value!=='object'||Array.isArray(value))fail('archive piece shape');
 const descriptor=Object.getOwnPropertyDescriptor(value,'kind');
 if(!descriptor||!Object.hasOwn(descriptor,'value'))fail('archive piece kind');
 const kind:unknown=descriptor.value;let fields:string[];
 switch(kind){
  case 'main':case 'audio':fields=['providerId','startOffset','endOffset'];break;
  case 'fixed':case 'own':fields=['startFrame','endFrame'];break;
  case 'caption':fields=['startFrame','endFrame','latent'];break;
  case 'transition':if(!withId)fail('transition is not a material source');fields=['durationFrames','fromDurationFrames','toDurationFrames'];break;
  default:return fail('archive piece kind');
 }
 const required=['kind',...(withId?['id']:[]),...fields],allowed=new Set([...required,...(kind==='transition'?[]:['sourceIntent'])]);
 for(const key of Reflect.ownKeys(value)){const property=Object.getOwnPropertyDescriptor(value,key)!;if(typeof key!=='string'||!allowed.has(key)||!property.enumerable||!Object.hasOwn(property,'value'))fail('archive piece shape');}
 for(const key of required)if(Object.getOwnPropertyDescriptor(value,key)?.value===undefined)fail('archive piece required field');
 const data=value as Record<string,unknown>;
 if(withId&&(typeof data.id!=='string'||!data.id.length))fail('output piece ID');
 if(kind==='caption'&&typeof data.latent!=='boolean')fail('caption latent state');
 if(kind==='main'||kind==='audio'){
  if(typeof data.providerId!=='string'||!data.providerId.length)fail('output provider');
  for(const offset of [data.startOffset,data.endOffset]){
   if(!offset||typeof offset!=='object'||Reflect.ownKeys(offset).length!==2||Reflect.ownKeys(offset).some(k=>k!=='num'&&k!=='den')||['num','den'].some(k=>{const d=Object.getOwnPropertyDescriptor(offset,k);return !d||!d.enumerable||!Object.hasOwn(d,'value');})||!isRational(offset))fail('output source rational');
  }
 }
}
export interface MaterializedArchivePiece {piece:ArchiveMaterialPiece;durationFrames:number;startFrame?:number;endFrame?:number}
/** Point evaluation is deliberately not material success. Only selected output pieces enter this gate. */
export function validateOwnershipV2Materialization(plan:ProjectedArchiveScope,pieces:readonly ArchiveMaterialPiece[]):MaterializedArchivePiece[]{
 integer(plan.canonicalLength,1);const seen=new Set<string>();return pieces.map(piece=>{
  archiveShape(piece,true);
  if(!piece.id||seen.has(piece.id))fail('output piece ID');seen.add(piece.id);
  let start:number,end:number;
  switch(piece.kind){
   case 'main':case 'audio':{
    if(compareTime(piece.startOffset,piece.endOffset)>=0)fail('source interval');const clock=plan.clock??fail('output provider clock');
    start=clock.to.point({ownerId:piece.providerId,kind:'clip',offset:piece.startOffset});end=clock.to.point({ownerId:piece.providerId,kind:'clip',offset:piece.endOffset});break;
   }
   case 'fixed':case 'own':case 'caption':start=integer(piece.startFrame);end=integer(piece.endFrame);break;
   case 'transition':integer(piece.durationFrames,1);integer(piece.fromDurationFrames,1);integer(piece.toDurationFrames,1);if(piece.durationFrames>Math.floor(Math.min(piece.fromDurationFrames,piece.toDurationFrames)/2))fail('transition cap');return {piece:structuredClone(piece),durationFrames:piece.durationFrames};
   default:return fail('archive piece kind');
  }
  const durationFrames=sum(end,-start);integer(durationFrames,piece.kind==='caption'&&piece.latent?0:1);if(piece.kind==='caption'&&piece.latent&&durationFrames!==0)fail('latent duration');
  return {piece:structuredClone(piece),durationFrames,startFrame:start,endFrame:end};
 });
}

export interface SnapshotOwnershipV2Input {
 completion:CompletionV2Wire;materials:readonly OwnershipMaterial[];ownEnds:readonly number[];
 trackIds:readonly string[];referenceParticipates:boolean;startFrame:number;endFrame:number;
 restorePolicy?:'all-live';
 /** Full saved-band provider input before graph role detachment, never a sliced live reconstruction. */
 clockInput?:SpeedBasisProjectionInput;
 /** Optional source partition uses the O2 allocator/distribution kernel first.
  * Children retain their pre-detachment role; savedBindings then describes the saved graph role. */
 sourcePlan?:{effects:readonly Extract<OwnershipEffect,{kind:'source'}>[];afterMaterials:readonly OwnershipMaterial[]};
 savedBindings:readonly {from:Exclude<OwnershipBindingV2Wire,{kind:'history'}>;material:OwnershipMaterial}[];
 savedOpaqueCredits?:readonly {groupId:string;floorFrames:number}[];
}
/** Snapshot includes every saved own/latent material owner and relevant outside-known history. */
export function snapshotOwnershipV2(input:SnapshotOwnershipV2Input,ids:OwnershipV2IdAllocator):ArchiveFragment{
 range(input.endFrame,input.startFrame,input.endFrame);const duration=sum(input.endFrame,-input.startFrame);
 let root=parseCompletionV2Wire(input.completion),materials=input.materials;
 reserveKnownMaterials(materials,ids);for(const id of [...root.owners.map(o=>o.id),...root.tracks.flatMap(t=>t.credits.map(c=>c.id)),...root.opaqueGroups.map(g=>g.id)])if(!ids.has(id))ids.reserve(id);
 reserveFreshMaterials(input.savedBindings.map(b=>b.material),ids);
 if(input.sourcePlan){for(const effect of input.sourcePlan.effects){const original=materials.find(m=>'binding' in effect&&effect.binding?key(m.binding)===key(effect.binding):root.owners.some(o=>o.id===effect.ownerId&&key(o.binding)===key(m.binding)))??fail('source material');for(const child of effect.children)if(child.material&&(child.material.speedAxis!==original.speedAxis||child.material.own!==original.own))fail('source partition must precede role detachment');}
  root=parseCompletionV2Wire(applyOwnershipV2(root,{materials,effects:input.sourcePlan.effects,materialEdit:true,ownEnds:input.ownEnds,savedOpaqueCredits:input.savedOpaqueCredits},ids).completion);materials=input.sourcePlan.afterMaterials;}
 const selected=new Map<string,OwnershipMaterial>(),effects:OwnershipEffect[]=[];
 for(const row of input.savedBindings){const old=materials.find(m=>key(m.binding)===key(row.from)),owner=root.owners.find(o=>key(o.binding)===key(row.from));if(!old||!owner||selected.has(owner.id)||!input.trackIds.includes(old.trackId)||row.material.trackId!==old.trackId)fail('snapshot correspondence');selected.set(owner.id,row.material);
  if(old.speedAxis!==row.material.speedAxis)effects.push({kind:'role',ownerId:owner.id,speedAxis:row.material.speedAxis});if(old.own!==row.material.own)effects.push({kind:'own',ownerId:owner.id,own:row.material.own});
 }
 const axes=new Map(root.tracks.flatMap(t=>t.credits.map(c=>[c.id,c.speedAxis] as const)));
 root=parseCompletionV2Wire(applyOwnershipV2(root,{materials,effects,ownEnds:input.ownEnds,savedOpaqueCredits:input.savedOpaqueCredits},ids).completion);
 const clock=input.clockInput?{id:ids.fresh('clock'),extentFrames:duration,input:normalizeOwnershipV2ClockInput(input.clockInput)}:undefined;
 const project=(axis:OwnershipAxisV2Wire):SavedProjectionV2Wire=>clock&&axis==='main-offset'?{kind:'main-clock',clockId:clock.id,originFrame:0}:{kind:'fixed'};
 const scope:ScopeV2Wire={version:2,trackIds:[...input.trackIds],referenceParticipates:input.referenceParticipates,
  ...(input.restorePolicy?{restorePolicy:input.restorePolicy}:{}),
  canonicalProjection:clock?{kind:'main-clock',clockId:clock.id,originFrame:0}:{kind:'fixed'},
  reference:input.referenceParticipates?{floorFrames:ownershipV2Portion(root.reference.endFrame,input.startFrame,input.endFrame),speedAxis:root.reference.speedAxis,projection:clock?{kind:'main-clock',clockId:clock.id,originFrame:0}:{kind:'fixed'}}:{floorFrames:0,speedAxis:'fixed',projection:{kind:'fixed'}},
  owners:[],completion:[],clocks:clock?[clock]:[]};
 for(const track of root.tracks)if(input.trackIds.includes(track.trackId)){
  const credits=track.credits.flatMap(c=>{const K=ownershipV2Portion(c.endFrame,input.startFrame,input.endFrame);return K>0?[{id:c.id,floorFrames:K,speedAxis:c.speedAxis,owner:structuredClone(c.owner),projection:project(axes.get(c.id)??c.speedAxis)}]:[];});if(credits.length)scope.completion.push({trackId:track.trackId,credits});
 }
 const referenced=new Set(scope.completion.flatMap(t=>t.credits.flatMap(c=>c.owner.kind==='known'?[c.owner.ownerId]:[])));
 for(const o of root.owners)if(selected.has(o.id)||referenced.has(o.id))scope.owners.push({...structuredClone(o),binding:selected.has(o.id)?structuredClone(selected.get(o.id)!.binding):{kind:'history'}});
 // Coverage-only history is part of the saved graph's opaque provenance too.
 const covered=new Set(scope.owners.flatMap(o=>o.opaqueGroups));for(const o of root.owners)if(o.binding.kind==='history'&&!scope.owners.some(s=>s.id===o.id)&&o.opaqueGroups.some(g=>covered.has(g)))scope.owners.push(structuredClone(o));
 reserveBindings([...selected].map(([ownerId,material])=>({ownerId,material})),ids);freshScope(scope,ids);
 return {scope:readOwnershipV2Scope(scope,duration),durationFrames:duration,materials:structuredClone([...selected.values()])};
}
export interface ArchiveDestination {savedTrackId:string;trackId:string;pointFrame:number;deltaFrames:number;insertFrame:number}
export interface ArchiveReferenceDestination {pointFrame:number;deltaFrames:number;insertFrame:number}
type WithoutPieceId<T>=T extends unknown?Omit<T,'id'>:never;
export type ArchiveMaterialSource=WithoutPieceId<Exclude<ArchiveMaterialPiece,{kind:'transition'}>>;
/** A source/fragment planner supplies the immutable expected source independently
 * of the materialization pieces. IDs bind output materials; kind/provider/exact
 * interval bind their evaluation. No role or provider is inferred from an ID. */
export type ArchiveRestoreFragment={ownerId:string;beforeMaterial:OwnershipMaterial}&(
 | {material:OwnershipMaterial;source:ArchiveMaterialSource}
 | {material:null;source:null}
);
export interface RestoreOwnershipV2Input {
 before:CompletionV2Wire;liveMaterials:readonly OwnershipMaterial[];ownEnds:readonly number[];
 scope:ScopeV2Wire;durationFrames:number;currentRate?:Rational;
 /** Every saved material's original role and explicit final graph correspondence. */
 fragments:readonly ArchiveRestoreFragment[];
 /** Expected selected transitions from the fragment plan, independent of pieces. */
 transitions?:readonly Extract<ArchiveMaterialPiece,{kind:'transition'}>[];
 pieces:readonly ArchiveMaterialPiece[];destinations:readonly ArchiveDestination[];
 liveTrackDeltas?:readonly Pick<ArchiveDestination,'trackId'|'pointFrame'|'deltaFrames'>[];
 referenceDestination?:ArchiveReferenceDestination;
 savedOpaqueCredits?:readonly {groupId:string;floorFrames:number}[];
}
function destinationRows(rows:readonly ArchiveDestination[],tracks:readonly string[]):Map<string,ArchiveDestination>{
 const result=new Map<string,ArchiveDestination>(),targets=new Set<string>();for(const r of rows){if(!tracks.includes(r.savedTrackId)||result.has(r.savedTrackId)||targets.has(r.trackId)||!r.trackId)fail('destination');integer(r.pointFrame);integer(r.deltaFrames);integer(r.insertFrame);result.set(r.savedTrackId,r);targets.add(r.trackId);}if(result.size!==tracks.length)fail('missing destination');return result;
}
/** Checks the complete bijection before evaluating any output piece. */
function checkRestorePieces(input:RestoreOwnershipV2Input):Map<string,OwnershipMaterial>{
 if(!Array.isArray(input.fragments))fail('missing restore fragments');
 const before=savedMaterialCorrespondence(input.scope,input.fragments.map(f=>f.beforeMaterial));
 const expected=new Map<string,ArchiveMaterialPiece>(),owners=new Set<string>();
 for(const f of input.fragments){
  if(owners.has(f.ownerId)||before.get(f.ownerId)!==f.beforeMaterial)fail('fragment source owner');owners.add(f.ownerId);
  if(!f.material){if(f.source!==null)fail('removed material source');continue;}
  const source=f.source;archiveShape(source,false);
  const m=f.material,id=m.binding.kind==='clip'?m.binding.clipId:m.binding.partId;
  if(expected.has(id)||(source.kind==='caption')!==(m.binding.kind==='caption-part')||(source.kind==='own')!==m.own)fail('fragment material kind');
  expected.set(id,{...source,id});
 }
 for(const t of input.transitions??[]){archiveShape(t,true);if(t.kind!=='transition'||expected.has(t.id))fail('transition correspondence');expected.set(t.id,t);}
 const seen=new Set<string>();for(const actual of input.pieces){
  archiveShape(actual,true);
  const wanted=expected.get(actual.id);if(!wanted||seen.has(actual.id)||wanted.kind!==actual.kind)fail('output piece correspondence');seen.add(actual.id);
  switch(wanted.kind){
   case 'main':case 'audio':if((actual.kind!=='main'&&actual.kind!=='audio')||wanted.providerId!==actual.providerId||compareTime(wanted.startOffset,actual.startOffset)!==0||compareTime(wanted.endOffset,actual.endOffset)!==0)fail('output provider/source interval');break;
   case 'fixed':case 'own':case 'caption':if((actual.kind!=='fixed'&&actual.kind!=='own'&&actual.kind!=='caption')||wanted.startFrame!==actual.startFrame||wanted.endFrame!==actual.endFrame||wanted.kind==='caption'&&(actual.kind!=='caption'||wanted.latent!==actual.latent))fail('output material interval');break;
   case 'transition':if(actual.kind!=='transition'||wanted.durationFrames!==actual.durationFrames||wanted.fromDurationFrames!==actual.fromDurationFrames||wanted.toDurationFrames!==actual.toDurationFrames)fail('output transition');break;
   default:return fail('archive piece kind');
  }
  if('sourceIntent' in wanted||'sourceIntent' in actual){try{if(JSON.stringify('sourceIntent' in wanted?wanted.sourceIntent:undefined)!==JSON.stringify('sourceIntent' in actual?actual.sourceIntent:undefined))fail('output source intent');}catch{fail('output source intent');}}
 }
 if(seen.size!==expected.size)fail('missing output piece');return before;
}
/** Returns a candidate plan only. The command coordinator owns publish/Undo/IO. */
export function planOwnershipV2Restore(input:RestoreOwnershipV2Input,ids:OwnershipV2IdAllocator):{completion:CompletionV2Wire;restored:ArchiveFragment;projection:ProjectedArchiveScope;pieces:MaterializedArchivePiece[];destinations:ArchiveDestination[]}{
 const beforeByOwner=checkRestorePieces(input);
 const projection=projectOwnershipV2Scope(input.scope,input.durationFrames,input.currentRate);
 const pieces=validateOwnershipV2Materialization(projection,input.pieces),rows=destinationRows(input.destinations,input.scope.trackIds);
 if(input.scope.referenceParticipates&&!input.referenceDestination)fail('missing reference destination');
 if(input.referenceDestination){integer(input.referenceDestination.pointFrame);integer(input.referenceDestination.deltaFrames);integer(input.referenceDestination.insertFrame);}
 const scope=structuredClone(projection.scope);
 // Destination tracks are fixed before material bindings and identity references.
 scope.trackIds=scope.trackIds.map(t=>rows.get(t)!.trackId);scope.completion.forEach(t=>{t.trackId=rows.get(t.trackId)!.trackId;});
 reserveScope(input.scope,ids);reserveKnownMaterials(input.liveMaterials,ids);reserveKnownMaterials(input.fragments.map(f=>f.beforeMaterial),ids);reserveFreshMaterials(input.fragments.flatMap(b=>b.material?[b.material]:[]),ids);const finalMaterials=distributeBindings(scope,input.fragments);
 const initialMaterials:OwnershipMaterial[]=[],effects:OwnershipEffect[]=[];
 for(const row of input.fragments)if(row.material){const saved=beforeByOwner.get(row.ownerId)??fail('saved material role');const destination=rows.get(saved.trackId)??fail('saved material track');if(row.material.trackId!==destination.trackId)fail('material destination mismatch');
  initialMaterials.push({...structuredClone(saved),trackId:destination.trackId,binding:structuredClone(row.material.binding)});
  if(saved.speedAxis!==row.material.speedAxis)effects.push({kind:'role',binding:row.material.binding,speedAxis:row.material.speedAxis});if(saved.own!==row.material.own)effects.push({kind:'own',binding:row.material.binding,own:row.material.own});
 }
 // Kp is keyed before fresh IDs. ID remapping touches only recognized slots.
 const portions=new Map(projection.credits.map(c=>[c.credit.id,c.portionFrames]));
 const contributions=scope.completion.flatMap(t=>t.credits.map(c=>({credit:c,trackId:t.trackId,Kp:portions.get(c.id)??fail('credit portion')})));
 freshScope(scope,ids);
 let root=mapOwnershipV2(input.before,{kind:'push',trackDeltas:input.liveTrackDeltas??input.destinations.map(r=>({trackId:r.trackId,pointFrame:r.pointFrame,deltaFrames:r.deltaFrames})),referenceParticipates:input.scope.referenceParticipates,...(input.referenceDestination?{referenceShift:input.referenceDestination}:{})});
 root.owners.push(...structuredClone(scope.owners));
 for(const {credit,trackId,Kp} of contributions)if(Kp>0){const destination=input.destinations.find(d=>d.trackId===trackId)!;let track=root.tracks.find(t=>t.trackId===trackId);if(!track){track={trackId,credits:[]};root.tracks.push(track);}track.credits.push({id:credit.id,endFrame:sum(destination.insertFrame,Kp),speedAxis:credit.speedAxis,owner:structuredClone(credit.owner)});}
 if(input.scope.referenceParticipates&&projection.referencePortion>0)root.reference.endFrame=Math.max(root.reference.endFrame,sum(input.referenceDestination!.insertFrame,projection.referencePortion));
 root=parseCompletionV2Wire(root);
 root=parseCompletionV2Wire(applyOwnershipV2(root,{materials:[...input.liveMaterials,...initialMaterials],effects,materialEdit:true,ownEnds:input.ownEnds,savedOpaqueCredits:input.savedOpaqueCredits},ids).completion);
 effectiveOwnershipEnd(root,input.ownEnds);
 return {completion:root,restored:{scope:readOwnershipV2Scope(scope,input.durationFrames),durationFrames:input.durationFrames,materials:finalMaterials},projection,pieces,destinations:structuredClone([...input.destinations])};
}
/** Legacy Kp/P/D/I is supplied by the unchanged all-track/scope1 planner.
 * Reading old data never calls this effective-restore adapter. No new P rules are used. */
export function planLegacyOwnershipV2Restore(input:{before:CompletionV2Wire;liveMaterials:readonly OwnershipMaterial[];restoredMaterials:readonly OwnershipMaterial[];ownEnds:readonly number[];effective:boolean;
 tracks:readonly (ArchiveDestination&{portionFrames:number;speedAxis:OwnershipAxisV2Wire})[];liveTrackDeltas?:readonly Pick<ArchiveDestination,'trackId'|'pointFrame'|'deltaFrames'>[];reference?:ArchiveReferenceDestination&{portionFrames:number};savedOpaqueCredits?:readonly {groupId:string;floorFrames:number}[]},ids:OwnershipV2IdAllocator):CompletionV2Wire{
 if(!input.effective)return input.before;
 const destinations=destinationRows(input.tracks,input.tracks.map(t=>t.savedTrackId));
 reserveKnownMaterials(input.liveMaterials,ids);reserveFreshMaterials(input.restoredMaterials,ids);
 for(const t of input.tracks)integer(t.portionFrames);if(input.reference)integer(input.reference.portionFrames);
 // A whole legacy restore also pushes live tracks added after saving. Their
 // existing credits move, but they have no saved contribution to migrate.
 let root=mapOwnershipV2(input.before,{kind:'push',trackDeltas:input.liveTrackDeltas??[...destinations.values()].map(r=>({trackId:r.trackId,pointFrame:r.pointFrame,deltaFrames:r.deltaFrames})),referenceParticipates:!!input.reference,...(input.reference?{referenceShift:input.reference}:{})});
 // Reuse O2's migration/coverage semantics solely on restored materials, never current live ones.
 const legacy=migrateOwnershipV1({version:1,reference:{endFrame:0,speedAxis:'fixed'},tracks:input.tracks.filter(t=>t.portionFrames>0).map(t=>({trackId:t.trackId,endFrame:sum(t.insertFrame,t.portionFrames),speedAxis:t.speedAxis}))},input.restoredMaterials,ids);
 root.opaqueGroups.push(...legacy.opaqueGroups);root.owners.push(...legacy.owners);for(const t of legacy.tracks){const row=root.tracks.find(r=>r.trackId===t.trackId);if(row)row.credits.push(...t.credits);else root.tracks.push(t);}
 if(input.reference&&input.reference.portionFrames>0)root.reference.endFrame=Math.max(root.reference.endFrame,sum(input.reference.insertFrame,input.reference.portionFrames));
 root=parseCompletionV2Wire(applyOwnershipV2(root,{materials:[...input.liveMaterials,...input.restoredMaterials],effects:[],materialEdit:true,ownEnds:input.ownEnds,savedOpaqueCredits:input.savedOpaqueCredits},ids).completion);
 effectiveOwnershipEnd(root,input.ownEnds);return root;
}
