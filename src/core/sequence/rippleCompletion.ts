import {SequenceError} from './errors';
import {mainTracks} from './mainTrack';
import {clipEnd,type RippleCompletion,type RippleCompletionV1,type RippleCompletionAxis,type SequenceDocument} from './model';
import {sameCaptionInput,speedProjectionForDocument} from './speedCaptionLedger';
import {applyOwnershipV2,migrateOwnershipV1,seedOwnershipV2,type OwnershipTimeMap} from './rippleOwnershipV2';
import {collectOwnershipMaterials,createDocumentOwnershipIds,planCommandOwnershipEffects,type OwnershipRebuildCorrespondence} from './rippleOwnershipContext';
import {parseCompletionV2Wire} from './rippleOwnershipV2Wire';
import type {CompletionV2Wire} from './rippleOwnershipV2Wire';
import type {OwnershipV2IdAllocator} from './rippleOwnershipV2Ids';
import type {SequenceCommand} from './commands';

/** Maps ordinary boundaries, not clip starts. Restoration supplies saved ordinary
 * portions explicitly; no visible sequence end is used to infer those portions. */
export interface RippleCompletionPlan {
 mode:'legacy'|'scoped';
 hasEffect:boolean;
 mapCompletionFrame(trackId:string|undefined,frame:number):number;
 mapReferenceFrame?(frame:number):number;
 /** A trim plan can own its new ordinary ends explicitly, excluding material merely joined/moved. */
 explicitTrimContributions?:boolean;
 ownershipTimeMaps?:readonly OwnershipTimeMap[];
 ownershipContributions?:readonly {binding:import('./rippleOwnershipV2').OwnershipMaterial['binding'];endFrame:number}[];
 ownershipCompleted?:boolean;
 /** Explicit ordinary contributions: restored material, or genuinely new trim extension. */
 restored?:{reference?:number;tracks:Array<{trackId:string;endFrame:number}>};
}
/** P is the live split, I the saved insertion point. Only positive saved
 * ordinary portions establish a floor; own-only K0 never establishes I. */
export function restoreCompletionFrame(frame:number,point:number,shift:number,insertion:number,portion:number):number {
 const shifted=frame>point?sum(frame,shift):frame;
 return portion>0?Math.max(shifted,sum(insertion,portion)):shifted;
}
/** Pure ordinary-floor prediction for placement's hidden suffix coordinates.
 * Publishing the metadata still happens after operation references reconnect. */
