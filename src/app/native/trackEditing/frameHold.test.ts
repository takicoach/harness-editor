import { expect, it } from 'vitest';
import { ScenePlan } from '../../../core/sequence/scenePlan';
import { rational as r } from '../../../core/sequence/time';
import { parseSequence, serializeSequence } from '../../../core/sequence/validate';
import { labDocument, layout, throughServer } from './__fixtures__/lab';
import { planFrameHold } from './frameHold';

it.each([false,true])('saves the displayed frame for a whole clip or the part after a split (%s)', split=>{
  const doc=labDocument();
  const command=planFrameHold(doc,'a-v',300,split);
  const {after,restoredByOneUndo}=throughServer(doc,command);
  const saved=parseSequence(serializeSequence(after)),plan=new ScenePlan(saved);
  const at=(frame:number)=>plan.frame(frame).visuals[0]?.sourceTime;
  expect(at(100)).toEqual(split?r(10,3):r(10));
  expect(at(300)).toEqual(r(10));
  expect(at(1199)).toEqual(r(10));
  expect(at(1200)).toEqual(r(0));
  expect(layout(saved,'a1')).toEqual(layout(doc,'a1'));
  expect(saved.schemaVersion).toBe(doc.schemaVersion);
  expect(restoredByOneUndo).toBe(true);
});

it('refuses outside the selected picture and can clear a saved hold',()=>{
  const doc=labDocument();
  expect(()=>planFrameHold(doc,'a-v',1200,true)).toThrow();
  expect(()=>planFrameHold(doc,'a-a',300,false)).toThrow();
  const initial=throughServer(doc,planFrameHold(doc,'a-v',300,false)).after;
  const following=throughServer(initial,planFrameHold(initial,'a-v',null,false)).after;
  expect(new ScenePlan(following).frame(600).visuals[0]?.sourceTime).toEqual(r(20));
});

it.each([false,true])('can change an existing hold to either visible clip boundary (reverse=%s)',reverse=>{
  const doc=labDocument(), clip=doc.clips.find(item=>item.id==='a-v')!;
  if(clip.content.kind!=='video')throw new Error('映像が必要です');
  if(reverse)clip.content.direction='reverse';
  clip.content.heldSourceTime=r(10);
  for(const [edge,at] of [['in',reverse?r(1199,30):r(0)],['out',reverse?r(0):r(1199,30)]] as const){
    const edit=throughServer(doc,planFrameHold(doc,clip.id,edge,false));
    const plan=new ScenePlan(edit.after);
    expect(plan.frame(0).visuals[0]?.sourceTime).toEqual(at);
    expect(plan.frame(1199).visuals[0]?.sourceTime).toEqual(at);
    expect(layout(edit.after,'a1')).toEqual(layout(doc,'a1'));
    expect(edit.restoredByOneUndo).toBe(true);
  }
});
