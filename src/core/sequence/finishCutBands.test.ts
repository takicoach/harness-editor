import {describe,expect,it} from 'vitest';
import {applySequenceCommand} from './commands';
import type {CutArchiveEntry,SequenceClip,SequenceDocument} from './model';
import {finishBandNotice,finishBandTrackId,finishCutBands,finishCutBandsStats,finishGapTraces,isGapTrace,type FinishBandIssue} from './finishCutBands';
import {rational as r} from './time';

const settings={gainDb:0,muted:false,fadeInFrames:0,fadeOutFrames:0};
const asset=(id:string)=>({id,kind:'media' as const,name:id,file:`${id}.mp4`,fingerprint:id,streams:[{index:0,kind:'video' as const,codec:'h264',duration:r(10),frameRate:r(30),width:320,height:180},{index:1,kind:'audio' as const,codec:'aac',duration:r(10),sampleRate:48000,channels:2}]});
function empty():SequenceDocument{return {schemaVersion:2,id:'bands',name:'帯',revision:3,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:0,background:'#000',
 assets:[asset('take'),asset('take2')],tracks:[{id:'v',kind:'visual',name:'映像',enabled:true},{id:'a',kind:'audio',name:'原音',enabled:true}],clips:[],transcripts:[],transitions:[],ducking:{enabled:false,strength:'mid'}};}
/** 1 行＝リンクした映像と原音の 1 組 [素材のコマ, 置く位置, 長さ]。窓は素材全体（300 コマ）。flow を null にすると名前なし（分割していないクリップ。undefined は既定値の 'take' になる）。 */
function lane(rows:[number,number,number][],source='take',flow:string|null='take',d=empty()):SequenceDocument{
 for(const [from,start,duration] of rows){
  const n=d.clips.length/2,clock={offset:r(from),rate:r(1),duration:r(300)},link=`${source}-link-${n}`;
  d.clips.push({id:`${source}-v${n}`,name:'映像',trackId:'v',startFrame:start,durationFrames:duration,linkGroupId:link,clock,...(flow?{continuationGroupId:`${flow}-v`}:{}),content:{kind:'video',assetId:source,streamIndex:0,sourceIn:r(from,30),rate:r(1)}},
   {id:`${source}-a${n}`,name:'原音',trackId:'a',startFrame:start,durationFrames:duration,linkGroupId:link,clock:structuredClone(clock),...(flow?{continuationGroupId:`${flow}-a`}:{}),content:{kind:'audio',assetId:source,streamIndex:1,sourceIn:r(from,30),rate:r(1),role:'speech',loop:false,settings}});
 }
 d.sequenceEndFrame=Math.max(0,...d.clips.map(c=>c.startFrame+c.durationFrames));return d;
}
const video=(id:string,trackId:string,start:number,duration:number):SequenceClip=>({id,name:id,trackId,startFrame:start,durationFrames:duration,clock:{offset:r(0),rate:r(1),duration:r(300)},content:{kind:'video',assetId:'take',streamIndex:0,sourceIn:r(0),rate:r(1)}});

describe('band track (§3.4)',()=>{
 it('prefers the main video track when it holds video, even if another track is longer',()=>{
  const d=empty();d.tracks.push({id:'v-main',kind:'visual',name:'メイン',enabled:true});d.clips=[video('long','v',0,300),video('main','v-main',0,30)];
  expect(finishBandTrackId(d)).toBe('v-main');
 });
 it('falls back to the longest total video, then to the lowest track on a tie, and to null without video',()=>{
  const d=empty();d.tracks.push({id:'v2',kind:'visual',name:'上',enabled:true});d.clips=[video('low','v',0,100),video('up-1','v2',0,80),video('up-2','v2',100,80)];
  expect(finishBandTrackId(d)).toBe('v2');
  d.clips=[video('low','v',0,100),video('up','v2',0,100)];expect(finishBandTrackId(d)).toBe('v');
  d.tracks.push({id:'v-main',kind:'visual',name:'メイン（空）',enabled:true});expect(finishBandTrackId(d)).toBe('v');
  expect(finishBandTrackId(empty())).toBeNull();
 });
});

