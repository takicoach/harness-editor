import {afterEach,expect,it,vi} from 'vitest';
import {canonicalSequence,parseSequence,serializeSequence} from './validate';
import {fixture} from './fixtures';
import {applySequenceCommand} from './commands';
import type {ClipVisual,SequenceDocument} from './model';
import {DEFAULT_MAIN_LAYOUT} from '../mainLayout';

// 第2弾 ステップ1: 正規化の結果を JSON 往復なしで返す canonicalSequence が、従来の
// JSON.parse(JSON.stringify(canonicalValue(document)))（= JSON.parse(serializeSequence(document))）と完全に同じ結果になること。
/** 従来どおりの正規化（JSON 往復）。serializeSequence は validate → canonicalValue → stringify なので、その parse が旧 parseSequence の結果そのもの。 */
const legacy=(document:unknown):SequenceDocument=>JSON.parse(serializeSequence(document as SequenceDocument)) as SequenceDocument;
/** 鍵の順を逆にし、有理数を未約分にし、0 を -0 にし、undefined の鍵を足した「正規形でない」文書。内容は fixture と同じ。 */
function messy():SequenceDocument{
  const base=JSON.parse(JSON.stringify(fixture())) as SequenceDocument;
  const reversed=(value:unknown):unknown=>{
    if(Array.isArray(value))return value.map(reversed);
    if(value&&typeof value==='object'){const out:Record<string,unknown>={};for(const key of Object.keys(value).reverse())out[key]=reversed((value as Record<string,unknown>)[key]);return out;}
    return value;
  };
  const doc=reversed(base) as SequenceDocument;
  doc.clips[0]!.clock.rate={num:2,den:2};doc.clips[0]!.startFrame=-0;
  (doc.clips[1] as unknown as Record<string,unknown>).linkGroupId=undefined;
  doc.fps={num:60,den:2};
  return doc;
}
const prototypes=(value:unknown,found:Set<unknown>=new Set()):Set<unknown>=>{
  if(value&&typeof value==='object'){found.add(Object.getPrototypeOf(value));for(const child of Object.values(value))prototypes(child,found);}
  return found;
};
afterEach(()=>vi.restoreAllMocks());

it('keeps an old clip unchanged and validates a saved blend mode through undoable visual edits', () => {
  const old=fixture();
  const bytes=serializeSequence(old);
  expect(serializeSequence(parseSequence(bytes))).toBe(bytes);
  const [clip]=old.clips;
  expect(clip?.content.kind).toBe('video');
  for(const blendMode of ['normal','multiply','screen','overlay','add'] as const){
    const visual={layout:DEFAULT_MAIN_LAYOUT,opacity:.7,keyframes:[],blendMode};
    const next=applySequenceCommand(old,{type:'update-clip',clipId:clip!.id,patch:{visual}});
    expect(parseSequence(serializeSequence(next)).clips[0]?.visual).toEqual(visual);
  }
  const invalid={layout:DEFAULT_MAIN_LAYOUT,opacity:1,keyframes:[],blendMode:'unknown'} as unknown as ClipVisual;
  expect(()=>applySequenceCommand(old,{type:'update-clip',clipId:clip!.id,patch:{visual:invalid}})).toThrow('描画モード');
});

