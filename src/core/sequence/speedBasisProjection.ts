import {SequenceError} from './errors';
import type {NativeClipSpeedBasis, NativeSpeedDocumentMetadata} from './model';
import {buildNativeSpeedProjection, projectionSequenceEnd, type NativeSpeedProjection, type SpeedProjectionPart} from './speedProjection';
import {roundSpeedTime, type SpeedGeometryOptions} from './speedTimeMap';
import {variableSpeedProjection} from './speedVariableProjection';
import {topologyProjection} from './speedTopologyProjection';
import {addTime,compareTime,divideTime,isRational,multiplyTime,rational,subtractTime,type Rational} from './time';

/** Only numerical basis; no live clip/material/document surrogate is constructed. */
export interface SpeedBasisProvider {id:string; speed?:NativeClipSpeedBasis}
export interface SpeedBasisState {speed?:NativeSpeedDocumentMetadata; clips:readonly SpeedBasisProvider[]}
export interface SpeedBasisProjectionInput {document:NativeSpeedDocumentMetadata; providers:readonly {id:string; basis:Extract<NativeClipSpeedBasis,{kind:'main'}>}[]}
function fail(message:string,ids:string[]=[]):never {throw new SequenceError('INVALID_DOCUMENT',message,ids);}
export interface DocumentSpeedProjection extends NativeSpeedProjection {
  evaluationDelta?(ownerId:string):number;
  phase(ownerId:string):Rational; rootStart(ownerId:string):number; rootSpan(ownerId:string):Rational; offset(ownerId:string):Rational;
  rootPoint(ownerId:string,offset:Rational):number; rootInverse(ownerId:string,frame:number):Rational;
}
export function speedProjectionForBasis(input:SpeedBasisProjectionInput, options:SpeedGeometryOptions={}):DocumentSpeedProjection {
 return speedProjectionForBasisState({speed:input.document,clips:input.providers.map(p=>({id:p.id,speed:p.basis}))},options);
}
export function speedProjectionForBasisState(doc:SpeedBasisState,options:SpeedGeometryOptions={}):DocumentSpeedProjection {
 const projection=buildBasisProjection(doc,options);
 for(const e of projection.entries)if(e.endFrame<e.startFrame||e.endFrame===e.startFrame&&!options.historicalPoints)fail('速度変更後に表示片が0フレームになります',[e.ownerId]);
 return projection;
}
function buildBasisProjection(doc:SpeedBasisState,options:SpeedGeometryOptions):DocumentSpeedProjection {
  if(!doc.speed)return fail('速度の保存基準がありません');
  for(const rate of [doc.speed.globalRate,...doc.clips.flatMap(c=>c.speed?.kind==='main'&&c.speed.override?[c.speed.override]:[])])if(!isRational(rate)||compareTime(rate,rational(1,10))<0||compareTime(rate,rational(16))>0)fail('速度の範囲が不正です');
  const mains=doc.clips.filter(c=>c.speed?.kind==='main').sort((a,b)=>(a.speed!.kind==='main'?a.speed!.order:0)-(b.speed!.kind==='main'?b.speed!.order:0));
  const hasSplitRates=mains.some(c=>{const s=c.speed!;if(s.kind!=='main'||!s.evaluationOwnerId)return false;const root=mains.find(x=>x.id===s.evaluationOwnerId)?.speed;return root?.kind==='main'&&compareTime(s.override??doc.speed!.globalRate,root.override??doc.speed!.globalRate)!==0;});
  // Scoped structural edits retain unchanged ordinary evaluation owners. The
  // existing variable map accepts both ordinary and explicit structural roots;
  // the structural-only map requires every root to have explicit placement.
  const mixedRoots=mains.some(c=>c.speed?.kind==='main'&&c.speed.structuralPlacement!==undefined)&&mains.some(c=>c.speed?.kind==='main'&&(c.speed.evaluationOwnerId??c.id)===c.id&&c.speed.structuralPlacement===undefined);
  if((hasSplitRates&&doc.speed.projectionPolicy==='split-rate-v1')||mixedRoots)return variableSpeedProjection(doc, options);
  if(!mains.length||mains.some(c=>c.speed?.kind==='main'&&c.speed.structuralPlacement!==undefined))return topologyProjection(doc, options);
  type Piece={clip:SpeedBasisProvider;offset:Rational;span:Rational};
  const groups:Array<{root:SpeedBasisProvider;pieces:Piece[];span:Rational}>=[],byId=new Map<string,{group:number;piece:Piece}>();
  for(const clip of mains){
    const s=clip.speed!;if(s.kind!=='main')return fail('主映像が不正です');
    const owner=s.evaluationOwnerId??clip.id;
    let group=groups.at(-1);
    if(!group||group.root.id!==owner){
      if(owner!==clip.id)return fail('元投影の先頭所有者がありません',[clip.id,owner]);
      group={root:clip,pieces:[],span:rational(0)};groups.push(group);
    }else{
      if(s.runHead!==undefined||s.overlapBefore!==undefined)return fail('分割途中に未対応の丸め区間または転換があります',[clip.id]);
      const root=group.root.speed!;if(root.kind!=='main')return fail('元投影が不正です');
      if(compareTime(s.override??doc.speed.globalRate,root.override??doc.speed.globalRate)!==0)return fail('元時計を共有する分割片の異なる速度は再結合が必要です',[group.root.id,clip.id]);
    }
    const piece={clip,offset:s.projectionOffset??group.span,span:s.span};group.pieces.push(piece);byId.set(clip.id,{group:groups.length-1,piece});group.span=addTime(group.span,s.span);
  }
  const map=buildNativeSpeedProjection({family:doc.speed.family,globalRate:doc.speed.globalRate,originFrame:doc.speed.originFrame,tailOffsetFrames:0,
    clips:groups.map(g=>{const s=g.root.speed!;if(s.kind!=='main')return fail('主映像が不正です');return {ownerId:g.root.id,span:s.projectionExtent??g.span,...(s.override===undefined?{}:{override:s.override}),...(s.runHead?{runHead:s.runHead}:{}),...(s.overlapBefore?{overlapBefore:s.overlapBefore}:{})};})}, options);
  const get=(id:string)=>{const found=byId.get(id);if(!found)return fail('投影片がありません',[id]);return {...found,root:groups[found.group]!.root.id};};
  // Explicit trim windows may extend past the original cell. Evaluate the same
  // exact phase formula; do not change the cell's overlap cap or later prefixes.
  const phases=new Map<string,Rational>();let phase=rational(0);
  for(const g of groups){const s=g.root.speed!;if(s.kind!=='main')return fail('主映像が不正です');if(s.runHead)phase=s.runHead.phase;phases.set(g.root.id,phase);phase=addTime(phase,s.projectionExtent??g.span);}
  const safe=(v:number)=>{if(!Number.isSafeInteger(v)||v<0)return fail('trim後の表示窓を保存できません');return v;};
  const extent=(root:string)=>{const g=groups.find(g=>g.root.id===root)!,s=g.root.speed!;return s.kind==='main'?(s.projectionExtent??g.span):g.span;};
  const rootPoint=(ownerId:string,offset:Rational)=>{
    const {root}=get(ownerId),at=map.entries.find(e=>e.ownerId===root)!.startFrame,r=map.rate(root),ph=phases.get(root)!;
    if(compareTime(offset,rational(0))>=0&&compareTime(offset,extent(root))<=0)return map.point({ownerId:root,kind:'clip',offset});
    return safe(at+(map.mode==='absolute'?roundSpeedTime(divideTime(addTime(ph,offset),r))-roundSpeedTime(divideTime(ph,r)):roundSpeedTime(divideTime(offset,r))));
  };
  const rootInverse=(ownerId:string,frame:number)=>{
    const {root}=get(ownerId),e=map.entries.find(e=>e.ownerId===root)!,r=map.rate(root),ph=phases.get(root)!;
    if(frame>=e.startFrame&&frame<=e.endFrame)return map.inverse(root,frame);
    if(!Number.isSafeInteger(frame))return fail('trim境界が不正です');
    return map.mode==='absolute'?subtractTime(multiplyTime(rational(frame-e.startFrame+roundSpeedTime(divideTime(ph,r))),r),ph):multiplyTime(rational(frame-e.startFrame),r);
  };
  const entries=groups.flatMap((g,i)=>g.pieces.map((p,j)=>{
    const start=rootPoint(g.root.id,p.offset),end=rootPoint(g.root.id,addTime(p.offset,p.span)),whole=map.entries[i]!;
    return {ownerId:p.clip.id,startFrame:start,endFrame:end,gapStartFrame:j===0?whole.gapStartFrame:start,gapEndFrame:j===0?whole.gapEndFrame:start,overlapBeforeFrames:j===0?whole.overlapBeforeFrames:0};
  }));
  const mainEndFrame=entries.at(-1)!.endFrame,sequenceEndFrame=projectionSequenceEnd(mainEndFrame,doc.speed.sequenceEndBasis.offsetFrames,options);
  const point=(ownerId:string,offset:Rational,kind:SpeedProjectionPart)=>{
    const {root,piece}=get(ownerId);
    if(kind==='clip'){
      if(!isRational(offset)||compareTime(offset,rational(0))<0||compareTime(offset,piece.span)>0)return fail('時刻が分割片の範囲外です',[ownerId]);
      return rootPoint(root,addTime(piece.offset,offset));
    }
    if(kind==='gap-before'&&ownerId!==root)return fail('分割片の途中に空白はありません',[ownerId]);
    if(kind==='after-main'&&ownerId!==mains.at(-1)?.id)return fail('分割片の途中に末尾はありません',[ownerId]);
    if(kind==='after-main'){if(doc.speed!.sequenceEndBasis.offsetFrames<=0||compareTime(offset,rational(0))<0||compareTime(offset,rational(doc.speed!.sequenceEndBasis.offsetFrames))>0)return fail('時刻が末尾の範囲外です');return safe(mainEndFrame+roundSpeedTime(offset));}
    return map.point({ownerId:root,kind,offset});
  };
  return {...map,entries,mainEndFrame,sequenceEndFrame,phase:id=>phases.get(get(id).root)!,rootStart:id=>map.entries.find(e=>e.ownerId===get(id).root)!.startFrame,rootSpan:id=>extent(get(id).root),offset:id=>get(id).piece.offset,rootPoint,rootInverse,point:p=>point(p.ownerId,p.offset,p.kind),rate:id=>map.rate(get(id).root),
    inverse(ownerId,frame,kind='clip'){
      const {root,piece}=get(ownerId);
      if(kind!=='clip'){
        if(kind==='gap-before'&&ownerId!==root)return fail('分割片の途中に空白はありません',[ownerId]);
        if(kind==='after-main'&&ownerId!==mains.at(-1)?.id)return fail('分割片の途中に末尾はありません',[ownerId]);
        if(kind==='after-main'){if(doc.speed!.sequenceEndBasis.offsetFrames<=0||!Number.isSafeInteger(frame)||frame<mainEndFrame||frame>sequenceEndFrame)return fail('時刻が末尾の範囲外です');return rational(frame-mainEndFrame);}
        return map.inverse(root,frame,kind);
      }
      const entry=entries.find(e=>e.ownerId===ownerId)!;
      if(!Number.isSafeInteger(frame)||frame<entry.startFrame||frame>entry.endFrame)return fail('切断点が分割片の範囲外です',[ownerId]);
      if(frame===entry.startFrame)return rational(0);if(frame===entry.endFrame)return piece.span;
      return subtractTime(rootInverse(root,frame),piece.offset);
    }};
}