describe('gap traces (§4.3)',()=>{
 it('reads a closed empty gap as a trace with its seam, and a cut with material as not a trace',()=>{
  const closed=applySequenceCommand(lane([[0,0,90],[90,120,180]]),{type:'ripple-delete',startFrame:90,endFrame:120});
  const trace=closed.cutArchive!.entries[0]!;expect(trace.clips).toEqual([]);expect(isGapTrace(trace)).toBe(true);
  expect(finishGapTraces(closed)).toEqual([{entryId:trace.id,frame:90,durationFrames:30}]);
  const cut=applySequenceCommand(lane([[0,0,300]]),{type:'ripple-delete',startFrame:30,endFrame:60});
  expect(isGapTrace(cut.cutArchive!.entries[0]!)).toBe(false);expect(finishGapTraces(cut)).toEqual([]);
 });
 it('keeps reference-only, source and legacy records and grouped traces out of the trace list',()=>{
  const closed=applySequenceCommand(lane([[0,0,90],[90,120,180]]),{type:'ripple-delete',startFrame:90,endFrame:120}),trace=closed.cutArchive!.entries[0]!;
  expect(isGapTrace({...trace,rippleScope:{version:2,trackIds:[]} as unknown as CutArchiveEntry['rippleScope']})).toBe(false);
  expect(isGapTrace({...trace,sourceRecovery:{version:1,documentId:'bands',revision:0,ownerClipIds:['x'],sources:[{assetId:'take',streamIndex:0,start:r(0),end:r(1)}]}})).toBe(false);
  closed.cutArchive!.groups=[{id:'g',entryIds:[trace.id]}];expect(finishGapTraces(closed)).toEqual([]);
 });
 it('does not write the document',()=>{
  const closed=applySequenceCommand(lane([[0,0,90],[90,120,180]]),{type:'ripple-delete',startFrame:90,endFrame:120}),before=JSON.stringify(closed);
  finishGapTraces(closed);finishBandTrackId(closed);expect(JSON.stringify(closed)).toBe(before);
 });
});

const red=(start:number,end:number,ends:{leftClipId?:string;rightClipId?:string},flowId='take-v')=>({start,end,...ends,candidateId:expect.any(String),flowId});

