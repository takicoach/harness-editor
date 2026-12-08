import { expect, it, vi } from 'vitest';
import { clipMenuSelection, expandEditGroups, planClipCopies, planOverwriteClipCopies, planOverwriteMove } from './clipTransfers';
import { parseSequence, serializeSequence } from '../../../core/sequence/validate';
import { labDocument, layout, throughServer, withV2 } from './__fixtures__/lab';

it('uses compound actions only for exactly the complete compound selection',()=>{
  const doc=withV2(labDocument()),target=doc.clips.find(clip=>clip.id==='a-v')!;
  target.editGroupId='compound:pair';
  doc.clips.find(clip=>clip.id==='overlay')!.editGroupId=target.editGroupId;
  const forSelection=(selected:string[])=>clipMenuSelection(doc,target,selected,[]);
  expect(forSelection(['a-v','b-v'])).toEqual({ids:['a-v','b-v'],compound:[]});
  expect(forSelection(['a-v','overlay','b-v'])).toEqual({ids:['a-v','b-v','overlay'],compound:[]});
  expect(forSelection(['a-v'])).toEqual({ids:['a-v'],compound:[]});
  expect(forSelection(['a-v','overlay']).compound.map(item=>item.id)).toEqual(['a-v','overlay']);
});

it('rejects a copy before frame zero with a notice before allocating IDs', () => {
  const document = labDocument();
  const source = { ...document.clips[0]!, durationFrames: 20 };
  const newId = vi.fn(() => 'copy');
  expect(planClipCopies(document, [source], -30, new Set(), newId)).toEqual({
    notice: '先頭より前には配置できません。先頭以降の位置を選んでください。',
  });
  expect(newId).not.toHaveBeenCalled();
});

it('overwrites the interior of another clip on paste and undoes the whole edit in one step', () => {
  const doc=labDocument(), source={...doc.clips.find(clip=>clip.id==='b-v')!,durationFrames:300};
  const plan=planOverwriteClipCopies(doc,[source],300,new Set(),()=> 'new-copy');
  if ('notice' in plan) throw new Error(plan.notice);
  const run=throughServer(doc,plan.command);
  expect(layout(run.after,'v1')).toEqual([[0,300,0],[300,600,0],[600,1200,600],[1200,2400,0]]);
  expect(layout(run.after,'a1')).toEqual(layout(doc,'a1'));
  expect(run.restoredByOneUndo).toBe(true);
  expect(planOverwriteClipCopies(doc,[source],300,new Set(['v1']),()=> 'new-copy')).toHaveProperty('notice');
});

it('moves into an occupied track without moving the later section of its clipped victim', () => {
  const doc=withV2(labDocument());
  const plan=planOverwriteMove(doc,{type:'move',clipIds:['overlay'],trackId:'v1',deltaFrames:100},new Set());
  if (!plan || 'notice' in plan) throw new Error('移動を計画できません');
  const run=throughServer(doc,plan.command);
  expect(layout(run.after,'v1')).toEqual([[0,200,0],[200,800,0],[800,1200,800],[1200,2400,0]]);
  expect(layout(run.after,'v2')).toEqual([]);
  expect(run.restoredByOneUndo).toBe(true);
});
it('ungroups the last surviving member when an overwrite fully removes its partner',()=>{
  const doc=withV2(labDocument());
  doc.clips.find(clip=>clip.id==='a-v')!.editGroupId='group';
  doc.clips.find(clip=>clip.id==='overlay')!.editGroupId='group';
  const source=doc.clips.find(clip=>clip.id==='b-v')!;
  const result=planOverwriteClipCopies(doc,[source],0,new Set(),()=> 'replacement');
  if('notice' in result)throw new Error(result.notice);
  const run=throughServer(doc,result.command);
  expect(run.after.clips.find(clip=>clip.id==='a-v')).toBeUndefined();
  expect(run.after.clips.find(clip=>clip.id==='overlay')?.editGroupId).toBeUndefined();
  expect(run.restoredByOneUndo).toBe(true);
});

it('overwrites and retains the single group member on a locked track',()=>{
  const doc=withV2(labDocument());
  doc.clips.find(clip=>clip.id==='a-v')!.editGroupId='group';
  const locked=doc.clips.find(clip=>clip.id==='overlay')!;
  locked.editGroupId='group';
  const source=doc.clips.find(clip=>clip.id==='b-v')!;
  const result=planOverwriteClipCopies(doc,[source],0,new Set(['v2']),()=> 'replacement');
  if('notice' in result)throw new Error(result.notice);
  const run=throughServer(doc,result.command);
  expect(run.after.clips.find(clip=>clip.id==='a-v')).toBeUndefined();
  expect(run.after.clips.find(clip=>clip.id==='overlay')).toEqual(locked);
  expect(run.restoredByOneUndo).toBe(true);
  const reloaded=parseSequence(serializeSequence(run.after));
  expect(expandEditGroups(reloaded,['overlay','replacement'])).toEqual(['overlay','replacement']);
  const split=throughServer(reloaded,{type:'split',frame:locked.startFrame+1,clipIds:['overlay'],linked:false});
  const pieces=split.after.clips.filter(clip=>clip.trackId==='v2');
  expect(pieces).toHaveLength(2);
  expect(pieces.every(clip=>clip.editGroupId===undefined)).toBe(true);
  expect(split.restoredByOneUndo).toBe(true);
});

