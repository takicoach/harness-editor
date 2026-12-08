import { expect, it } from 'vitest';
import { applySequenceCommand } from '../../../core/sequence/commands';
import { isMediaContent } from '../../../core/sequence/model';
import { rational as r } from '../../../core/sequence/time';
import { labDocument, throughServer, withV2 } from './__fixtures__/lab';
import { planMoveToNeighborTrack, planSlide, planSlip, selectAlongTimeline } from './trackTools';

function threePairs() {
  const doc = labDocument();
  doc.sequenceEndFrame = 90;
  doc.clips = ['a','b','c'].flatMap((name,index) => doc.clips.slice(0,2).map(clip => {
    if (!isMediaContent(clip.content)) throw new Error('media fixture');
    return {...clip,id:name+'-'+clip.trackId,startFrame:index*30,durationFrames:30,
      clock:{offset:r(0),rate:r(1),duration:r(30)},linkGroupId:name,
      content:{...clip.content,sourceIn:r(1)}};
  }));
  return doc;
}

it('selects clips before or after the clicked frame, optionally only on the clicked track', () => {
  const doc = threePairs();
  expect(selectAlongTimeline(doc,38,'forward',null,new Set())).toEqual(['b-v1','b-a1','c-v1','c-a1']);
  expect(selectAlongTimeline(doc,38,'backward','v1',new Set())).toEqual(['a-v1','b-v1']);
  expect(selectAlongTimeline(doc,38,'forward',null,new Set(['a1']))).toEqual(['b-v1','c-v1']);
});

it.each([-1,1] as const)('vacates a selected destination before moving the other clip (%s)', direction=>{
  const doc=withV2(labDocument());
  doc.tracks.push({id:'v3',kind:'visual',name:'V3',enabled:true});
  if(direction===1)doc.clips.find(clip=>clip.id==='a-v')!.trackId='v3';
  const plan=planMoveToNeighborTrack(doc,['a-v','overlay'],direction,new Set());
  if(!plan || 'notice' in plan)throw new Error(plan?.notice ?? '移動を計画できません');
  const run=throughServer(doc,plan.command);
  expect(run.after.clips.find(clip=>clip.id==='a-v')?.trackId).toBe('v2');
  expect(run.after.clips.find(clip=>clip.id==='overlay')?.trackId).toBe(direction===-1?'v3':'v1');
  expect(run.restoredByOneUndo).toBe(true);
});

it('blocks an adjacent move when its unselected audio partner is locked',()=>{
  const doc=labDocument();
  doc.tracks.push({id:'v2',kind:'visual',name:'V2',enabled:true});
  expect(planMoveToNeighborTrack(doc,['a-v'],-1,new Set())).toHaveProperty('command');
  expect(planMoveToNeighborTrack(doc,['a-v'],-1,new Set(['a1']))).toEqual({notice:'鍵のあるトラックを含むため操作できません'});
});

it('slips both streams by five frames without changing their timeline position or duration', () => {
  const doc = threePairs();
  const plan = planSlip(doc,'b-v1',5,new Set());
  if (!plan || !('command' in plan)) throw new Error('expected a slip');
  const changed = applySequenceCommand(doc,plan.command);
  const pair = changed.clips.filter(clip => clip.linkGroupId === 'b');
  expect(pair.map(clip => [clip.startFrame, clip.durationFrames, isMediaContent(clip.content) && clip.content.sourceIn])).toEqual([
    [30,30,r(7,6)],[30,30,r(7,6)],
  ]);
  expect(planSlip(doc,'b-v1',5,new Set(['a1']))).toHaveProperty('notice');
  expect(planSlip(doc,'b-v1',-31,new Set())).toHaveProperty('notice');
});

it.each([-5,5])('slides linked picture and sound by %s frames, adjusting both neighbors in one batch', delta => {
  const doc = threePairs();
  const plan = planSlide(doc,'b-v1',delta,new Set());
  if (!plan || !('command' in plan)) throw new Error('expected a slide');
  const changed = applySequenceCommand(doc,plan.command);
  for (const track of ['v1','a1']) {
    const row = changed.clips.filter(clip => clip.trackId === track).sort((a,b) => a.startFrame - b.startFrame);
    expect(row.map(clip => [clip.startFrame,clip.durationFrames,clip.linkGroupId])).toEqual([
      [0,30+delta,'a'],[30+delta,30,'b'],[60+delta,30-delta,'c'],
    ]);
  }
  expect(changed.sequenceEndFrame).toBe(90);
  expect(planSlide(doc,'b-v1',delta,new Set(['a1']))).toHaveProperty('notice');
  expect(planSlide(doc,'a-v1',delta,new Set())).toHaveProperty('notice');
});

it('checks the source boundary using the effective rate of a speed-registered neighbor', () => {
  const doc = threePairs();
  for (const clip of doc.clips.filter(item => item.linkGroupId === 'a')) {
    if (isMediaContent(clip.content)) clip.content.sourceIn = r(39);
  }
  const registered = applySequenceCommand(doc,{type:'register-native-speed',groupId:'speed',
    mainClipIds:['a-v1','b-v1','c-v1'],mainAudioBindings:['a','b','c'].map(id=>({
      audioClipId:id+'-a1',providerId:id+'-v1',
    }))});
  const edited = applySequenceCommand(registered,{type:'set-native-main-speed',clipId:'a-v1',rate:r(2)});
  expect(edited.clips.find(clip=>clip.id==='a-v1')?.content).toMatchObject({rate:r(2)});
  expect(planSlide(edited,'b-v1',1,new Set())).toEqual({notice:'素材の端を越えて調整できません'});
});
