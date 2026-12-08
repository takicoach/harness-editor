import {historicalKnown80} from '../../core/sequence/rippleOwnershipO4.fixture';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {mkdtemp,mkdir,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {SequenceStore} from './store';
import {SequenceService,type SequenceSessionState} from './service';
import {handleSequenceApi} from './api';
import {applySequenceCommand,type SequenceCommand} from '../../core/sequence/commands';
import {ownershipInput,ownershipCut} from '../../core/sequence/rippleOwnershipV2.fixture';
import {parseSequence,serializeSequence,sequenceContentBytes,validateSequenceDocument} from '../../core/sequence/validate';
import type {SequenceDocument} from '../../core/sequence/model';
import {parseSequence as frozenV1} from '../../core/sequence/__fixtures__/ownership-v1-reader/reader.mjs';
import {parseSequence as frozenSchema2} from '../../core/sequence/__fixtures__/stage3d-old-reader/reader.mjs';

const fault=vi.hoisted(()=>({rename:false}));
vi.mock('node:fs',async original=>{
  const fs=await original<typeof import('node:fs')>();
  return {...fs,renameSync:(...args:Parameters<typeof fs.renameSync>)=>{
    if(fault.rename&&String(args[1]).endsWith('project.v2.json'))throw new Error('O4 persist rejected');
    return fs.renameSync(...args);
  }};
});
let root:string,project:string,server:Server|undefined,url:string,service:SequenceService;
beforeEach(async()=>{root=await mkdtemp(join(tmpdir(),'ownership-o4-http-'));project=join(root,'case');await mkdir(project);service=new SequenceService();fault.rename=false;});
afterEach(async()=>{fault.rename=false;if(server){server.closeAllConnections();await new Promise<void>((resolve,reject)=>server!.close(error=>error?reject(error):resolve()));server=undefined;}await rm(root,{recursive:true,force:true});});
const post=(path:string,body:unknown)=>fetch(`${url}/api/sequence/${path}?id=case`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
async function state():Promise<SequenceSessionState>{const response=await post('session',{});expect(response.status).toBe(200);return response.json();}
async function start(document:SequenceDocument){
  new SequenceStore(project).save({document,executionId:'initial',expectedSavedRevision:null});
  server=createServer((req,res)=>{void handleSequenceApi(req,res,new URL(req.url!,'http://localhost'),root,service).catch(error=>{res.statusCode=500;res.end(String(error));});});
  await new Promise<void>(resolve=>server!.listen(0,'127.0.0.1',resolve));url=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;return state();
}
const disk=()=>readFile(new SequenceStore(project).file,'utf8');
async function command(current:SequenceSessionState,command:SequenceCommand|{type:'undo'}|{type:'redo'},executionId:string){
  const response=await post('command',{sessionId:current.sessionId,expectedRevision:current.document.revision,executionId,command});expect(response.status).toBe(200);return response.json() as Promise<SequenceSessionState>;
}
async function save(current:SequenceSessionState,executionId:string){
  const response=await post('save',{sessionId:current.sessionId,expectedRevision:current.document.revision,expectedSavedRevision:current.savedRevision,executionId});expect(response.status).toBe(200);return response.json() as Promise<SequenceSessionState>;
}
const cut:SequenceCommand={type:'ripple-delete',startFrame:30,endFrame:60,preserveTrackIds:['bgm']};

it.each([[2,1,120],[1,2,180]] as const)('O4-H01 actual HTTP known cut/move/%i:%i save/reopen/partial restore and history E%i',async(num,den,end)=>{
  const input=ownershipInput(),initial=await start(input),diskBefore=await disk();
  let current=await command(initial,cut,'cut');
  expect(serializeSequence(current.document)).toBe(serializeSequence(applySequenceCommand(input,cut)));
  expect(current.document.rippleCompletion?.version).toBe(2);expect(current.document.cutArchive!.entries[0]!.rippleScope?.version).toBe(2);
  const right=current.document.clips.find(c=>c.trackId==='a'&&c.speed?.source.sourceStart.num===2&&c.speed.source.sourceStart.den===1)!;
  current=await command(current,{type:'move',clipIds:[right.id],linked:false,deltaFrames:30},'move');
  const speed:SequenceCommand={type:'set-native-global-speed',rate:{num,den}},expected=applySequenceCommand(current.document,speed);
  const request={sessionId:current.sessionId,expectedRevision:current.document.revision,executionId:'speed',command:speed,omitDocument:true};
  let response=await post('command',request);expect(response.status).toBe(200);const omitted=await response.json();expect(omitted.document).toBeUndefined();expect(omitted.contentHash).toMatch(/^[a-f0-9]{64}$/);
  current=await state();expect(serializeSequence(current.document)).toBe(serializeSequence(expected));expect(current.document.sequenceEndFrame).toBe(end);expect(await disk()).toBe(diskBefore);
  response=await post('command',request);expect(response.status).toBe(200);expect((await response.json()).replayed).toBe(true);
  response=await post('command',{...request,executionId:'stale'});expect(response.status).toBe(409);expect((await response.json()).code).toBe('REVISION_CONFLICT');
  const bytes=sequenceContentBytes(current.document);current=await command(current,{type:'undo'},'undo');current=await command(current,{type:'redo'},'redo');expect(sequenceContentBytes(current.document)).toBe(bytes);
  current=await save(current,'save');expect(JSON.parse(await disk()).version).toBe(2);expect(()=>frozenV1(serializeSequence(current.document))).toThrow();
  service=new SequenceService();current=await state();expect(sequenceContentBytes(current.document)).toBe(bytes);expect(current.canUndo).toBe(false);
  const restore:SequenceCommand={type:'restore-cut',entryId:current.document.cutArchive!.entries[0]!.id,range:{startFrame:10,endFrame:20}},restored=applySequenceCommand(current.document,restore);
  current=await command(current,restore,'partial');expect(serializeSequence(current.document)).toBe(serializeSequence(restored));
  current=await save(current,'save-partial');service=new SequenceService();expect(serializeSequence((await state()).document)).toBe(serializeSequence(current.document));
});

it('O4-H02 actual HTTP old C refusal preserves v1 bytes, revision, history and saved state',async()=>{
  const input=parseSequence(await readFile(new URL('../../core/sequence/__fixtures__/ownership-v1-documents/cut.json',import.meta.url),'utf8'));
  const current=await start(input),saved=await disk();
  const noop=await command(current,{type:'update-clip',clipId:'a1',patch:{name:input.clips.find(c=>c.id==='a1')!.name}},'noop');expect(noop.document.rippleCompletion?.version).toBe(1);expect(noop.canUndo).toBe(false);
  const response=await post('command',{sessionId:current.sessionId,expectedRevision:current.document.revision,executionId:'opaque-move',command:{type:'move',clipIds:['a1'],linked:false,deltaFrames:1}});
  expect(response.status).toBe(400);expect(await response.json()).toMatchObject({code:'COMPLETION_OWNERSHIP_UNKNOWN',error:'過去の完成尺の所有元を特定できないため、この役割変更はできません',targets:expect.arrayContaining([expect.any(String)])});
  expect(await state()).toEqual(current);expect(await disk()).toBe(saved);
});

it('O4-H03 a real store rename failure does not publish saved ownership or advance history',async()=>{
  const initial=await start(ownershipInput()),saved=await disk(),current=await command(initial,cut,'cut');
  const beforeFailure=await state();
  const request={sessionId:current.sessionId,expectedRevision:current.document.revision,expectedSavedRevision:current.savedRevision,executionId:'save'};
  fault.rename=true;let response=await post('save',request);expect(response.ok).toBe(false);expect((await response.json()).error).toBe('O4 persist rejected');
  expect(await disk()).toBe(saved);expect(await state()).toEqual(beforeFailure);
  fault.rename=false;response=await post('save',request);expect(response.status).toBe(200);service=new SequenceService();expect(sequenceContentBytes((await state()).document)).toBe(sequenceContentBytes(current.document));
});

it('O4-H04 old C refuses and new N80 succeeds through HTTP/save/reopen',async()=>{
  const current=await start(historicalKnown80()),saved=await disk();
  const register=(id:string)=>({type:'register-native-speed' as const,groupId:'g',mainClipIds:[id],mainAudioBindings:[]});
  const refused=await post('command',{sessionId:current.sessionId,expectedRevision:current.document.revision,executionId:'old',command:register('v1')});
  expect(refused.status).toBe(400);expect(await refused.json()).toMatchObject({code:'COMPLETION_OWNERSHIP_UNKNOWN',targets:expect.arrayContaining([expect.any(String)])});
  expect(await state()).toEqual(current);expect(await disk()).toBe(saved);
  const next=await save(await command(current,register('N'),'new'),'save-new');
  service=new SequenceService();expect(sequenceContentBytes((await state()).document)).toBe(sequenceContentBytes(next.document));
});

it.each([false,true])('O6 実HTTP/storeの全段復元は保存再読込後も所有情報と役割変更可否を保つ（旧=%s）',async legacy=>{
  const input=legacy?frozenSchema2(serializeSequence(applySequenceCommand(ownershipInput(),{type:'ripple-delete',startFrame:30,endFrame:60}))):ownershipCut();
  validateSequenceDocument(input);
  let current=await start(input);
  current=await command(current,{type:'ripple-delete',startFrame:40,endFrame:50,...(legacy?{preserveTrackIds:['bgm']}:{})},'whole-cut');
  const entry=legacy?current.document.cutArchive!.entries.find(e=>!e.rippleScope)!:current.document.cutArchive!.entries.at(-1)!;
  expect(entry.rippleScope?.version).toBe(legacy?undefined:2);
  const beforeRestore=sequenceContentBytes(current.document),priorIds=new Set(current.document.clips.map(c=>c.id));
  current=await save(current,'save-cut');service=new SequenceService();current=await state();
  current=await command(current,{type:'restore-cut',entryId:entry.id},'restore');
  const restored=sequenceContentBytes(current.document),root=current.document.rippleCompletion;
  if(root?.version!==2)throw new Error('missing v2');
  expect(root.opaqueGroups).toHaveLength(legacy?2:0);
  const audio=current.document.clips.find(c=>c.trackId==='a'&&!priorIds.has(c.id))!;
  current=await command(current,{type:'undo'},'undo-restore');expect(sequenceContentBytes(current.document)).toBe(beforeRestore);
  current=await command(current,{type:'redo'},'redo-restore');expect(sequenceContentBytes(current.document)).toBe(restored);
  current=await save(current,'save-restored');service=new SequenceService();current=await state();
  expect(sequenceContentBytes(current.document)).toBe(restored);expect(current.canUndo).toBe(false);
  const role:SequenceCommand={type:'trim',clipId:audio.id,edge:'start',frame:audio.startFrame+1,linked:false};
  if(legacy){
    const bytes=await disk();
    const response=await post('command',{sessionId:current.sessionId,expectedRevision:current.document.revision,executionId:'refused',command:role});
    expect(response.status).toBe(400);expect(await response.json()).toMatchObject({code:'COMPLETION_OWNERSHIP_UNKNOWN'});
    expect(await state()).toEqual(current);expect(await disk()).toBe(bytes);
    const owner=root.owners.find(o=>o.binding.kind==='clip'&&o.binding.clipId===audio.id)!;expect(owner.opaqueGroups).toHaveLength(1);
  }else{
    current=await command(current,role,'detach');
    current=await command(current,{type:'delete',clipIds:current.document.clips.filter(c=>c.trackId==='a'&&c.id!==audio.id).map(c=>c.id),linked:false},'delete-other-audio');
    current=await command(current,{type:'set-native-global-speed',rate:{num:2,den:1}},'speed');
    expect(current.document.sequenceEndFrame).toBe(50);
    const completion=current.document.rippleCompletion;if(completion?.version!==2)throw new Error('missing v2');
    const owner=completion.owners.find(o=>o.binding.kind==='clip'&&o.binding.clipId===audio.id)!;
    expect(completion.tracks.flatMap(t=>t.credits).filter(c=>c.owner.kind==='known'&&c.owner.ownerId===owner.id).map(c=>[c.speedAxis,c.endFrame])).toEqual([['fixed',50]]);
    current=await save(current,'save-final');service=new SequenceService();expect(serializeSequence((await state()).document)).toBe(serializeSequence(current.document));
  }
});

it.each([false,true])('O6 実HTTP/storeの判別子は保存・再読込・部分復元・Undo/Redoで有無を保ち、拒否はbytesと履歴を変えない（限定参加=%s）',async scoped=>{
  let current=await start(ownershipCut());
  const marked=(d:SequenceDocument,cutId:string)=>d.cutArchive!.entries.filter(e=>e.origin.cutId===cutId).map(e=>Object.hasOwn(e.rippleScope!,'restorePolicy'));
  current=await command(current,{type:'ripple-delete',startFrame:40,endFrame:50,...(scoped?{preserveTrackIds:['bgm']}:{})},'policy-cut');
  const entry=current.document.cutArchive!.entries.at(-1)!;
  expect(marked(current.document,entry.origin.cutId)).toEqual([!scoped]);
  current=await save(current,'policy-save-cut');service=new SequenceService();current=await state();
  expect(marked(current.document,entry.origin.cutId)).toEqual([!scoped]);
  const cutBytes=sequenceContentBytes(current.document);
  current=await command(current,{type:'restore-cut',entryId:entry.id,range:{startFrame:2,endFrame:8}},'policy-partial');
  const partialBytes=sequenceContentBytes(current.document);
  expect(marked(current.document,entry.origin.cutId)).toEqual([!scoped,!scoped]);
  current=await command(current,{type:'undo'},'policy-undo');expect(sequenceContentBytes(current.document)).toBe(cutBytes);
  current=await command(current,{type:'redo'},'policy-redo');expect(sequenceContentBytes(current.document)).toBe(partialBytes);
  current=await save(current,'policy-save-partial');
  expect((await disk()).match(/"restorePolicy"/g)?.length??0).toBe(scoped?0:2);
  service=new SequenceService();current=await state();
  expect(sequenceContentBytes(current.document)).toBe(partialBytes);expect(marked(current.document,entry.origin.cutId)).toEqual([!scoped,!scoped]);
  const bytes=await disk();
  const response=await post('command',{sessionId:current.sessionId,expectedRevision:current.document.revision,executionId:'policy-refused',command:{type:'restore-cut',entryId:entry.id,range:{startFrame:0,endFrame:99}}});
  expect(response.status).toBe(400);expect(await state()).toEqual(current);expect(await disk()).toBe(bytes);
});
