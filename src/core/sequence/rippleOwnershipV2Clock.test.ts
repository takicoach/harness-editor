import { describe, expect, it } from 'vitest';
import { CLOCK_ORACLE, EMPTY_SCOPE_WIRE, MAIN1_TAIL_CLOCK, MAIN1_GAP59_MAIN20_CLOCK, MAIN30_CLOCK, invalidCanonicalScopes } from './rippleOwnershipV2.fixture';
import { buildOwnershipV2Clock, readOwnershipV2Scope, normalizeOwnershipV2ClockInput } from './rippleOwnershipV2Clock';
import { parseScopeV2Wire, type SavedClockV2Wire } from './rippleOwnershipV2Wire';
import { buildNativeSpeedProjection } from './speedProjection';
const copy = <T>(v:T):T => structuredClone(v);
const clock = (value:unknown):SavedClockV2Wire => copy(value) as SavedClockV2Wire;
describe('O3 historical exact clock', () => {
  it.each(CLOCK_ORACLE)('$id uses immutable parent endpoints', row => {
    for (const [rate,key] of [[{num:2,den:1},'q2'],[{num:1,den:2},'half']] as const) {
      const p=buildOwnershipV2Clock(clock(MAIN30_CLOCK),rate);
      expect([p.point(row.origin),p.point(row.origin+row.K),p.portion(row.origin,row.K)]).toEqual(row[key]);
    }
  });
  it('keeps collapsed historical cells and gaps, while ordinary speed remains strict',()=>{
    const p=buildOwnershipV2Clock(clock(MAIN1_GAP59_MAIN20_CLOCK),{num:4,den:1});
    expect([0,1,60,80].map(p.point)).toEqual([0,0,59,64]);
    expect(p.to.entries.map(e=>e.endFrame-e.startFrame)).toEqual([0,5]);
    expect(()=>buildNativeSpeedProjection({family:'native-exact-v1',globalRate:{num:4,den:1},clips:[{ownerId:'A',span:{num:1,den:1}}],tailOffsetFrames:59})).toThrow();
  });
  it('uses saved overrides, absent q and fixed margin, never current live providers',()=>{
    const c=clock(MAIN1_TAIL_CLOCK); c.input.providers[0]!.basis.override={num:1,den:1};
    expect(buildOwnershipV2Clock(c,{num:4,den:1}).point(60)).toBe(60);
    expect(buildOwnershipV2Clock(c).point(60)).toBe(60);
    c.input.document.originFrame=10; c.extentFrames=70;
    const p=buildOwnershipV2Clock(c,{num:4,den:1}); expect(p.point(5)).toBe(5);
  });
  it('composes closed parsing with strict q0 construction even on identity shortcuts',()=>{
    const bad=copy(EMPTY_SCOPE_WIRE) as unknown as ReturnType<typeof parseScopeV2Wire>;
    bad.clocks=[clock(MAIN1_TAIL_CLOCK)]; bad.canonicalProjection={kind:'main-clock',clockId:bad.clocks[0]!.id,originFrame:0};
    bad.clocks[0]!.input.document.globalRate={num:4,den:1};
    expect(()=>parseScopeV2Wire(bad,60)).not.toThrow();
    expect(()=>readOwnershipV2Scope(bad,60)).toThrow();
    expect(()=>buildOwnershipV2Clock(bad.clocks[0]!,{num:4,den:1})).toThrow();
  });
  it.each(invalidCanonicalScopes())('semantic reader retains closed rejection $id',({wire,duration})=>expect(()=>readOwnershipV2Scope(wire,duration)).toThrow());
  it('preserves numeric basis and absent optionals normalizing v1',()=>{
    const original=clock(MAIN30_CLOCK).input;
    const input={...original,document:{...original.document,version:1 as const}};
    input.providers[0]!.basis.clock.slope={num:2,den:2};
    const normalized=normalizeOwnershipV2ClockInput(input);
    expect(normalized).toEqual({...input,document:{...input.document,version:2}});
    expect(Object.hasOwn(normalized.document,'projectionPolicy')).toBe(false);
    expect(Object.hasOwn(normalized.providers[0]!.basis,'structuralPlacement')).toBe(false);
  });
  it('does not apply completed-document signed-end guard to historical geometry',()=>{
    const c=clock(MAIN30_CLOCK);c.input.document.sequenceEndBasis.offsetFrames=-30;
    expect(buildOwnershipV2Clock(c,{num:2,den:1}).point(60)).toBe(45);
  });
});

describe('exact overlap and saved-order rules',()=>{
 it('preserves zero capped overlap and the collapsed incoming cell only historically',()=>{
  const c=clock(MAIN1_GAP59_MAIN20_CLOCK);c.extentFrames=10;c.input.document.sequenceEndBasis.offsetFrames=7;
  for(const [i,p] of c.input.providers.entries()){p.basis.span={num:2,den:1};p.basis.clock.duration={num:2,den:1};p.basis.source.sourceStart={num:i*2,den:1};p.basis.source.sourceEnd={num:i*2+2,den:1};delete p.basis.runHead;}
  c.input.providers[1]!.basis.overlapBefore={num:1,den:1};
  const p=buildOwnershipV2Clock(c,{num:4,den:1});expect(p.to.entries.map(e=>[e.startFrame,e.endFrame,e.overlapBeforeFrames])).toEqual([[0,1,0],[1,1,0]]);
  expect([p.point(1),p.point(2),p.point(3),p.point(10)]).toEqual([0,1,1,8]);
  const bad=clock(c);bad.input.document.globalRate={num:4,den:1};expect(()=>buildOwnershipV2Clock(bad)).toThrow();
 });
 it('keeps a saved override in an otherwise unselected provider in whole-clock mode selection',()=>{
  const c=clock(MAIN1_GAP59_MAIN20_CLOCK);c.input.providers[0]!.basis.override={num:1,den:1};
  const p=buildOwnershipV2Clock(c,{num:4,den:1});expect(p.to.mode).toBe('cumulative');expect(p.to.entries).toHaveLength(2);expect([p.point(1),p.point(60),p.point(80)]).toEqual([1,60,65]);
 });
 it('rejects invalid saved geometry and invalid q before any x0 identity use',()=>{
  const c=clock(MAIN30_CLOCK);c.input.document.originFrame=Number.MAX_SAFE_INTEGER;expect(()=>buildOwnershipV2Clock(c)).toThrow();
  for(const q of [{num:0,den:1},{num:17,den:1},{num:1,den:0}])expect(()=>buildOwnershipV2Clock(clock(MAIN30_CLOCK),q)).toThrow();
 });
});
