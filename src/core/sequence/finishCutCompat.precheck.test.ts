import {expect,it} from 'vitest';
import {applySequenceCommand} from './commands';
import {cutBoundaryAt} from './cutArchive';
import {clipEnd,type SequenceClip,type SequenceDocument} from './model';
import {inspectNativeSourceGaps} from './sourceGapRecovery';
import {rational as r} from './time';
import {parseSequence,serializeSequence,validateSequenceDocument} from './validate';

/** 設計書 §2.4 の未確認 2 件を、実装の前に確かめる（裁定の記録「実装計画へ持ち越す物」）。 */
const settings={gainDb:0,muted:false,fadeInFrames:0,fadeOutFrames:0};
function base():SequenceDocument{return {schemaVersion:2,id:'doc',name:'先に確かめる',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:300,background:'#000',
 tracks:[{id:'v',kind:'visual',name:'映像',enabled:true},{id:'a',kind:'audio',name:'原音',enabled:true},{id:'bgm',kind:'audio',name:'BGM',enabled:true}],
 assets:[{id:'asset',kind:'media',name:'原本',file:'source.mp4',fingerprint:'a',streams:[{index:0,kind:'video',codec:'h264',duration:r(10),frameRate:r(30),width:320,height:180},{index:1,kind:'audio',codec:'aac',duration:r(10),sampleRate:48000,channels:2}]},
  {id:'music',kind:'media',name:'曲',file:'music.mp3',fingerprint:'m',streams:[{index:0,kind:'audio',codec:'mp3',duration:r(20),sampleRate:48000,channels:2}]}],
 clips:[
  {id:'v1',name:'映像',trackId:'v',startFrame:0,durationFrames:300,linkGroupId:'link',clock:{offset:r(0),rate:r(1),duration:r(300)},content:{kind:'video',assetId:'asset',streamIndex:0,sourceIn:r(0),rate:r(1)}},
  {id:'a1',name:'原音',trackId:'a',startFrame:0,durationFrames:300,linkGroupId:'link',clock:{offset:r(0),rate:r(1),duration:r(300)},content:{kind:'audio',assetId:'asset',streamIndex:1,sourceIn:r(0),rate:r(1),role:'speech',loop:false,settings}}],
 transcripts:[],transitions:[],ducking:{enabled:false,strength:'mid'}};}
const byTrack=(rows:unknown[][])=>[...rows].sort((x,y)=>String(x[0]).localeCompare(String(y[0])));

it('（確かめる 1）流れの名前が無い持ち主から写した記録クリップに、名前を明示で書いても検証を通り、戻した後も残る',()=>{
 // 選択ツールの端引き（詰めない）。リンクした a1 も 240 で終わる。どちらも分割していないので continuationGroupId が無い
 const doc=applySequenceCommand(base(),{type:'trim',clipId:'v1',edge:'end',frame:240});
 expect(byTrack(doc.clips.map(c=>[c.id,clipEnd(c),c.continuationGroupId]))).toEqual([['a1',240,undefined],['v1',240,undefined]]);
 // adoptSourceGap が作る形（持ち主の写し）に、流れの名前＝持ち主の id を明示で書く
 const clips=doc.clips.map((owner,n):SequenceClip=>{const clip=structuredClone(owner);clip.id=`recovered-${n}`;clip.startFrame=0;clip.durationFrames=60;clip.clock.offset=r(240);
  if(clip.content.kind==='video'||clip.content.kind==='audio')clip.content.sourceIn=r(8);clip.linkGroupId='recovered-link';clip.continuationGroupId=owner.id;return clip;});
 doc.cutArchive={version:1,entries:[{id:'recovered',durationFrames:60,completionFloorFrames:60,origin:{cutId:'recovered',startFrame:0,endFrame:60},boundary:cutBoundaryAt(doc,240),clips,
  tracks:doc.tracks.filter(t=>t.id==='v'||t.id==='a'),sourceRecovery:{version:1,documentId:doc.id,revision:doc.revision,ownerClipIds:doc.clips.map(c=>c.id),
  sources:doc.clips.map(c=>({assetId:'asset',streamIndex:c.content.kind==='video'?0:1,start:r(8),end:r(10)}))}}]};
 validateSequenceDocument(doc);
 const saved=parseSequence(serializeSequence(doc));
 expect(saved.cutArchive!.entries[0]!.clips.map(c=>c.continuationGroupId).sort()).toEqual(['a1','v1']);
 const restored=applySequenceCommand(saved,{type:'restore-cut',entryId:'recovered'});
 validateSequenceDocument(restored);
 expect(byTrack(restored.clips.filter(c=>c.startFrame===240).map(c=>[c.trackId,c.durationFrames,c.continuationGroupId]))).toEqual([['a',60,'a1'],['v',60,'v1']]);
});

it('（確かめる 2）素材から作った記録を戻すと、境目をまたぐ BGM が戻したコマ数ぶん途切れる',()=>{
 const doc=base(),[v,a]=doc.clips as [SequenceClip,SequenceClip];
 // 0-90 は素材 0-3 秒、90-270 は素材 4-10 秒。3-4 秒（30 コマ）は記録なしで抜けている（クリップを動かして詰めた後と同じ形）
 doc.clips=[
  {...v,continuationGroupId:'v1',linkGroupId:'l1',durationFrames:90},
  {...a,continuationGroupId:'a1',linkGroupId:'l1',durationFrames:90},
  {...v,id:'v2',continuationGroupId:'v1',linkGroupId:'l2',startFrame:90,durationFrames:180,clock:{offset:r(120),rate:r(1),duration:r(300)},content:{kind:'video',assetId:'asset',streamIndex:0,sourceIn:r(4),rate:r(1)}},
  {...a,id:'a2',continuationGroupId:'a1',linkGroupId:'l2',startFrame:90,durationFrames:180,clock:{offset:r(120),rate:r(1),duration:r(300)},content:{kind:'audio',assetId:'asset',streamIndex:1,sourceIn:r(4),rate:r(1),role:'speech',loop:false,settings}},
  {id:'song',name:'曲',trackId:'bgm',startFrame:0,durationFrames:270,clock:{offset:r(0),rate:r(1),duration:r(600)},content:{kind:'audio',assetId:'music',streamIndex:0,sourceIn:r(0),rate:r(1),role:'music',loop:false,settings}}];
 doc.sequenceEndFrame=270;validateSequenceDocument(doc);
 const gaps=inspectNativeSourceGaps(doc).candidates;expect(gaps).toHaveLength(1);expect(gaps[0]!.placement).toEqual({frame:90,reason:'unique-seam'});
 const adopted=applySequenceCommand(doc,{type:'adopt-source-gap',candidateId:gaps[0]!.id,ownerClipId:gaps[0]!.ownerChoices[0]!.ownerClipId});
 const entry=adopted.cutArchive!.entries[0]!;expect(entry.tracks.map(t=>t.id).sort()).toEqual(['a','v']);
 const restored=applySequenceCommand(adopted,{type:'restore-cut',entryId:entry.id});
 expect(restored.sequenceEndFrame).toBe(300);
 // 仮説（設計書 §2.1-9）: BGM も 90 で分かれ、後ろが 30 コマずれて 90-120 が空く
 expect(restored.clips.filter(c=>c.trackId==='bgm').map(c=>[c.startFrame,clipEnd(c)])).toEqual([[0,90],[120,300]]);
});
