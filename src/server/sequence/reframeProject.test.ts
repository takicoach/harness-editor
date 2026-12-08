import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,open,readFile,realpath,rm,stat,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {afterEach,expect,it,vi} from 'vitest';
import {fixture} from '../../core/sequence/fixtures';
import {createReframedProject} from './reframeProject';
import {SequenceStore} from './store';

vi.mock('node:fs/promises',async original=>{
  const actual=await original<typeof import('node:fs/promises')>();
  return {...actual,open:vi.fn(actual.open)};
});
vi.mock('./textStyles',()=>({prepareNativeTextStyleAssets:async()=>[]}));

const temporary:string[]=[];
afterEach(async()=>{
  vi.mocked(open).mockClear();
  for(const directory of temporary.splice(0))await rm(directory,{recursive:true,force:true});
});

async function setup(){
  const root=await realpath(await mkdtemp(join(tmpdir(),'harness-reframe-')));temporary.push(root);
  const source=join(root,'source'),destination=join(root,'portrait');
  const document=fixture(),bytes=['source movie bytes','still image bytes'];
  const fingerprint=(body:string)=>createHash('sha256').update(body).digest('hex');
  const files=bytes.map((body,index)=>`.harness/assets/${fingerprint(body)}.${index===0?'mp4':'png'}`);
  Object.assign(document.assets[0]!,{file:files[0],fingerprint:fingerprint(bytes[0]!)});
  document.assets.push({id:'still',kind:'image',file:files[1]!,name:'静止画',fingerprint:fingerprint(bytes[1]!),streams:[]});
  await mkdir(dirname(join(source,files[0]!)),{recursive:true});
  for(const [index,file] of files.entries())await writeFile(join(source,file),bytes[index]!);
  return {root,source,destination,document,bytes,files};
}

it('copies managed assets in document order with one exclusive destination handle per file',async()=>{
  const {root,source,destination,document,bytes,files}=await setup();
  await expect(createReframedProject(root,source,document,'portrait','9:16',new AbortController().signal)).resolves.toMatchObject({id:'portrait'});
  expect(vi.mocked(open).mock.calls.filter(([file])=>files.some(relative=>file===join(destination,relative))))
    .toEqual(files.map(file=>[join(destination,file),'wx',0o600]));
  for(const [index,file] of files.entries()){
    expect(await readFile(join(destination,file),'utf8')).toBe(bytes[index]);
    expect(await readFile(join(source,file),'utf8')).toBe(bytes[index]);
    expect(JSON.parse(await readFile(join(destination,file+'.json'),'utf8')).asset).toEqual(document.assets[index]);
  }
  expect(new SequenceStore(destination).load()?.document.resolution).toEqual({width:1080,height:1920});
});

it('removes the unpublished copy if a later source asset is unavailable',async()=>{
  const {root,source,destination,document,bytes,files}=await setup();
  await unlink(join(source,files[1]!));
  await expect(createReframedProject(root,source,document,'portrait','1:1',new AbortController().signal))
    .rejects.toThrow('素材「静止画」を複製できません');
  await expect(stat(destination)).rejects.toMatchObject({code:'ENOENT'});
  expect(await readFile(join(source,files[0]!),'utf8')).toBe(bytes[0]);
});

it('画面の初期値の名前（日本語と「・縦用」）でも作れ、案件名はそのまま・文書の ID は別に作った英数字になる',async()=>{
  const {root,source,document}=await setup();
  const name='ゴルフの案件・縦用';
  await expect(createReframedProject(root,source,document,name,'9:16',new AbortController().signal)).resolves.toMatchObject({id:name});
  const saved=new SequenceStore(join(root,name)).load()!.document;
  expect(saved.name).toBe(name);
  expect(saved.id).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
  expect(saved.id).not.toBe(document.id);
});

it('案件の中の旧形式の素材（public/ の下）も、複製先の同じ場所へ写して作り替えられる',async()=>{
  const {root,source,document}=await setup();
  const body='legacy movie bytes',file='public/legacy.mp4';
  await mkdir(dirname(join(source,file)),{recursive:true});
  await writeFile(join(source,file),body);
  document.assets.push({...document.assets[0]!,id:'legacy',file,name:'旧形式の動画',fingerprint:createHash('sha256').update(body).digest('hex')});
  await expect(createReframedProject(root,source,document,'legacy-portrait','9:16',new AbortController().signal)).resolves.toMatchObject({id:'legacy-portrait'});
  expect(await readFile(join(root,'legacy-portrait',file),'utf8')).toBe(body);
  expect(new SequenceStore(join(root,'legacy-portrait')).load()!.document.assets.map(asset=>asset.file)).toContain(file);
  await expect(stat(join(root,'legacy-portrait',file+'.json'))).rejects.toMatchObject({code:'ENOENT'});
});

it('管理領域（.harness）の中の、素材でも部品でもない場所を指す素材は写さず、422 で断って作りかけを残さない',async()=>{
  const {root,source,document}=await setup();
  const body='not an asset',file='.harness/notes.txt';
  await writeFile(join(source,file),body);
  document.assets.push({...document.assets[0]!,id:'odd',file,name:'変な場所',fingerprint:createHash('sha256').update(body).digest('hex')});
  await expect(createReframedProject(root,source,document,'odd-portrait','9:16',new AbortController().signal)).rejects.toMatchObject({status:422});
  await expect(stat(join(root,'odd-portrait'))).rejects.toMatchObject({code:'ENOENT'});
  // 大文字・小文字を区別しないディスクでは .HARNESS も同じ場所を指す
  document.assets[document.assets.length-1]={...document.assets[document.assets.length-1]!,file:'.HARNESS/notes.txt'};
  await expect(createReframedProject(root,source,document,'odd-upper','9:16',new AbortController().signal)).rejects.toMatchObject({status:422});
});
