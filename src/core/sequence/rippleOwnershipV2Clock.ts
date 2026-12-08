import { SequenceError } from './errors';
import { compareTime, type Rational } from './time';
import { speedProjectionForBasis, type SpeedBasisProjectionInput, type DocumentSpeedProjection } from './speedBasisProjection';
import { parseScopeV2Wire, type SavedClockV2Wire, type ScopeV2Wire } from './rippleOwnershipV2Wire';

function fail(reason:string):never { throw new SequenceError('INVALID_RANGE', `保存時計の射影が不正です: ${reason}`); }
function frame(n:number,min=0):number { if(!Number.isSafeInteger(n)||n<min)fail('frame'); return n; }
function difference(a:number,b:number):number {
  const n=BigInt(a)-BigInt(b),limit=BigInt(Number.MAX_SAFE_INTEGER);
  if(n>limit||n< -limit)throw new SequenceError('TIME_OVERFLOW','保存時計の整数範囲を超えます'); return Number(n);
}
/** Copies exact numerical fields; v1 normalization changes only the version tag.
 * Runtime closed validation is composed by readOwnershipV2Scope/buildOwnershipV2Clock. */
export function normalizeOwnershipV2ClockInput(input:SpeedBasisProjectionInput):SavedClockV2Wire['input'] {
  if(input.document.sequenceEndBasis.kind!=='main-offset')fail('missing main basis');
  return structuredClone({providers:[...input.providers],document:{...input.document,version:2 as const,sequenceEndBasis:input.document.sequenceEndBasis}});
}
function buildSaved(clock:SavedClockV2Wire):DocumentSpeedProjection {
  const from=speedProjectionForBasis(clock.input,{historicalPoints:true});
  // Historical geometry does not use the completed-document sequenceEnd guard.
  // Saved providers (including displayed windows) must nevertheless be positive.
  speedProjectionForBasis({...clock.input,document:{...clock.input.document,sequenceEndBasis:{kind:'main-offset',offsetFrames:0}}});
  if(from.entries.some(e=>e.endFrame<=e.startFrame))fail('saved nonpositive window');
  return from;
}
/** O4 must use this composed reader, never the static O1 parser alone. */
export function readOwnershipV2Scope(value:unknown,durationFrames:number):ScopeV2Wire {
  const scope=parseScopeV2Wire(value,durationFrames);scope.clocks.forEach(buildSaved);return scope;
}
export interface OwnershipV2Clock {
  readonly from:DocumentSpeedProjection;
  readonly to:DocumentSpeedProjection;
  point(frame:number):number;
  portion(originFrame:number,floorFrames:number):number;
}
/** Pure historical point kernel. It consumes no document, live providers, assets or IO. */
export function buildOwnershipV2Clock(value:SavedClockV2Wire,currentRate?:Rational):OwnershipV2Clock {
  const scope=readOwnershipV2Scope({version:2,trackIds:['historical'],referenceParticipates:false,
    canonicalProjection:{kind:'main-clock',clockId:value.id,originFrame:0},reference:{floorFrames:0,speedAxis:'fixed',projection:{kind:'fixed'}},owners:[],completion:[],clocks:[value]},value.extentFrames);
  const saved=scope.clocks[0]!,from=buildSaved(saved),q=currentRate??saved.input.document.globalRate;
  const to=speedProjectionForBasis({...saved.input,document:{...saved.input.document,globalRate:q}},{historicalPoints:true});
  if(to.entries.some(e=>e.endFrame<e.startFrame))fail('negative projected window');
  const identity=compareTime(q,saved.input.document.globalRate)===0;
  const point=(x:number):number=>{
    frame(x);if(x>saved.extentFrames)fail('outside extent');
    if(identity||x===0||x<from.originFrame)return x;
    const entry=from.entries.find(e=>e.startFrame<=x&&x<=e.endFrame);
    if(entry)return frame(to.point({ownerId:entry.ownerId,kind:'clip',offset:from.inverse(entry.ownerId,x)}));
    const gap=from.entries.find(e=>e.gapStartFrame<=x&&x<e.startFrame);
    if(gap)return frame(to.point({ownerId:gap.ownerId,kind:'gap-before',offset:from.inverse(gap.ownerId,x,'gap-before')}));
    return frame(difference(difference(x,from.mainEndFrame),-to.mainEndFrame));
  };
  return Object.freeze({from,to,point,portion(origin:number,K:number){frame(origin);frame(K);const end=difference(origin,-K);if(end>saved.extentFrames)fail('portion extent');return K===0?0:Math.max(0,difference(point(end),point(origin)));}});
}
