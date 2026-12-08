import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {listReferenceStyles,readReferenceStyle,saveReferenceStyle} from './store';

const roots:string[]=[];afterEach(()=>{for(const r of roots.splice(0))rmSync(r,{recursive:true,force:true});});
const root=()=>{const r=mkdtempSync(join(tmpdir(),'style-store-'));roots.push(r);return r;};
const input={name:'Aさん風',rightsConfirmedAt:'2026-12-03T00:00:00.000Z',source:{fileName:'ref.mp4',durationSeconds:62.5,sha256:'a'.repeat(64)},
  observed:{color:{value:'#ffdc00',confidence:0.8,source:'pixels' as const,frames:8,adopt:true,reason:''}},approved:{color:'#ffdc00'},
  evidence:{method:'ai' as const,area:'bottom' as const,frames:[],fields:{},unreadable:[],notApplied:[{description:'ロゴ',frames:[0]}]}};

it('saves manifest, style and evidence with sha256 and lists them',async()=>{
  const r=root(),saved=await saveReferenceStyle(r,{...input,now:new Date('2026-12-03T10:00:00')});
  expect(saved.id).toMatch(/^s-20261203-[0-9a-f]{6}$/);
  const manifest=JSON.parse(readFileSync(join(r,'.harness','styles',saved.id,'manifest.json'),'utf8'));
  expect(Object.keys(manifest.source)).toEqual(['fileName','durationSeconds','sha256']);
  expect((await readReferenceStyle(r,saved.id)).style.approved).toEqual({color:'#ffdc00'});
  expect(await listReferenceStyles(r)).toEqual([{id:saved.id,name:'Aさん風',createdAt:saved.createdAt,approved:{color:'#ffdc00'}}]);
});
it('refuses a tampered file and hides it from the list',async()=>{
  const r=root(),saved=await saveReferenceStyle(r,input);
  writeFileSync(join(r,'.harness','styles',saved.id,'style.json'),'{"schemaVersion":"harness-style/1","observed":{},"approved":{"color":"#000000"}}');
  await expect(readReferenceStyle(r,saved.id)).rejects.toThrow('壊れているか');
  expect(await listReferenceStyles(r)).toEqual([]);
});
it('refuses a linked styles folder and a bad id',async()=>{
  const r=root(),elsewhere=root();mkdirSync(join(r,'.harness'));symlinkSync(elsewhere,join(r,'.harness','styles'));
  await expect(saveReferenceStyle(r,input)).rejects.toThrow('リンク');
  await expect(readReferenceStyle(root(),'../x')).rejects.toThrow('ID が不正');
});
it('reports a missing or unreadable file as a broken style, not a raw error',async()=>{
  const r=root(),saved=await saveReferenceStyle(r,input),dir=join(r,'.harness','styles',saved.id);
  writeFileSync(join(dir,'manifest.json'),'{not json');
  await expect(readReferenceStyle(r,saved.id)).rejects.toThrow('壊れているか');
  rmSync(join(dir,'evidence.json'));
  await expect(readReferenceStyle(r,saved.id)).rejects.toThrow('壊れているか');
});