export function restorationOrdinaryFloor(before:SequenceDocument,plan:RippleCompletionPlan):number {
 const completion=before.rippleCompletion??seedRippleCompletion(before);
 const reference=plan.mapReferenceFrame?.(completion.reference.endFrame)??plan.mapCompletionFrame(completion.reference.trackId,completion.reference.endFrame);
 return Math.max(reference,plan.restored?.reference??-Infinity,...completionAxes(completion).map(t=>plan.mapCompletionFrame(t.trackId,t.endFrame)),...(plan.restored?.tracks??[]).map(t=>t.endFrame));
}
const fail=(message:string):never=>{throw new SequenceError('INVALID_DOCUMENT',message);};
const safe=(n:number):number=>{if(!Number.isSafeInteger(n))throw new SequenceError('TIME_OVERFLOW','通常完成尺が整数の範囲を超えます');return n;};
const sum=(a:number,b:number,c=0)=>safe(Number(BigInt(a)+BigInt(b)-BigInt(c)));
export function ordinaryCompletionFloor(value:RippleCompletion):number {
 return Math.max(value.reference.endFrame,...completionAxes(value).map(t=>t.endFrame));
}
export function completionAxes(value:RippleCompletion):Array<RippleCompletionAxis&{trackId:string}>{return value.version===1?value.tracks:value.tracks.flatMap(t=>t.credits.map(c=>({trackId:t.trackId,endFrame:c.endFrame,speedAxis:c.speedAxis})));}
function trackAxis(doc:SequenceDocument,trackId:string):RippleCompletionAxis['speedAxis'] {
 const registered=(id:string)=>doc.clips.some(c=>c.id===id&&(c.speed?.kind==='main'||c.speed?.kind==='main-audio'));
 return doc.clips.some(c=>{
  const anchor=c.anchor;
  return c.trackId===trackId&&(c.speed?.kind==='main'||c.speed?.kind==='main-audio'||anchor?.kind==='source'&&registered(anchor.clipOccurrenceId))
   || c.speed?.captions?.some(ledger=>ledger.template.trackId===trackId);
 })?'main-offset':'fixed';
}
/** The seeded reference alone. Seeding the track axes scans every clip per track. */
function seedCompletionReference(before:SequenceDocument):RippleCompletionV1['reference'] {
 const floor=before.insertOwnSpeed?.endFloor??before.sequenceEndFrame;
 const main=mainTracks(before);
 const trackId=main.videoTrackId??main.audioTrackId;
 return {...(trackId?{trackId}:{}),endFrame:floor,speedAxis:before.speed?'main-offset':'fixed'};
}
export function seedRippleCompletion(before:SequenceDocument):RippleCompletionV1 {
 const floor=before.insertOwnSpeed?.endFloor??before.sequenceEndFrame,main=mainTracks(before),trackId=main.videoTrackId??main.audioTrackId;
 const tracks:RippleCompletionV1['tracks']=[];
 if(floor>0)for(const track of before.tracks){
  const ends=before.clips.filter(c=>c.trackId===track.id&&!c.insertOwnSpeed&&c.startFrame<Math.min(clipEnd(c),floor)).map(c=>Math.min(clipEnd(c),floor));
  if(ends.length)tracks.push({trackId:track.id,endFrame:Math.max(...ends),speedAxis:trackAxis(before,track.id)});
 }
 return {version:1,reference:{...(trackId?{trackId}:{}),endFrame:floor,speedAxis:before.speed?'main-offset':'fixed'},tracks};
}
export type CompletionCommandKind='preserve'|'grow'|'delete'|'trim'|'reorder'|'speed'|'register'|'children'|'restore'|'remove-track';
/** Deliberately exhaustive: new commands must declare their completion ownership. */
export function completionCommandKind(command:SequenceCommand):CompletionCommandKind {
 switch(command.type){
  case 'insert':case 'move':return 'grow';
  case 'set-media-direction':return command.rate===undefined?'preserve':'grow';
  case 'trim':return 'trim';
  case 'ripple-delete':return 'delete';
  case 'reorder-ranges':return 'reorder';
  case 'set-native-global-speed':case 'set-native-main-speed':case 'reset-native-main-speed':return 'speed';
  case 'register-native-speed':return 'register';
  case 'batch':case 'apply-silence-cut':case 'resize-cut-boundary':return 'children';
  case 'restore-cut':return 'restore';
  case 'adopt-source-gap':case 'trim-visible-tail-gap':return 'preserve';
  case 'remove-track':return 'remove-track';
  case 'add-track':case 'move-track':case 'set-main-tracks':case 'split':case 'create-camera-group':case 'switch-camera-angle':case 'delete':case 'unlink':
  case 'rename-track':case 'set-track-enabled':case 'set-track-mix':case 'set-media-ramp':case 'set-sequence-format':case 'register-assets':case 'update-clip':case 'update-clip-attributes':case 'update-archived-clip':
  case 'set-material-folder':case 'move-material-to-folder':
  case 'swap-usage-content':case 'replace-audio-source':case 'replace-text-style-asset':case 'remove-asset':case 'set-transition':
  case 'restyle-captions':case 'apply-text-style-all':case 'set-text-style-hidden':case 'set-scene-fades':case 'set-script':case 'set-ducking':case 'set-transcript':
  case 'add-edit-note':case 'update-edit-note':case 'remove-edit-note':case 'set-edit-note-status':
  case 'fill-cut-captions':case 'split-caption':case 'merge-captions':
  case 'upgrade-native-speed':case 'upgrade-native-speed-operations':case 'adopt-legacy-cut-history':
  case 'register-native-insert-own-speed':case 'set-native-insert-own-speed':case 'rebase-native-insert-own-source':case 'rebase-native-insert-own-keyframe-clock':return 'preserve';
  default:{const unknown:never=command;return fail(`通常完成尺の更新分類がありません: ${(unknown as SequenceCommand).type}`);}
 }
}
/** Pure boundary update. Caller owns fragment/source projection and operation refs.
 * Legacy documents enter this model only through an effective scoped plan. */
export function updateRippleCompletion(before:SequenceDocument,command:SequenceCommand,plan:RippleCompletionPlan|undefined,candidate:SequenceDocument,correspondence?:OwnershipRebuildCorrespondence,ids?:OwnershipV2IdAllocator):SequenceDocument {
 if(!before.rippleCompletion&&(!plan||plan.mode!=='scoped'||!plan.hasEffect))return candidate;
 const kind=completionCommandKind(command);
 if(kind==='restore'&&!plan?.ownershipCompleted)fail('復元の通常完成尺には完了した所有計画が必要です');
 if(kind==='children'||candidate===before&&before.rippleCompletion&&!plan?.hasEffect)return candidate;
 if(plan?.ownershipCompleted)return synchronizeRippleCompletion(candidate);
 return updateOwnedRippleCompletion(before,command,plan,candidate,correspondence,ids??createDocumentOwnershipIds(before));
}

