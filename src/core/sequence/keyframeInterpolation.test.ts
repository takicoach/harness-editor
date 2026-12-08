import {expect,it} from 'vitest';
import {DEFAULT_MAIN_LAYOUT} from '../mainLayout';
import {applySequenceCommand} from './commands';
import {fixture} from './fixtures';
import type {KeyInterpolation} from './model';
import {ScenePlan} from './scenePlan';
import {rational as r} from './time';
import {parseSequence,serializeSequence} from './validate';

it.each([
  ['linear',.25],['hold',0],['ease-in',.0625],['ease-out',.4375],['ease-in-out',.0625],
] as const)('samples %s through the common scene and audio plans', (interpolation:KeyInterpolation, amount)=>{
  const document=fixture(), video=document.clips[0]!, audio=document.clips[1]!;
  if(audio.content.kind!=='audio')throw new Error('expected an audio clip');
  const saved=applySequenceCommand(document,{type:'batch',commands:[
    {type:'update-clip',clipId:video.id,patch:{visual:{layout:DEFAULT_MAIN_LAYOUT,opacity:1,keyframes:[
      {frame:r(0),value:{position:{x:0,y:0},scale:1,rotation:0,opacity:1},interpolation},
      {frame:r(40),value:{position:{x:1,y:.5},scale:5,rotation:80,opacity:.2}},
    ]}}},
    {type:'update-clip',clipId:audio.id,patch:{content:{...audio.content,volumeCurve:[{at:0,level:.2,interpolation},{at:40,level:1}]}}},
  ]});
  const preview=new ScenePlan(saved), exported=new ScenePlan(parseSequence(serializeSequence(saved)));
  for(const plan of [preview,exported]){
    const transform=plan.frame(10).visuals.find(item=>item.clip.id===video.id)!.transform;
    expect(transform.x).toBeCloseTo(amount);
    expect(transform.y).toBeCloseTo(.5*amount);
    expect(transform.scale).toBeCloseTo(1+4*amount);
    expect(transform.rotation).toBeCloseTo(80*amount);
    expect(transform.opacity).toBeCloseTo(1-.8*amount);
    expect(plan.audioGain(plan.document.clips[1]!,10)).toBeCloseTo(.2+.8*amount);
    expect(plan.audioGain(plan.document.clips[1]!,40)).toBe(1);
    expect(plan.frame(40).visuals[0]!.transform.x).toBe(1);
  }
});