describe('finishCutBands: red inside a gap (§4.2)',()=>{
 it('same flow, u = g: a plain trim of the left end turns the whole gap red, with both ends pullable',()=>{
  const d=applySequenceCommand(lane([[0,0,90],[90,90,210]]),{type:'trim',clipId:'take-v0',edge:'end',frame:80});
  const bands=finishCutBands(d,'v');
  expect(bands.gaps).toEqual([{start:80,end:90,leftClipId:'take-v0',rightClipId:'take-v1',reds:[red(80,90,{leftClipId:'take-v0',rightClipId:'take-v1'})],grays:[],hiddenFrames:0}]);
  expect(bands.unresolved).toEqual([]);expect(bands.trackId).toBe('v');expect(bands.revision).toBe(d.revision);
 });
 it('same flow, u > g: the whole gap is red and the rest is counted for after closing',()=>{
  const bands=finishCutBands(lane([[0,0,80],[90,85,210]]),'v');
  expect(bands.gaps[0]).toMatchObject({start:80,end:85,reds:[red(80,85,{leftClipId:'take-v0',rightClipId:'take-v1'})],grays:[],hiddenFrames:5});
 });
 it('same flow, u < g: red right after the left clip, the rest is an empty gap',()=>{
  const bands=finishCutBands(lane([[0,0,80],[90,100,210]]),'v');
  expect(bands.gaps[0]).toMatchObject({start:80,end:100,reds:[red(80,90,{leftClipId:'take-v0'})],grays:[{start:90,end:100}],hiddenFrames:0});
 });
 it('same flow, material continuing only into the right clip: red before the right clip',()=>{
  // 間の 3-4 秒は記録済み（詰めて消した）。左の続きは無く、右の頭の手前 4-4.33 秒だけが空いている
  const cut=applySequenceCommand(lane([[0,0,300]]),{type:'ripple-delete',startFrame:90,endFrame:120});
  const right=cut.clips.find(c=>c.trackId==='v'&&c.startFrame===90)!;
  const d=applySequenceCommand(cut,{type:'trim',clipId:right.id,edge:'start',frame:100});
  expect(finishCutBands(d,'v').gaps).toEqual([{start:90,end:100,leftClipId:'take-v0',rightClipId:right.id,reds:[red(90,100,{rightClipId:right.id})],grays:[],hiddenFrames:0}]);
 });
 it('different flows: the left tail and the right head share the gap, the rest is empty',()=>{
  // take は素材 0-9 秒（尻 30 コマ）、take2 は素材 1-4 秒（頭 30 コマ）。空き 270-350
  const d=lane([[30,350,90]],'take2','take2',lane([[0,0,270]]));
  expect(finishCutBands(d,'v').gaps).toEqual([{start:270,end:350,leftClipId:'take-v0',rightClipId:'take2-v1',
   reds:[red(270,300,{leftClipId:'take-v0'}),red(320,350,{rightClipId:'take2-v1'},'take2-v')],grays:[{start:300,end:320}],hiddenFrames:0}]);
 });
 it('a gap before the first clip shows the head of that clip',()=>{
  expect(finishCutBands(lane([[30,30,90]],'take2','take2'),'v').gaps).toEqual([{start:0,end:30,leftClipId:null,rightClipId:'take2-v0',reds:[red(0,30,{rightClipId:'take2-v0'},'take2-v')],grays:[],hiddenFrames:0}]);
 });
 it('deleting a split piece leaves its material red in place (§2.2 delete)',()=>{
  const d=applySequenceCommand(lane([[0,0,90],[90,90,60],[150,150,150]]),{type:'delete',clipIds:['take-v1']});
  expect(finishCutBands(d,'v').gaps).toEqual([{start:90,end:150,leftClipId:'take-v0',rightClipId:'take-v2',reds:[red(90,150,{leftClipId:'take-v0',rightClipId:'take-v2'})],grays:[],hiddenFrames:0}]);
 });
 it('a plain trim of an unsplit clip shows its tail before the next clip (§3.3)',()=>{
  const d=applySequenceCommand(lane([[0,300,90]],'take2','take2',lane([[0,0,300]],'take',null)),{type:'trim',clipId:'take-v0',edge:'end',frame:240});
  expect(finishCutBands(d,'v').gaps).toEqual([{start:240,end:300,leftClipId:'take-v0',rightClipId:'take2-v1',reds:[red(240,300,{leftClipId:'take-v0'},'take-v0')],grays:[],hiddenFrames:0}]);
 });
 it('hides an empty part covered by an upper video track, but keeps the red',()=>{
  const d=lane([[0,0,80],[90,100,210]]);d.tracks.push({id:'v2',kind:'visual',name:'上',enabled:true});d.clips.push({...video('cover','v2',85,20),content:{kind:'image',assetId:'img'}});
  expect(finishCutBands(d,'v').gaps[0]).toMatchObject({reds:[red(80,90,{leftClipId:'take-v0'})],grays:[]});
 });
 it('keeps the inner red of a flow whose head or tail overlaps another flow',()=>{
  // fa は素材 0-3 秒と 4-6 秒（内側 3-4 秒）。fb は素材 8-9 秒。fa の尻と fb の頭・尻は重なって落ちるが、fa の内側は残る
  const d=lane([[240,200,30]],'take','fb',lane([[0,0,90],[120,100,60]],'take','fa'));
  const bands=finishCutBands(d,'v');
  expect(bands.gaps).toEqual([
   {start:90,end:100,leftClipId:'take-v0',rightClipId:'take-v1',reds:[red(90,100,{leftClipId:'take-v0',rightClipId:'take-v1'},'fa-v')],grays:[],hiddenFrames:20},
   {start:160,end:200,leftClipId:'take-v1',rightClipId:'take-v2',reds:[],grays:[{start:160,end:200}],hiddenFrames:0}]);
  expect(bands.unresolved).toEqual([{flowId:'fa-v',clipId:'take-v1',reason:'overlap'},{flowId:'fb-v',clipId:'take-v2',reason:'overlap'}]);
 });
 it('keeps the head of a flow whose tail alone overlaps another flow',()=>{
  // fa は素材 1-3 秒と 4-6 秒（頭 0-1・尻 6-10）。fb は入出点つきの差し込み（窓 7-10 秒）で 8-9 秒を使う。
  // fa の尻と fb の頭・尻は重なって落ちるが、fa の頭 0-1 秒は候補に残る
  const d=lane([[240,200,30]],'take','fb',lane([[30,30,60],[120,90,60]],'take','fa'));
  for(const c of d.clips.filter(c=>c.continuationGroupId?.startsWith('fb-')))c.clock={offset:r(30),rate:r(1),duration:r(90)};
  const bands=finishCutBands(d,'v');
  expect(bands.gaps).toEqual([
   {start:0,end:30,leftClipId:null,rightClipId:'take-v0',reds:[red(0,30,{rightClipId:'take-v0'},'fa-v')],grays:[],hiddenFrames:0},
   {start:150,end:200,leftClipId:'take-v1',rightClipId:'take-v2',reds:[],grays:[{start:150,end:200}],hiddenFrames:0}]);
  expect(bands.unresolved).toEqual([{flowId:'fa-v',clipId:'take-v1',reason:'overlap'},{flowId:'fb-v',clipId:'take-v2',reason:'overlap'}]);
 });
 it('same flow with a saved cut between: the left continuation and the right head are both red',()=>{
  // 90-120（素材 3-4 秒）を詰めて記録 → R の頭を 100 へ → L の尻を 80 へ。空き 80-100 に L の続き 80-90 と R の手前 120-130 がある
  const cut=applySequenceCommand(lane([[0,0,300]]),{type:'ripple-delete',startFrame:90,endFrame:120});
  const right=cut.clips.find(c=>c.trackId==='v'&&c.startFrame===90)!;
  const d=applySequenceCommand(applySequenceCommand(cut,{type:'trim',clipId:right.id,edge:'start',frame:100}),{type:'trim',clipId:'take-v0',edge:'end',frame:80});
  expect(finishCutBands(d,'v').gaps).toEqual([{start:80,end:100,leftClipId:'take-v0',rightClipId:right.id,
   reds:[red(80,90,{leftClipId:'take-v0'}),red(90,100,{rightClipId:right.id})],grays:[],hiddenFrames:0}]);
 });
 it('boundaries: adjacent clips make no gap, a one-frame gap is red, and a left tail that fills the gap leaves no right red',()=>{
  expect(finishCutBands(lane([[0,0,90],[90,90,210]]),'v').gaps).toEqual([]);
  expect(finishCutBands(lane([[0,0,90],[120,90,180]]),'v').gaps).toEqual([]);// 詰めてある境目は空きではない
  const one=applySequenceCommand(lane([[0,0,90],[90,90,210]]),{type:'trim',clipId:'take-v0',edge:'end',frame:89});
  expect(finishCutBands(one,'v').gaps).toEqual([{start:89,end:90,leftClipId:'take-v0',rightClipId:'take-v1',reds:[red(89,90,{leftClipId:'take-v0',rightClipId:'take-v1'})],grays:[],hiddenFrames:0}]);
  // take の尻 30 コマが空き 20 コマを全部埋める。take2 の頭（30 コマ）の赤は 0 コマなので出さない
  const filled=lane([[30,290,90]],'take2','take2',lane([[0,0,270]]));
  expect(finishCutBands(filled,'v').gaps).toEqual([{start:270,end:290,leftClipId:'take-v0',rightClipId:'take2-v1',reds:[red(270,290,{leftClipId:'take-v0'})],grays:[],hiddenFrames:0}]);
 });
});

