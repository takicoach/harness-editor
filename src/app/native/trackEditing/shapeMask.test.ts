import {expect,it} from 'vitest';
import {labDocument,throughServer} from './__fixtures__/lab';
import {planShapeMask} from './shapeMask';

it.each(['rect','ellipse'] as const)('applies a %s mask from a drawing and preserves the rest of the edit',kind=>{
  const doc=labDocument(),shape={kind,x1:.75,y1:.8,x2:.25,y2:.2} as const;
  const run=throughServer(doc,planShapeMask(doc,'a-v',shape));
  const mask=run.after.clips.find(clip=>clip.id==='a-v')?.visual?.mask;
  expect(mask).toMatchObject({kind,x:.25,y:.2,width:.5,feather:0});
  expect(mask?.height).toBeCloseTo(.6);
  expect(run.after.clips.find(clip=>clip.id==='a-v')?.content).toEqual(doc.clips.find(clip=>clip.id==='a-v')?.content);
  expect(run.restoredByOneUndo).toBe(true);
  expect(()=>planShapeMask(doc,'a-a',shape)).toThrow();
});
