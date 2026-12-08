import {SequenceError} from './errors';
import {captionInputDigest} from './speedCaptionLedger';
import {seedRippleCompletion,completionAxes} from './rippleCompletion';
import type {OwnershipTimeMap} from './rippleOwnershipV2';
import {clipEnd, type SequenceDocument} from './model';

export const MAX_PRESERVE_TRACK_IDS = 10000;

/** A command-local time-edit scope, never a persisted lock or a UI Set. */
export function validatePreserveTrackIds(value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_PRESERVE_TRACK_IDS
    || Array.from(value).some(id => typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id))
    || new Set(value).size !== value.length)
    throw new SequenceError('INVALID_RANGE', '時間編集しない段の指定が不正です');
  return value.length ? value as string[] : undefined;
}

export type RippleTimeEdit =
  | {kind:'delete'; startFrame:number; endFrame:number}
  | {kind:'push'; atFrame:number; delta:number};
export interface RippleClipSlice {from:number; to:number; start:number}
export interface RippleClipEdit {clipId:string; trackId:string; slices:RippleClipSlice[]}
export interface RippleScopeConflict {
  code:'PROTECTED_DEPENDENCY'; clipId:string; providerId:string; targets:readonly string[];
}
export interface RippleScopePlan {
  mode:'legacy'|'scoped';
  preserveTrackIds:readonly string[];
  editableTrackIds:readonly string[];
  /** Only changed clips, with source/effect slice coordinates in the original document. */
  clipEdits:readonly RippleClipEdit[];
  changedTransitionIds:readonly string[];
  conflicts:readonly RippleScopeConflict[];
  hasEffect:boolean;
  mapFrame:(trackId:string, frame:number)=>number;
  /** Signed ordinary end boundary; undefined denotes an unowned reference axis. */
  mapCompletionFrame:(trackId:string|undefined, frame:number)=>number;
  ownershipTimeMaps?:readonly OwnershipTimeMap[];
}

/** Validation only: never repair a protected fragment after projection. Includes
 * operationBasis, unlike the UI snapshot used for the existing lock notice. */
export function assertRippleScopePreserved(before:SequenceDocument,after:SequenceDocument,plan:Pick<RippleScopePlan,'preserveTrackIds'>):void {
  const changed:string[]=[];
  for(const id of plan.preserveTrackIds){
    const payload=(doc:SequenceDocument)=>({track:doc.tracks.find(t=>t.id===id),clips:doc.clips.filter(c=>c.trackId===id),transitions:doc.transitions.filter(t=>t.trackId===id)});
    if(captionInputDigest(payload(before))!==captionInputDigest(payload(after)))changed.push(id);
  }
  if(changed.length)throw new SequenceError('PROTECTED_DEPENDENCY','時間編集しない段の保存基準を維持できません',changed);
}

function integer(frame:number, signed=false):void {
  if (!Number.isSafeInteger(frame) || (!signed && frame < 0))
    throw new SequenceError('INVALID_TIME', '時間編集のフレームが不正です');
}
function safe(frame:number):number {
  if (!Number.isSafeInteger(frame)) throw new SequenceError('TIME_OVERFLOW', '時間編集の結果が整数の範囲を超えます');
  return frame;
}

/** Resolve command-local participation without projecting every clip during trim's hover planning. */
export function resolveRippleScope(document:SequenceDocument,preserveTrackIds:unknown):Pick<RippleScopePlan,'mode'|'preserveTrackIds'|'editableTrackIds'> {
  const input = validatePreserveTrackIds(preserveTrackIds);
  const live = new Set(document.tracks.map(track=>track.id));
  const missing = (input ?? []).filter(id=>!live.has(id));
  if (missing.length) throw new SequenceError('MISSING_TARGET', '時間編集しない段が見つかりません', missing);
  const preserved = new Set(input ?? []);
  const protectedIds = document.tracks.filter(track=>preserved.has(track.id)).map(track=>track.id);
  const editableTrackIds = document.tracks.filter(track=>!preserved.has(track.id)).map(track=>track.id);
  return {mode:input?'scoped':'legacy',preserveTrackIds:protectedIds,editableTrackIds};
}

