import { expect, it, vi } from 'vitest';
import { mkdirSync, renameSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile, mkdir, symlink, readdir, rename, statfs } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { SequenceExports } from './exports';
import type { SequenceDocument } from '../../core/sequence/model';
import type { SequenceSessionState } from './service';
import type { ExportRunInput } from './exportRunner';
import { findBusyJobs } from '../projectBusy';
import { SequenceStore } from './store';
import { resolveProjectSteps } from '../projectSteps';
import {digest,exportDirectory,persistExport,readExportRecord} from './exportRecords';
import { HttpError } from '../http';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, statfs: vi.fn(actual.statfs) };
});

// Lifecycle fixture only. Real codec/frame/audio verification lives in export.e2e.test.ts.
async function complete(input:ExportRunInput) {
  await writeFile(join(input.directory,'output.mp4'),Buffer.from('verified-output-fixture'));
  await writeFile(join(input.directory,'verification.json'),JSON.stringify({revision:input.status.revision,contentHash:input.status.contentHash,settings:input.settings,outputResolution:input.status.outputResolution}));
}

function state(): SequenceSessionState {
  const doc:SequenceDocument = {schemaVersion:2,id:'export',name:'書き出し',revision:3,fps:{num:30,den:1},resolution:{width:320,height:180},sequenceEndFrame:30,background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
  return {sessionId:'session',document:doc,savedRevision:3,savedContentHash:'saved',dirty:false,canUndo:false,canRedo:false};
}

it('runs saved snapshots in queue order, skips cancelled entries and continues after a failure', async () => {
  const directory=await mkdtemp(join(tmpdir(),'native-export-queue-'));
  const current=state();
  const started:string[]=[];
  let unblockFirst!:()=>void;
  const firstActive=new Promise<void>(resolve=>{unblockFirst=resolve;});
  const jobs=new SequenceExports(async input=>{
    const id=input.status.executionId!;
    started.push(id);
    if(id==='first')await firstActive;
    if(id==='failed')throw new Error('映像を読み込めません');
    expect(input.plan.document.background).toBe('#000000');
    await complete(input);
  });
  const start=(executionId:string,queue?:true)=>jobs.start(directory,'case','unused',
    {sessionId:'session',expectedRevision:3,executionId,...(queue?{queue}:{})},()=>current);
  try {
    const first=await start('first');
    const failed=await start('failed',true);
    const skip=await start('skip',true);
    const last=await start('last',true);
    expect(started).toEqual(['first']);
    expect(readExportRecord(directory,last.id).status.phase).toBe('queued');
    expect((await start('last',true)).id).toBe(last.id);
    expect(jobs.cancel(directory,skip.id).phase).toBe('cancelled');
    jobs.cancel(directory,first.id);
    current.document.background='#ffffff';
    unblockFirst();
    await vi.waitFor(()=>expect(jobs.job(directory,last.id).status.phase).toBe('complete'));
    expect(started).toEqual(['first','failed','last']);
    expect(jobs.list(directory).find(job=>job.id===failed.id)).toMatchObject({phase:'failed',error:'映像を読み込めません'});
    expect(jobs.list(directory).find(job=>job.id===first.id)?.phase).toBe('cancelled');
    expect(jobs.list(directory).find(job=>job.id===skip.id)?.phase).toBe('cancelled');
    expect(await readFile(await jobs.download(directory,last.id),'utf8')).toBe('verified-output-fixture');
  } finally {
    unblockFirst();
    await jobs.stopAll();
    await rm(directory,{recursive:true,force:true});
  }
});

it('reports admission contention, fails after a bounded wait, and runs the next queued export', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'native-export-admission-wait-'));
  const current = state(), runner = vi.fn(complete);
  const jobs = new SequenceExports(runner);
  const start = (executionId: string, admit?: () => void) => jobs.start(directory, 'case', 'unused',
    { sessionId: 'session', expectedRevision: 3, executionId, queue: true }, () => current, admit);
  try {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const waiting = await start('contended', () => { throw new HttpError(429, '処理が混み合っています'); });
    const next = await start('next');
    await Promise.resolve();
    expect(jobs.job(directory, waiting.id).status).toMatchObject({ phase: 'queued', notice: expect.stringContaining('処理が混み合っています') });
    expect(runner).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 10 * 60_000);
    await vi.advanceTimersByTimeAsync(500);
    expect(readExportRecord(directory, waiting.id).status).toMatchObject({ phase: 'failed', error: expect.stringContaining('待ち時間') });
    await jobs.job(directory, next.id).completion;
    expect(readExportRecord(directory, next.id).status.phase).toBe('complete');
    expect(runner).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
    await jobs.stopAll();
    await rm(directory, { recursive: true, force: true });
  }
});

it('surfaces a queued cancellation whose record cannot be written and resumes once it can', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'native-export-queue-storage-'));
  const current = state(), runner = vi.fn(complete), jobs = new SequenceExports(runner);
  let busy = true;
  const start = (executionId: string) => jobs.start(directory, 'case', 'unused',
    { sessionId: 'session', expectedRevision: 3, executionId, queue: true }, () => current,
    () => { if (busy) throw new HttpError(429, '処理が混み合っています'); });
  const cancelled = await start('cancelled'), next = await start('next');
  const record = join(exportDirectory(directory, cancelled.id), 'manifest.json'), backup = record + '.before-test';
  try {
    // Keep the first operation out of the runner while replacing one manifest path with a directory.
    renameSync(record, backup);
    mkdirSync(record);
    expect(jobs.cancel(directory, cancelled.id)).toMatchObject({ phase: 'queued', notice: expect.stringContaining('記録を保存できません') });
    expect(runner).not.toHaveBeenCalled();
    await rm(record, { recursive: true, force: true });
    await rename(backup, record);
    busy = false;
    await vi.waitFor(() => expect(jobs.job(directory, next.id).status.phase).toBe('complete'), { timeout: 3_000 });
    expect(readExportRecord(directory, cancelled.id).status.phase).toBe('cancelled');
    expect(runner).toHaveBeenCalledOnce();
  } finally {
    await rm(record, { recursive: true, force: true }).catch(() => {});
    await rename(backup, record).catch(() => {});
    await jobs.stopAll();
    await rm(directory, { recursive: true, force: true });
  }
});

