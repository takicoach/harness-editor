import {expect,it} from 'vitest';
import {buildObservedStyle,manualObserved} from './observe';
import {captionImage} from './testImages';
import type {StyleObservation} from '../../shared/referenceStyle';

const crop={top:0.6,height:0.4};
const frames=(count:number)=>Array.from({length:count},(_,index)=>({index,seconds:index*1.5,width:640,height:144,image:captionImage().image}));
const reading=(count:number):StyleObservation=>({schemaVersion:'harness-style-observation/1',
  frames:Array.from({length:count},(_,index)=>({index,hasCaption:true,textBox:{x:170,y:84,width:300,height:30},glyphHeight:30})),
  fill:{color:'#ffffff',confidence:0.9},outlines:[{color:'#f8f8f8',width:3,confidence:0.8}],shadow:null,
  band:{color:'#101010',padX:30,padY:14,radius:0,confidence:0.4},emphasis:null,font:{category:'gothic-heavy',weight:900,confidence:0.7},
  brandElements:[{description:'右上のロゴ',frames:[0]}],unreadable:[]});

it('turns crop pixels into frame ratios and adopts consistent fields',()=>{
  const {observed,evidence}=buildObservedStyle(reading(8),frames(8),crop,'bottom');
  expect(observed.bottomRatio).toMatchObject({source:'boxes',frames:8,adopt:true});
  expect(observed.bottomRatio!.value).toBeCloseTo(1-(0.6+114/144*0.4),4);
  expect(observed.glyphHeightRatio!.value).toBeCloseTo(30/144*0.4,4);
  expect(observed.color).toMatchObject({value:'#ffdc00',source:'pixels',adopt:true});
  expect(observed.outlines).toMatchObject({value:[{color:'#f8f8f8'}],adopt:true});
  expect(observed.outlines!.value[0]!.widthRatio).toBeCloseTo(3/144*0.4,6);
  expect(observed.shadow).toMatchObject({value:null,adopt:true});
  expect(observed.band).toMatchObject({adopt:false});
  expect(evidence.notApplied).toEqual([{description:'右上のロゴ',frames:[0]}]);
  expect(evidence.frames[0]!.textBox!.left).toBeCloseTo(170/640,6);
});
it('does not adopt the position from too few frames and refuses unknown frames',()=>{
  expect(buildObservedStyle(reading(5),frames(5),crop,'bottom').observed.bottomRatio).toMatchObject({adopt:false,reason:'字幕の映ったコマが少ない（5 枚）'});
  expect(()=>buildObservedStyle(reading(8),frames(4),crop,'bottom')).toThrow(/選ばれていません/);
});
it('leaves fields the AI marked unreadable out of observed',()=>{
  expect(buildObservedStyle({...reading(8),unreadable:['color','font']},frames(8),crop,'bottom').observed).not.toHaveProperty('color');
});
it('records manual values as adopted manual fields',()=>{
  const {observed,evidence}=manualObserved({color:'#ffffff',bottomRatio:0.1},'bottom');
  expect(observed.color).toMatchObject({value:'#ffffff',source:'manual',adopt:true});
  expect(evidence.method).toBe('manual');
});
it('drops a reading whose frame ratio cannot be applied and records it as unreadable',()=>{
  const {observed,evidence}=buildObservedStyle({...reading(8),shadow:{color:'#000000',x:400,y:4,blur:2,confidence:0.9}},frames(8),crop,'bottom');
  expect(observed).not.toHaveProperty('shadow');
  expect(evidence.unreadable).toContain('shadow');
  expect(evidence.unreadableReasons?.shadow).toBe('当てられる範囲の外の値だった');
});
it('gives every unreadable field a short reason for the screen',()=>{
  const {evidence}=buildObservedStyle({...reading(8),unreadable:['font']},frames(8),crop,'bottom');
  expect(evidence.unreadableReasons).toMatchObject({font:'AI が読めなかった'});
});
it('refuses a reading that lists the same frame twice (it would inflate the frame count and confidence)',()=>{
  const twice=reading(8);twice.frames=[...twice.frames.slice(0,4),...twice.frames.slice(0,4)];
  expect(()=>buildObservedStyle(twice,frames(8),crop,'bottom')).toThrow(/2 回/);
});
it('explains a pixel colour override in plain words without a raw distance',()=>{
  const {observed}=buildObservedStyle(reading(8),frames(8),crop,'bottom');
  expect(observed.color!.reason).toBe('AI の読みと画素の色が違ったので、画素の色を使います');
  const spread=reading(8);spread.frames[0]!.textBox={x:170,y:20,width:300,height:30};
  expect(buildObservedStyle(spread,frames(8),crop,'bottom').observed.bottomRatio!.reason).toBe('コマによって位置がずれていた');
});
it('keeps a semi-transparent AI fill colour and says why in the evidence',()=>{
  const {observed,evidence}=buildObservedStyle({...reading(8),fill:{color:'#00000080',confidence:0.9}},frames(8),crop,'bottom');
  expect(observed.color).toMatchObject({value:'#00000080',source:'ai',adopt:true});
  expect(evidence.fields.color!.reason).toBe('半透明の色なので AI の読みを使います（画素は後ろの絵と混ざるため）');
});
