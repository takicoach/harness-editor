// ファイルを開く・読む処理の見張り（2026-10-06: 起動後に読み取りが open() で固まり、どのパスかが記録に無かった）。
// 書き手の無い FIFO は O_RDONLY の open が戻らない。試験の終わりに書き手を開いて止まった open を解放する（解放しないとプロセスが終了時に止まる）。
import {afterEach,expect,it,vi} from 'vitest';
import {execFileSync} from 'node:child_process';
import {constants} from 'node:fs';
import {mkdtemp,open,rm,writeFile} from 'node:fs/promises';
import {homedir,tmpdir} from 'node:os';
import {join,win32} from 'node:path';
import {FS_REPORT_MS,UnresponsiveFileError,fileLocationLabel,fsWatchTesting,volumeOf,volumeStalled,watchedFs} from './fsWatch';

const roots:string[]=[],fifos:string[]=[];
afterEach(async()=>{
  vi.restoreAllMocks();fsWatchTesting.reportMs=FS_REPORT_MS;
  for(const fifo of fifos.splice(0))await release(fifo);
  await vi.waitFor(()=>expect(fsWatchTesting.pending()).toEqual([]));
  for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});
});
async function fifo(){const root=await mkdtemp(join(tmpdir(),'harness-fs-watch-'));roots.push(root);const path=join(root,'clip.mp4');execFileSync('/usr/bin/mkfifo',[path]);fifos.push(path);return path;}
/** 止まった読み手がいれば書き手を開いて解放する（読み手がいなければ ENXIO で何もしない）。 */
async function release(fifo:string){try{const writer=await open(fifo,constants.O_WRONLY|constants.O_NONBLOCK);await writer.close();}catch(e){if((e as NodeJS.ErrnoException).code!=='ENXIO')throw e;}}
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));