it('cleans failed export scratch files before the next item advances', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'native-export-failed-scratch-'));
  const current = state();
  const jobs = new SequenceExports(async input => {
    await Promise.all(['audio.f32le', 'output.partial.mp4', 'frame-0.png'].map(name => writeFile(join(input.directory, name), 'scratch')));
    throw new Error('生成に失敗しました');
  });
  try {
    const job = jobs.start(directory, 'case', 'unused', { sessionId: 'session', expectedRevision: 3, executionId: 'scratch' }, () => current);
    await jobs.job(directory, job.id).completion;
    expect(readExportRecord(directory, job.id).status).toMatchObject({ phase: 'failed', error: '生成に失敗しました' });
    expect(await readdir(exportDirectory(directory, job.id))).toEqual(['input.json', 'manifest.json']);
  } finally {
    await jobs.stopAll();
    await rm(directory, { recursive: true, force: true });
  }
});

it('refuses to enqueue a saved snapshot without space for its files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'native-export-queue-no-space-'));
  const current = state(), runner = vi.fn(complete), jobs = new SequenceExports(runner);
  try {
    vi.mocked(statfs).mockResolvedValueOnce({ bavail: 1, bsize: 4096 } as Awaited<ReturnType<typeof statfs>>);
    await expect(jobs.start(directory, 'case', 'unused', { sessionId: 'session', expectedRevision: 3, executionId: 'no-space', queue: true }, () => current))
      .rejects.toThrow('ディスクの空きが足りません');
    expect(await readdir(join(directory,'.harness','exports'))).toEqual([]);
    expect(runner).not.toHaveBeenCalled();
  } finally {
    await jobs.stopAll();
    await rm(directory, { recursive: true, force: true });
  }
});
it('checks space asynchronously and does not reject a volume that reports zero available blocks', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'native-export-queue-unknown-space-'));
  const current=state(),jobs=new SequenceExports(complete);
  let resolveSpace!: (value: Awaited<ReturnType<typeof statfs>>) => void;
  vi.mocked(statfs).mockReturnValueOnce(new Promise(resolve=>{resolveSpace=resolve;}));
  try {
    const job = jobs.start(directory,'case','unused',{sessionId:'session',expectedRevision:3,executionId:'unknown-space',queue:true},()=>current);
    expect(jobs.lookup(directory,'unknown-space')).toBeUndefined();
    resolveSpace({bavail:0,bsize:4096} as Awaited<ReturnType<typeof statfs>>);
    const result=await job;
    expect(result.phase).toBe('queued');
    expect(jobs.lookup(directory,'unknown-space')?.id).toBe(result.id);
  } finally {
    resolveSpace({bavail:0,bsize:4096} as Awaited<ReturnType<typeof statfs>>);
    vi.mocked(statfs).mockReset();
    vi.mocked(statfs).mockImplementation((await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).statfs);
    await jobs.stopAll();
    await rm(directory,{recursive:true,force:true});
  }
});
it('freezes selected export settings and rejects replay with a different quality or resolution',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-settings-'));let release!:()=>void;
  const barrier=new Promise<void>(resolve=>{release=resolve;}),inputs:ExportRunInput[]=[];
  const jobs=new SequenceExports(async input=>{inputs.push(input);await barrier;await complete(input);});
  const current=state();current.document.resolution={width:2160,height:3840};
  const request={sessionId:'session',expectedRevision:3,executionId:'settings',settings:{resolution:'1080p' as const,quality:'standard' as const}};
  try{
    const submitted=structuredClone(request),started=jobs.start(directory,'case','http://127.0.0.1',submitted,()=>current);
    Object.assign(submitted.settings,{quality:'light'});
    expect(started).toMatchObject({settings:{resolution:'1080p',quality:'standard'},outputResolution:{width:1080,height:1920}});
    expect(inputs[0]!.plan.document.resolution).toEqual({width:2160,height:3840});
    expect(inputs[0]!.settings).toEqual({resolution:'1080p',quality:'standard'});
    current.document.resolution={width:640,height:360};
    expect(()=>jobs.start(directory,'case','http://127.0.0.1',{...request,settings:{resolution:'1080p',quality:'light'}},()=>current)).toThrow(/異なる要求/);
    expect(()=>jobs.start(directory,'case','http://127.0.0.1',{...request,settings:{resolution:'full',quality:'standard'}},()=>current)).toThrow(/異なる要求/);
    release();await jobs.job(directory,started.id).completion;
    expect(readExportRecord(directory,started.id)).toMatchObject({version:2,request,status:{phase:'complete'}});
    const restored=new SequenceExports(()=>{throw new Error('same request must not render again');});
    expect(restored.start(directory,'case','unused',request,()=>{throw new Error('must not read changed session');})).toMatchObject({id:started.id,outputResolution:{width:1080,height:1920}});
    expect(inputs).toHaveLength(1);
  }finally{release();await rm(directory,{recursive:true,force:true});}
});
it('replays and downloads a pre-settings v1 history record with its original full/high defaults',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-v1-')),jobs=new SequenceExports(complete),request={sessionId:'session',expectedRevision:3,executionId:'v1'};
  try{
    const started=jobs.start(directory,'case','unused',request,state);await jobs.job(directory,started.id).completion;
    const path=join(directory,'.harness/exports',started.id,'manifest.json'),envelope=JSON.parse(await readFile(path,'utf8'));
    envelope.record.version=1;delete envelope.record.request.settings;delete envelope.record.status.settings;delete envelope.record.status.outputResolution;
    envelope.hash=digest(JSON.stringify(envelope.record));await writeFile(path,JSON.stringify(envelope));
    const restored=new SequenceExports(()=>{throw new Error('legacy record must not render again');});
    expect(restored.start(directory,'case','unused',request,()=>{throw new Error('no session needed');})).toMatchObject({id:started.id,phase:'complete'});
    expect(restored.start(directory,'case','unused',{...request,settings:{resolution:'full',quality:'high'}},state).id).toBe(started.id);
    expect(()=>restored.start(directory,'case','unused',{...request,settings:{resolution:'720p',quality:'light'}},state)).toThrow(/異なる要求/);
    expect(await readFile(await restored.download(directory,started.id),'utf8')).toBe('verified-output-fixture');
    expect(readExportRecord(directory,started.id).version).toBe(1);
  }finally{await rm(directory,{recursive:true,force:true});}
});
it('does not publish output whose verification reports different settings',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-settings-proof-'));
  const jobs=new SequenceExports(async input=>{await complete(input);await writeFile(join(input.directory,'verification.json'),JSON.stringify({revision:input.status.revision,contentHash:input.status.contentHash,settings:{resolution:'full',quality:'light'},outputResolution:input.status.outputResolution}));});
  try{
    const started=jobs.start(directory,'case','unused',{sessionId:'session',expectedRevision:3,executionId:'proof'},state);await jobs.job(directory,started.id).completion;
    expect(jobs.job(directory,started.id).status).toMatchObject({phase:'failed',error:'書き出しの検証結果と設定が一致しません'});
    await expect(jobs.download(directory,started.id)).rejects.toThrow(/完了/);
  }finally{await rm(directory,{recursive:true,force:true});}
});
it('checks persisted settings against the output proof again after restart',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-settings-tamper-')),jobs=new SequenceExports(complete);
  try{
    const started=jobs.start(directory,'case','unused',{sessionId:'session',expectedRevision:3,executionId:'tamper'},state);await jobs.job(directory,started.id).completion;
    const path=join(directory,'.harness/exports',started.id,'manifest.json'),envelope=JSON.parse(await readFile(path,'utf8'));
    envelope.record.request.settings.quality='light';envelope.record.status.settings.quality='light';envelope.hash=digest(JSON.stringify(envelope.record));await writeFile(path,JSON.stringify(envelope));
    await expect(new SequenceExports().download(directory,started.id)).rejects.toThrow(/設定/);
  }finally{await rm(directory,{recursive:true,force:true});}
});
it('refuses the canvas engine below the full resolution before any record or rendering, with the reason',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-canvas-refused-')),inputs:ExportRunInput[]=[];
  const jobs=new SequenceExports(async input=>{inputs.push(input);await complete(input);});
  try{
    let thrown:unknown;
    try{jobs.start(directory,'case','unused',{sessionId:'session',expectedRevision:3,executionId:'canvas-1080p',settings:{resolution:'1080p',quality:'high',engine:'canvas'}},state);}catch(error){thrown=error;}
    expect(thrown).toMatchObject({name:'HttpError',status:400,message:'速い書き出しは解像度「そのまま」の時だけ使えます'});
    expect(inputs).toHaveLength(0);expect(jobs.list(directory)).toEqual([]);
  }finally{await rm(directory,{recursive:true,force:true});}
});
it.skipIf(process.platform!=='darwin'||process.arch!=='arm64')('refuses the canvas engine past the H.264 limits before any record or rendering, with the reason',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-canvas-level-')),inputs:ExportRunInput[]=[];
  const jobs=new SequenceExports(async input=>{inputs.push(input);await complete(input);}),current=state();
  // Beyond level 6.2 (exportCanvasSupport.avcCodec).
  current.document.resolution={width:8192,height:8192};current.document.fps={num:60,den:1};
  try{
    let thrown:unknown;
    try{jobs.start(directory,'case','unused',{sessionId:'session',expectedRevision:3,executionId:'canvas-level',settings:{resolution:'full',quality:'high',engine:'canvas'}},()=>current);}catch(error){thrown=error;}
    expect(thrown).toMatchObject({name:'HttpError',status:400,message:'この案件の大きさとコマ速度は、速い書き出しでは扱えません（H.264 の上限を超えます）'});
    expect(inputs).toHaveLength(0);expect(jobs.list(directory)).toEqual([]);
    // The screenshot path has no such limit.
    const started=jobs.start(directory,'case','unused',{sessionId:'session',expectedRevision:3,executionId:'capture-level',settings:{resolution:'full',quality:'high'}},()=>current);
    await jobs.job(directory,started.id).completion;expect(jobs.job(directory,started.id).status.phase).toBe('complete');
  }finally{
    // A start that was wrongly accepted is still writing its record; let it end so the assertion, not the removal, reports.
    await Promise.allSettled(jobs.list(directory).map(job=>jobs.job(directory,job.id).completion));
    await rm(directory,{recursive:true,force:true});
  }
});
it.skipIf(process.platform!=='darwin'||process.arch!=='arm64')('freezes the canvas engine in the record and its proof, and treats a request naming the other engine as a different one, but one naming none as the same',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-canvas-'));const inputs:ExportRunInput[]=[];
  const jobs=new SequenceExports(async input=>{inputs.push(input);await complete(input);});
  const request={sessionId:'session',expectedRevision:3,executionId:'canvas',settings:{resolution:'full' as const,quality:'high' as const,engine:'canvas' as const}};
  try{
    const started=jobs.start(directory,'case','unused',request,state);await jobs.job(directory,started.id).completion;
    expect(inputs[0]!.settings).toEqual({resolution:'full',quality:'high',engine:'canvas'});
    expect(readExportRecord(directory,started.id)).toMatchObject({version:2,request,status:{phase:'complete',settings:{engine:'canvas'}}});
    const restored=new SequenceExports(()=>{throw new Error('same request must not render again');});
    expect(restored.start(directory,'case','unused',request,()=>{throw new Error('must not read the session');}).id).toBe(started.id);
    expect(()=>restored.start(directory,'case','unused',{...request,settings:{resolution:'full',quality:'high',engine:'screenshot'}},state)).toThrow(/異なる要求/);
    // Not naming an engine is the default, whichever engine it chose when the export was admitted.
    expect(restored.start(directory,'case','unused',{...request,settings:{resolution:'full',quality:'high'}},()=>{throw new Error('must not read the session');}).id).toBe(started.id);
    expect(await readFile(await restored.download(directory,started.id),'utf8')).toBe('verified-output-fixture');
  }finally{await rm(directory,{recursive:true,force:true});}
});
it.skipIf(process.platform!=='darwin'||process.arch!=='arm64')('uses the canvas engine by default at the full resolution, and records it',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-default-canvas-')),inputs:ExportRunInput[]=[];
  const jobs=new SequenceExports(async input=>{inputs.push(input);await complete(input);});
  try{
    const started=jobs.start(directory,'case','unused',{sessionId:'session',expectedRevision:3,executionId:'default-fast'},state);await jobs.job(directory,started.id).completion;
    expect(inputs[0]!.settings).toEqual({resolution:'full',quality:'high',engine:'canvas'});
    expect(readExportRecord(directory,started.id)).toMatchObject({status:{phase:'complete',settings:{resolution:'full',quality:'high',engine:'canvas'}}});
  }finally{await rm(directory,{recursive:true,force:true});}
});
it('falls back to the screenshot path without stopping when the default cannot use canvas, and honors a named screenshot engine; a named canvas engine still refuses',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-default-fallback-')),inputs:ExportRunInput[]=[];
  const jobs=new SequenceExports(async input=>{inputs.push(input);await complete(input);});
  try{
    const scaled=jobs.start(directory,'case','unused',{sessionId:'session',expectedRevision:3,executionId:'default-720p',settings:{resolution:'720p',quality:'high'}},state);await jobs.job(directory,scaled.id).completion;
    expect(inputs[0]!.settings).toEqual({resolution:'720p',quality:'high'});
    const named=jobs.start(directory,'case','unused',{sessionId:'session',expectedRevision:3,executionId:'named-old',settings:{resolution:'full',quality:'high',engine:'screenshot'}},state);await jobs.job(directory,named.id).completion;
    expect(inputs[1]!.settings).toEqual({resolution:'full',quality:'high'});
    expect(readExportRecord(directory,named.id)).toMatchObject({status:{settings:{resolution:'full',quality:'high'}}});
    expect(JSON.stringify(readExportRecord(directory,named.id)).includes('screenshot')).toBe(false);
    expect(()=>jobs.start(directory,'case','unused',{sessionId:'session',expectedRevision:3,executionId:'named-canvas-720p',settings:{resolution:'720p',quality:'high',engine:'canvas'}},state)).toThrow(/速い書き出し/);
  }finally{await rm(directory,{recursive:true,force:true});}
});
const arm64=process.platform==='darwin'&&process.arch==='arm64';
/** A canvas attempt that dies while drawing, leaving what a real one leaves behind. */
async function failDrawing(input:ExportRunInput,reason='boom') {
  input.status.phase='rendering';input.status.completedFrames=7;
  await writeFile(join(input.directory,'output.partial.mp4'),'partial');await writeFile(join(input.directory,'frame-0.png'),'ref');await writeFile(join(input.directory,'audio.f32le'),'pcm');
  throw new Error(reason);
}
const fallbackRequest=(executionId:string,engine?:'canvas')=>({sessionId:'session',expectedRevision:3,executionId,settings:{resolution:'full' as const,quality:'high' as const,...(engine?{engine}:{})}});
it.skipIf(!arm64)('retries once on the screenshot path when the default fast engine fails while drawing, and says so',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-retry-')),seen:Array<{engine?:string;left:string[];completed:number}>=[];
  const jobs=new SequenceExports(async input=>{
    seen.push({engine:input.settings?.engine,left:(await readdir(input.directory)).filter(name=>/partial|frame-|audio/.test(name)),completed:input.status.completedFrames});
    if(input.settings?.engine==='canvas')await failDrawing(input);
    await complete(input);
  });
  try{
    const started=jobs.start(directory,'case','unused',fallbackRequest('retry'),state);await jobs.job(directory,started.id).completion;
    expect(seen.map(item=>item.engine)).toEqual(['canvas',undefined]);
    expect(seen[1]).toMatchObject({left:[],completed:0});
    const record=readExportRecord(directory,started.id);
    expect(record).toMatchObject({status:{phase:'complete',settings:{resolution:'full',quality:'high'},notice:'速い方式で書き出せなかったので、今までの方式で書き出しました。'}});
    expect(JSON.stringify(record).includes('canvas')).toBe(false);
    expect(await readFile(await jobs.download(directory,started.id),'utf8')).toBe('verified-output-fixture');
    // Same executionId, no engine named: still the same request after the retry rewrote the record.
    expect(new SequenceExports(()=>{throw new Error('no render');}).start(directory,'case','unused',fallbackRequest('retry'),state)).toMatchObject({id:started.id,phase:'complete'});
  }finally{await rm(directory,{recursive:true,force:true});}
});
it.skipIf(!arm64)('does not retry a named canvas engine that fails',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-named-fail-')),calls:string[]=[];
  const jobs=new SequenceExports(async input=>{calls.push(String(input.settings?.engine));await failDrawing(input);});
  try{
    const started=jobs.start(directory,'case','unused',fallbackRequest('named-fail','canvas'),state);await jobs.job(directory,started.id).completion;
    expect(calls).toEqual(['canvas']);expect(jobs.job(directory,started.id).status).toMatchObject({phase:'failed',error:'boom',settings:{engine:'canvas'}});
    expect(jobs.job(directory,started.id).status.notice).toBeUndefined();
  }finally{await rm(directory,{recursive:true,force:true});}
});
it.skipIf(!arm64)('does not retry a default fast export that a person cancelled',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-cancel-')),calls:string[]=[];let started!:()=>void;const running=new Promise<void>(resolve=>{started=resolve;});
  const jobs=new SequenceExports(async input=>{
    calls.push(String(input.settings?.engine));input.status.phase='rendering';started();
    await new Promise<void>(resolve=>input.signal.addEventListener('abort',()=>resolve(),{once:true}));throw new Error('stopped');
  });
  try{
    const job=jobs.start(directory,'case','unused',fallbackRequest('cancel'),state);await running;jobs.cancel(directory,job.id);await jobs.job(directory,job.id).completion;
    expect(calls).toEqual(['canvas']);expect(jobs.job(directory,job.id).status.phase).toBe('cancelled');
  }finally{await rm(directory,{recursive:true,force:true});}
});
it.skipIf(!arm64)('does not retry a failure before drawing (preparation is shared by both engines)',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-prepare-fail-')),calls:string[]=[];
  const jobs=new SequenceExports(async input=>{calls.push(String(input.settings?.engine));input.status.phase='audio';throw new Error('素材がありません');});
  try{
    const started=jobs.start(directory,'case','unused',fallbackRequest('prepare-fail'),state);await jobs.job(directory,started.id).completion;
    expect(calls).toEqual(['canvas']);expect(jobs.job(directory,started.id).status).toMatchObject({phase:'failed',error:'素材がありません'});
  }finally{await rm(directory,{recursive:true,force:true});}
});
it.skipIf(!arm64)('retries only once: a failing retry ends as failed',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-retry-fails-')),calls:string[]=[];
  const jobs=new SequenceExports(async input=>{calls.push(String(input.settings?.engine));await failDrawing(input,input.settings?.engine==='canvas'?'fast':'old');});
  try{
    const started=jobs.start(directory,'case','unused',fallbackRequest('retry-fails'),state);await jobs.job(directory,started.id).completion;
    expect(calls).toEqual(['canvas','undefined']);
    expect(jobs.job(directory,started.id).status).toMatchObject({phase:'failed',error:'old'});
    expect(readExportRecord(directory,started.id).status.settings).toEqual({resolution:'full',quality:'high'});
    // A notice that says "exported with the old method" must not sit on a record that exported nothing.
    expect(jobs.job(directory,started.id).status.notice).toBeUndefined();
    expect(readExportRecord(directory,started.id).status.notice).toBeUndefined();
  }finally{await rm(directory,{recursive:true,force:true});}
});
it.skipIf(!arm64)('leaves no fallback notice when a person cancels during the retry',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-retry-cancel-')),calls:string[]=[];let started!:()=>void;const retrying=new Promise<void>(resolve=>{started=resolve;});
  const jobs=new SequenceExports(async input=>{
    calls.push(String(input.settings?.engine));
    if(input.settings?.engine==='canvas')await failDrawing(input);
    input.status.phase='rendering';started();
    await new Promise<void>(resolve=>input.signal.addEventListener('abort',()=>resolve(),{once:true}));throw new Error('stopped');
  });
  try{
    const job=jobs.start(directory,'case','unused',fallbackRequest('retry-cancel'),state);await retrying;jobs.cancel(directory,job.id);await jobs.job(directory,job.id).completion;
    expect(calls).toEqual(['canvas','undefined']);expect(jobs.job(directory,job.id).status.phase).toBe('cancelled');
    expect(jobs.job(directory,job.id).status.notice).toBeUndefined();expect(readExportRecord(directory,job.id).status.notice).toBeUndefined();
  }finally{await rm(directory,{recursive:true,force:true});}
});
it('preserves odd-size full rejection while permitting an even scaled output',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-odd-size-')),jobs=new SequenceExports(complete),current=state();current.document.resolution={width:853,height:481};
  const request={sessionId:'session',expectedRevision:3,executionId:'odd'};
  try{
    expect(()=>jobs.start(directory,'case','unused',request,()=>current)).toThrow(/偶数/);
    const started=jobs.start(directory,'case','unused',{...request,settings:{resolution:'720p',quality:'standard'}},()=>current);
    await jobs.job(directory,started.id).completion;expect(jobs.job(directory,started.id).status).toMatchObject({phase:'complete',outputResolution:{width:568,height:320}});
  }finally{await rm(directory,{recursive:true,force:true});}
});
it('pins saved input and replays a job id without restarting or reading later edits',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-job-')); let release!:()=>void, calls=0;
  const barrier=new Promise<void>(resolve=>{release=resolve;});
  const jobs=new SequenceExports(async input=>{calls++;await barrier;expect(input.plan.document.name).toBe('書き出し');await complete(input);}), current=state();
  const request={sessionId:'session',expectedRevision:3,executionId:'start'};
  try {
    new SequenceStore(directory).save({document:current.document,executionId:'save-before-export',expectedSavedRevision:null});
    const started=jobs.start(directory,'case','http://127.0.0.1',request,()=>current);
    current.document.name='書き出し開始後の変更';current.document.revision++;
    expect(jobs.start(directory,'case','http://127.0.0.1',request,()=>{throw new Error('再送で編集版を再読しない');}).id).toBe(started.id);
    expect(()=>jobs.start(directory,'case','http://127.0.0.1',{...request,expectedRevision:4},()=>current)).toThrow(/異なる要求/);
    release();await jobs.job(directory,started.id).completion;
    expect(calls).toBe(1);expect(jobs.job(directory,started.id).status.phase).toBe('complete');
    const saved=JSON.parse(await readFile(join(directory,'.harness/exports',started.id,'input.json'),'utf8'));
    expect(saved.name).toBe('書き出し');expect(saved.revision).toBe(3);
    const restarted=new SequenceExports(()=>{throw new Error('二重に書き出さない');});
    expect(restarted.start(directory,'case','http://127.0.0.1',request,()=>{throw new Error('新しいセッションは不要');},()=>{throw new Error('再送は新規枠を消費しない');})).toMatchObject({id:started.id,phase:'complete'});
    expect(restarted.lookup(directory,'start')).toMatchObject({id:started.id,phase:'complete'});
    expect(await readFile(await restarted.download(directory,started.id),'utf8')).toBe('verified-output-fixture');
    expect(jobs.activeCount()).toBe(0);expect(jobs.get('case')).toBeUndefined();
    expect(resolveProjectSteps(directory).rendered).toBe(true);
    expect(()=>restarted.start(directory,'case','http://127.0.0.1',{...request,sessionId:'different'},()=>state())).toThrow(/異なる要求/);
  } finally {release();await rm(directory,{recursive:true,force:true});}
});
it('rejects unsaved/empty input and records cancellation instead of a completed download',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-cancel-'));
  const jobs=new SequenceExports(async input=>{input.signal.throwIfAborted();await new Promise<void>((_,reject)=>input.signal.addEventListener('abort',()=>reject(new Error('中止')),{once:true}));}),current=state();
  const request={sessionId:'session',expectedRevision:3,executionId:'cancel'};
  try {
    current.dirty=true;expect(()=>jobs.start(directory,'case','http://127.0.0.1',request,()=>current)).toThrow(/保存/);
    current.dirty=false;current.document.sequenceEndFrame=0;expect(()=>jobs.start(directory,'case','http://127.0.0.1',request,()=>current)).toThrow(/出力する内容/);
    current.document.sequenceEndFrame=30;const started=jobs.start(directory,'case','http://127.0.0.1',request,()=>current);
    expect(findBusyJobs('case',{nativeRender:jobs},directory)).toEqual(['nativeRender']);
    jobs.killAll();await jobs.job(directory,started.id).completion;
    expect(jobs.job(directory,started.id).status).toMatchObject({phase:'cancelled'});expect(jobs.job(directory,started.id).status.downloadUrl).toBeUndefined();
    expect(findBusyJobs('case',{nativeRender:jobs},directory)).toEqual([]);
  } finally {await rm(directory,{recursive:true,force:true});}
});
it('does not encode when admission or durable input storage fails',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-storage-')),runner=vi.fn(complete),jobs=new SequenceExports(runner);
  const request={sessionId:'session',expectedRevision:3,executionId:'storage'};
  try {
    expect(()=>jobs.start(directory,'case','http://127.0.0.1',request,state,()=>{throw new Error('heavy busy');})).toThrow('heavy busy');
    await mkdir(join(directory,'.harness'));await writeFile(join(directory,'.harness/exports'),'not a directory');
    expect(()=>jobs.start(directory,'case','http://127.0.0.1',request,state)).toThrow(/保存先/);
    expect(runner).not.toHaveBeenCalled();
  }finally{await rm(directory,{recursive:true,force:true});}
});
it.each(['input','verification','output','symlink','manifest'] as const)('rejects changed %s after completion and restart',async kind=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-integrity-')),jobs=new SequenceExports(complete);
  try {
    const job=jobs.start(directory,'case','http://127.0.0.1',{sessionId:'session',expectedRevision:3,executionId:'integrity'},state);
    await jobs.job(directory,job.id).completion;const path=join(directory,'.harness/exports',job.id);
    await jobs.download(directory,job.id); // Also exercise cache invalidation after a successful read.
    if(kind==='input') {const doc=JSON.parse(await readFile(join(path,'input.json'),'utf8'));doc.name='changed';await writeFile(join(path,'input.json'),JSON.stringify(doc));}
    if(kind==='verification')await writeFile(join(path,'verification.json'),'{}');
    if(kind==='output')await writeFile(join(path,'output.mp4'),'changed-output-fixture');
    if(kind==='manifest'){const data=JSON.parse(await readFile(join(path,'manifest.json'),'utf8'));data.record.status.phase='failed';await writeFile(join(path,'manifest.json'),JSON.stringify(data));}
    if(kind==='symlink'){await writeFile(join(directory,'foreign.mp4'),'verified-output-fixture');await rm(join(path,'output.mp4'));await symlink(join(directory,'foreign.mp4'),join(path,'output.mp4'));}
    await expect(new SequenceExports().download(directory,job.id)).rejects.toThrow(/変更|不正/);
  }finally{await rm(directory,{recursive:true,force:true});}
});
it('pages completed and failed history without retaining live work',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-history-')),jobs=new SequenceExports(async input=>{
    if(input.status.executionId==='failure')throw new Error('encoder failed');await complete(input);
  });
  try {
    for(const executionId of ['first','second','failure']){
      const job=jobs.start(directory,'case','http://127.0.0.1',{sessionId:'session',expectedRevision:3,executionId},state);await jobs.job(directory,job.id).completion;
    }
    const recovered=new SequenceExports(),first=recovered.page(directory,0,2),next=recovered.page(directory,first.nextOffset!,2);
    expect(first.total).toBe(3);expect(first.jobs).toHaveLength(2);expect(next.jobs).toHaveLength(1);expect(next.nextOffset).toBeNull();
    expect(new Set([...first.jobs,...next.jobs].map(job=>job.id)).size).toBe(3);
    expect(recovered.lookup(directory,'failure')).toMatchObject({phase:'failed',error:'encoder failed'});expect(recovered.lookup(directory,'missing')).toBeUndefined();
    expect(()=>recovered.page(directory,-1)).toThrow(/範囲/);expect(()=>recovered.page(directory,0,101)).toThrow(/範囲/);
    expect(jobs.activeCount()).toBe(0);
  }finally{await rm(directory,{recursive:true,force:true});}
});
it('protects another live server and records interruption only after its actual process exits',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-process-'));
  const source=`import {SequenceExports} from ${JSON.stringify(pathToFileURL(resolve('src/server/sequence/exports.ts')).href)};
    import {writeFileSync} from 'node:fs';import {join} from 'node:path';
    const jobs=new SequenceExports(async input=>{input.status.phase='rendering';input.progress();await new Promise(()=>{});});
    const job=jobs.start(${JSON.stringify(directory)},'case','http://127.0.0.1',{sessionId:'session',expectedRevision:3,executionId:'process'},()=>(${JSON.stringify(state())}));
    const folder=jobs.job(${JSON.stringify(directory)},job.id).directory;
    writeFileSync(join(folder,'audio.f32le'),'partial');writeFileSync(join(folder,'output.partial.mp4'),'partial');
    setInterval(()=>{},1000);process.send(job);`;
  const child=spawn(process.execPath,['--import','tsx','--input-type=module','-e',source],{stdio:['ignore','ignore','pipe','ipc']});
  let stderr='';child.stderr!.on('data',chunk=>{stderr+=chunk;});const closed=once(child,'close');
  try {
    const message=await Promise.race([once(child,'message'),closed.then(()=>{throw new Error(stderr||'child exited before ready');})]);
    const id=(message[0] as {id:string}).id,restarted=new SequenceExports();
    expect(restarted.lookup(directory,'process')).toMatchObject({phase:'rendering'});
    expect(findBusyJobs('case',{nativeRender:restarted},directory)).toEqual(['nativeRender']);
    expect(()=>restarted.cancel(directory,id)).toThrow(/別のサーバー/);
    expect(()=>restarted.start(directory,'case','http://127.0.0.1',{sessionId:'session',expectedRevision:3,executionId:'other'},state)).toThrow(/進行中/);
    child.kill('SIGKILL');await closed;
    expect(restarted.lookup(directory,'process')).toMatchObject({phase:'failed',error:expect.stringContaining('サーバーが停止')});
    expect(new SequenceExports().lookup(directory,'process')).toMatchObject({phase:'failed'});
    const files=await readdir(join(directory,'.harness/exports',id));expect(files).not.toContain('audio.f32le');expect(files).not.toContain('output.partial.mp4');
    await expect(restarted.download(directory,id)).rejects.toThrow(/完了していません/);
    expect(findBusyJobs('case',{nativeRender:restarted},directory)).toEqual([]);
  }finally{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await closed;}await rm(directory,{recursive:true,force:true});}
},15000);
it('does not publish an output when the final record cannot be saved, and recovers after storage repair',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-final-storage-'));let calls=0;
  const jobs=new SequenceExports(async input=>{
    calls++;await complete(input);
    if(calls===1){await rm(join(input.directory,'manifest.json'));await mkdir(join(input.directory,'manifest.json'));}
  });
  const request={sessionId:'session',expectedRevision:3,executionId:'failed-record'};
  try {
    const first=jobs.start(directory,'case','http://127.0.0.1',request,state);await jobs.job(directory,first.id).completion;
    expect(jobs.job(directory,first.id).status).toMatchObject({phase:'failed',error:expect.stringContaining('記録を保存できません')});
    await expect(jobs.download(directory,first.id)).rejects.toThrow(/完了していません/);
    expect(()=>jobs.start(directory,'case','http://127.0.0.1',{...request,executionId:'next'},state)).toThrow(/記録を保存できません/);
    await rm(join(directory,'.harness/exports',first.id,'manifest.json'),{recursive:true});
    expect(jobs.list(directory)[0]!.phase).toBe('failed'); // Persists the failed result after storage recovers.
    expect(new SequenceExports().lookup(directory,request.executionId)?.phase).toBe('failed');
    expect(jobs.start(directory,'case','http://127.0.0.1',request,state).phase).toBe('failed');expect(calls).toBe(1);
    const next=jobs.start(directory,'case','http://127.0.0.1',{...request,executionId:'next'},state);await jobs.job(directory,next.id).completion;
    expect(jobs.lookup(directory,'next')?.phase).toBe('complete');
  }finally{await rm(directory,{recursive:true,force:true});}
});
it('replays an identical request accepted by another server between the first lookup and the busy check',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-accept-race-'));let release!:()=>void,acceptedId='';
  const barrier=new Promise<void>(resolve=>{release=resolve;});
  const other=new SequenceExports(async input=>{await barrier;await complete(input);}),jobs=new SequenceExports();
  const request={sessionId:'session',expectedRevision:3,executionId:'same-request'};
  const spy=vi.spyOn(jobs,'list').mockImplementationOnce(()=>[]).mockImplementationOnce(()=>{
    acceptedId=other.start(directory,'case','http://127.0.0.1',request,state).id;
    return other.list(directory);
  });
  try {
    const result=jobs.start(directory,'case','http://127.0.0.1',request,state);
    expect(result.id).toBe(acceptedId);expect(other.list(directory)).toHaveLength(1);
  }finally{spy.mockRestore();release();if(acceptedId)await other.job(directory,acceptedId).completion;await rm(directory,{recursive:true,force:true});}
});
// A crashed server's PID can be reused after a restart, by this server or by another user's process.
async function interruptedRecord(directory:string,ownerPid:number){
  const jobs=new SequenceExports(complete),job=jobs.start(directory,'case','http://127.0.0.1',{sessionId:'session',expectedRevision:3,executionId:'reused-pid'},state);
  await jobs.job(directory,job.id).completion;
  const record=readExportRecord(directory,job.id),folder=join(directory,'.harness/exports',job.id);
  record.status.phase='rendering';delete record.status.finishedAt;delete record.status.downloadUrl;delete record.output;record.ownerPid=ownerPid;persistExport(folder,record);
  await writeFile(join(folder,'output.partial.mp4'),'partial');
  return job.id;
}
it('treats its own PID on an untracked active record as an earlier server that stopped',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-own-pid-'));
  try {
    const id=await interruptedRecord(directory,process.pid),restarted=new SequenceExports(complete);
    expect(restarted.lookup(directory,'reused-pid')).toMatchObject({phase:'failed',error:expect.stringContaining('サーバーが停止')});
    expect(await readdir(join(directory,'.harness/exports',id))).not.toContain('output.partial.mp4');
    const next=restarted.start(directory,'case','http://127.0.0.1',{sessionId:'session',expectedRevision:3,executionId:'after-restart'},state);
    await restarted.job(directory,next.id).completion;expect(restarted.job(directory,next.id).status.phase).toBe('complete');
  }finally{await rm(directory,{recursive:true,force:true});}
});
it('treats an owner PID held by another user as a stopped server',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-foreign-pid-'));
  try {
    await interruptedRecord(directory,424242);
    const kill=vi.spyOn(process,'kill').mockImplementation(pid=>{if(pid===424242)throw Object.assign(new Error('kill EPERM'),{code:'EPERM'});return true;});
    try{expect(new SequenceExports().lookup(directory,'reused-pid')).toMatchObject({phase:'failed',error:expect.stringContaining('サーバーが停止')});}
    finally{kill.mockRestore();}
  }finally{await rm(directory,{recursive:true,force:true});}
});
it('keeps an export running in another instance of this process active',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-sibling-'));
  const running=new SequenceExports(input=>new Promise((_resolve,reject)=>{input.status.phase='rendering';input.progress?.();input.signal.addEventListener('abort',()=>reject(new Error('stop')),{once:true});}));
  try {
    const job=running.start(directory,'case','http://127.0.0.1',{sessionId:'session',expectedRevision:3,executionId:'sibling'},state);
    await vi.waitFor(()=>expect(readExportRecord(directory,job.id).status.phase).toBe('rendering'));
    expect(new SequenceExports().lookup(directory,'sibling')).toMatchObject({phase:'rendering'});
    running.cancel(directory,job.id);await running.job(directory,job.id).completion;
  }finally{await rm(directory,{recursive:true,force:true});}
});
it('keeps an export running under another loaded copy of this module active',async()=>{
  // A bundled dev server and a script importing the sources each load their own module copy in one process.
  const directory=await mkdtemp(join(tmpdir(),'native-export-module-copy-'));
  vi.resetModules();const copy=await import('./exports');
  const running=new copy.SequenceExports(input=>new Promise((_resolve,reject)=>{input.status.phase='rendering';input.progress?.();input.signal.addEventListener('abort',()=>reject(new Error('stop')),{once:true});}));
  try {
    const job=running.start(directory,'case','http://127.0.0.1',{sessionId:'session',expectedRevision:3,executionId:'module-copy'},state);
    await vi.waitFor(()=>expect(readExportRecord(directory,job.id).status.phase).toBe('rendering'));
    await writeFile(join(directory,'.harness/exports',job.id,'audio.f32le'),'pcm');
    expect(new SequenceExports().lookup(directory,'module-copy')).toMatchObject({phase:'rendering'});
    expect(await readdir(join(directory,'.harness/exports',job.id))).toContain('audio.f32le');
    running.cancel(directory,job.id);await running.job(directory,job.id).completion;
  }finally{await rm(directory,{recursive:true,force:true});}
});
it('keeps history, busy checks, and new exports working around one unreadable record',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-unreadable-')),broken='f'.repeat(32);
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>undefined);
  try {
    const jobs=new SequenceExports(complete),first=jobs.start(directory,'case','http://127.0.0.1',{sessionId:'session',expectedRevision:3,executionId:'healthy'},state);
    await jobs.job(directory,first.id).completion;
    await mkdir(join(directory,'.harness/exports',broken));await writeFile(join(directory,'.harness/exports',broken,'manifest.json'),'{not json');
    const fresh=new SequenceExports(complete);
    expect(fresh.page(directory)).toMatchObject({total:1,jobs:[{id:first.id,phase:'complete'}]});
    expect(fresh.get('case',directory)).toBeUndefined();
    expect(findBusyJobs('case',{nativeRender:fresh},directory)).toEqual([]);
    const next=fresh.start(directory,'case','http://127.0.0.1',{sessionId:'session',expectedRevision:3,executionId:'after-unreadable'},state);
    await fresh.job(directory,next.id).completion;expect(fresh.job(directory,next.id).status.phase).toBe('complete');
    await expect(fresh.download(directory,broken)).rejects.toThrow();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('書き出し記録'),broken,expect.anything());
  }finally{warn.mockRestore();await rm(directory,{recursive:true,force:true});}
});
// Parallel export (Codex P1): the export's own first failure is its result even when a cancel arrives
// while it cleans up; a user cancel alone stays cancelled.
it('records the first internal failure as failed, not cancelled, even if a cancel arrives during cleanup',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-failure-'));let id='';
  const {renderExportFrames}=await import('./exportParallel');
  const jobs=new SequenceExports(async input=>{
    const failure=await renderExportFrames({parallel:{workers:2,blockFrames:2},frames:8,signal:input.signal,frame:async()=>undefined,
      open:async worker=>{if(worker===1)throw new Error('描き手のブラウザが落ちました');return {surface:{capture:async()=>Buffer.alloc(1)},close:async()=>undefined};}}).catch(error=>error);
    jobs.cancel(directory,id);
    throw failure;
  });
  try{
    id=jobs.start(directory,'case','http://127.0.0.1',{sessionId:'session',expectedRevision:3,executionId:'failure'},state).id;
    await jobs.job(directory,id).completion;
    expect(jobs.job(directory,id).status).toMatchObject({phase:'failed',error:'描き手のブラウザが落ちました'});
  }finally{await rm(directory,{recursive:true,force:true});}
});
it('stopAll aborts every export and waits for it to end, but no longer than its bound',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'native-export-stop-'));
  const prompt=new SequenceExports(async input=>{await new Promise<void>((_,reject)=>input.signal.addEventListener('abort',()=>setTimeout(()=>reject(new Error('中止')),30),{once:true}));});
  try{
    const started=prompt.start(directory,'case','http://127.0.0.1',{sessionId:'session',expectedRevision:3,executionId:'stop-prompt'},state);
    expect(await prompt.stopAll(5000)).toBe(true);
    expect(prompt.job(directory,started.id).status.phase).toBe('cancelled');
  }finally{await rm(directory,{recursive:true,force:true});}
  const other=await mkdtemp(join(tmpdir(),'native-export-stop-stuck-'));let release!:()=>void;
  const stuck=new SequenceExports(()=>new Promise<void>(resolve=>{release=resolve;}));
  try{
    const started=stuck.start(other,'case','http://127.0.0.1',{sessionId:'session',expectedRevision:3,executionId:'stop-stuck'},state);
    const began=Date.now();
    expect(await stuck.stopAll(50)).toBe(false);
    expect(Date.now()-began).toBeLessThan(2000);
    release();await stuck.job(other,started.id).completion;
  }finally{release?.();await rm(other,{recursive:true,force:true});}
});
it('the dev server waits (bounded) for running exports when it closes',async()=>{
  const {smeServer}=await import('../plugin');const {sequenceExports}=await import('./exports');
  const stopAll=vi.spyOn(sequenceExports,'stopAll').mockResolvedValue(true);
  try{
    const hook=smeServer().closeBundle;
    expect(typeof hook).toBe('function');
    await (hook as unknown as ()=>Promise<void>).call({});
    expect(stopAll).toHaveBeenCalledTimes(1);
  }finally{stopAll.mockRestore();}
});
