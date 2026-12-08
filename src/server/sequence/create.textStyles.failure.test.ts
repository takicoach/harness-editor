import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEmptySequenceProject} from './create';
import {SequenceStore} from './store';
import {textStylePreparation} from '../../app/native/textStylePreparation';

vi.mock('./textStyles',()=>({prepareNativeTextStyleAssets:async()=>{throw new Error('disk full');}}));
let root='';
afterEach(async()=>{vi.restoreAllMocks();if(root)await rm(root,{recursive:true,force:true});});
it('still creates the project, leaves it unprepared and records the failure',async()=>{
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>undefined);
  root=await mkdtemp(join(await realpath(tmpdir()),'create-styles-fail-'));
  const {id}=await createEmptySequenceProject(root,{name:'用意に失敗'});
  expect(textStylePreparation(new SequenceStore(join(root,id)).load()!.document)).toBe('needs-builtin');
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('テロップスタイル'),expect.any(Error));
});
