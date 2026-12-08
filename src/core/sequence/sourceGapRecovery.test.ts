import {describe,expect,it} from 'vitest';
import {applySequenceCommand} from './commands';
import type {SequenceDocument,SequenceClip} from './model';
import {inspectNativeSourceGaps} from './sourceGapRecovery';
import {compareTime,rational as r,type Rational} from './time';
import {parseSequence,serializeSequence} from './validate';

function base():SequenceDocument {
 return {schemaVersion:2,id:'source-gaps',name:'source gaps',revision:7,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:300,background:'#000',
 assets:[{id:'media',kind:'media',file:'media/a.mp4',name:'a',fingerprint:'fixed',streams:[{kind:'video',index:0,codec:'h264',duration:r(10),width:320,height:180,frameRate:r(30)},{kind:'audio',index:1,codec:'aac',duration:r(10),sampleRate:48000,channels:2}]}],
 tracks:[{id:'v',kind:'visual',name:'video',enabled:true},{id:'a',kind:'audio',name:'audio',enabled:true}],transcripts:[],transitions:[],ducking:{enabled:false,strength:'mid'},clips:[
 {id:'video-use',continuationGroupId:'video-use',trackId:'v',name:'video',startFrame:0,durationFrames:300,linkGroupId:'av',clock:{offset:r(0),rate:r(1),duration:r(300)},content:{kind:'video',assetId:'media',streamIndex:0,sourceIn:r(0),rate:r(1)}},
 {id:'audio-use',continuationGroupId:'audio-use',trackId:'a',name:'speech',startFrame:0,durationFrames:300,linkGroupId:'av',clock:{offset:r(0),rate:r(1),duration:r(300)},content:{kind:'audio',assetId:'media',streamIndex:1,sourceIn:r(0),rate:r(1),role:'speech',loop:false,settings:{gainDb:0,muted:false,fadeInFrames:0,fadeOutFrames:0}}}]};
}
// Manually specify source/effect offsets and completion positions; no production splitter used.
function pieces(rows:[sourceFrame:number,startFrame:number,durationFrames:number][],fps:Rational=r(30),domain=300):SequenceDocument {
 const d=base();d.fps=fps;d.clips=rows.flatMap(([source,start,duration],i)=>base().clips.map(c=>({...c,id:`${c.content.kind}-${i}`,linkGroupId:`link-${i}`,startFrame:start,durationFrames:duration,
 clock:{offset:r(source),rate:r(1),duration:r(domain)},content:{...c.content,sourceIn:r(source*fps.den,fps.num)} as SequenceClip['content']})));
 d.sequenceEndFrame=Math.max(0,...d.clips.map(c=>c.startFrame+c.durationFrames));
 for(const stream of d.assets[0]!.streams)stream.duration=r(domain*fps.den,fps.num);
 return d;
}
const inspect=(d:SequenceDocument)=>inspectNativeSourceGaps(d);
const middle=()=>pieces([[0,0,90],[150,90,150]]);
function keepVideo(d:SequenceDocument){d.clips=d.clips.filter(c=>c.content.kind==='video');for(const c of d.clips)delete c.linkGroupId;return d;}
function archive(d:SequenceDocument,start:number,end:number){d.cutArchive=applySequenceCommand(base(),{type:'ripple-delete',startFrame:start,endFrame:end}).cutArchive;}