export function prepareOwnershipCompletion(before:SequenceDocument,ids:OwnershipV2IdAllocator):CompletionV2Wire{
 if(before.rippleCompletion?.version===2)return structuredClone(before.rippleCompletion);
 const materials=collectOwnershipMaterials(before).materials;
 return before.rippleCompletion?migrateOwnershipV1(before.rippleCompletion,materials,ids):seedOwnershipV2({materials,reference:seedRippleCompletion(before).reference},ids);
}

function updateOwnedRippleCompletion(before:SequenceDocument,command:SequenceCommand,plan:RippleCompletionPlan|undefined,candidate:SequenceDocument,correspondence:OwnershipRebuildCorrespondence|undefined,ids:OwnershipV2IdAllocator):SequenceDocument{
 const kind=completionCommandKind(command),materials=collectOwnershipMaterials(before).materials;
 const initial=before.rippleCompletion?.version===2?before.rippleCompletion:candidate.rippleCompletion?.version===2?candidate.rippleCompletion:before.rippleCompletion;
 const prepared=initial?.version===2?initial:prepareOwnershipCompletion(before,ids);
 let effects=planCommandOwnershipEffects(before,candidate,prepared,command,correspondence);
 if(plan?.explicitTrimContributions)effects=effects.filter(e=>e.kind!=='grow');
 for(const contribution of plan?.ownershipContributions??[])effects.push({kind:'grow',...contribution});
 const timeMaps:OwnershipTimeMap[]=[...(plan?.ownershipTimeMaps??[])];
 if(!plan&&command.type==='ripple-delete')timeMaps.push({kind:'cut',startFrame:command.startFrame,endFrame:command.endFrame,trackIds:before.tracks.map(t=>t.id),referenceParticipates:true});
 else if(!plan&&command.type==='reorder-ranges')timeMaps.push({kind:'reorder',ranges:command.ranges,trackIds:before.tracks.map(t=>t.id),referenceParticipates:true});
 else if(kind==='speed'){
  if(!before.speed||!candidate.speed)return fail('速度変更の通常完成尺基準がありません');
  const neutral={...candidate,speed:{...candidate.speed,sequenceEndBasis:{kind:'main-offset' as const,offsetFrames:0}}};
  timeMaps.push({kind:'main-delta',deltaFrames:speedProjectionForDocument(neutral).mainEndFrame-speedProjectionForDocument(before).mainEndFrame,trackIds:before.tracks.map(t=>t.id),referenceParticipates:true});
 }
 const savedOpaqueCredits=(before.cutArchive?.entries??[]).flatMap(e=>e.rippleScope?.version===2?e.rippleScope.completion.flatMap(t=>t.credits.flatMap(c=>c.owner.kind==='opaque'?[{groupId:c.owner.groupId,floorFrames:c.floorFrames}]:[])):[]);
 // Compared as the same canonical JSON the whole-document digest hashed; shared parts are not walked.
 const materialEdit=!sameCaptionInput({...before,rippleCompletion:undefined,revision:0},{...candidate,rippleCompletion:undefined,revision:0});
 const result=applyOwnershipV2(prepared,{materials,seedReference:seedCompletionReference(before),effects,timeMaps,savedOpaqueCredits,materialEdit,ownEnds:candidate.clips.filter(c=>c.insertOwnSpeed).map(clipEnd)},ids);
 if(!result.changed)return candidate;
 if(result.completion?.version!==2)return fail('通常完成尺の所有更新が完了しませんでした');
 return synchronizeRippleCompletion({...candidate,schemaVersion:3,rippleCompletion:result.completion});
}

