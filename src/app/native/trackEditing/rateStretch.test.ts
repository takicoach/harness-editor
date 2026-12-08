import { expect, it } from 'vitest';
import { rational as r } from '../../../core/sequence/time';
import { labDocument, throughServer, withV2 } from './__fixtures__/lab';
import { planRateStretch } from './rateStretch';

it.each([['end','a-v',600,0,600],['start','b-v',1800,1800,600]] as const)(
  'stretches the %s edge of a linked pair with the other edge stationary', (edge,id,frame,startFrame,durationFrames)=>{
    const doc=labDocument(),operation=planRateStretch(doc,id,edge,frame,new Set());
    const run=throughServer(doc,operation),group=doc.clips.find(clip=>clip.id===id)!.linkGroupId;
    expect(run.after.clips.filter(clip=>clip.linkGroupId===group)).toMatchObject([
      {startFrame,durationFrames,content:{rate:r(2),sourceIn:r(0)}},
      {startFrame,durationFrames,content:{rate:r(2),sourceIn:r(0)}},
    ]);
    expect(run.restoredByOneUndo).toBe(true);
  });

it('can move the head left and rejects a timed overlap, a locked partner and a rate beyond the range',()=>{
  const doc=withV2(labDocument()),plan=planRateStretch(doc,'overlay','start',0,new Set());
  expect(throughServer(doc,plan).after.clips.find(clip=>clip.id==='overlay')).toMatchObject({startFrame:0,durationFrames:700,content:{rate:r(6,7)}});
  expect(()=>planRateStretch(doc,'a-v','end',1300,new Set())).toThrow();
  expect(()=>planRateStretch(doc,'a-v','end',500,new Set(['a1']))).toThrow();
  expect(()=>planRateStretch(doc,'a-v','end',1,new Set())).toThrow();
});
