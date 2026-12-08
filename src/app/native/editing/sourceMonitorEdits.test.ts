import { expect, it } from 'vitest';
import { applySequenceCommand } from '../../../core/sequence/commands';
import { scenePlanFor } from '../../../core/sequence/scenePlan';
import { clipSpeedEdit } from '../NativeClipSpeedDialog';
import { rational as r } from '../../../core/sequence/time';
import { labDocument, withMusic, withV2 } from './__fixtures__/lab';
import { buildSourceMonitorEdit, sourcePlacementFrame } from './sourceMonitorEdits';

it('independently routes picture and sound and leaves an opted-out track out of the insert shift',()=>{
  const doc=withMusic(withV2(labDocument()));
  const range={at:300,inSeconds:r(1),outSeconds:r(2)};
  const destinations={visual:'v2',audio:'a1'} as const;
  const settings={destinations,noFollow:new Set(['a2'])};
  const targets=new Set(['v1','a2']);
  let id=0;
  const plan=buildSourceMonitorEdit(doc,doc.assets[0]!,'insert',range,targets,new Set(),()=>`routing-${++id}`,settings);
  const placed=applySequenceCommand(doc,plan.command);
  expect(placed.clips.filter(clip=>clip.id.startsWith('routing-')).map(clip=>clip.trackId)).toEqual(['v2','a1']);
  expect(placed.clips.find(clip=>clip.id==='music')).toEqual(doc.clips.find(clip=>clip.id==='music'));
  expect(()=>buildSourceMonitorEdit(doc,doc.assets[0]!,'insert',range,targets,new Set(['v2']),()=>`locked-${++id}`,settings)).toThrow(/ロック/);
  const audio={...doc.assets[0]!,id:'source-audio',streams:doc.assets[0]!.streams.filter(stream=>stream.kind==='audio')};
  doc.assets.push(audio);
  const audioPlan=buildSourceMonitorEdit(doc,audio,'overwrite',range,targets,new Set(['v2']),()=>`audio-route-${++id}`,settings);
  expect(applySequenceCommand(doc,audioPlan.command).clips.find(clip=>clip.id===audioPlan.selectId)?.trackId).toBe('a1');
});

it('matches four point edits and uses the marked source length when the two ranges differ',()=>{
  const doc=labDocument(),range={inSeconds:r(1),outSeconds:r(2),marked:true};
  const at=(outFrame:number)=>sourcePlacementFrame(doc,300,range,{inFrame:100,outFrame});
  expect(at(129)).toEqual({at:100});
  expect(at(120)).toEqual({at:100,notice:expect.stringContaining('長さが合わない')});
  expect(sourcePlacementFrame(doc,300,range,{inFrame:null,outFrame:129})).toEqual({at:100});
  expect(sourcePlacementFrame(doc,300,{...range,marked:false},{inFrame:100,outFrame:120})).toEqual({at:300});
});

it.each(['insert','overwrite'] as const)('applies a marked source range in one %s edit, keeping its picture and sound linked', mode => {
  const doc = labDocument();
  const asset = doc.assets.find(item => item.streams.some(stream => stream.kind === 'video'))!;
  let id = 0;
  const plan = buildSourceMonitorEdit(doc, asset, mode, {at:300, inSeconds:r(1,3), outSeconds:r(4,3)},
    new Set(['v1','a1']), new Set(), () => 'source-clip-' + ++id);
  const changed = applySequenceCommand(doc, plan.command);
  const placed = changed.clips.filter(clip => clip.id.startsWith('source-clip-') && clip.startFrame === 300);
  expect(placed).toHaveLength(2);
  expect(placed.map(clip => [clip.trackId,clip.durationFrames,'sourceIn' in clip.content && clip.content.sourceIn])).toEqual([
    ['v1',30,r(1,3)], ['a1',30,r(1,3)],
  ]);
  expect(placed[0]!.linkGroupId).toBeDefined();
  expect(placed[0]!.linkGroupId).toBe(placed[1]!.linkGroupId);
  expect(changed.sequenceEndFrame).toBe(doc.sequenceEndFrame + (mode === 'insert' ? 30 : 0));
  expect(changed.clips.find(clip => clip.trackId === 'v1' && clip.startFrame === 330)).toBeDefined();
});

it.each(['insert','overwrite'] as const)('places an audio-only range without looping when using %s', mode => {
  const doc = labDocument();
  const original = doc.assets[0]!;
  const audio = {...original,id:'audio-only',streams:original.streams.filter(stream => stream.kind === 'audio')};
  doc.assets.push(audio);
  let id = 0;
  const plan = buildSourceMonitorEdit(doc, audio, mode, {at:300,inSeconds:r(1),outSeconds:r(2)},
    new Set(['a1']), new Set(), () => 'source-audio-' + ++id);
  expect(applySequenceCommand(doc,plan.command).clips.find(clip => clip.id === plan.selectId)?.content).toMatchObject({
    kind:'audio',assetId:'audio-only',sourceIn:r(1),loop:false,
  });
});

