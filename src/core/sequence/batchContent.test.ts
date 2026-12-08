import {beforeEach,expect,it,vi} from 'vitest';
import type {SequenceDocument} from './model';

// 内容バイトの算出（正規化と検証）を数える。第 2 引数（検証済みの入力）が無い呼び出しは文書全体の検証になる。
const calls=vi.hoisted(()=>({all:0,untrusted:0}));
vi.mock('./validate',async original=>{
  const actual=await original<typeof import('./validate')>();
  return {...actual,sequenceContentBytes:(document:SequenceDocument,trusted?:SequenceDocument)=>{calls.all++;if(!trusted)calls.untrusted++;return actual.sequenceContentBytes(document,trusted);}};
});
const {applySequenceCommand,applySequenceCommandDetailed}=await import('./commands');
const {fixture}=await import('./fixtures');
const {sequenceContentBytes}=await import('./validate');

const caption=(text:string)=>({type:'update-clip' as const,clipId:'telop',patch:{name:text,content:{kind:'telop' as const,data:{text}}}});
const rename={type:'update-clip' as const,clipId:'video',patch:{name:'改名'}};
beforeEach(()=>{calls.all=0;calls.untrusted=0;});

it('passes the known content bytes into the batch commands and reuses the last result for the batch',()=>{
  const doc=fixture(),known=sequenceContentBytes(doc),stepwise=applySequenceCommand(applySequenceCommand(doc,caption('一')),rename);
  calls.all=0;calls.untrusted=0;
  const result=applySequenceCommandDetailed(doc,{type:'batch',commands:[caption('一'),rename]},known);
  // 中の命令は入力を正規化し直さず、結果を 1 回ずつだけ算出する（batch 自身の結果は最後の命令のものを使う）。
  expect(calls.untrusted).toBe(0);
  expect(calls.all).toBe(2);
  expect(result.content).toBe(sequenceContentBytes(stepwise));
  expect(result.content).toBe(sequenceContentBytes(result.document));
  expect(result.document.revision).toBe(doc.revision+1);
});

it('returns the input and its bytes when the batch changes nothing',()=>{
  const doc=fixture(),known=sequenceContentBytes(doc);
  calls.all=0;calls.untrusted=0;
  const result=applySequenceCommandDetailed(doc,{type:'batch',commands:[{type:'update-clip',clipId:'telop',patch:{name:'字幕'}}]},known);
  expect(result.document).toBe(doc);
  expect(result.content).toBe(known);
  expect(calls.untrusted).toBe(0);
});

it('still validates the input of a batch when no bytes are known',()=>{
  const doc=fixture(),broken={...doc,clips:[...doc.clips,{...doc.clips[0]!}]};
  expect(()=>applySequenceCommand(broken,{type:'batch',commands:[caption('一')]})).toThrow();
  expect(()=>applySequenceCommand(doc,{type:'batch',commands:[caption('一'),{...rename,clipId:'missing'}]})).toThrow('対象のクリップが見つかりません');
});
