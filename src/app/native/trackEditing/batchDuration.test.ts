import {describe, expect, it} from 'vitest';
import {labDocument, layout, throughServer, withV2} from './__fixtures__/lab';
import {planBatchDuration} from './batchDuration';
import {applySequenceCommand} from '../../../core/sequence/commands';
import {clipEnd,sourceTimeAt} from '../../../core/sequence/model';
import {rational as r} from '../../../core/sequence/time';

describe('選択したクリップの長さを揃える', () => {
  it('別々の映像とリンクした音を同じ長さにし、開始位置を守って一度で元に戻す', () => {
    const doc = withV2(labDocument());
    const command = planBatchDuration(doc, ['a-v', 'a-a', 'b-v', 'overlay'], 300, new Set());
    const {after, restoredByOneUndo} = throughServer(doc, command!);
    expect(layout(after, 'v1')).toEqual([[0, 300, 0], [1200, 1500, 0]]);
    expect(layout(after, 'a1')).toEqual(layout(after, 'v1'));
    expect(layout(after, 'v2')).toEqual([[100, 400, 0]]);
    expect(restoredByOneUndo).toBe(true);
  });

  it('相手がロックされている場合と、隣や素材の終端を越える場合は全件を拒否する', () => {
    const doc = withV2(labDocument());
    expect(() => planBatchDuration(doc, ['a-v', 'overlay'], 300, new Set(['a1']))).toThrow(/ロック/);
    const command = planBatchDuration(doc, ['a-v', 'b-v'], 1201, new Set());
    expect(() => throughServer(doc, command!)).toThrow();
    expect(layout(doc, 'v1')).toEqual([[0, 1200, 0], [1200, 2400, 0]]);
  });

  it('既に同じ長さなら命令を送らず、無効なコマ数も受け付けない', () => {
    const doc = labDocument();
    expect(planBatchDuration(doc, ['a-v', 'b-v'], 1200, new Set())).toBeNull();
    expect(() => planBatchDuration(doc, ['a-v', 'b-v'], 0, new Set())).toThrow(/長さ/);
  });
});


const plainTrim = (doc: ReturnType<typeof labDocument>, clipId: string, frames: number) => {
  const clip = doc.clips.find(item => item.id === clipId)!;
  return throughServer(doc, {type:'trim',clipId,edge:'end',frame:clip.startFrame + frames}).after;
};

it.each([590, 630])('protects an outgoing transition while setting the clip length to %i', frames => {
  const doc=withV2(labDocument());
  doc.transitions.push({id:'out-fade',kind:'fadeBlack',edge:'out',trackId:'v2',outClipId:'overlay',startFrame:670,durationFrames:30});
  if (frames<600) expect(()=>plainTrim(doc,'overlay',frames)).toThrow(/転換/);
  else expect(plainTrim(doc,'overlay',frames).transitions).toEqual(doc.transitions);
  expect(()=>planBatchDuration(doc,['overlay','a-v'],frames,new Set())).toThrow(/転換/);
});

it.each([1150, 1240])('protects a scene fade at the edited join when setting the length to %i', frames => {
  const base=withV2(labDocument());
  for (const stream of base.assets.find(a=>a.id==='clipA')!.streams) stream.duration=r(50);
  const doc=throughServer(base,{type:'set-scene-fades',targets:[{kind:'join',trackId:'v1',outClipId:'a-v',inClipId:'b-v'}],
    change:{enabled:true,durationFrames:30}}).after;
  const fade=doc.clips.find(c=>c.content.kind==='scene-fade')!;
  if (frames<1200) expect(plainTrim(doc,'a-v',frames).clips.find(c=>c.id===fade.id)).toEqual(fade);
  else expect(()=>plainTrim(doc,'a-v',frames)).toThrow(/重なっ/);
  expect(()=>planBatchDuration(doc,['a-v','overlay'],frames,new Set())).toThrow(/場面フェード/);
});

it.each([550, 650])('keeps the registered speed and source-based caption in sync when setting the length to %i', frames => {
  const doc=withV2(labDocument());
  for (const clip of doc.clips.slice(0,2)) clip.durationFrames=600;
  doc.tracks.push({id:'captions',name:'字幕',kind:'visual',enabled:true});
  doc.clips.push({id:'caption',trackId:'captions',name:'字幕',startFrame:540,durationFrames:60,
    clock:{offset:r(0),rate:r(1),duration:r(60)},content:{kind:'telop',data:{text:'字幕'}},
    anchor:{kind:'source',role:'speech',sourceAssetId:'clipA',clipOccurrenceId:'a-a',sourceStart:r(18),sourceEnd:r(20)}});
  const registered=applySequenceCommand(doc,{type:'register-native-speed',groupId:'main',mainClipIds:['a-v','b-v'],
    mainAudioBindings:[{audioClipId:'a-a',providerId:'a-v'},{audioClipId:'b-a',providerId:'b-v'}]});
  const expected=plainTrim(registered,'a-v',frames);
  const command=planBatchDuration(registered,['a-v','overlay'],frames,new Set())!;
  const {after,restoredByOneUndo}=throughServer(registered,command);
  const audio=after.clips.find(c=>c.id==='a-a')!,caption=after.clips.find(c=>c.id==='caption')!;
  expect(after.clips.find(c=>c.id==='a-v')).toEqual(expected.clips.find(c=>c.id==='a-v'));
  expect(caption).toEqual(expected.clips.find(c=>c.id==='caption'));
  expect(clipEnd(caption)).toBe(Math.min(frames,600));
  expect(caption.anchor).toMatchObject({clipOccurrenceId:audio.id,sourceEnd:sourceTimeAt(audio,clipEnd(caption),after.fps)});
  expect(restoredByOneUndo).toBe(true);
});


it('refuses to move the sequence end past its scene fade and keeps an unrelated head fade editable',()=>{
  const base=withV2(labDocument());
  for (const stream of base.assets.find(a=>a.id==='clipB')!.streams) stream.duration=r(50);
  const doc=throughServer(base,{type:'set-scene-fades',targets:[{kind:'tail'}],change:{enabled:true,durationFrames:30}}).after;
  const fade=doc.clips.find(c=>c.content.kind==='scene-fade')!;
  const grown=plainTrim(doc,'b-v',1240);
  expect(grown.sequenceEndFrame).toBe(2440);
  expect(grown.clips.find(c=>c.id===fade.id)).toEqual(fade);
  expect(()=>planBatchDuration(doc,['b-v','overlay'],1240,new Set())).toThrow(/場面フェード/);

  const head=throughServer(base,{type:'set-scene-fades',targets:[{kind:'head'}],change:{enabled:true,durationFrames:30}}).after;
  const {after}=throughServer(head,planBatchDuration(head,['a-v','overlay'],580,new Set())!);
  expect(after.clips.find(c=>c.content.kind==='scene-fade')).toEqual(head.clips.find(c=>c.content.kind==='scene-fade'));
});
