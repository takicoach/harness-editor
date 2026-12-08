import {afterEach,expect,it,vi} from 'vitest';
import {ScenePlan} from './scenePlan';
import {canonicalSequence} from './validate';
import {fixture} from './fixtures';
import type {SequenceDocument} from './model';

// 第2弾 ステップ8: ScenePlan の写しは canonicalSequence（検証＋正規形の写し）で作る。以前の parse∘serialize（実案件 3 MB で 82 ms）と同じ結果で、JSON 往復はしない。
/** 鍵の順を逆にし、有理数を未約分にした「正規形でない」文書。内容は fixture と同じ。 */
function messy():SequenceDocument{
  const reversed=(value:unknown):unknown=>{
    if(Array.isArray(value))return value.map(reversed);
    if(value&&typeof value==='object'){const out:Record<string,unknown>={};for(const key of Object.keys(value).reverse())out[key]=reversed((value as Record<string,unknown>)[key]);return out;}
    return value;
  };
  const doc=reversed(JSON.parse(JSON.stringify(fixture()))) as SequenceDocument;
  doc.clips[0]!.clock.rate={num:2,den:2};doc.fps={num:60,den:2};
  return doc;
}
const frozenDeep=(value:unknown):boolean=>value&&typeof value==='object'?Object.isFrozen(value)&&Object.values(value).every(frozenDeep):true;
afterEach(()=>vi.restoreAllMocks());

it('copies the document into its canonical form: deep-equal to canonicalSequence, frozen all the way down, not the input',()=>{
  const document=messy(),plan=new ScenePlan(document);
  expect(plan.document).toStrictEqual(canonicalSequence(document));
  expect(plan.document).not.toBe(document);
  expect(frozenDeep(plan.document)).toBe(true);
  expect(Object.isFrozen(document)).toBe(false);
  expect(Object.getPrototypeOf(plan.document.clips[0])).toBe(Object.prototype);
});
it('does not parse JSON while building the plan',()=>{
  const document=fixture(),parse=vi.spyOn(JSON,'parse');
  new ScenePlan(document);
  expect(parse).not.toHaveBeenCalled();
});
it('plans the same regions and frames from a messy document as from its canonical form',()=>{
  const a=new ScenePlan(messy()),b=new ScenePlan(canonicalSequence(messy()));
  expect(a.speechRegions).toStrictEqual(b.speechRegions);
  const end=a.document.sequenceEndFrame;
  for(const frame of [0,Math.floor(end/2),Math.max(0,end-1)])expect(JSON.stringify(a.frame(frame))).toBe(JSON.stringify(b.frame(frame)));
});
