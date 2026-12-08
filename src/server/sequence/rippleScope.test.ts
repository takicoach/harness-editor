import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {SequenceStore} from './store';
import {SequenceService,type SequenceSessionState} from './service';
import {handleSequenceApi} from './api';
import {applySequenceCommand,type SequenceCommand} from '../../core/sequence/commands';
import {clipEnd,type SequenceDocument} from '../../core/sequence/model';
import {parseSequence,serializeSequence,sequenceContentBytes} from '../../core/sequence/validate';
import {F0,F4,F5,F7,F8,sample} from '../../core/sequence/rippleScope.fixture';
import {parseSequence as oldParse,serializeSequence as oldSerialize} from '../../core/sequence/__fixtures__/stage3d-old-reader/reader.mjs';

const fault=vi.hoisted(()=>({rename:false}));
vi.mock('node:fs',async original=>{
 const fs=await original<typeof import('node:fs')>();
 return {...fs,renameSync:(...args:Parameters<typeof fs.renameSync>)=>{
  if(fault.rename&&String(args[1]).endsWith('project.v2.json'))throw new Error('T9 disk failure before commit');
  return fs.renameSync(...args);
 }};
});
const cut:SequenceCommand={type:'ripple-delete',startFrame:30,endFrame:60,preserveTrackIds:['bgm']};
let root:string,project:string,server:Server|undefined,url:string,sessions:SequenceService;
beforeEach(()=>{root=mkdtempSync(join(tmpdir(),'harness-scope-http-'));project=join(root,'case');mkdirSync(project);sessions=new SequenceService();fault.rename=false;});
afterEach(async()=>{
 fault.rename=false;
 if(server){server.closeAllConnections();await new Promise<void>((resolve,reject)=>server!.close(error=>error?reject(error):resolve()));server=undefined;}
 rmSync(root,{recursive:true,force:true});
});
async function start(document:SequenceDocument){
 new SequenceStore(project).save({document,executionId:'initial',expectedSavedRevision:null});
 server=createServer((req,res)=>{void handleSequenceApi(req,res,new URL(req.url!,'http://localhost'),root,sessions).catch(error=>{res.statusCode=500;res.end(String(error));});});
 await new Promise<void>(resolve=>server!.listen(0,'127.0.0.1',resolve));url='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 return state();
}
const post=(path:string,body:unknown)=>fetch(url+'/api/sequence/'+path+'?id=case',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
async function state():Promise<SequenceSessionState>{const response=await post('session',{});expect(response.status).toBe(200);return response.json();}
async function command(current:SequenceSessionState,command:SequenceCommand|{type:'undo'}|{type:'redo'},executionId:string):Promise<SequenceSessionState>{
 const response=await post('command',{sessionId:current.sessionId,expectedRevision:current.document.revision,executionId,command});expect(response.status).toBe(200);return response.json();
}
async function save(current:SequenceSessionState,executionId:string):Promise<SequenceSessionState>{
 const response=await post('save',{sessionId:current.sessionId,expectedRevision:current.document.revision,expectedSavedRevision:current.savedRevision,executionId});expect(response.status).toBe(200);
 const result=await response.json() as SequenceSessionState;
 expect(serializeSequence(new SequenceStore(project).load()!.document)).toBe(serializeSequence(result.document));return result;
}
function stored(){const raw=readFileSync(new SequenceStore(project).file,'utf8');return {raw,document:JSON.parse(raw).document as SequenceDocument};}
const floor=(d:SequenceDocument)=>d.rippleCompletion!.reference.endFrame;
const end=(d:SequenceDocument,track:string)=>Math.max(...d.clips.filter(c=>c.trackId===track).map(clipEnd));

describe('real HTTP decoder, session and store scoped editing',()=>{
 it.each([['F0',F0],['F4',F4],['F5',F5]] as const)('%s preserves canonical parity, idempotency, conflicts and partial restore across reload',async(_name,make)=>{
  const before=make(),initial=await start(before),disk=stored().raw;
  expect(serializeSequence(initial.document)).toBe(serializeSequence(before));
  const request={sessionId:initial.sessionId,expectedRevision:initial.document.revision,executionId:'cut',command:cut};
  let response=await post('command',request);expect(response.status).toBe(200);let current=await response.json() as SequenceSessionState;
  const local=applySequenceCommand(before,cut),after=serializeSequence(current.document);expect(after).toBe(serializeSequence(local));
  expect(stored().raw).toBe(disk);
  response=await post('command',request);expect(response.status).toBe(200);const replay=await response.json();expect(replay.replayed).toBe(true);expect(serializeSequence(replay.document)).toBe(after);
  response=await post('command',{...request,executionId:'stale'});expect(response.status).toBe(409);expect(await response.json()).toMatchObject({code:'REVISION_CONFLICT'});
  expect(serializeSequence((await state()).document)).toBe(after);expect(stored().raw).toBe(disk);
  current=await command(current,{type:'undo'},'undo');expect(current.document.schemaVersion).toBe(2);expect(sequenceContentBytes(current.document)).toBe(sequenceContentBytes(before));expect(current.canUndo).toBe(false);
  current=await command(current,{type:'redo'},'redo');expect(sequenceContentBytes(current.document)).toBe(sequenceContentBytes(local));
  current=await save(current,'save-cut');sessions=new SequenceService();current=await state();expect(current.canUndo).toBe(false);
  expect(current.document.rippleCompletion).toEqual(local.rippleCompletion);expect(current.document.cutArchive).toEqual(local.cutArchive);
  const restore:SequenceCommand={type:'restore-cut',entryId:current.document.cutArchive!.entries[0]!.id,range:{startFrame:10,endFrame:20}};
  const expected=applySequenceCommand(current.document,restore);current=await command(current,restore,'partial');expect(serializeSequence(current.document)).toBe(serializeSequence(expected));
  current=await save(current,'save-partial');sessions=new SequenceService();const reloaded=await state();expect(serializeSequence(reloaded.document)).toBe(serializeSequence(current.document));
  expect(reloaded.document.cutArchive!.entries).toHaveLength(2);expect(reloaded.document.clips.filter(c=>c.trackId==='bgm')).toEqual(before.clips.filter(c=>c.trackId==='bgm'));
 });
 it.each([F0,F4,F5])('leaves saved bytes, archive/floor/clips and history untouched on a late batch error',async make=>{
  const initial=await start(make()),disk=stored().raw;
  const response=await post('command',{sessionId:initial.sessionId,expectedRevision:initial.document.revision,executionId:'batch',command:{type:'batch',commands:[cut,{type:'remove-track',trackId:'missing'}]}});
  expect(response.status).toBe(404);const after=await state();expect(after.document).toEqual(initial.document);expect([after.canUndo,after.canRedo]).toEqual([false,false]);expect(stored().raw).toBe(disk);
 });
 it('rejects malformed HTTP scope before changing session, saved bytes or history',async()=>{
  const initial=await start(F0()),disk=stored().raw;
  for(const command of [{...cut,preserveTrackIds:['bgm','bgm']},{...cut,preserveTrackIds:null},{type:'restore-cut',entryId:'missing',preserveTrackIds:['bgm']}]){
   const response=await post('command',{sessionId:initial.sessionId,expectedRevision:0,executionId:'invalid',command});expect(response.status).toBe(400);
   expect(await state()).toEqual(initial);expect(stored().raw).toBe(disk);
  }
 });
 it('reports an actual rename failure without advancing saved state, then retries and replays the save',async()=>{
  const initial=await start(F0()),disk=stored().raw,current=await command(initial,cut,'cut');
  const request={sessionId:current.sessionId,expectedRevision:current.document.revision,expectedSavedRevision:current.savedRevision,executionId:'save'};
  fault.rename=true;let response=await post('save',request);expect(response.ok).toBe(false);expect(await response.json()).toMatchObject({error:'T9 disk failure before commit'});
  expect(stored().raw).toBe(disk);const failed=await state();expect(failed.document).toEqual(current.document);expect(failed.savedRevision).toBe(initial.savedRevision);expect(failed.dirty).toBe(true);expect([failed.canUndo,failed.canRedo]).toEqual([true,false]);
  expect(readdirSync(join(project,'.harness')).filter(name=>name.endsWith('.tmp')||name.endsWith('.lock'))).toEqual([]);
  fault.rename=false;response=await post('save',request);expect(response.status).toBe(200);expect((await response.json()).replayed).toBe(false);
  const saved=stored().raw;response=await post('save',request);expect(response.status).toBe(200);expect((await response.json()).replayed).toBe(true);expect(stored().raw).toBe(saved);
 });
 it('persists schema 2/3/2/3 and rejects saved schema 3 at the genuine old reader entry with and without archive',async()=>{
  let current=await start(F0());expect(stored().document.schemaVersion).toBe(2);expect(oldSerialize(oldParse(serializeSequence(stored().document)))).toBe(serializeSequence(stored().document));
  current=await save(await command(current,cut,'cut'),'save-cut');expect(stored().document.schemaVersion).toBe(3);
  const archived=stored().document;expect(archived.cutArchive!.entries.length).toBeGreaterThan(0);expect(()=>oldParse(JSON.stringify(archived))).toThrow(/形式が不正/);expect(parseSequence(JSON.stringify(archived))).toEqual(archived);
  current=await save(await command(current,{type:'undo'},'undo'),'save-undo');expect(stored().document.schemaVersion).toBe(2);
  current=await save(await command(current,{type:'redo'},'redo'),'save-redo');expect(stored().document.schemaVersion).toBe(3);
  current=await save(await command(current,{type:'restore-cut',entryId:current.document.cutArchive!.entries[0]!.id},'restore'),'save-restore');
  expect(current.document.cutArchive?.entries??[]).toHaveLength(0);const restored=stored().document;expect(restored.schemaVersion).toBe(3);expect(()=>oldParse(JSON.stringify(restored))).toThrow(/形式が不正/);expect(parseSequence(JSON.stringify(restored))).toEqual(restored);
  sessions=new SequenceService();current=await state();expect(current.document).toEqual(restored);
  current=await save(await command(current,{type:'set-track-enabled',trackId:'t',enabled:false},'ordinary'),'save-ordinary');expect(stored().document.schemaVersion).toBe(3);
  for(const doc of [archived,current.document]){
   const invalid={...doc,schemaVersion:2} as SequenceDocument,raw=stored().raw;
   expect(()=>new SequenceStore(project).save({document:invalid,executionId:'downgrade',expectedSavedRevision:current.savedRevision})).toThrow();expect(stored().raw).toBe(raw);
   const envelope=JSON.parse(raw);envelope.document=invalid;writeFileSync(new SequenceStore(project).file,JSON.stringify(envelope));
   expect(()=>new SequenceStore(project).load()).toThrow();sessions=new SequenceService();const response=await post('session',{});expect(response.ok).toBe(false);
   writeFileSync(new SequenceStore(project).file,raw);
  }
 });
 it.each([90,94] as const)('roundtrips F7 initialEnd%i signed global1/global16 and last-own deletion',async initialEnd=>{
  const before=F7(initialEnd),signed=initialEnd-94;let current=await start(before);
  current=await save(await command(current,{type:'ripple-delete',startFrame:0,endFrame:1,preserveTrackIds:['v','a']},'cut'),'save-cut');
  sessions=new SequenceService();current=await state();expect(floor(current.document)).toBe(signed);expect(current.document.rippleCompletion!.tracks).toEqual([]);expect(end(current.document,'main-track')).toBe(5);expect(current.document.sequenceEndFrame).toBe(10);
  current=await save(await command(current,{type:'set-native-global-speed',rate:{num:1,den:1}},'speed1'),'save-speed1');
  sessions=new SequenceService();current=await state();expect(floor(current.document)).toBe(initialEnd-15);expect(end(current.document,'main-track')).toBe(84);expect(current.document.sequenceEndFrame).toBe(initialEnd-15);
  for(let f=0;f<84;f++)expect(sample(current.document,'main-track',f)[0]).toMatchObject({source:{num:16+f,den:1},effect:{num:30+2*f,den:1}});
  current=await save(await command(current,{type:'set-native-global-speed',rate:{num:16,den:1}},'speed16'),'save-speed16');
  sessions=new SequenceService();current=await state();expect(floor(current.document)).toBe(signed);expect(current.document.rippleCompletion!.tracks).toEqual([]);expect(end(current.document,'main-track')).toBe(5);expect(current.document.sequenceEndFrame).toBe(10);
  expect(current.document.clips.filter(c=>['v','a'].includes(c.trackId))).toEqual(before.clips.filter(c=>['v','a'].includes(c.trackId)));
  const disk=stored().raw,bytes=serializeSequence(current.document),response=await post('command',{sessionId:current.sessionId,expectedRevision:current.document.revision,executionId:'delete-own',command:{type:'delete',clipIds:['iv'],linked:true}});
  if(initialEnd===90){expect(response.status).toBe(400);expect((await response.json()).error).toMatch(/完成尺が負/);expect(serializeSequence((await state()).document)).toBe(bytes);expect(stored().raw).toBe(disk);expect((await state()).canUndo).toBe(false);}
  else{expect(response.status).toBe(200);current=await save(await response.json(),'save-own');expect(current.document.sequenceEndFrame).toBe(0);expect(floor(current.document)).toBe(0);expect(current.document.insertOwnSpeed).toBeUndefined();}
 });
 it('roundtrips the negative F7 floor without zero rescue, then restores and resets speed',async()=>{
  const before=F7();let current=await start(before);
  current=await save(await command(current,{type:'ripple-delete',startFrame:0,endFrame:1,preserveTrackIds:['v','a']},'cut'),'save-cut');
  sessions=new SequenceService();current=await state();expect(floor(current.document)).toBe(-4);expect(current.document.cutArchive!.entries[0]!.rippleScope).toMatchObject({version:2,completion:[],reference:{floorFrames:0,speedAxis:'main-offset',projection:{kind:'main-clock'}}});
  current=await save(await command(current,{type:'restore-cut',entryId:current.document.cutArchive!.entries[0]!.id},'restore'),'save-restore');
  sessions=new SequenceService();current=await state();expect(floor(current.document)).toBe(-4);expect(end(current.document,'main-track')).toBe(6);expect(current.document.sequenceEndFrame).toBe(10);
  expect(current.document.clips.filter(c=>['v','a'].includes(c.trackId))).toEqual(before.clips.filter(c=>['v','a'].includes(c.trackId)));
  current=await save(await command(current,{type:'set-native-global-speed',rate:{num:1,den:1}},'speed'),'save-speed');expect(floor(current.document)).toBe(90);expect(end(current.document,'main-track')).toBe(100);expect(current.document.sequenceEndFrame).toBe(90);
 });
 it.each([
  ['full original',undefined,undefined,120,150],['partial original',{startFrame:10,endFrame:20},undefined,120,130],
  ['full at60',undefined,60,150,150],['partial at60',{startFrame:10,endFrame:20},60,130,130],
 ] as const)('roundtrips F8 K0 and explicit insertion position: %s',async(_name,range,atFrame,expectedFloor,expectedEnd)=>{
  const before=F8();let current=await start(before);
  current=await save(await command(current,{type:'ripple-delete',startFrame:120,endFrame:150,preserveTrackIds:['bgm']},'cut'),'save-cut');
  sessions=new SequenceService();current=await state();const entry=current.document.cutArchive!.entries[0]!;
  expect(entry.durationFrames).toBe(30);expect(entry.rippleScope).toEqual({version:2,trackIds:['v','a','t','own'],referenceParticipates:true,completion:[],reference:{floorFrames:0,speedAxis:'fixed',projection:{kind:'fixed'}},canonicalProjection:{kind:'fixed'},clocks:[],owners:[{id:expect.any(String),binding:{kind:'clip',clipId:entry.clips[0]!.id},opaqueGroups:[]}]});expect(floor(current.document)).toBe(120);
  current=await save(await command(current,{type:'restore-cut',entryId:entry.id,...(range?{range}:{}),...(atFrame===undefined?{}:{atFrame})},'restore'),'save-restore');
  sessions=new SequenceService();current=await state();expect(floor(current.document)).toBe(expectedFloor);expect(current.document.insertOwnSpeed!.endFloor).toBe(expectedFloor);expect(end(current.document,'own')).toBe(expectedEnd);expect(current.document.sequenceEndFrame).toBe(expectedEnd);
  const insertion=atFrame??120,amount=range?10:30,savedStart=range?130:120;
  for(let f=0;f<expectedEnd;f++){const original=f<insertion?f:f<insertion+amount?savedStart+f-insertion:f-amount;expect(sample(current.document,'own',f)).toEqual(sample(before,'own',original));}
  expect(current.document.clips.filter(c=>c.trackId==='bgm')).toEqual(before.clips.filter(c=>c.trackId==='bgm'));
  let count=0;
  for(const c of current.document.clips.filter(c=>c.trackId==='own'&&c.startFrame>=120))current=await command(current,{type:'delete',clipIds:[c.id],linked:false},'shorten-'+count++);
  const crossing=current.document.clips.find(c=>c.trackId==='own'&&c.startFrame<120&&clipEnd(c)>120);
  if(crossing)current=await command(current,{type:'trim',clipId:crossing.id,edge:'end',frame:120,linked:false},'trim-own');
  current=await save(current,'save-shortened');sessions=new SequenceService();current=await state();expect(floor(current.document)).toBe(expectedFloor);expect(current.document.sequenceEndFrame).toBe(expectedFloor);
 });
});