describe('declared native source gaps (not historical cut attribution)',()=>{
 it('uses manually specified NTSC source/clock windows, separating 52/51 seams from 127 head and 724 misaligned gap',()=>{
  const d=pieces([[127,0,125],[304,125,106],[461,231,3886],[5071,4154,47009]],r(60000,1001),52080),before=serializeSequence(d);
  const result=inspect(parseSequence(before));expect(result.issues).toEqual([]);expect(result.documentId).toBe(d.id);expect(result.revision).toBe(7);
  expect(result.candidates.map(c=>[c.clock.start,c.clock.end,c.durationFrames,c.placement])).toEqual([
   [r(0),r(127),127,{frame:null,reason:'outer-edge'}],
   [r(252),r(304),52,{frame:125,reason:'unique-seam'}],
   [r(410),r(461),51,{frame:231,reason:'unique-seam'}],
   [r(4347),r(5071),724,{frame:null,reason:'boundary-mismatch'}],
  ]);
  expect(result.candidates[1]!.source).toEqual({start:r(21021,5000),end:r(19019,3750)});
  expect(result.candidates[1]!.media.map(m=>[m.kind,m.streamIndex,m.leftOwnerIds,m.rightOwnerIds])).toEqual([['video',0,['video-0'],['video-1']],['audio',1,['audio-0'],['audio-1']]]);
  expect(result.candidates[1]!.ownerChoices[0]).toEqual({ownerClipId:'video-0',mediaOwnerIds:['video-0','audio-0'],side:'left',exactDuration:r(52),durationFrames:52});
  expect(serializeSequence(d)).toBe(before);result.candidates[0]!.clock.duration.num=1;expect(d.clips[0]!.clock.duration).toEqual(r(52080));
 });
 it('does not infer deleted subtitles or a historical cut operation',()=>{
  const c=inspect(middle()).candidates[0]!;expect(c.kind).toBe('raw-av');expect(c.reason).toContain('過去のカット');expect(c.media.map(m=>m.kind)).toEqual(['video','audio']);
 });
 it('does not infer lineage from asset equality, duration, or a completely deleted occurrence',()=>{
  const d=middle();for(const c of d.clips)delete c.continuationGroupId;expect(inspect(d).candidates).toEqual([]);
  d.clips=[];expect(inspect(d)).toMatchObject({candidates:[],issues:[]});
 });
 it('keeps distinct declared uses of the same asset separate, including identical source ranges',()=>{
  const d=middle();d.clips.push(...structuredClone(d.clips).map(c=>({...c,id:c.id+'-again',startFrame:c.startFrame+400,continuationGroupId:c.continuationGroupId+'-again',linkGroupId:c.linkGroupId+'-again'})));
  const found=inspect(d);expect(found.issues).toEqual([]);expect(found.candidates).toHaveLength(2);expect(new Set(found.candidates.map(c=>c.id)).size).toBe(2);
  expect(found.candidates.map(c=>c.placement.frame)).toEqual([90,490]);expect(found.candidates[1]!.ownerChoices.every(c=>c.mediaOwnerIds.every(id=>id.endsWith('-again')))).toBe(true);
 });
 it('finds no gap between adjacent source fragments',()=>{expect(inspect(pieces([[0,0,150],[150,150,150]])).candidates).toEqual([]);});
 it('limits outer ranges to the declared original effect domain, not the whole source asset',()=>{
  const d=keepVideo(pieces([[30,0,120]],r(30),180));d.assets[0]!.streams[0]!.duration=r(100);
  expect(inspect(d).candidates.map(c=>c.source)).toEqual([{start:r(0),end:r(1)},{start:r(5),end:r(6)}]);
 });
 it('keeps a moved/reordered occurrence inspectable but refuses a guessed insertion seam',()=>{
  const d=pieces([[0,300,90],[150,0,150]]);expect(inspect(d).candidates[0]!.placement).toEqual({frame:null,reason:'boundary-mismatch'});
 });
 it('allows explicit owner selection after left/right rate and current settings differ',()=>{
  const d=middle();for(const c of d.clips.filter(c=>c.startFrame===90)){c.durationFrames=75;c.clock.rate=r(2);if(c.content.kind==='video'||c.content.kind==='audio')c.content.rate=r(2);}
  const c=inspect(d).candidates[0]!;expect(c.ownerChoices.map(x=>[x.durationFrames,x.exactDuration])).toEqual([[60,r(60)],[30,r(30)]]);expect(c.durationFrames).toBeNull();expect(c.requiresOwnerChoice).toBe(true);
 });
 it('requires explicit choice for different current audio settings at the same rate',()=>{
  const d=middle(),a=d.clips.find(c=>c.id==='audio-1')!;if(a.content.kind==='audio')a.content.settings.gainDb=-6;
  const c=inspect(d).candidates[0]!;expect(c.requiresOwnerChoice).toBe(true);expect(c.durationFrames).toBe(60);
 });
 it('keeps fractional exact durations and uses ceil without rounding the source interval',()=>{
  const d=keepVideo(pieces([[0,0,1],[4,1,2]],r(30),10));for(const c of d.clips){c.clock.rate=r(3);if(c.content.kind==='video')c.content.rate=r(3);}
  const c=inspect(d).candidates[0]!;expect(c.source).toEqual({start:r(1,10),end:r(2,15)});expect(c.ownerChoices.map(x=>[x.durationFrames,x.exactDuration])).toEqual([[1,r(1,3)],[1,r(1,3)]]);expect(c.requiresOwnerChoice).toBe(false);
 });
 it('requires an owner choice even if unequal exact durations ceil to the same frame',()=>{
  const d=keepVideo(pieces([[0,0,1],[4,1,3]],r(30),10));const first=d.clips[0]!,last=d.clips[1]!;first.clock.rate=r(3);last.clock.rate=r(2);
  if(first.content.kind==='video')first.content.rate=r(3);if(last.content.kind==='video')last.content.rate=r(2);
  const c=inspect(d).candidates[0]!;expect(c.durationFrames).toBe(1);expect(c.requiresOwnerChoice).toBe(true);expect(c.ownerChoices.map(x=>x.exactDuration)).toEqual([r(1,3),r(1,2)]);
 });
 it.each(['source','clock','duration'] as const)('rejects incompatible %s affine lineage',field=>{
  const d=middle(),v=d.clips.find(c=>c.id==='video-1')!;
  if(field==='source'&&v.content.kind==='video')v.content.sourceIn=r(6);else if(field==='clock')v.clock.rate=r(2);else v.clock.duration=r(301);
  expect(inspect(d).candidates).toEqual([]);expect(inspect(d).issues.some(i=>i.reason==='source-effect-affine-mismatch')).toBe(true);
 });
 it('rejects overlapping source windows rather than treating repetitions as new missing ranges',()=>{
  const d=pieces([[0,0,160],[150,160,150]]);expect(inspect(d).candidates).toEqual([]);expect(inspect(d).issues[0]!.reason).toBe('overlapping-or-outside-source-windows');
 });
 it.each(['time','source','missing','extra'] as const)('rejects inconsistent explicit AV partners: %s',variant=>{
  const d=middle(),a=d.clips.find(c=>c.id==='audio-1')!;
  if(variant==='time')a.startFrame++;if(variant==='source'&&a.content.kind==='audio'){a.content.sourceIn=r(6);a.clock.offset=r(180);a.durationFrames=120;}
  if(variant==='missing')delete a.linkGroupId;if(variant==='extra')d.clips.push({...structuredClone(a),id:'another-audio',continuationGroupId:'other'});
  expect(inspect(d).candidates).toEqual([]);expect(inspect(d).issues.length).toBeGreaterThan(0);
 });
 it('supports finite unlinked speech alone without inventing missing video',()=>{
  const d=middle();d.clips=d.clips.filter(c=>c.content.kind==='audio');for(const c of d.clips)delete c.linkGroupId;
  expect(inspect(d).candidates[0]!.media.map(m=>m.kind)).toEqual(['audio']);
 });
 it('subtracts saved archive coverage for exactly the same usage and preserves unrelated gaps',()=>{
  const d=middle();archive(d,110,130);const before=JSON.stringify(d);
  const cs=inspect(d).candidates;expect(cs.map(c=>c.source)).toEqual([{start:r(3),end:r(11,3)},{start:r(13,3),end:r(5)}]);
  expect(cs.map(c=>c.placement)).toEqual([{frame:null,reason:'archived-boundary'},{frame:null,reason:'archived-boundary'}]);expect(cs.map(c=>c.durationFrames)).toEqual([20,20]);expect(JSON.stringify(d)).toBe(before);
 });
 it('does not propose ranges already archived, including after persistence',()=>{
  const d=middle();archive(d,90,150);expect(inspect(parseSequence(serializeSequence(d))).candidates).toEqual([]);
 });
 it('recognizes the original clip ID when an archive predates the first continuation split',()=>{
  const d=base();for(const c of d.clips)delete c.continuationGroupId;
  const cut=applySequenceCommand(d,{type:'ripple-delete',startFrame:90,endFrame:150});
  expect(cut.cutArchive!.entries[0]!.clips.every(c=>!c.continuationGroupId)).toBe(true);
  expect(inspect(cut).candidates).toEqual([]);
 });
 it('does not block a lineage merely because another usage of the same asset is archived',()=>{
  const d=middle();archive(d,90,150);for(const c of d.cutArchive!.entries[0]!.clips)c.continuationGroupId+='-other';
  expect(inspect(d).candidates[0]!.durationFrames).toBe(60);
 });
 it('refuses asymmetric AV archive coverage without suppressing an independent unlinked occurrence',()=>{
  const d=middle();archive(d,110,130);d.cutArchive!.entries[0]!.clips=d.cutArchive!.entries[0]!.clips.filter(c=>c.content.kind==='video');
  d.clips.push(...keepVideo(middle()).clips.map(c=>({...c,id:c.id+'-other',continuationGroupId:'other'})));
  const found=inspect(d);expect(found.issues).toContainEqual({continuationGroupId:'video-use',reason:'partial-av-archive'});expect(found.candidates.map(c=>c.continuationGroupId)).toEqual(['other']);
 });
 it('rejects conflicting archived affine metadata instead of offering duplicate recovery',()=>{
  const d=middle();archive(d,110,130);d.cutArchive!.entries[0]!.clips[0]!.clock.offset=r(0);
  expect(inspect(d).candidates).toEqual([]);expect(inspect(d).issues[0]!.reason).toBe('archive-lineage-affine-mismatch');
 });
 it('reports registered-speed projection as explicitly unfinished rather than discarding a ledger',()=>{
  const d=applySequenceCommand(base(),{type:'register-native-speed',groupId:'speed',mainClipIds:['video-use'],mainAudioBindings:[{audioClipId:'audio-use',providerId:'video-use'}]});const before=JSON.stringify(d);
  expect(inspect(d).issues.some(i=>i.reason==='registered-timing-needs-projection')).toBe(true);expect(JSON.stringify(d)).toBe(before);
 });
 it('rejects a missing source stream and a declared domain beyond media',()=>{
  const d=middle();d.assets[0]!.streams=[];expect(inspect(d).issues[0]!.reason).toBe('missing-source-stream');
  const e=middle();e.assets[0]!.streams[0]!.duration=r(9);expect(inspect(e).issues[0]!.reason).toBe('source-domain-outside-media');
 });
 it('clips the original ceil-frame end to finite media time without inventing an end hold',()=>{
  const d=keepVideo(pieces([[0,0,90],[150,90,149]]));d.assets[0]!.streams[0]!.duration=r(599,60);
  const cs=inspect(d).candidates;expect(cs).toHaveLength(2);expect(cs[1]!.source).toEqual({start:r(299,30),end:r(599,60)});
  expect(cs[1]!.ownerChoices[0]).toMatchObject({durationFrames:1,exactDuration:r(1,2)});expect(cs[1]!.clock.end).toEqual(r(599,2));
  d.clips[1]!.durationFrames=150;expect(inspect(d).candidates).toHaveLength(1);
 });
 it('refuses live samples at or beyond media end even inside a ceiled original domain',()=>{
  const d=keepVideo(pieces([[0,0,90],[150,90,300]]));d.clips[1]!.clock.rate=r(1,2);if(d.clips[1]!.content.kind==='video')d.clips[1]!.content.rate=r(1,2);
  d.assets[0]!.streams[0]!.duration=r(599,60);expect(inspect(d).candidates).toEqual([]);expect(inspect(d).issues[0]!.reason).toBe('live-sample-outside-media');
 });
 it('requires explicit owner choice if the adjacent surviving material was moved to another track',()=>{
  const d=middle();d.clips.find(c=>c.id==='video-1')!.trackId='other-video';expect(inspect(d).candidates[0]!.requiresOwnerChoice).toBe(true);
 });
 it('keeps only the part of a tail that no other flow of the same source uses (§3.3)',()=>{
  const d=keepVideo(pieces([[0,0,90]]));d.clips[0]!.continuationGroupId='flow-a';
  // 流れ B は素材 5-6 秒だけを窓に持つ差し込み（頭・尻なし）
  d.clips.push({...structuredClone(d.clips[0]!),id:'inserted',continuationGroupId:'flow-b',startFrame:90,durationFrames:30,clock:{offset:r(0),rate:r(1),duration:r(30)},content:{kind:'video',assetId:'media',streamIndex:0,sourceIn:r(5),rate:r(1)}});
  d.sequenceEndFrame=120;
  const found=inspect(d);expect(found.issues).toEqual([]);
  expect(found.candidates.map(c=>[c.continuationGroupId,c.source])).toEqual([['flow-a',{start:r(3),end:r(5)}],['flow-a',{start:r(6),end:r(10)}]]);
 });
 it('drops a head or tail range that two flows both claim as unused (§3.3)',()=>{
  // 流れ A は素材 0-3 秒（尻 3-10）、流れ B は素材 6-10 秒（頭 0-6）。差し引いても 3-6 秒を両方が持つ
  const d=keepVideo(pieces([[0,0,90],[180,90,120]]));d.clips[0]!.continuationGroupId='flow-a';d.clips[1]!.continuationGroupId='flow-b';
  const found=inspect(d);
  expect(found.candidates).toEqual([]);
  expect(found.issues).toEqual([{continuationGroupId:'flow-a',reason:'overlapping-other-use'},{continuationGroupId:'flow-b',reason:'overlapping-other-use'}]);
 });
 it('does not offer a head or tail when another use of the same source has registered timing',()=>{
  const d=keepVideo(pieces([[0,0,90]]));d.clips[0]!.continuationGroupId='flow-a';
  const other={...structuredClone(d.clips[0]!),id:'timed',continuationGroupId:'flow-b',startFrame:90,durationFrames:30,clock:{offset:r(0),rate:r(1),duration:r(30)},content:{kind:'video' as const,assetId:'media',streamIndex:0,sourceIn:r(5),rate:r(1)}};
  d.clips.push(Object.assign(other,{speed:{}} as Partial<SequenceClip>));d.sequenceEndFrame=120;
  const found=inspect(d);
  expect(found.candidates.filter(c=>c.continuationGroupId==='flow-a')).toEqual([]);
  expect(found.issues).toContainEqual({continuationGroupId:'flow-a',reason:'other-use-timing-unknown'});
 });
 // 同じ素材の音声を効果音・BGM として置いた使用（流れにはならない、名前の無い原音でない音声）
 function soundFromSameSource(d:SequenceDocument,loop:boolean){
  d.tracks.push({id:'sfx',kind:'audio',name:'効果音',enabled:true});
  d.clips.push({id:'clap',trackId:'sfx',name:'拍手',startFrame:90,durationFrames:30,clock:{offset:r(0),rate:r(1),duration:r(30)},
   content:{kind:'audio',assetId:'media',streamIndex:1,sourceIn:r(5),rate:r(1),role:loop?'music':'effect',loop,settings:{gainDb:0,muted:false,fadeInFrames:0,fadeOutFrames:0}}});
  d.sequenceEndFrame=120;return d;
 }
 it('subtracts a non-looping effect that reuses the same source from the tail (§3.3: role is not a condition)',()=>{
  const found=inspect(soundFromSameSource(pieces([[0,0,90]]),false));expect(found.issues).toEqual([]);
  expect(found.candidates.map(c=>[c.continuationGroupId,c.source])).toEqual([['video-use',{start:r(3),end:r(5)}],['video-use',{start:r(6),end:r(10)}]]);
 });
 it('does not offer a head or tail when looping audio reuses the same source, because its used range is unknown',()=>{
  const found=inspect(soundFromSameSource(pieces([[0,0,90]]),true));
  expect(found.candidates).toEqual([]);
  expect(found.issues).toContainEqual({continuationGroupId:'video-use',reason:'other-use-timing-unknown'});
 });
 it('subtracts an archived use of another flow from the tail (§3.3)',()=>{
  const d=keepVideo(pieces([[0,0,90]]));d.clips[0]!.continuationGroupId='flow-a';
  archive(d,150,180);// 別の流れ（video-use）の素材 5-6 秒を記録済みにする
  expect(d.cutArchive!.entries.flatMap(e=>e.clips).every(c=>(c.continuationGroupId??c.id)!=='flow-a')).toBe(true);
  const found=inspect(d);expect(found.issues).toEqual([]);
  expect(found.candidates.map(c=>[c.continuationGroupId,c.source])).toEqual([['flow-a',{start:r(3),end:r(5)}],['flow-a',{start:r(6),end:r(10)}]]);
 });
 it('drops a head that shares time with the inner cut of another flow, keeping the inner cut (§3.3)',()=>{
  // 流れ A は素材 0-4 秒と 5-10 秒（内側の赤 4-5 秒、記録なし）。同じ素材を入れ直した B は 6-8 秒に短くした（頭 0-6 から A の使用を引くと 4-5 秒）
  const d=keepVideo(pieces([[0,0,120],[150,120,150]]));for(const c of d.clips)c.continuationGroupId='flow-a';
  const b=structuredClone(d.clips[0]!);delete b.continuationGroupId;
  d.clips.push({...b,id:'reinserted',startFrame:270,durationFrames:60,clock:{offset:r(180),rate:r(1),duration:r(300)},content:{kind:'video',assetId:'media',streamIndex:0,sourceIn:r(6),rate:r(1)}});
  d.sequenceEndFrame=330;
  const found=inspect(d);
  expect(found.candidates.map(c=>[c.continuationGroupId,c.source])).toEqual([['flow-a',{start:r(4),end:r(5)}]]);
  expect(found.issues).toEqual([{continuationGroupId:'reinserted',reason:'overlapping-other-use'}]);
 });
 it('does not offer an inner cut that was restored elsewhere and lives on as another flow (§3.3)',()=>{
  // カット欄の「別の場所へ戻す」: 90-150（素材 3-5 秒）を詰めて記録し、末尾へ戻す。戻したクリップは新しい名前の流れになる
  const cut=applySequenceCommand(base(),{type:'ripple-delete',startFrame:90,endFrame:150});
  const moved=applySequenceCommand(cut,{type:'restore-cut',entryId:cut.cutArchive!.entries[0]!.id,atFrame:cut.sequenceEndFrame});
  const restored=moved.clips.filter(c=>c.startFrame===240);
  expect(restored.map(c=>[c.content.kind,(c.content as {sourceIn:Rational}).sourceIn])).toEqual([['video',r(3)],['audio',r(3)]]);
  expect(restored.every(c=>c.continuationGroupId!=='video-use'&&c.continuationGroupId!=='audio-use')).toBe(true);
  expect(moved.cutArchive?.entries??[]).toEqual([]);
  const found=inspect(moved);
  expect(found.candidates.filter(c=>compareTime(c.source.start,r(5))<0&&compareTime(c.source.end,r(3))>0)).toEqual([]);
  // 同じ場所に戻した時も、戻したクリップ（新しい名前の流れ）が使う時間は候補にならない
  const back=applySequenceCommand(cut,{type:'restore-cut',entryId:cut.cutArchive!.entries[0]!.id});
  expect(inspect(back)).toMatchObject({candidates:[],issues:[]});
 });
 it('subtracts a live use of another flow from an inner cut, and adopting the rest leaves nothing (§3.3)',()=>{
  // 流れ A は素材 0-3 秒と 5-10 秒（内側 3-5 秒、記録なし）。同じ素材を入れ直したクリップ（自分の流れ）を後ろに置く
  const d=keepVideo(pieces([[0,0,90],[150,90,150]]));for(const c of d.clips)c.continuationGroupId='flow-a';
  const b=structuredClone(d.clips[0]!);delete b.continuationGroupId;
  const withReinserted=(sourceFrame:number,duration:number)=>{const e=structuredClone(d);e.clips.push({...structuredClone(b),id:'reinserted',startFrame:240,durationFrames:duration,
   clock:{offset:r(sourceFrame),rate:r(1),duration:r(300)},content:{kind:'video',assetId:'media',streamIndex:0,sourceIn:r(sourceFrame,30),rate:r(1)}});e.sequenceEndFrame=240+duration;return e;};
  // 内側を丸ごと使う（素材 3-5 秒）→ A の内側は出ない
  expect(inspect(withReinserted(90,60))).toMatchObject({candidates:[],issues:[]});
  // 一部だけ使う（素材 4-5 秒）→ A の内側は 3-4 秒だけ。入れ直した側の頭（差し引いて 3-4 秒）は A の内側と重なるので落ちる
  const some=withReinserted(120,30),found=inspect(some);
  expect(found.candidates.map(c=>[c.continuationGroupId,c.source,c.placement])).toEqual([['flow-a',{start:r(3),end:r(4)},{frame:null,reason:'archived-boundary'}]]);
  expect(found.issues).toEqual([{continuationGroupId:'reinserted',reason:'overlapping-other-use'}]);
  const adopted=applySequenceCommand(some,{type:'adopt-source-gap',candidateId:found.candidates[0]!.id,ownerClipId:'video-0',atFrame:90});
  expect(adopted.cutArchive!.entries[0]!.sourceRecovery!.sources).toEqual([{assetId:'media',streamIndex:0,start:r(3),end:r(4)}]);
  expect(inspect(adopted)).toMatchObject({candidates:[],issues:[]});
 });
 it('offers neither inner cuts nor heads and tails when a live use of the same source loops, with one reason (§3.3)',()=>{
  const found=inspect(soundFromSameSource(middle(),true));
  expect(found.candidates).toEqual([]);
  expect(found.issues).toEqual([{continuationGroupId:'video-use',reason:'other-use-timing-unknown'}]);
 });
 it('keeps the inner cut but not the head or tail when only an archived use of another flow has unknown timing (§3.3)',()=>{
  // 流れ A は素材 1-3 秒と 5-9 秒（頭 0-1・内側 3-5・尻 9-10）。別の流れの記録（素材 5-6 秒）に速度がある
  const d=keepVideo(pieces([[30,0,60],[150,60,120]]));for(const c of d.clips)c.continuationGroupId='flow-a';
  archive(d,150,180);for(const c of d.cutArchive!.entries.flatMap(e=>e.clips))Object.assign(c,{speed:{}});
  const found=inspect(d);
  expect(found.candidates.map(c=>[c.continuationGroupId,c.source])).toEqual([['flow-a',{start:r(3),end:r(5)}]]);
  expect(found.issues).toEqual([{continuationGroupId:'flow-a',reason:'archived-other-use-timing-unknown'},{continuationGroupId:'flow-a',reason:'archived-other-use-timing-unknown'}]);
 });
 it('treats an unsplit clip as its own flow, so a plain trim exposes the tail it no longer uses (§3.3)',()=>{
  const d=base();for(const c of d.clips)delete c.continuationGroupId;
  const trimmed=applySequenceCommand(d,{type:'trim',clipId:'video-use',edge:'end',frame:240});
  const found=inspect(trimmed);expect(found.issues).toEqual([]);
  expect(found.candidates.map(c=>[c.continuationGroupId,c.source,c.placement.reason,c.leftOwnerIds,c.media.map(m=>m.continuationGroupId)])).toEqual([
   ['video-use',{start:r(8),end:r(10)},'outer-edge',['video-use','audio-use'],['video-use','audio-use']]]);
 });
 it('does not report unsplit music or loop audio as a missing source',()=>{
  const d=base();for(const c of d.clips){delete c.continuationGroupId;delete c.linkGroupId;}
  const a=d.clips[1]!;if(a.content.kind==='audio')a.content.role='music';
  expect(inspect(d)).toMatchObject({candidates:[],issues:[]});
  if(a.content.kind==='audio'){a.content.role='speech';a.content.loop=true;}
  expect(inspect(d)).toMatchObject({candidates:[],issues:[]});
 });
});
