import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {editRequest} from './editRequest';
import {SequenceService} from './service';
import {SequenceStore} from './store';
import {sequenceContentBytes} from '../../core/sequence/validate';
import {DEFAULT_TEXT_APPEARANCE,type SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';

const folders:string[]=[];afterEach(()=>{for(const f of folders.splice(0))rmSync(f,{recursive:true,force:true});});
const request=(command:unknown,depth=0)=>depth?editRequest({sessionId:'s',executionId:'e',expectedRevision:0,command:{type:'batch',commands:[command]}}):editRequest({sessionId:'s',executionId:'e',expectedRevision:0,command});

it('accepts restyle-captions over HTTP with a valid style and refuses malformed or nested ones',()=>{
  expect(request({type:'restyle-captions',clipIds:['a'],style:{color:'#ffffff'}}).command.type).toBe('restyle-captions');
  expect(()=>request({type:'restyle-captions',clipIds:['a'],style:{color:'white'}})).toThrow('スタイルの値が不正です');
  expect(()=>request({type:'restyle-captions',clipIds:[],style:{color:'#ffffff'}})).toThrow();
  expect(()=>request({type:'restyle-captions',clipIds:['a'],style:{color:'#ffffff'},extra:1})).toThrow();
  expect(()=>request({type:'restyle-captions',clipIds:['a'],style:{color:'#ffffff'}},1)).toThrow();
});
it('accepts the user-added hand-adjusted ids as their own list and refuses malformed ones',()=>{
  expect(request({type:'restyle-captions',clipIds:['a'],includeHandAdjusted:['b'],style:{color:'#ffffff'}}).command).toMatchObject({includeHandAdjusted:['b']});
  expect(request({type:'restyle-captions',clipIds:[],includeHandAdjusted:['b'],style:{color:'#ffffff'}}).command.type).toBe('restyle-captions');
  expect(()=>request({type:'restyle-captions',clipIds:[],includeHandAdjusted:[],style:{color:'#ffffff'}})).toThrow();
  expect(()=>request({type:'restyle-captions',clipIds:['a'],includeHandAdjusted:'b',style:{color:'#ffffff'}})).toThrow();
  expect(()=>request({type:'restyle-captions',clipIds:['a'],includeHandAdjusted:['a'],style:{color:'#ffffff'}})).toThrow();
});
it('one restyle is one history entry: a single undo restores every caption',()=>{
  const root=mkdtempSync(join(tmpdir(),'restyle-undo-'));folders.push(root);const dir=join(root,'case');mkdirSync(dir);
  const telop=(id:string,start:number)=>({id,name:id,trackId:'cap',startFrame:start,durationFrames:30,clock:{offset:r(0),rate:r(1),duration:r(30)},
    content:{kind:'telop' as const,data:{text:id},textMode:'free' as const,appearance:{...DEFAULT_TEXT_APPEARANCE}}});
  const doc={schemaVersion:2,id:'d',name:'n',revision:0,fps:r(30),resolution:{width:1920,height:1080},sequenceEndFrame:90,background:'#000',assets:[],transcripts:[],transitions:[],
    ducking:{enabled:false,strength:'mid'},tracks:[{id:'cap',kind:'visual',name:'字幕',enabled:true}],clips:[telop('a',0),telop('b',30),telop('c',60)]} as SequenceDocument;
  new SequenceStore(dir).save({document:doc,executionId:'initial',expectedSavedRevision:null});
  const service=new SequenceService(),opened=service.open(dir),before=sequenceContentBytes(opened.document);
  const edited=service.execute(dir,{sessionId:opened.sessionId,executionId:'restyle',expectedRevision:opened.document.revision,
    command:{type:'restyle-captions',clipIds:['a','b','c'],style:{color:'#ffdc00'}}});
  expect(edited.document.clips.every(c=>c.content.kind==='telop'&&c.content.appearance?.color==='#ffdc00')).toBe(true);
  const undone=service.execute(dir,{sessionId:opened.sessionId,executionId:'undo',expectedRevision:edited.document.revision,command:{type:'undo'}});
  expect(sequenceContentBytes(undone.document)).toBe(before);
});
