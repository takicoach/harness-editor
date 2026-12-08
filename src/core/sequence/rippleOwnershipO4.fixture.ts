import {collectOwnershipMaterials,createDocumentOwnershipIds} from './rippleOwnershipContext';
import {seedOwnershipV2} from './rippleOwnershipV2';
import {F0} from './rippleScope.fixture';
import {seedRippleCompletion} from './rippleCompletion';
import {applySequenceCommand} from './commands';
import {serializeSequence,validateSequenceDocument} from './validate';
import {parseSequence as frozenV1Parse} from './__fixtures__/ownership-v1-reader/reader.mjs';
import type {SequenceDocument} from './model';
import {rational} from './time';

/** Legitimate old fixed-axis document accepted by the actual closed v1 reader.
 * Its recorded aggregate has no inferred material allocation. */
export function fixedHistoricalOwnership():SequenceDocument {
  const source=F0(),document:SequenceDocument={...source,schemaVersion:3,rippleCompletion:seedRippleCompletion(source)};
  return frozenV1Parse(serializeSequence(document)) as SequenceDocument;
}
export function historicalWithNewN():SequenceDocument {
  const before=fixedHistoricalOwnership(),clip=structuredClone(before.clips.find(c=>c.id==='v1')!);
  clip.id='N';clip.startFrame=120;clip.durationFrames=30;clip.clock={offset:rational(0),rate:rational(1),duration:rational(30)};delete clip.linkGroupId;
  if(clip.content.kind!=='video')throw new Error('missing video fixture');clip.content.sourceIn=rational(4);
  return applySequenceCommand(before,{type:'insert',clips:[clip]});
}

/** Declared §8.4 input: fixed reference zero and no ordinary credit, with an
 * independent canonical main clock. It is a validated v2 input, not a producer
 * oracle or a historical migration fixture. */
export function zeroCreditClockInput(fixed=false):SequenceDocument {
  const d=F0();d.fps=rational(1);d.sequenceEndFrame=60;
  d.assets[0]!.streams.forEach(s=>{s.duration=rational(1000);});
  const main=structuredClone(d.clips[0]!);main.durationFrames=30;main.clock.duration=rational(30);delete main.linkGroupId;
  const outside=structuredClone(main);outside.id='outside';outside.startFrame=120;outside.durationFrames=120;outside.clock.duration=rational(120);
  if(outside.content.kind!=='video')throw new Error('main required');outside.content.sourceIn=rational(0); // Same asset/source reused at a distinct parent interval.
  const own=structuredClone(main);own.id='own';own.trackId='own';own.durationFrames=60;own.clock.duration=rational(60);
  d.tracks.push({id:'reference',kind:'visual',name:'基準',enabled:true},{id:'own',kind:'visual',name:'挿入',enabled:true});
  d.main={videoTrackId:'reference'};d.clips=fixed?[outside,own]:[main,outside,own];
  let next=applySequenceCommand(d,{type:'register-native-insert-own-speed',clipId:'own',linked:false});
  next=applySequenceCommand(next,{type:'register-native-speed',groupId:'g',mainClipIds:fixed?['outside']:['v1','outside'],mainAudioBindings:[]});
  next=applySequenceCommand(next,{type:'upgrade-native-speed'});
  next=applySequenceCommand(next,{type:'upgrade-native-speed-operations'});
  next.insertOwnSpeed!.endFloor=0;
  const {materials}=collectOwnershipMaterials(next),ids=createDocumentOwnershipIds(next);
  next={...next,schemaVersion:3,rippleCompletion:seedOwnershipV2({materials,reference:{trackId:'reference',endFrame:0,speedAxis:'fixed'}},ids)};
  validateSequenceDocument(next);return next;
}

export function historicalKnown80(newMaterial=true):SequenceDocument {
  const source=F0();source.sequenceEndFrame=90;for(const clip of source.clips)delete clip.linkGroupId;
  let next=frozenV1Parse(serializeSequence({...source,schemaVersion:3,rippleCompletion:seedRippleCompletion(source)})) as SequenceDocument;
  next=applySequenceCommand(next,{type:'trim',clipId:'v1',edge:'end',frame:40,linked:false});
  if(!newMaterial)return applySequenceCommand(next,{type:'trim',clipId:'v1',edge:'end',frame:80,linked:false});
  const clip=structuredClone(source.clips.find(c=>c.id==='v1')!);clip.id='N';clip.startFrame=50;clip.durationFrames=30;clip.clock.duration=rational(30);delete clip.linkGroupId;
  if(clip.content.kind!=='video')throw new Error('video missing');clip.content.sourceIn=rational(4);
  return applySequenceCommand(next,{type:'insert',clips:[clip]});
}
