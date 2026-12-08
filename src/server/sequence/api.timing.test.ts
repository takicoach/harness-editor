import {afterEach,beforeEach,expect,it} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer,type Server} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {AddressInfo} from 'node:net';
import {handleApi} from '../plugin';
import {sendApiError} from '../http';
import type {SequenceSessionState} from './service';
import {parseServerTiming} from './commandTiming';

let root:string,server:Server,origin:string;
beforeEach(async()=>{
  root=await mkdtemp(join(tmpdir(),'harness-command-timing-'));
  server=createServer((req,res)=>{void handleApi(req,res,new URL(req.url!,'http://localhost'),root).catch(error=>{sendApiError(res,error);});});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async()=>{server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));await rm(root,{recursive:true,force:true});});
const post=(route:string,id:string,body:unknown)=>fetch(`${origin}/api/sequence${route}?id=${encodeURIComponent(id)}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});

// 操作→描画の工程別計測（第1弾 ステップ9〜10）。サーバー側の工程は Server-Timing に載せ、本文は変えない。
it('reports read/apply/state/serialize on /command as Server-Timing and echoes the execution id',async()=>{
  const created=await fetch(`${origin}/api/create-project-empty?name=timing&native=1`,{method:'POST'});
  expect(created.status,await created.clone().text()).toBe(200);const id=(await created.json()).id as string;
  const opened=await post('/session',id,{});expect(opened.status).toBe(200);const state:SequenceSessionState=await opened.json();
  const executionId='timing-'+crypto.randomUUID();
  const response=await post('/command',id,{sessionId:state.sessionId,expectedRevision:state.document.revision,executionId,command:{type:'set-ducking',patch:{enabled:true,strength:'mid'}}});
  expect(response.status,await response.clone().text()).toBe(200);
  expect(response.headers.get('x-harness-execution-id')).toBe(executionId);
  const timing=parseServerTiming(response.headers.get('server-timing'));
  // 第2弾 ステップ15: body（要求本文の読み取り）と total（受付から応答ヘッダ送出まで）も載せる。total は各工程の和以上。
  for(const key of ['read','apply','state','serialize','body','total'] as const) expect(timing[key],key).toBeTypeOf('number');
  expect(timing.total!).toBeGreaterThanOrEqual((timing.read??0)+(timing.apply??0)+(timing.state??0)+(timing.serialize??0));
  // 本文は従来どおり状態全体（文書を含む）。計測は本文を変えない。
  const body:SequenceSessionState&{executionId:string}=await response.json();
  expect(body.executionId).toBe(executionId);expect(body.document.revision).toBe(state.document.revision+1);
});
it('does not attach Server-Timing to the other sequence routes',async()=>{
  const created=await fetch(`${origin}/api/create-project-empty?name=plain&native=1`,{method:'POST'});const id=(await created.json()).id as string;
  const opened=await post('/session',id,{});
  expect(opened.headers.get('server-timing')).toBeNull();expect(opened.headers.get('x-harness-execution-id')).toBeNull();
});