/** Pure planning only: no IDs, history, document writes, or speed-role rebinding. */
export function planRippleScope(document:SequenceDocument, preserveTrackIds:unknown, edit:RippleTimeEdit):RippleScopePlan {
  const scope=resolveRippleScope(document,preserveTrackIds),{editableTrackIds}=scope;
  const live=new Set(document.tracks.map(t=>t.id)),preserved=new Set(scope.preserveTrackIds);
  if (edit.kind === 'delete') {
    integer(edit.startFrame); integer(edit.endFrame);
    if (edit.endFrame < edit.startFrame) throw new SequenceError('INVALID_RANGE', '時間編集の範囲が逆転しています');
  } else if (edit.kind === 'push') {
    integer(edit.atFrame); integer(edit.delta);
  } else throw new SequenceError('INVALID_RANGE', '未対応の時間編集です');
  const participates = (trackId:string|undefined):boolean => {
    if (trackId === undefined) return editableTrackIds.length > 0;
    if (!live.has(trackId)) throw new SequenceError('MISSING_TARGET', '時間編集する段が見つかりません', [trackId]);
    return !preserved.has(trackId);
  };
  const map = (frame:number, floor:boolean):number => {
    if (edit.kind === 'delete') return safe(frame - Math.max(0, Math.min(frame,edit.endFrame)-edit.startFrame));
    return safe((floor ? frame > edit.atFrame : frame >= edit.atFrame) ? frame+edit.delta : frame);
  };
  const mapFrame = (trackId:string,frame:number):number => {integer(frame); return participates(trackId) ? map(frame,false) : frame;};
  const mapCompletionFrame = (trackId:string|undefined,frame:number):number => {integer(frame,true); return participates(trackId) ? map(frame,true) : frame;};
  const slicesFor = (start:number,end:number,trackId:string):RippleClipSlice[] => {
    if (!participates(trackId)) return [{from:start,to:end,start}];
    if (edit.kind === 'push') {
      if (!edit.delta || end <= edit.atFrame) return [{from:start,to:end,start}];
      if (start >= edit.atFrame) return [{from:start,to:end,start:mapFrame(trackId,start)}];
      return [{from:start,to:edit.atFrame,start},{from:edit.atFrame,to:end,start:mapFrame(trackId,edit.atFrame)}];
    }
    if (edit.startFrame === edit.endFrame || end <= edit.startFrame) return [{from:start,to:end,start}];
    const slices:RippleClipSlice[]=[];
    if (start < edit.startFrame) slices.push({from:start,to:edit.startFrame,start});
    if (end > edit.endFrame) {
      const from=Math.max(start,edit.endFrame);
      slices.push({from,to:end,start:mapFrame(trackId,from)});
    }
    return slices;
  };
  const slices = new Map(document.clips.map(clip=>[clip.id,slicesFor(clip.startFrame,clipEnd(clip),clip.trackId)]));
  const clipEdits = document.clips.flatMap(clip=>{
    const parts=slices.get(clip.id)!;
    return parts.length===1 && parts[0]!.from===clip.startFrame && parts[0]!.to===clipEnd(clip) && parts[0]!.start===clip.startFrame
      ? [] : [{clipId:clip.id,trackId:clip.trackId,slices:parts}];
  });
  const changedTransitionIds = document.transitions.filter(transition=>{
    const parts=slicesFor(transition.startFrame,transition.startFrame+transition.durationFrames,transition.trackId);
    return parts.length!==1 || parts[0]!.from!==transition.startFrame || parts[0]!.to!==transition.startFrame+transition.durationFrames || parts[0]!.start!==transition.startFrame;
  }).map(transition=>transition.id);
  const clipsById = new Map(document.clips.map(clip=>[clip.id,clip]));
  const conflicts:RippleScopeConflict[]=[];
  for (const clip of document.clips) {
    const anchor=clip.anchor;
    if (anchor?.kind !== 'source') continue;
    const provider=clipsById.get(anchor.clipOccurrenceId);
    if (!provider || preserved.has(provider.trackId)===preserved.has(clip.trackId)) continue;
    const own=slices.get(clip.id)!, providers=slices.get(provider.id)!;
    // Retained windows must still sit at exactly the same source-relative placement.
    // Rebuild keeps the original provider ID only on its first retained fragment.
    // A protected caption must fit there in full, without moving or rebinding.
    const candidates=preserved.has(clip.trackId) ? providers.slice(0,1) : providers;
    const conflict=own.some(part=>!candidates.some(p=>p.from<=part.from && p.to>=part.to && p.start+(part.from-p.from)===part.start));
    if (conflict) conflicts.push({code:'PROTECTED_DEPENDENCY',clipId:clip.id,providerId:provider.id,targets:[clip.id,provider.id]});
  }
  const completion=document.rippleCompletion??seedRippleCompletion(document);
  const completionChanged=[completion.reference,...completionAxes(completion)].some(axis=>mapCompletionFrame(axis.trackId,axis.endFrame)!==axis.endFrame);
  const referenceParticipates=!completion.reference.trackId||editableTrackIds.includes(completion.reference.trackId);
  const ownershipTimeMaps:OwnershipTimeMap[]=edit.kind==='delete'?(edit.startFrame===edit.endFrame?[]:[{kind:'cut',startFrame:edit.startFrame,endFrame:edit.endFrame,trackIds:editableTrackIds,referenceParticipates}])
    :edit.delta===0?[]:[{kind:'push',trackDeltas:editableTrackIds.map(trackId=>({trackId,pointFrame:edit.atFrame,deltaFrames:edit.delta})),referenceParticipates,referenceShift:{pointFrame:edit.atFrame,deltaFrames:edit.delta}}];
  return {...scope,clipEdits,changedTransitionIds,conflicts,
    hasEffect:clipEdits.length>0 || changedTransitionIds.length>0 || completionChanged,mapFrame,mapCompletionFrame,ownershipTimeMaps};
}
