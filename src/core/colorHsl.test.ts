import {expect,it} from 'vitest';
import {DEFAULT_SELECTIVE_HSL,isSelectiveHsl} from './colorHsl';
import {defaultColorGrade,isIdentityColorGrade} from './colorGrade';
import {fixture} from './sequence/fixtures';
import {applySequenceCommand} from './sequence/commands';
import {parseSequence,serializeSequence} from './sequence/validate';
import {DEFAULT_MAIN_LAYOUT} from './mainLayout';

it('treats a zero adjustment as identity and bounds the hue selection',()=>{
  expect(isSelectiveHsl(DEFAULT_SELECTIVE_HSL)).toBe(true);
  expect(isIdentityColorGrade({...defaultColorGrade(),selectiveHsl:DEFAULT_SELECTIVE_HSL})).toBe(true);
  expect(isIdentityColorGrade({...defaultColorGrade(),selectiveHsl:{...DEFAULT_SELECTIVE_HSL,lightness:20}})).toBe(false);
  for(const change of [{hue:360},{radius:0},{radius:181},{saturation:101},{lightness:NaN}])
    expect(isSelectiveHsl({...DEFAULT_SELECTIVE_HSL,...change})).toBe(false);
});

it('keeps the optional correction through a clip edit and JSON reload',()=>{
  const before=fixture(), correction={hue:359,radius:33,saturation:-18,lightness:12};
  const next=applySequenceCommand(before,{type:'update-clip',clipId:'video',patch:{visual:{
    layout:DEFAULT_MAIN_LAYOUT,opacity:1,keyframes:[],colorGrade:{...defaultColorGrade(),selectiveHsl:correction},
  }}});
  expect(parseSequence(serializeSequence(next)).clips.find(item=>item.id==='video')?.visual?.colorGrade?.selectiveHsl).toEqual(correction);
  expect(serializeSequence(parseSequence(serializeSequence(before)))).toBe(serializeSequence(before));
});