/** Final E is owned here. The coordinator refreshes timing/baselines afterwards. */
export function synchronizeRippleCompletion(candidate:SequenceDocument):SequenceDocument {
 const completion=candidate.rippleCompletion;if(!completion)return candidate;
 const floor=ordinaryCompletionFloor(completion),owned=candidate.clips.filter(c=>c.insertOwnSpeed),end=safe(owned.length?Math.max(floor,...owned.map(clipEnd)):floor);
 if(end<0)fail('挿入の削除後に完成尺が負になります。先に主映像の速度または完成尺を調整してください');
 // Copy only what is written here: the root, insertOwnSpeed and the speed end basis. The candidate's
 // other branches may be shared with the input, so they are never written; untouched clips keep their references.
 const next:SequenceDocument={...candidate,sequenceEndFrame:end};
 if(owned.length)next.insertOwnSpeed={version:1,fpsBasis:structuredClone(next.fps),endFloor:floor};else delete next.insertOwnSpeed;
 if(next.speed){
  const basis=next.speed.sequenceEndBasis;
  // The projection reads the old basis with the new end, as before the copy-on-write.
  if(basis.kind==='empty-fixed')next.speed={...next.speed,sequenceEndBasis:{...basis,endFrame:end}};
  else next.speed={...next.speed,sequenceEndBasis:{...basis,offsetFrames:sum(end,0,speedProjectionForDocument(next).mainEndFrame)}};
 }
 return next;
}
/** Closed wire shape and coherence, without re-seeding from current clip ends. */
export function validateRippleCompletion(doc:SequenceDocument):void {
 const value:unknown=doc.rippleCompletion;
 const shape=(v:unknown,required:string[],optional:string[]=[]):Record<string,unknown>=>{
  if(!v||typeof v!=='object'||Array.isArray(v))return fail('通常完成尺の形式が不正です');
  const o=v as Record<string,unknown>;
  if(required.some(k=>o[k]===undefined)||Object.keys(o).some(k=>![...required,...optional].includes(k)))fail('通常完成尺に不足または未対応の項目があります');return o;
 };
 const validId=(id:unknown):id is string=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id);
 const scopedArchive=doc.cutArchive?.entries.some(entry=>(entry as unknown as Record<string,unknown>).rippleScope!==undefined);
 if(doc.schemaVersion===2){if(value!==undefined||scopedArchive)fail('新しい通常完成尺には版3が必要です');return;}
 if(doc.rippleCompletion?.version===2){
  parseCompletionV2Wire(doc.rippleCompletion);
  if(!doc.speed&&[doc.rippleCompletion.reference,...completionAxes(doc.rippleCompletion)].some(axis=>axis.speedAxis==='main-offset'))fail('通常完成尺の速度軸に保存基準がありません');
  const floor=ordinaryCompletionFloor(doc.rippleCompletion),owned=doc.clips.filter(c=>c.insertOwnSpeed);
  if(doc.insertOwnSpeed&&doc.insertOwnSpeed.endFloor!==floor)fail('挿入速度と通常完成尺の基準が一致しません');
  if(doc.sequenceEndFrame!==(owned.length?Math.max(floor,...owned.map(clipEnd)):floor)||doc.sequenceEndFrame<0)fail('通常完成尺と保存された完成尺が一致しません');
  return;
 }
 const root=shape(value,['version','reference','tracks']);
 if(root.version!==1||!Array.isArray(root.tracks))fail('通常完成尺の版または段一覧が不正です');
 const live=new Set(doc.tracks.map(t=>t.id)),seen=new Set<string>();
 const axis=(v:unknown,reference:boolean)=>{
  const o=shape(v,reference?['endFrame','speedAxis']:['trackId','endFrame','speedAxis'],reference?['trackId']:[]);
  if(!Number.isSafeInteger(o.endFrame)||(o.speedAxis!=='main-offset'&&o.speedAxis!=='fixed'))fail('通常完成尺の時刻または速度軸が不正です');
  if(o.speedAxis==='main-offset'&&!doc.speed)fail('通常完成尺の速度軸に保存基準がありません');
  if(o.trackId!==undefined&&(!validId(o.trackId)||!live.has(o.trackId)))fail('通常完成尺の段がありません');
  if(!reference){const trackId=o.trackId;if(!validId(trackId)||seen.has(trackId))return fail('通常完成尺の段が重複または不正です');seen.add(trackId);}
 };
 axis(root.reference,true);for(const t of root.tracks as unknown[])axis(t,false);
 const floor=ordinaryCompletionFloor(doc.rippleCompletion!),owned=doc.clips.filter(c=>c.insertOwnSpeed);
 if(doc.insertOwnSpeed&&doc.insertOwnSpeed.endFloor!==floor)fail('挿入速度と通常完成尺の基準が一致しません');
 const expected=owned.length?Math.max(floor,...owned.map(clipEnd)):floor;
 if(expected<0||doc.sequenceEndFrame!==expected)fail('通常完成尺と保存された完成尺が一致しません');
}