describe('finishCutBands: cuts that are not shown, with the reason counted (§4.1)',()=>{
 const trimmed=()=>applySequenceCommand(lane([[0,0,90],[90,90,210]]),{type:'trim',clipId:'take-v0',edge:'end',frame:80});
 const only=(d:SequenceDocument)=>{const b=finishCutBands(d,'v');return {reds:b.gaps.flatMap(g=>g.reds),grays:b.gaps.flatMap(g=>g.grays),unresolved:b.unresolved};};
 it('transition at the seam',()=>{
  const d=trimmed();d.transitions=[{id:'t',trackId:'v',outClipId:'take-v0',inClipId:'take-v1',kind:'crossfade',startFrame:70,durationFrames:10}];
  expect(only(d)).toEqual({reds:[],grays:[{start:80,end:90}],unresolved:[{flowId:'take-v',clipId:'take-v0',reason:'transition'}]});
 });
 it('registered speed',()=>{
  const d=trimmed();Object.assign(d.clips.find(c=>c.id==='take-v1')!,{speed:{}});
  expect(only(d).unresolved).toEqual([{flowId:'take-v',clipId:'take-v0',reason:'speed'}]);expect(only(d).reds).toEqual([]);
 });
 it('pieces placed out of source order',()=>{
  expect(only(lane([[90,0,210],[0,220,80]])).unresolved).toEqual([{flowId:'take-v',clipId:'take-v0',reason:'reorder'}]);
 });
 it('video with no link while the same source has audio',()=>{
  const d=trimmed();for(const c of d.clips)delete c.linkGroupId;
  expect(only(d).unresolved).toEqual([{flowId:'take-v',clipId:'take-v0',reason:'unlinked-video-audio'}]);
 });
 it('a link broken on one piece only',()=>{
  const d=trimmed();delete d.clips.find(c=>c.id==='take-a1')!.linkGroupId;
  expect(only(d).unresolved).toEqual([{flowId:'take-v',clipId:'take-v0',reason:'partial-link'}]);
 });
 it('two flows claiming the same unused source',()=>{
  const d=lane([[180,120,120]],'take','fb',lane([[0,0,90]],'take','fa'));
  expect(only(d).unresolved).toEqual([{flowId:'fa-v',clipId:'take-v0',reason:'overlap'},{flowId:'fb-v',clipId:'take-v1',reason:'overlap'}]);
 });
 it('counts a flow refused by detection once per gap it touches, its head and its tail (final review I-2)',()=>{
  // 同じ素材のループ音があると、頭と尻の両方で範囲不明の理由が出る（検出は同じ流れで 2 件返す）
  const d=lane([[30,400,60]],'take2','take2',lane([[90,100,90]],'take','mid'));
  d.tracks.push({id:'bgm',kind:'audio',name:'BGM',enabled:true});
  d.clips.push({id:'loop',name:'ループ',trackId:'bgm',startFrame:0,durationFrames:30,clock:{offset:r(0),rate:r(1),duration:r(300)},content:{kind:'audio',assetId:'take',streamIndex:1,sourceIn:r(0),rate:r(1),role:'music',loop:true,settings}});
  const b=finishCutBands(d,'v');
  expect(b.unresolved).toEqual([{flowId:'mid-v',clipId:'take-v0',reason:'overlap'},{flowId:'mid-v',clipId:'take-v0',reason:'overlap'}]);
  expect(b.gaps.flatMap(g=>g.reds)).toEqual([red(370,400,{rightClipId:'take2-v1'},'take2-v')]);
  expect(finishBandNotice(b.unresolved)).toBe('赤く出せない切り口が 2 か所あります（他の使用と重なる 2）');
 });
 it('counts reasons in one line',()=>{
  const issues:FinishBandIssue[]=[{flowId:'a',clipId:'1',reason:'transition'},{flowId:'b',clipId:'2',reason:'reorder'},{flowId:'c',clipId:'3',reason:'transition'}];
  expect(finishBandNotice(issues)).toBe('赤く出せない切り口が 3 か所あります（転換 2・並べ替え 1）');expect(finishBandNotice([])).toBe('');
 });
 // 最終レビュー Important 2（数え方と文だけ。片ごとに断る形は段 3）: 速度・連動しないトリムは流れ全体の赤を出さない。案内は出せなかった空きを数え、何のためかを文で言う。
 it('counts every gap of a flow with a speed piece, and says so in words (final review I-2)',()=>{
  const d=lane([[0,0,80],[90,90,80],[180,180,80],[270,270,30]]);Object.assign(d.clips.find(c=>c.id==='take-v1')!,{speed:{}});
  const b=finishCutBands(d,'v');
  expect(b.gaps).toHaveLength(3);expect(b.gaps.flatMap(g=>g.reds)).toEqual([]);
  expect(b.unresolved.map(i=>i.reason)).toEqual(['speed','speed','speed']);
  expect(finishBandNotice(b.unresolved)).toBe('この動画は、速度を変えた所があるため、赤を出せません（3 か所）');
 });
 it('counts every gap of a flow trimmed without its linked audio, and says so in words (final review I-2)',()=>{
  const d=applySequenceCommand(lane([[0,0,80],[90,90,80],[180,180,120]]),{type:'trim',clipId:'take-v1',edge:'end',frame:165,linked:false});
  const b=finishCutBands(d,'v');
  expect(b.gaps).toHaveLength(2);expect(b.gaps.flatMap(g=>g.reds)).toEqual([]);
  expect(b.unresolved.map(i=>i.reason)).toEqual(['partial-link','partial-link']);
  expect(finishBandNotice(b.unresolved)).toBe('この動画は、映像と音を別々に編集した所（リンク解除・連動しないトリム）があるため、赤を出せません（2 か所）');
 });
 it('names how many videos, and adds the other cuts after the sentence (final review I-2)',()=>{
  const issues:FinishBandIssue[]=[{flowId:'a',clipId:'1',reason:'speed'},{flowId:'b',clipId:'2',reason:'reorder'},{flowId:'c',clipId:'3',reason:'speed'},{flowId:'a',clipId:'4',reason:'speed'}];
  expect(finishBandNotice(issues)).toBe('2 本の動画は、速度を変えた所があるため、赤を出せません（3 か所）。ほかに赤く出せない切り口が 1 か所あります（並べ替え 1）');
 });
});

describe('finishCutBands: one calculation per document (§4.1)',()=>{
 it('returns the same object for the same document and track, and does not write the document',()=>{
  const d=lane([[0,0,80],[90,100,210]]),before=JSON.stringify(d),count=finishCutBandsStats.computed;
  const first=finishCutBands(d,'v');expect(finishCutBands(d,'v')).toBe(first);expect(finishCutBandsStats.computed).toBe(count+1);
  expect(finishCutBands(structuredClone(d),'v')).not.toBe(first);expect(finishCutBandsStats.computed).toBe(count+2);
  expect(JSON.stringify(d)).toBe(before);
 });
 it('returns traces and no gaps without a band track',()=>{
  const closed=applySequenceCommand(lane([[0,0,90],[90,120,180]]),{type:'ripple-delete',startFrame:90,endFrame:120});
  expect(finishCutBands(closed,null)).toMatchObject({trackId:null,gaps:[],unresolved:[],traces:finishGapTraces(closed)});
 });
});
