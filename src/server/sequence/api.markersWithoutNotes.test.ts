import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer,type Server} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {AddressInfo} from 'node:net';
import type {StartupPart} from '../startupPart';
import {fixture} from '../../core/sequence/fixtures';
import {resolveProjectDir} from '../projectRoot';
import {SequenceStore} from './store';

// 編集指示の部品（editNotesServerPart）だけが無い版（OSS と同じ）。ほかの部品は今のまま。
vi.mock('../startupPart',async importOriginal=>{
  const actual=await importOriginal<typeof import('../startupPart')>();
  return {...actual,startPart:(file:StartupPart<string>,validate:(module:never)=>boolean)=>
    file.state==='ready'&&file.module.includes('editNotesServerPart')?Promise.resolve({state:'missing'}):actual.startPart(file,validate)};
});
const {handleApi}=await import('../plugin');
const {sendApiError}=await import('../http');
const {editNotesAvailable}=await import('../optionalEditNotes');

let root:string,server:Server,origin:string;
beforeEach(async()=>{
  root=await mkdtemp(join(tmpdir(),'harness-markers-free-'));
  server=createServer((req,res)=>{void handleApi(req,res,new URL(req.url!,'http://localhost'),root).catch(error=>{sendApiError(res,error);});});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async()=>{server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));await rm(root,{recursive:true,force:true});});
const post=(route:string,id:string,body:unknown)=>fetch(`${origin}/api/sequence${route}?id=${encodeURIComponent(id)}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});

it('編集指示の部品が無くても、画面の /command でマーカーを付け・名前を変え・消せる。marker の無いメモと状態の変更は断る（持ち主の決定: 印だけ無料）',async()=>{
  expect(editNotesAvailable()).toBe(false);
  const created=await fetch(`${origin}/api/create-project-empty?name=markers&native=1`,{method:'POST'});
  expect(created.status,await created.clone().text()).toBe(200);const id=(await created.json()).id as string;
  // 長さのある文書にする（空の案件は印を置く位置が無い）。
  const store=new SequenceStore(resolveProjectDir(root,id)),saved=store.load()!;
  store.save({expectedSavedRevision:saved.savedRevision,executionId:'seed-1',document:{...fixture(),id:saved.document.id,revision:saved.savedRevision+1}});
  const opened=await post('/session',id,{});expect(opened.status).toBe(200);const state=await opened.json();
  let revision:number=state.document.revision,n=0;
  const send=async(command:unknown)=>{
    const response=await post('/command',id,{sessionId:state.sessionId,expectedRevision:revision,executionId:`markers-${++n}`,command});
    const body=await response.json();if(response.status===200)revision=body.appliedRevision??body.document.revision;
    return {status:response.status,body};
  };
  const added=await send({type:'add-edit-note',text:'山場',frame:30,at:'2026-11-29T00:00:00.000Z',marker:{}});
  expect(added.status,JSON.stringify(added.body)).toBe(200);
  const noteId=added.body.document.editNotes[0].id as string;
  expect((await send({type:'update-edit-note',noteId,text:'山',at:'2026-11-29T00:00:01.000Z'})).status).toBe(200);
  const plain=await send({type:'add-edit-note',text:'ここを短く',frame:60,at:'2026-11-29T00:00:02.000Z'});
  expect([plain.status,plain.body.reason ?? plain.body.code],JSON.stringify(plain.body)).toEqual([404,"EDIT_NOTES_UNAVAILABLE"]);
  const status=await send({type:'set-edit-note-status',noteId,status:'confirmed'});
  expect([status.status,status.body.reason ?? status.body.code]).toEqual([404,'EDIT_NOTES_UNAVAILABLE']);
  const removed=await send({type:'remove-edit-note',noteId});
  expect(removed.status).toBe(200);expect(removed.body.document.editNotes ?? []).toEqual([]);
});

it('編集指示の部品が無い時、印でないメモ（有料版で作った編集指示）は画面の /command からも書き換え・削除できない',async()=>{
  const created=await fetch(`${origin}/api/create-project-empty?name=instructions&native=1`,{method:'POST'});
  expect(created.status,await created.clone().text()).toBe(200);const id=(await created.json()).id as string;
  const store=new SequenceStore(resolveProjectDir(root,id)),saved=store.load()!;
  const {applySequenceCommand}=await import('../../core/sequence/commands');
  let document={...fixture(),id:saved.document.id,revision:saved.savedRevision+1};
  document=applySequenceCommand(document,{type:'add-edit-note',text:'ここを短く',frame:30,at:'2026-11-29T00:00:00.000Z'});
  document=applySequenceCommand(document,{type:'add-edit-note',text:'山場',frame:60,at:'2026-11-29T00:00:00.000Z',marker:{}});
  const [instruction,marker]=document.editNotes!;
  expect(document.markerNoteIds).toEqual([marker!.id]);
  store.save({expectedSavedRevision:saved.savedRevision,executionId:'seed-2',document});
  const state=await (await post('/session',id,{})).json();
  let revision:number=state.document.revision,n=0;
  const send=async(command:unknown)=>{
    const response=await post('/command',id,{sessionId:state.sessionId,expectedRevision:revision,executionId:`instructions-${++n}`,command});
    const body=await response.json();if(response.status===200)revision=body.appliedRevision??body.document.revision;
    return [response.status,body.reason ?? body.code] as const;
  };
  expect(await send({type:'update-edit-note',noteId:instruction!.id,text:'書き換え',at:'2026-11-29T00:00:01.000Z'})).toEqual([404,'EDIT_NOTES_UNAVAILABLE']);
  expect(await send({type:'batch',commands:[{type:'remove-edit-note',noteId:instruction!.id}]})).toEqual([404,'EDIT_NOTES_UNAVAILABLE']);
  expect((await send({type:'update-edit-note',noteId:marker!.id,text:'山',at:'2026-11-29T00:00:02.000Z'}))[0]).toBe(200);
  expect((await send({type:'remove-edit-note',noteId:marker!.id}))[0]).toBe(200);
});
