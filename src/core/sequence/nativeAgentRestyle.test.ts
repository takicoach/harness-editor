import {expect,it} from 'vitest';
import {applyNativeAgentEdit,buildNativeAgentCommand} from './nativeAgentCommands';
import {DEFAULT_TEXT_APPEARANCE,type SequenceDocument} from './model';
import {rational as r} from './time';

function doc():SequenceDocument{
  const telop=(id:string,start:number,appearance:object|null)=>({id,name:id,trackId:'cap',startFrame:start,durationFrames:30,clock:{offset:r(0),rate:r(1),duration:r(30)},
    content:{kind:'telop' as const,data:{text:id},...(appearance?{textMode:'free' as const,appearance:{...DEFAULT_TEXT_APPEARANCE,...appearance}}:{})}});
  return {schemaVersion:2,id:'document',name:'n',revision:0,fps:r(30),resolution:{width:1920,height:1080},sequenceEndFrame:120,background:'#000',assets:[],transcripts:[],transitions:[],
    ducking:{enabled:false,strength:'mid'},tracks:[{id:'cap',kind:'visual',name:'字幕',enabled:true}],
    clips:[telop('a',0,{}),telop('b',30,{}),telop('comp',60,null)]} as SequenceDocument;
}
it('lets the AI restyle every eligible caption in one batch leaf',()=>{
  const batch=buildNativeAgentCommand(doc(),{documentId:'document',commands:[{type:'restyle-captions',style:{color:'#ffdc00'}}]});
  expect(batch.commands).toEqual([{type:'restyle-captions',clipIds:['a','b'],style:{color:'#ffdc00'}}]);
  const next=applyNativeAgentEdit(doc(),{documentId:'document',commands:[{type:'restyle-captions',style:{color:'#ffdc00'}}]});
  expect(next.clips.find(c=>c.id==='comp')).toEqual(doc().clips.find(c=>c.id==='comp'));
});
it('explains which named captions cannot take the style',()=>{
  expect(()=>buildNativeAgentCommand(doc(),{documentId:'document',commands:[{type:'restyle-captions',style:{color:'#ffdc00'},clipIds:['a','comp']}]}))
    .toThrow('comp（部品テロップ（スタイル一覧の見た目））');
  expect(()=>buildNativeAgentCommand(doc(),{documentId:'document',commands:[{type:'restyle-captions',style:{}}]})).toThrow();
});
it('passes a hand-adjusted caption the AI names explicitly as includeHandAdjusted, and leaves it out by default',()=>{
  const base=doc(),withHand={...base,clips:[...base.clips,{...base.clips[0]!,id:'hand',startFrame:90,content:{...base.clips[0]!.content,appearance:{...DEFAULT_TEXT_APPEARANCE,color:'#ff0000'}}}]} as SequenceDocument;
  expect(buildNativeAgentCommand(withHand,{documentId:'document',commands:[{type:'restyle-captions',style:{color:'#ffdc00'}}]}).commands)
    .toEqual([{type:'restyle-captions',clipIds:['a','b'],style:{color:'#ffdc00'}}]);
  expect(buildNativeAgentCommand(withHand,{documentId:'document',commands:[{type:'restyle-captions',style:{color:'#ffdc00'},clipIds:['a','hand']}]}).commands)
    .toEqual([{type:'restyle-captions',clipIds:['a'],includeHandAdjusted:['hand'],style:{color:'#ffdc00'}}]);
});
