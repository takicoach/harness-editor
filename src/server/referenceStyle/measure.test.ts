import {afterAll,beforeAll,expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,realpathSync,rmSync,symlinkSync,utimesSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {StyleMeasurements} from './measure';
import {colorDistance} from './pixelColors';
import {makeReferenceVideo} from './testVideo';
import {execFileSync} from 'node:child_process';
import {resolveFfmpegBin} from '../resolveFfmpeg';

let root='',project='',video='',sha='';
beforeAll(()=>{root=mkdtempSync(join(tmpdir(),'style-measure-'));project=join(root,'case');mkdirSync(project);
  video=makeReferenceVideo(join(root,'ref.mp4'));sha=createHash('sha256').update(readFileSync(video)).digest('hex');},30_000);
afterAll(()=>rmSync(root,{recursive:true,force:true}));
const signal=new AbortController().signal;
const start=(m:StyleMeasurements,extra:object={})=>m.start({projectDir:project,path:video,expectedSha256:sha,rightsConfirmed:true,area:'bottom',...extra},signal);

it('refuses without the rights checkbox, with a changed file or an inherited area name',async()=>{
  const m=new StyleMeasurements();
  await expect(start(m,{rightsConfirmed:false})).rejects.toThrow('許可');
  await expect(start(m,{expectedSha256:'0'.repeat(64)})).rejects.toThrow('中身が');
  await expect(start(m,{area:'toString'})).rejects.toThrow('字幕のあたり');
});
it('extracts 16 candidates inside the project cache, sends only chosen frames, and deletes them after observe',async()=>{
  const m=new StyleMeasurements(),view=await start(m);
  expect(view.frames).toHaveLength(16);
  // cacheDirectory は実体のパスを返す（macOS の一時フォルダは /private の下）。
  const folder=join(realpathSync(project),'.harness','cache','style-measure',view.measureId);
  expect(existsSync(join(folder,'f0.jpg'))).toBe(true);
  await expect(m.select(view.measureId,[0,1,2,3,4,5,6])).rejects.toThrow('8〜16');
  await m.select(view.measureId,[0,1,2,3,4,5,6,7]);
  expect(existsSync(join(folder,'f8.jpg'))).toBe(false);
  expect(existsSync(join(folder,'f8.rgb'))).toBe(false);
  const listed=m.frames(view.measureId);
  expect(listed.frames.map(f=>f.path.startsWith(folder))).toEqual(Array(8).fill(true));
  expect(listed.frames[0]).toMatchObject({width:640,height:144});
  const result=await m.observe(view.measureId,{schemaVersion:'harness-style-observation/1',
    frames:listed.frames.map(f=>({index:f.index,hasCaption:true,textBox:{x:170,y:84,width:300,height:30},glyphHeight:30})),fill:{color:'#ffffff',confidence:0.9}});
  expect(result.adopted).toEqual(expect.arrayContaining(['bottomRatio','glyphHeightRatio','color']));
  const status=m.status(view.measureId);
  expect(status.phase).toBe('observed');
  expect(status.observed!.color!.source).toBe('pixels');
  expect(colorDistance(status.observed!.color!.value,'#ffff00')).toBeLessThan(40);
  expect(existsSync(folder)).toBe(false);
},30_000);
it('cancel deletes the frames and a stale folder from an earlier run is swept',async()=>{
  const m=new StyleMeasurements(),stale=join(project,'.harness','cache','style-measure','0'.repeat(32));
  mkdirSync(stale,{recursive:true});utimesSync(stale,new Date(0),new Date(0));
  const view=await start(m);
  expect(existsSync(stale)).toBe(false);
  await m.cancel(view.measureId);
  expect(existsSync(join(project,'.harness','cache','style-measure',view.measureId))).toBe(false);
  expect(()=>m.status(view.measureId)).toThrow('終わったか');
},30_000);
it('refuses a second operation while one runs, and save without a measured field keeps the measurement',async()=>{
  const m=new StyleMeasurements(),view=await start(m);
  const first=m.reshuffle(view.measureId,signal);
  await expect(m.select(view.measureId,[0,1,2,3,4,5,6,7])).rejects.toThrow('処理中');
  await first;
  await m.manual(view.measureId,{color:'#ffffff'});
  await expect(m.save(project,view.measureId,'名前',['font'])).rejects.toThrow('当てる欄');
  expect(m.status(view.measureId).phase).toBe('observed');
  await m.cancel(view.measureId);
},30_000);
it('does not sweep through a linked cache folder',async()=>{
  const other=join(root,'other-case'),outside=join(root,'outside');mkdirSync(join(other,'.harness','cache'),{recursive:true});mkdirSync(outside);
  const victim=join(outside,'1'.repeat(32));mkdirSync(victim);writeFileSync(join(victim,'keep.txt'),'x');utimesSync(victim,new Date(0),new Date(0));
  symlinkSync(outside,join(other,'.harness','cache','style-measure'));
  await expect(new StyleMeasurements().start({projectDir:other,path:video,expectedSha256:sha,rightsConfirmed:true,area:'bottom'},signal)).rejects.toThrow();
  expect(existsSync(join(victim,'keep.txt'))).toBe(true);
});
it('names a linked cache folder in plain words instead of a raw error',async()=>{
  const other=join(root,'linked-case'),outside=join(root,'linked-outside');mkdirSync(join(other,'.harness','cache'),{recursive:true});mkdirSync(outside);
  symlinkSync(outside,join(other,'.harness','cache','style-measure'));
  await expect(new StyleMeasurements().start({projectDir:other,path:video,expectedSha256:sha,rightsConfirmed:true,area:'bottom'},signal))
    .rejects.toMatchObject({code:'CACHE_LINKED',message:expect.stringContaining('リンク')});
});
it('a reshuffle that fails partway leaves no half set of frames, and choosing again works',async()=>{
  let calls=0,failAt=-1;
  const m=new StyleMeasurements({ffmpeg:()=>'ffmpeg',probe:(path,s)=>import('../scriptAlignmentApi').then(x=>x.probeStableSourceVideo(path,s)),now:()=>Date.now(),
    extractFrame:async(...args)=>{if(calls++===failAt)throw new Error('ffmpeg が止まった');return (await import('./frameExtract')).extractCropFrame(...args);}});
  const view=await start(m);
  failAt=calls+3;
  await expect(m.reshuffle(view.measureId,signal)).rejects.toThrow();
  const after=m.status(view.measureId);
  expect(after.phase).toBe('choosing');
  expect(after.frames).toEqual([]);
  const folder=join(realpathSync(project),'.harness','cache','style-measure',view.measureId);
  expect(readdirSync(folder)).toEqual([]);
  expect((await m.reshuffle(view.measureId,signal)).frames).toHaveLength(16);
  await m.cancel(view.measureId);
},60_000);
it('the review view carries the reason for each unreadable field',async()=>{
  const m=new StyleMeasurements(),view=await start(m);
  await m.select(view.measureId,[0,1,2,3,4,5,6,7]);
  const listed=m.frames(view.measureId);
  await m.observe(view.measureId,{schemaVersion:'harness-style-observation/1',
    frames:listed.frames.map(f=>({index:f.index,hasCaption:true,textBox:{x:170,y:84,width:300,height:30},glyphHeight:30})),fill:{color:'#ffffff',confidence:0.9},unreadable:['font','band']});
  expect(m.status(view.measureId).unreadableReasons).toEqual({font:'AI が読めなかった',band:'AI が読めなかった'});
  await m.cancel(view.measureId);
},30_000);
it('sweeps leftover frame folders older than 2 hours in every project of the root without following links',async()=>{
  const sweepRoot=mkdtempSync(join(tmpdir(),'style-sweep-')),outside=mkdtempSync(join(tmpdir(),'style-sweep-out-'));
  try{
    const measureDir=(name:string)=>join(sweepRoot,name,'.harness','cache','style-measure');
    mkdirSync(measureDir('a'),{recursive:true});mkdirSync(measureDir('b'),{recursive:true});
    const old=join(measureDir('a'),'0'.repeat(32)),fresh=join(measureDir('a'),'1'.repeat(32)),oldB=join(measureDir('b'),'2'.repeat(32));
    for(const dir of [old,fresh,oldB])mkdirSync(dir);
    utimesSync(old,new Date(0),new Date(0));utimesSync(oldB,new Date(0),new Date(0));
    // リンクの先（案件フォルダごと・置き場だけ）の古い物は消さない。
    const victim=join(outside,'cache-target','3'.repeat(32));mkdirSync(victim,{recursive:true});writeFileSync(join(victim,'keep.txt'),'x');utimesSync(victim,new Date(0),new Date(0));
    mkdirSync(join(sweepRoot,'c','.harness','cache'),{recursive:true});symlinkSync(join(outside,'cache-target'),measureDir('c'));
    const linkedProject=join(outside,'project');mkdirSync(join(linkedProject,'.harness','cache','style-measure','4'.repeat(32)),{recursive:true});
    utimesSync(join(linkedProject,'.harness','cache','style-measure','4'.repeat(32)),new Date(0),new Date(0));symlinkSync(linkedProject,join(sweepRoot,'d'));
    await new StyleMeasurements().sweepRoot(sweepRoot);
    expect(existsSync(old)).toBe(false);expect(existsSync(oldB)).toBe(false);expect(existsSync(fresh)).toBe(true);
    expect(existsSync(join(victim,'keep.txt'))).toBe(true);
    expect(existsSync(join(linkedProject,'.harness','cache','style-measure','4'.repeat(32)))).toBe(true);
  }finally{rmSync(sweepRoot,{recursive:true,force:true});rmSync(outside,{recursive:true,force:true});}
});
it('reshuffle re-checks the reference file: a touched but identical file is used, a replaced file is refused and the measurement ends',async()=>{
  const copy=join(root,'ref-copy.mp4');writeFileSync(copy,readFileSync(video));
  const m=new StyleMeasurements(),view=await m.start({projectDir:project,path:copy,expectedSha256:sha,rightsConfirmed:true,area:'bottom'},signal);
  utimesSync(copy,new Date(),new Date(Date.now()+5_000));
  expect((await m.reshuffle(view.measureId,signal)).frames).toHaveLength(16);
  writeFileSync(copy,Buffer.concat([readFileSync(video),Buffer.from('changed')]));
  await expect(m.reshuffle(view.measureId,signal)).rejects.toMatchObject({code:'SOURCE_CHANGED',message:expect.stringContaining('変わりました')});
  expect(()=>m.status(view.measureId)).toThrow('終わったか');
  expect(existsSync(join(realpathSync(project),'.harness','cache','style-measure',view.measureId))).toBe(false);
},60_000);
const realDeps=(extractFrame?:NonNullable<ConstructorParameters<typeof StyleMeasurements>[0]>['extractFrame'])=>({ffmpeg:()=>'ffmpeg',
  probe:(path:string,s:AbortSignal)=>import('../scriptAlignmentApi').then(x=>x.probeStableSourceVideo(path,s)),now:()=>Date.now(),...(extractFrame?{extractFrame}:{})});
it('the first extraction also re-checks the file afterwards: a file replaced meanwhile ends the measurement',async()=>{
  const copy=join(root,'ref-start.mp4');writeFileSync(copy,readFileSync(video));
  let calls=0;
  const m=new StyleMeasurements(realDeps(async(...args)=>{if(calls++===2)writeFileSync(copy,Buffer.concat([readFileSync(video),Buffer.from('x')]));return (await import('./frameExtract')).extractCropFrame(...args);}));
  await expect(m.start({projectDir:project,path:copy,expectedSha256:sha,rightsConfirmed:true,area:'bottom'},signal)).rejects.toMatchObject({code:'SOURCE_CHANGED'});
  const base=join(realpathSync(project),'.harness','cache','style-measure');
  expect(readdirSync(base).filter(name=>/^[0-9a-f]{32}$/.test(name)&&readdirSync(join(base,name)).length)).toEqual([]);
},60_000);
function shortVideo(name:string,videoSeconds:number):{path:string;sha:string}{
  const ffmpeg=resolveFfmpegBin();if(!ffmpeg.ok)throw new Error('ffmpeg が要ります');
  const path=join(root,name);
  execFileSync(ffmpeg.bin,['-v','error','-f','lavfi','-i',`color=c=0x6e6e6e:s=320x180:r=10:d=${videoSeconds}`,'-f','lavfi','-i','sine=f=330:d=1.5',
    '-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-y',path]);
  return {path,sha:createHash('sha256').update(readFileSync(path)).digest('hex')};
}
it('skips a candidate time after the last real frame instead of discarding every frame',async()=>{
  const clip=shortVideo('short.mp4',1),asked:number[]=[],empty:number[]=[];
  const m=new StyleMeasurements(realDeps(async(...args)=>{asked.push(args[2]);
    try{return await (await import('./frameExtract')).extractCropFrame(...args);}catch(error){empty.push(args[2]);throw error;}}));
  const view=await m.start({projectDir:project,path:clip.path,expectedSha256:clip.sha,rightsConfirmed:true,area:'bottom'},signal);
  expect(view.frames.length).toBeGreaterThanOrEqual(8);
  // 最後のコマ（0.9 秒）より後の時刻は、切り出す前に外している（ffmpeg の失敗の文言に頼らない）。
  expect(asked.every(t=>t<=0.9)).toBe(true);
  expect(empty).toEqual([]);
  expect(view.frames.every(f=>f.width===320&&f.height===72)).toBe(true);
  await m.cancel(view.measureId);
},60_000);
it('says plainly when too few frames could be cut out',async()=>{
  const {StyleMeasureError}=await import('./errors');
  let calls=0;
  const m=new StyleMeasurements(realDeps(async(...args)=>{if(calls++>=5)throw new StyleMeasureError('FRAME_EMPTY','この時刻にはコマがありませんでした');return (await import('./frameExtract')).extractCropFrame(...args);}));
  await expect(start(m)).rejects.toMatchObject({code:'TOO_FEW_FRAMES',message:expect.stringContaining('8 枚')});
},60_000);
it('spreads candidates over the real video, not the container: 3 s of picture with 60 s of audio in MKV',async()=>{
  const ffmpeg=resolveFfmpegBin();if(!ffmpeg.ok)throw new Error('ffmpeg が要ります');
  const path=join(root,'short-video-long-audio.mkv');
  execFileSync(ffmpeg.bin,['-v','error','-f','lavfi','-i','color=c=0x6e6e6e:s=320x180:r=10:d=3','-f','lavfi','-i','sine=f=330:d=60',
    '-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-y',path]);
  const asked:number[]=[];
  const m=new StyleMeasurements(realDeps(async(...args)=>{asked.push(args[2]);return (await import('./frameExtract')).extractCropFrame(...args);}));
  const view=await m.start({projectDir:project,path,expectedSha256:createHash('sha256').update(readFileSync(path)).digest('hex'),rightsConfirmed:true,area:'bottom'},signal);
  expect(view.frames.length).toBeGreaterThanOrEqual(8);
  expect(asked.every(t=>t<=2.9+1e-3)).toBe(true);
  await m.cancel(view.measureId);
},60_000);
it('cancel stops a running extraction (its signal aborts) and removes the folder only after it has ended',async()=>{
  let block=false,seen:AbortSignal|null=null,ended=false;
  const m=new StyleMeasurements(realDeps(async(...args)=>{
    if(!block)return (await import('./frameExtract')).extractCropFrame(...args);
    const s=args[5];seen=s;
    await new Promise<void>(resolve=>{if(s.aborted)resolve();else s.addEventListener('abort',()=>resolve(),{once:true});});
    await new Promise(resolve=>setTimeout(resolve,50));ended=true;throw s.reason??new Error('aborted');
  }));
  const view=await start(m);block=true;
  const running=m.reshuffle(view.measureId,signal).catch(error=>error);
  await vi.waitFor(()=>expect(seen).not.toBeNull());
  await m.cancel(view.measureId);
  expect(seen!.aborted).toBe(true);
  expect(ended).toBe(true);
  expect(existsSync(join(realpathSync(project),'.harness','cache','style-measure',view.measureId))).toBe(false);
  expect(await running).toBeInstanceOf(Error);
},60_000);