it('returns exactly what the JSON round trip of the canonical form returned, for the fixture and for a messy document',()=>{
  for(const document of [fixture(),messy()]){
    const result=canonicalSequence(document);
    expect(result).toStrictEqual(legacy(document));
    expect(result).not.toBe(document);
    expect(Object.is(result.clips[0]!.startFrame,0)).toBe(true);
    expect([...prototypes(result)]).toStrictEqual([Object.prototype,Array.prototype].filter(p=>[...prototypes(result)].includes(p)));
  }
});
it('reduces rationals, sorts keys and drops undefined keys without touching the input',()=>{
  const document=messy(),before=JSON.stringify(document);
  const result=canonicalSequence(document);
  expect(result.clips[0]!.clock.rate).toStrictEqual({den:1,num:1});
  expect(result.fps).toStrictEqual({den:1,num:30});
  expect(Object.keys(result)).toStrictEqual([...Object.keys(result)].sort());
  expect('linkGroupId' in result.clips[1]!).toBe(false);
  expect(JSON.stringify(document)).toBe(before);
});
it('keeps an own "__proto__" key as data instead of changing the prototype',()=>{
  const document=JSON.parse(JSON.stringify(fixture()).replace(/^\{/,'{"__proto__":{"polluted":true},')) as SequenceDocument;
  expect(Object.prototype.hasOwnProperty.call(document,'__proto__')).toBe(true);
  const result=canonicalSequence(document);
  expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
  expect(Object.prototype.hasOwnProperty.call(result,'__proto__')).toBe(true);
  expect((result as unknown as Record<string,unknown>).polluted).toBeUndefined();
  expect(result).toStrictEqual(legacy(document));
});
it('does not parse JSON while canonicalizing',()=>{
  const document=fixture(),parse=vi.spyOn(JSON,'parse');
  canonicalSequence(document);
  expect(parse).not.toHaveBeenCalled();
});
it('parseSequence yields the same document as before (one parse, no second round trip)',()=>{
  for(const document of [fixture(),messy()]){
    const text=serializeSequence(document);
    const expected=JSON.parse(serializeSequence(JSON.parse(text) as SequenceDocument)) as SequenceDocument;
    const parse=vi.spyOn(JSON,'parse');
    const result=parseSequence(text);
    expect(parse).toHaveBeenCalledTimes(1);
    parse.mockRestore();
    expect(result).toStrictEqual(expected);
  }
});

function completionWire():Record<string,unknown>{return {...fixture(),schemaVersion:3,rippleCompletion:{version:1,reference:{endFrame:fixture().sequenceEndFrame,speedAxis:'fixed'},tracks:[]}};}
it('schema3 metadata is closed, signed, safe, uniquely tracked and coherent',()=>{
 const valid=completionWire();expect(parseSequence(JSON.stringify(valid)).rippleCompletion).toEqual(valid.rippleCompletion);
 const rejects:Array<(d:any)=>void>=[
  d=>d.schemaVersion=4,d=>delete d.rippleCompletion,d=>d.schemaVersion=2,d=>d.sequenceEndFrame=-1,
  d=>d.rippleCompletion.version=2,d=>d.rippleCompletion.extra=true,
  d=>d.rippleCompletion.reference.extra=true,d=>d.rippleCompletion.reference.endFrame=Number.MAX_SAFE_INTEGER+1,
  d=>d.rippleCompletion.reference.speedAxis='source',d=>d.rippleCompletion.reference.trackId='absent',
  d=>d.rippleCompletion.tracks=[{trackId:fixture().tracks[0]!.id,endFrame:1,speedAxis:'fixed'},{trackId:fixture().tracks[0]!.id,endFrame:2,speedAxis:'fixed'}],
  d=>d.rippleCompletion.tracks=[{trackId:'absent',endFrame:1,speedAxis:'fixed'}],
  d=>d.rippleCompletion.reference.endFrame=-1,d=>d.rippleCompletion.reference.endFrame=1,
  d=>d.rippleCompletion.reference.speedAxis='main-offset',
 ];
 for(const mutate of rejects){const wire=structuredClone(valid);mutate(wire);expect(()=>parseSequence(JSON.stringify(wire))).toThrow();}
});
it('schema2 rejects new archive scope even without live completion',()=>{
 const d=applySequenceCommand(fixture(),{type:'ripple-delete',startFrame:30,endFrame:60});
 const entry=d.cutArchive!.entries[0]! as unknown as Record<string,unknown>;entry.rippleScope={version:1};
 expect(()=>parseSequence(JSON.stringify(d))).toThrow(/版3/);
});
