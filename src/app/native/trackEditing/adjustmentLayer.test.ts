import { expect, it } from 'vitest';
import { ScenePlan } from '../../../core/sequence/scenePlan';
import { parseSequence, serializeSequence } from '../../../core/sequence/validate';
import { labDocument, throughServer } from './__fixtures__/lab';
import { planAdjustmentLayer } from './adjustmentLayer';

it('inserts one editable adjustment on the top track and removes it with one Undo',()=>{
  const doc=labDocument();
  let id=0;
  const planned=planAdjustmentLayer(doc,70,()=>`adjustment-test-${++id}`);
  const result=throughServer(doc,planned.command),saved=parseSequence(serializeSequence(result.after));
  const layer=saved.clips.find(item=>item.id===planned.clipId)!;
  expect(saved.tracks.filter(track=>track.kind==='visual').at(-1)?.id).toBe(layer.trackId);
  expect(layer.content).toMatchObject({kind:'shape',adjustment:{brightness:100,saturation:100,blur:0},data:{opacity:0}});
  expect(new ScenePlan(saved).frame(69).visuals.map(visual=>visual.clip.id)).not.toContain(layer.id);
  expect(new ScenePlan(saved).frame(70).visuals.at(-1)?.clip.id).toBe(layer.id);
  expect(result.restoredByOneUndo).toBe(true);
});