it('fits both marked ranges using the same exact source rate for linked picture and audio',()=>{
  const doc=labDocument(),asset=doc.assets[0]!;
  const source={inSeconds:r(1),outSeconds:r(2),marked:true};
  const marks={inFrame:300,outFrame:319};
  const range=sourcePlacementFrame(doc,200,source,marks,'fit-overwrite');
  expect(range).toEqual({at:300,fitFrames:20});
  let id=0;
  const operation=buildSourceMonitorEdit(doc,asset,'fit-overwrite',{...source,...range},new Set(['v1','a1']),new Set(),()=>`fit-${++id}`);
  const edited=applySequenceCommand(doc,operation.command);
  const pair=edited.clips.filter(clip=>clip.id.startsWith('fit-'));
  expect(pair.map(clip=>[clip.startFrame,clip.durationFrames])).toEqual([[300,20],[300,20]]);
  expect(pair[0]?.linkGroupId).toBe(pair[1]?.linkGroupId);
  for(const clip of pair)expect(clip.content).toMatchObject({sourceIn:r(1),rate:r(3,2)});
  const targets=new Set(['v1','a1']), locks=new Set<string>();
  const plain=buildSourceMonitorEdit(doc,asset,'overwrite',{...source,at:range.at},targets,locks,()=>`plain-${++id}`);
  const placed=applySequenceCommand(doc,plain.command);
  const clip=placed.clips.find(item=>item.id===plain.selectId)!;
  const retimed=applySequenceCommand(placed,clipSpeedEdit(placed,clip,locks)!.operation(r(3,2)));
  const expected=retimed.clips.filter(clip=>clip.id.startsWith('plain-'));
  expect(pair.map(({clock,content})=>({clock,content}))).toEqual(expected.map(({clock,content})=>({clock,content})));
  for(const frame of [300,310,319]){
    const fit=scenePlanFor(edited).frame(frame).visuals.find(item=>item.clip.id===operation.selectId)!;
    const ordinary=scenePlanFor(retimed).frame(frame).visuals.find(item=>item.clip.id===plain.selectId)!;
    expect([fit.sourceTime,fit.effectFrame,fit.effectDuration]).toEqual([ordinary.sourceTime,ordinary.effectFrame,ordinary.effectDuration]);
  }

  expect(edited.sequenceEndFrame).toBe(doc.sequenceEndFrame);
  expect(()=>sourcePlacementFrame(doc,200,source,{...marks,outFrame:null},'fit-overwrite')).toThrow('両方');
  expect(()=>sourcePlacementFrame(doc,200,{...source,marked:false},marks,'fit-overwrite')).toThrow('両方');
});

it('inserts a fitted linked pair without replacing the clips to its right',()=>{
  const doc=labDocument(),asset=doc.assets[0]!;
  const source={inSeconds:r(1),outSeconds:r(2),marked:true};
  const marks={inFrame:300,outFrame:319};
  const range=sourcePlacementFrame(doc,200,source,marks,'fit-insert');
  expect(range).toEqual({at:300,fitFrames:20});
  let id=0;
  const targets=new Set(['v1','a1']);
  const plan=buildSourceMonitorEdit(doc,asset,'fit-insert',{...source,...range},targets,new Set(),()=>`fit-insert-${++id}`);
  const changed=applySequenceCommand(doc,plan.command);
  const inserted=changed.clips.filter(clip=>clip.id.startsWith('fit-insert-')&&clip.startFrame===300);
  expect(inserted).toHaveLength(2);
  expect(inserted[0]?.linkGroupId).toBe(inserted[1]?.linkGroupId);
  for(const clip of inserted)expect(clip).toMatchObject({durationFrames:20,content:{sourceIn:r(1),rate:r(3,2)}});
  expect(changed.sequenceEndFrame).toBe(doc.sequenceEndFrame+20);
  expect(()=>sourcePlacementFrame(doc,200,source,{...marks,outFrame:null},'fit-insert')).toThrow('両方');
  expect(()=>buildSourceMonitorEdit(doc,asset,'fit-insert',{...source,...range},targets,new Set(['v1']),()=>`locked-${++id}`,{
    destinations:{visual:'v1'},noFollow:new Set(),
  })).toThrow('ロック');
});

it.each(['video','audio'] as const)('overwrites only the selected source stream (%s)',part=>{
  const doc=labDocument();
  const tracks=new Set(['v1','a1']),asset=doc.assets[1]!;
  let id=0;
  const plan=buildSourceMonitorEdit(doc,asset,'overwrite',{at:300,inSeconds:r(1),outSeconds:r(2),part},tracks,new Set(),()=>`only-${++id}`);
  const changed=applySequenceCommand(doc,plan.command);
  const placed=changed.clips.filter(clip=>clip.id.startsWith('only-'));
  expect(placed).toHaveLength(1);
  expect(placed[0]).toMatchObject({id:plan.selectId,startFrame:300,durationFrames:30,content:{kind:part}});
  const inserted=plan.command.type==='batch' ? plan.command.commands.find(command=>command.type==='insert') : undefined;
  expect(inserted?.clips).toHaveLength(1);
  expect(inserted?.clips[0]).not.toHaveProperty('linkGroupId');
  expect(placed[0]).not.toHaveProperty('linkGroupId');
  const untouchedTrack=part==='video'?'a1':'v1';
  expect(changed.clips.filter(clip=>clip.trackId===untouchedTrack).map(({startFrame,durationFrames,content})=>({startFrame,durationFrames,content})))
    .toEqual(doc.clips.filter(clip=>clip.trackId===untouchedTrack).map(({startFrame,durationFrames,content})=>({startFrame,durationFrames,content})));
});
