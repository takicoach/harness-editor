import {TELOP_PACK,TELOP_PACK_CHAR_BY_CHAR_STYLE_ID} from '../telopPack/manifest';
import {afterEach,expect,it} from 'vitest';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEmptySequenceProject} from './create';
import {SequenceStore} from './store';
import {textStylePreparation} from '../../app/native/textStylePreparation';

let root='';
afterEach(async()=>{if(root)await rm(root,{recursive:true,force:true});});
it('a newly created project already has the text styles prepared',async()=>{
  root=await mkdtemp(join(await realpath(tmpdir()),'create-styles-'));
  const {id}=await createEmptySequenceProject(root,{name:'スタイル入り'});
  const loaded=new SequenceStore(join(root,id)).load()!;
  expect(textStylePreparation(loaded.document)).toBe('ready');
  const builtin=loaded.document.assets.find(asset=>asset.textStyleCatalog?.source==='builtin');
  expect(builtin?.textStyleCatalog?.entries.map(entry=>entry.id)).toEqual(TELOP_PACK.map(entry=>entry.id));
  if(TELOP_PACK_CHAR_BY_CHAR_STYLE_ID===null)expect(builtin?.textStyleCatalog?.entries.length).toBe(3);
  else expect(builtin?.textStyleCatalog?.entries.length).toBeGreaterThan(3);
  expect(loaded.document.revision).toBe(0);
  // 二重に入らない: 部品の ID は重ならず、標準の部品は 1 件だけ。
  const components=loaded.document.assets.filter(asset=>asset.kind==='component');
  expect(new Set(components.map(asset=>asset.id)).size).toBe(components.length);
  expect(components.filter(asset=>asset.textStyleCatalog?.source==='builtin')).toHaveLength(1);
},60000);
