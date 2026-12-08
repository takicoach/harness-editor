import {afterEach,beforeEach,expect,it} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer,type Server} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {AddressInfo} from 'node:net';
import {handleApi} from '../plugin';
import {sendApiError} from '../http';
import type {SequenceCommandReceipt,SequenceCommandState,SequenceSessionState} from './service';
import {sequenceContentHash} from './store';

let root:string,server:Server,origin:string;
beforeEach(async()=>{
  root=await mkdtemp(join(tmpdir(),'harness-command-omit-'));
  server=createServer((req,res)=>{void handleApi(req,res,new URL(req.url!,'http://localhost'),root).catch(error=>{sendApiError(res,error);});});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async()=>{server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));await rm(root,{recursive:true,force:true});});
const post=(route:string,id:string,body:unknown)=>fetch(`${origin}/api/sequence${route}?id=${encodeURIComponent(id)}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
async function setup(){
  const created=await fetch(`${origin}/api/create-project-empty?name=omit&native=1`,{method:'POST'});
  expect(created.status,await created.clone().text()).toBe(200);const id=(await created.json()).id as string;
  const opened=await post('/session',id,{});expect(opened.status).toBe(200);const state:SequenceSessionState=await opened.json();
  return {id,state};
}
type Reply=SequenceCommandState&SequenceCommandReceipt;
type Omitted=Omit<SequenceSessionState,'document'>&{contentHash:string}&SequenceCommandReceipt;
/** 文書が省かれた応答として読む（省かれていなければここで落ちる）。 */
const omitted=(reply:Reply):Omitted=>{expect(reply.document).toBeUndefined();expect('contentHash' in reply).toBe(true);return reply as Omitted;};

// 第3弾: 画面が手元でも同じ命令を適用している時は、応答の文書を省いて内容ハッシュだけ返す。
it('omits the document and returns the content hash of the new state when asked',async()=>{
  const {id,state}=await setup();
  const request={sessionId:state.sessionId,expectedRevision:state.document.revision,executionId:'omit-1',command:{type:'set-ducking',patch:{enabled:true,strength:'strong'}},omitDocument:true};
  const response=await post('/command',id,request);expect(response.status,await response.clone().text()).toBe(200);
  const reply=omitted(await response.json());
  expect(reply.contentHash).toMatch(/^[a-f0-9]{64}$/);
  expect(reply.appliedRevision).toBe(state.document.revision+1);
  expect(reply.changed).toBe(true);expect(reply.replayed).toBe(false);expect(reply.dirty).toBe(true);expect(reply.canUndo).toBe(true);expect(reply.history).toEqual({entries:['set-ducking'],cursor:1});
  // ハッシュは保存ファイルの contentHash と同じ式（revision を除く正規化 JSON の SHA-256）で、実際の文書と一致する。
  const status=await post('/session/status',id,{sessionId:state.sessionId});const full:SequenceSessionState=await status.json();
  expect(full.document.revision).toBe(reply.appliedRevision);
  expect(full.document.ducking).toEqual({enabled:true,strength:'strong'});
  expect(sequenceContentHash(full.document)).toBe(reply.contentHash);
  // 同じ実行 ID の再送は従来どおり文書を返す（手元の状態と食い違っている可能性があるため）。
  const replayed:Reply=await (await post('/command',id,request)).json();
  expect(replayed.replayed).toBe(true);expect(replayed.document?.revision).toBe(reply.appliedRevision);expect('contentHash' in replayed).toBe(false);
  // 変化の無い命令も文書を省き、同じハッシュを返す。
  const same=omitted(await (await post('/command',id,{...request,executionId:'omit-2',expectedRevision:reply.appliedRevision})).json());
  expect(same.changed).toBe(false);expect(same.contentHash).toBe(reply.contentHash);expect(same.appliedRevision).toBe(reply.appliedRevision);
});
it('keeps returning the whole document when the request does not ask to omit it',async()=>{
  const {id,state}=await setup();
  const reply:Reply=await (await post('/command',id,{sessionId:state.sessionId,expectedRevision:state.document.revision,executionId:'full-1',command:{type:'set-ducking',patch:{enabled:true,strength:'weak'}}})).json();
  expect(reply.document?.revision).toBe(state.document.revision+1);expect('contentHash' in reply).toBe(false);
});
it('omits history on request and reads the same revision with a history-only request',async()=>{
  const {id,state}=await setup();
  const {sessionId}=state;
  const edited=omitted(await (await post('/command',id,{
    sessionId,expectedRevision:state.document.revision,executionId:'hide-history',
    command:{type:'set-ducking',patch:{enabled:true,strength:'strong'}},omitDocument:true,omitHistory:true,
  })).json());
  expect(edited.history).toBeUndefined();
  expect(edited.canUndo).toBe(true);
  const history=await post('/session/history',id,{sessionId});
  expect(history.status).toBe(200);
  expect(await history.json()).toEqual({
    sessionId,revision:edited.appliedRevision,history:{entries:['set-ducking'],cursor:1},
  });
  const undone:Reply=await (await post('/command',id,{
    sessionId,expectedRevision:edited.appliedRevision,executionId:'show-history',command:{type:'undo'},omitDocument:true,
  })).json();
  expect(undone.history).toEqual({entries:['set-ducking'],cursor:0});
  expect((await post('/session/history',id,{sessionId:'stale'})).status).toBe(409);
});
it('omits the document for undo and redo as well, with the hash of the restored state',async()=>{
  const {id,state}=await setup();
  const edited=omitted(await (await post('/command',id,{sessionId:state.sessionId,expectedRevision:state.document.revision,executionId:'u-1',command:{type:'set-ducking',patch:{enabled:true,strength:'strong'}},omitDocument:true})).json());
  const undone=omitted(await (await post('/command',id,{sessionId:state.sessionId,expectedRevision:edited.appliedRevision,executionId:'u-2',command:{type:'undo'},omitDocument:true})).json());
  expect(undone.appliedRevision).toBe(edited.appliedRevision+1);
  expect(undone.contentHash).toBe(sequenceContentHash(state.document));
  expect(undone.canRedo).toBe(true);
  const redone=omitted(await (await post('/command',id,{sessionId:state.sessionId,expectedRevision:undone.appliedRevision,executionId:'u-3',command:{type:'redo'},omitDocument:true})).json());
  expect(redone.contentHash).toBe(edited.contentHash);
});
