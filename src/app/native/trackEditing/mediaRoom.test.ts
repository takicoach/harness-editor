import { describe, expect, it } from 'vitest';
import { applySequenceCommand } from '../../../core/sequence/commands';
import { frameSeconds, rational as r } from '../../../core/sequence/time';
import { clampToMedia, mediaRoom } from './mediaRoom';
import { labDocument, throughServer } from './__fixtures__/lab';
import { planRoll, ROLL_MEDIA_NOTICE } from './rollOps';
import { planSlide } from './trackTools';

describe('素材の余白（Track 配置の B・N が素材の端で止まる）', () => {
  it('素材いっぱいのクリップに余白は無く、縮めた分だけ後ろに余白ができる（リンクした音声も同じ）', () => {
    expect(mediaRoom(labDocument(), labDocument().clips[0]!)).toEqual({ before: 0, after: 0 });
    const doc = applySequenceCommand(labDocument(), { type: 'trim', clipId: 'a-v', edge: 'end', frame: 1170 });
    expect(mediaRoom(doc, doc.clips.find(c => c.id === 'a-v')!)).toEqual({ before: 0, after: 30 });
  });
  it('B: [0,1170) の終わりを 1222 まで延ばそうとしても、素材の終わり 1200 で止まる。頭は素材の頭（コマ 0）で止まる', () => {
    const doc = applySequenceCommand(labDocument(), { type: 'trim', clipId: 'a-v', edge: 'end', frame: 1170 });
    const clip = doc.clips.find(c => c.id === 'a-v')!;
    expect(clampToMedia(doc, clip, 'end', 1222)).toBe(1200);
    expect(clampToMedia(doc, clip, 'end', 1190)).toBe(1190);
    expect(clampToMedia(doc, clip, 'start', -5)).toBe(0);
  });
  it('素材の途中から始まるクリップは、頭を前へ素材の頭のコマまで延ばせる', () => {
    const doc = applySequenceCommand(labDocument(), { type: 'split', clipIds: ['a-v'], frame: 600 });
    const right = doc.clips.find(c => c.trackId === 'v1' && c.startFrame === 600)!;
    expect(mediaRoom(doc, right)).toEqual({ before: 600, after: 0 });
    expect(clampToMedia(doc, right, 'start', 0)).toBe(0);
  });
  it('繰り返す音声: 終わり側は上限なしだが、頭側は素材の頭（コマ 0）で止まる', () => {
    const doc = applySequenceCommand(labDocument(), { type: 'split', clipIds: ['a-v'], frame: 600 });
    for (const c of doc.clips) if (c.content.kind === 'audio') c.content.loop = true;
    const right = doc.clips.find(c => c.id !== 'a-a' && c.trackId === 'a1' && c.startFrame === 600)!;
    expect(mediaRoom(doc, { ...right, linkGroupId: undefined })).toEqual({ before: 600, after: Infinity });
    expect(clampToMedia(doc, { ...right, linkGroupId: undefined }, 'start', 0)).toBe(0);
    expect(clampToMedia(doc, { ...right, linkGroupId: undefined }, 'start', -50)).toBe(0);
  });
});

const split = () => applySequenceCommand(labDocument(),{type:'split',clipIds:['a-v'],frame:600});
const rightHalf = (doc:ReturnType<typeof split>) => doc.clips.find(clip=>clip.trackId==='v1'&&clip.startFrame===600)!;

it('clamps reverse handles on the correct side and gives roll a command the server accepts',()=>{
  const splitDoc=split(), id=rightHalf(splitDoc).id;
  const doc=applySequenceCommand(splitDoc,{type:'set-media-direction',clipId:id,reverse:true});
  const clip=rightHalf(doc);
  expect(mediaRoom(doc,clip)).toEqual({before:0,after:600});
  expect(clampToMedia(doc,clip,'start',599)).toBe(600);
  expect(clampToMedia(doc,clip,'end',1230)).toBe(1230);
  expect(planRoll(doc,id,'start',599)).toEqual({notice:ROLL_MEDIA_NOTICE});
  const roll=planRoll(doc,id,'end',1230);
  if(!roll||'notice' in roll)throw new Error('逆再生の尻に余白があります');
  const result=throughServer(doc,roll.command);
  expect(result.restoredByOneUndo).toBe(true);
  expect(result.after.clips.find(item=>item.id===id)?.content).toMatchObject({sourceIn:frameSeconds(570,doc.fps),direction:'reverse'});
});

it.each([false,true])('measures ramp handles from the actual end speeds (reverse=%s)',reverse=>{
  const splitDoc=split(), id=rightHalf(splitDoc).id;
  for(const stream of splitDoc.assets[0]!.streams)stream.duration=r(45);
  const ramp=applySequenceCommand(splitDoc,{type:'set-media-ramp',clipId:id,rates:{start:r(1,2),end:r(3,2)}});
  const doc=reverse?applySequenceCommand(ramp,{type:'set-media-direction',clipId:id,reverse:true}):ramp;
  expect(mediaRoom(doc,rightHalf(doc))).toEqual(reverse?{before:100,after:1200}:{before:1200,after:100});
});

it('refuses a slide with no reverse handle and allows the same slide when there is room',()=>{
  const splitDoc=split(), id=rightHalf(splitDoc).id;
  const doc=applySequenceCommand(splitDoc,{type:'set-media-direction',clipId:'a-v',reverse:true});
  expect(planSlide(doc,id,30,new Set())).toEqual({notice:'素材の端を越えて調整できません'});
  for(const clip of doc.clips.filter(clip=>clip.id==='a-v'||clip.id==='a-a')){
    if(clip.content.kind==='video'||clip.content.kind==='audio')clip.content.sourceIn=r(20);
  }
  const slide=planSlide(doc,id,30,new Set());
  if(!slide||'notice' in slide)throw new Error('逆再生の尻に余白があります');
  expect(throughServer(doc,slide.command).after.clips.find(clip=>clip.id===id)?.startFrame).toBe(630);
});