it.skipIf(process.platform==='win32')('logs the path and the wait once when opening does not return, and once more when it finally returns',async()=>{
  const path=await fifo(),warn=vi.spyOn(console,'warn').mockImplementation(()=>undefined);fsWatchTesting.reportMs=50;
  const opening=watchedFs('open',path,()=>open(path,'r'));
  await sleep(250);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(String(warn.mock.calls[0]![0])).toMatch(/^\[sme\] /);expect(warn.mock.calls[0]!.join(' ')).toContain(path);expect(warn.mock.calls[0]!.join(' ')).toMatch(/秒/);
  expect(fsWatchTesting.pending()).toMatchObject([{operation:'open',path}]);
  const writer=await open(fifos.pop()!,'w');const handle=await opening;await handle.close();await writer.close();
  expect(warn).toHaveBeenCalledTimes(2);expect(warn.mock.calls[1]!.join(' ')).toContain(path);expect(warn.mock.calls[1]!.join(' ')).toContain('戻りました');
});
it('does not log a call that returns in time',async()=>{
  const root=await mkdtemp(join(tmpdir(),'harness-fs-watch-'));roots.push(root);const path=join(root,'ok.txt');await writeFile(path,'x');
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>undefined);fsWatchTesting.reportMs=50;
  const handle=await watchedFs('open',path,()=>open(path,'r'));await handle.close();await sleep(100);
  expect(warn).not.toHaveBeenCalled();expect(fsWatchTesting.pending()).toEqual([]);
});
it.skipIf(process.platform==='win32')('stops waiting at the limit, closes what opens late, and does not issue the same stuck call again',async()=>{
  const path=await fifo();vi.spyOn(console,'warn').mockImplementation(()=>undefined);
  const disposed=vi.fn(async(handle:Awaited<ReturnType<typeof open>>)=>handle.close());
  const started=Date.now();
  await expect(watchedFs('open',path,()=>open(path,'r'),{limitMs:150,dispose:disposed})).rejects.toBeInstanceOf(UnresponsiveFileError);
  expect(Date.now()-started).toBeLessThan(1000);
  // 止まった open はまだ戻っていない。同じパスを開き直さずにすぐ断る（作業用スレッドを積み重ねて使い切らない）。
  const again=vi.fn(()=>open(path,'r'));
  await expect(watchedFs('open',path,again,{limitMs:150})).rejects.toMatchObject({code:'ETIMEDOUT',path,operation:'open'});
  expect(again).not.toHaveBeenCalled();expect(fsWatchTesting.pending()).toHaveLength(1);
  const writer=await open(fifos.pop()!,'w');
  await vi.waitFor(()=>expect(disposed).toHaveBeenCalledTimes(1));await writer.close();
  expect(fsWatchTesting.pending()).toEqual([]);
});
it('names the place without exposing the whole path',()=>{
  expect(fileLocationLabel('/Volumes/SDCARD/DCIM/100/clip.mp4')).toBe('ドライブ「SDCARD」');
  expect(fileLocationLabel(join(homedir(),'Desktop','clip.mp4'))).toBe('ホームの「Desktop」');
  expect(fileLocationLabel('/var/folders/x/clip.mp4')).toBe('このMacのディスク');
});
it('treats each drive under /Volumes as its own place and everything else as the startup disk',()=>{
  expect(volumeOf('/Volumes/NAS/案件/clip.mp4','darwin')).toBe('/Volumes/NAS');
  expect(volumeOf('/Volumes/NAS','darwin')).toBe('/Volumes/NAS');
  expect(volumeOf('/Volumes/NAS 2/clip.mp4','darwin')).toBe('/Volumes/NAS 2');
  expect(volumeOf('/Users/x/Movies/clip.mp4','darwin')).toBe('/');
  expect(volumeOf('/var/folders/x/clip.mp4','darwin')).toBe('/');
});
it('Windows のドライブと UNC 共有を、大小文字・区切り・長いパスの接頭辞によらず数える',()=>{
  const drive=volumeOf(win32.join('C:/','Media','first.wav'),'win32');
  expect(drive).toBe('c:\\');
  expect(volumeOf('c:/other/second.png','win32')).toBe(drive);
  expect(volumeOf(win32.toNamespacedPath('C:\\Media\\second.png'),'win32')).toBe(drive);
  const share=volumeOf(win32.join('\\\\Server\\Media','first.wav'),'win32');
  expect(share).toBe('\\\\server\\media\\');
  expect(volumeOf('//server/MEDIA/second.png','win32')).toBe(share);
  expect(volumeOf(win32.toNamespacedPath('\\\\SERVER\\media\\third.png'),'win32')).toBe(share);
  expect(volumeOf('\\\\server\\other\\second.png','win32')).not.toBe(share);
});
it('counts stuck metadata operations toward a stalled drive, but not slow reads, data writes or tree removals',async()=>{
  let answer!:()=>void;const stuck=new Promise<void>(resolve=>{answer=resolve;});
  const ask=(operation:Parameters<typeof watchedFs>[0],path:string)=>watchedFs(operation,path,()=>stuck);
  const [a,b,c]=process.platform==='win32'?['C:/','D:/','E:/'] as const:['/Volumes/A','/Volumes/B','/Volumes/C'] as const;
  const calls=[ask('readFile',join(a,'x/input.json')),ask('read',join(a,'x/clip.mp4')),ask('writeData',join(a,'x/input.json')),ask('removeTree',join(a,'x/out'))];
  try{
    await sleep(60);
    // 大きいものの読み書き・丸ごと削除は、正常でも長くかかる。同じ媒体の一覧などを断る理由にしない
    expect(volumeStalled(join(a,'y'),50)).toBe(false);
    calls.push(ask('write',join(a,'x/status.json')),ask('lstat',join(b,'x/status.json')));
    await sleep(60);
    expect(volumeStalled(join(a,'y'),50)).toBe(true);expect(volumeStalled(join(b,'y'),50)).toBe(true);
    expect(volumeStalled(join(c,'y'),50)).toBe(false);expect(volumeStalled(join(a,'y'),5000)).toBe(false);
  }finally{answer();await Promise.all(calls);}
});

it('remembers a timed-out call even if its timer fires before the wall clock reaches the limit',async()=>{
  const filename='/Volumes/Stalled/clip.mp4';
  vi.spyOn(Date,'now').mockReturnValue(1_000);
  let answer!:()=>void;
  const stuck=new Promise<void>(resolve=>{answer=resolve;});
  const next=vi.fn(async()=>undefined);
  try{
    await expect(watchedFs('lstat',filename,()=>stuck,{limitMs:10})).rejects.toBeInstanceOf(UnresponsiveFileError);
    expect(volumeStalled(filename,10)).toBe(true);
    expect(volumeStalled(filename,11)).toBe(false);
    await expect(watchedFs('lstat',filename,next,{limitMs:10})).rejects.toBeInstanceOf(UnresponsiveFileError);
    expect(next).not.toHaveBeenCalled();
  }finally{answer();}
});
