import {describe,expect,it} from 'vitest';
import {speedProjectionForBasis,type SpeedBasisProjectionInput} from './speedBasisProjection';
import {speedProjectionForDocument} from './speedCaptionLedger';
import {historicalZeroMainInput} from './rippleOwnershipV2.fixture';
import {normalizeOwnershipV2ClockInput} from './rippleOwnershipV2Clock';
const q=(num:number,den=1)=>({num,den});
function basis(kind:'ordinary'|'structural'|'mixed'|'split-rate'):SpeedBasisProjectionInput {
 const main=(id:string,order:number)=>({id,basis:{kind:'main' as const,groupId:'g',order,span:q(1),source:{assetId:'media',streamIndex:0,sourceStart:q(order),sourceEnd:q(order+1)},clock:{offset:q(0),slope:q(1),duration:q(1)}}});
 const a=main('A',0),b=main('B',1),input:SpeedBasisProjectionInput={document:{version:2,family:'native-exact-v1',groupId:'g',originFrame:0,fpsBasis:q(1),globalRate:q(4),sequenceEndBasis:{kind:'main-offset',offsetFrames:0}},providers:[a,b]};
 if(kind==='structural'||kind==='mixed')input.providers=input.providers.map((p,i)=>i===0||kind==='structural'?{...p,basis:{...p.basis,projectionExtent:q(1),projectionOffset:q(0),evaluationSourceStart:q(i),structuralPlacement:{phase:q(i),gapFrames:0,anchorStart:q(0),anchorEnd:q(1)}}}:p);
 if(kind==='split-rate'){input.document.projectionPolicy='split-rate-v1';input.providers=[{...a,basis:{...a.basis,projectionExtent:q(2),projectionOffset:q(0),evaluationSourceStart:q(0)}},{...b,basis:{...b.basis,evaluationOwnerId:'A',projectionExtent:q(2),projectionOffset:q(1),evaluationSourceStart:q(0),override:q(2)}}];}
 return input;
}
describe('shared exact basis boundary',()=>{
 it.each(['ordinary','structural','mixed','split-rate'] as const)('%s default rejects collapsed displayed cells; historical mode retains every provider',kind=>{
  const input=basis(kind);expect(()=>speedProjectionForBasis(input)).toThrow();const p=speedProjectionForBasis(input,{historicalPoints:true});expect(p.entries.map(e=>e.ownerId)).toEqual(['A','B']);expect(p.entries[0]!.endFrame-p.entries[0]!.startFrame).toBe(0);
  input.document.globalRate=q(0);expect(()=>speedProjectionForBasis(input,{historicalPoints:true})).toThrow();
 });
 it('document v1 and v2 normalized saved input have identical real projections',()=>{
  for(const version of [1,2] as const){const doc=historicalZeroMainInput();doc.speed!.version=version;const input:SpeedBasisProjectionInput={document:doc.speed!,providers:doc.clips.flatMap(c=>c.speed?.kind==='main'?[{id:c.id,basis:c.speed}]:[])};
   const expected=speedProjectionForDocument(doc),actual=speedProjectionForBasis(normalizeOwnershipV2ClockInput(input));expect(actual.entries).toEqual(expected.entries);expect(actual.mainEndFrame).toBe(expected.mainEndFrame);for(const e of actual.entries){expect(actual.point({ownerId:e.ownerId,kind:'clip',offset:q(0)})).toBe(expected.point({ownerId:e.ownerId,kind:'clip',offset:q(0)}));}
  }
 });
});
