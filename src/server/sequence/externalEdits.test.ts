import {afterEach,expect,it,vi} from 'vitest';

// unreadable が真を返す場所の情報の読み取り（lstatSync）を EIO で失敗させる。existsSync は本物と同じく false を返す。
const fsControl=vi.hoisted(()=>({unreadable:undefined as ((path:string)=>boolean)|undefined}));
vi.mock('node:fs',async original=>{
 const actual=await original<typeof import('node:fs')>();
 const eio=(path:unknown)=>fsControl.unreadable?.(String(path))===true;
 const lstatSync=((...args:Parameters<typeof actual.lstatSync>)=>{
  if(eio(args[0]))throw Object.assign(new Error('EIO: i/o error, lstat'),{code:'EIO'});return actual.lstatSync(...args);}) as typeof actual.lstatSync;
 const existsSync=((path:Parameters<typeof actual.existsSync>[0])=>eio(path)?false:actual.existsSync(path)) as typeof actual.existsSync;
 return {...actual,lstatSync,existsSync,default:{...actual,lstatSync,existsSync}};
});
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {SequenceStore} from './store';
import {SequenceService} from './service';
import {applyExternalEdit,listExternalEdits,observeExternalEdits} from './externalEdits';
import type {SequenceDocument} from '../../core/sequence/model';
const folders:string[]=[];
afterEach(()=>{fsControl.unreadable=undefined;for(const path of folders.splice(0))rmSync(path,{recursive:true,force:true});});
function setup(){
 const path=mkdtempSync(join(tmpdir(),'external-edit-'));folders.push(path);
 const document:SequenceDocument={schemaVersion:2,id:'case',name:'before',revision:0,fps:{num:30,den:1},resolution:{width:640,height:360},sequenceEndFrame:0,background:'#000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
 const store=new SequenceStore(path),saved=store.save({document,executionId:'initial',expectedSavedRevision:null});
 const service=new SequenceService(),session=service.open(path);
 const input={metadata:{operationId:'external-codex-1',kind:'ai',source:'外部Codex',summary:'字幕・構成を修正'},
  before:{savedRevision:saved.savedRevision,contentHash:saved.contentHash},document:{...document,name:'after',revision:1}};
 return {path,store,service,session,input};
}
it('records external AI without standby or a terminal, deduplicates retry and survives reopen',()=>{
 const h=setup();const first=applyExternalEdit(h.path,h.input,()=>h.service.assertExternalWritable(h.path));
 expect(first.status).toBe('saved');expect(applyExternalEdit(h.path,h.input,()=>{})).toEqual(first);
 expect(listExternalEdits(h.path)).toHaveLength(1);expect(new SequenceStore(h.path).load()!.document.name).toBe('after');
 expect(h.service.inspect(h.path,h.session.sessionId).externalChange?.savedRevision).toBe(1);
 expect(()=>applyExternalEdit(h.path,{...h.input,metadata:{...h.input.metadata,summary:'different'}},()=>{})).toThrow(/同じ外部操作ID/);
});
it('keeps human edits and records conflict without overwriting or claiming success',()=>{
 const h=setup();h.service.execute(h.path,{sessionId:h.session.sessionId,executionId:'human',expectedRevision:0,command:{type:'set-ducking',patch:{enabled:true}}});
 expect(applyExternalEdit(h.path,h.input,()=>h.service.assertExternalWritable(h.path)).status).toBe('conflict');
 expect(h.store.load()!.document.name).toBe('before');expect(h.service.inspect(h.path,h.session.sessionId).canUndo).toBe(true);
 expect(listExternalEdits(h.path)[0]!.status).toBe('conflict');
});
it('records unknown writes during shutdown as external, never AI, and handles same revision content changes',()=>{
 const h=setup(),raw=JSON.parse(readFileSync(h.store.file,'utf8'));raw.document.name='unknown';writeFileSync(h.store.file,JSON.stringify(raw));
 new SequenceService().open(h.path);observeExternalEdits(h.path,h.store.load()!);
 const records=listExternalEdits(h.path);expect(records).toHaveLength(1);expect(records[0]).toMatchObject({kind:'external',status:'saved'});
});
it('own editor saves do not create external history',()=>{
 const h=setup();h.service.execute(h.path,{sessionId:h.session.sessionId,executionId:'human',expectedRevision:0,command:{type:'set-ducking',patch:{enabled:true}}});
 h.service.save(h.path,{sessionId:h.session.sessionId,executionId:'save',expectedRevision:1,expectedSavedRevision:0});
 new SequenceService().open(h.path);expect(listExternalEdits(h.path)).toEqual([]);
});
it('verifies an offline AI manifest and never labels an unapplied proposal as saved',()=>{
 const h=setup(),after=h.store.save({document:h.input.document,expectedSavedRevision:0,executionId:'offline'});
 const manifest={...h.input.metadata,operationId:'offline',before:h.input.before,after:{savedRevision:after.savedRevision,contentHash:after.contentHash}};
 writeFileSync(join(h.path,'.harness/external-edit.json'),JSON.stringify(manifest));
 new SequenceService().open(h.path);
 expect(listExternalEdits(h.path)).toHaveLength(1);expect(listExternalEdits(h.path)[0]).toMatchObject({kind:'ai',status:'saved'});
 writeFileSync(join(h.path,'.harness/external-edit.json'),JSON.stringify({...manifest,operationId:'proposal',before:manifest.after,after:{savedRevision:2,contentHash:'f'.repeat(64)}}));
 expect(listExternalEdits(h.path).find(record=>record.operationId==='proposal')?.status).toBe('pending');
});

it('accepts an old development marker in the document submitted by the external-edit API',()=>{
 const h=setup();
 const note={id:'marker',text:'確認',frame:0,createdAt:'2026-11-21T00:00:00.000Z',updatedAt:'2026-11-21T00:00:00.000Z',
   status:'open' as const,version:1,resolution:'frame-only' as const,origin:'marker'};
 const request={...h.input,document:{...h.input.document,editNotes:[note]}};
 const record=applyExternalEdit(h.path,request,()=>h.service.assertExternalWritable(h.path));
 expect(record.status).toBe('saved');
 expect(applyExternalEdit(h.path,request,()=>{})).toEqual(record);
 const document=h.store.load()!.document;
 expect(document.markerNoteIds).toEqual(['marker']);
 expect(document.editNotes?.[0]).not.toHaveProperty('origin');
});
it('the first external edit on a project without history keeps the prior saved document as the starting version',async()=>{
 const {listVersions,readVersionDocument}=await import('./versions');
 const h=setup(),prior=h.store.load()!;
 expect(applyExternalEdit(h.path,h.input,()=>h.service.assertExternalWritable(h.path)).status).toBe('saved');
 const entries=listVersions(h.path);
 expect(entries.map(entry=>entry.kind)).toEqual(['ai','start']);
 expect(entries[1]!.contentHash).toBe(prior.contentHash);
 expect(readVersionDocument(h.path,entries[1]!.id).name).toBe('before');
 expect(entries[0]!.counts.other).toBeGreaterThan(0);
});

it('baseline が読めない（無い以外の失敗）時は、無いとみなして書き直さず止まり、読めるようになれば外部の変更を記録する',()=>{
 const h=setup(),baseline=join(h.path,'.harness/external-edits/baseline.json'),before=readFileSync(baseline,'utf8');
 const raw=JSON.parse(readFileSync(h.store.file,'utf8'));raw.document.name='unknown';writeFileSync(h.store.file,JSON.stringify(raw));
 fsControl.unreadable=path=>path===baseline;
 expect(()=>observeExternalEdits(h.path,h.store.load()!)).toThrow(/EIO/);
 fsControl.unreadable=undefined;
 expect(readFileSync(baseline,'utf8')).toBe(before);
 observeExternalEdits(h.path,h.store.load()!);
 expect(listExternalEdits(h.path)).toEqual([expect.objectContaining({kind:'external',status:'saved'})]);
});
