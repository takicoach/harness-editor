import {expect,it} from 'vitest';
import {applySequenceCommand} from '../../core/sequence/commands';
import {finishCutBands,isGapTrace,type FinishGap} from '../../core/sequence/finishCutBands';
import {clipEnd,type SequenceDocument} from '../../core/sequence/model';
import {inspectNativeSourceGaps} from '../../core/sequence/sourceGapRecovery';
import {rational as r} from '../../core/sequence/time';
import {GAP_BLOCKED_NOTICE} from './trackEditing/deleteOps';
import {GAP_CLOSE_HINT,finishGapEdgeRange,finishGapKey,findFinishGap,planFinishGapClose,planFinishGapTrim} from './finishGapPlans';

const settings={gainDb:0,muted:false,fadeInFrames:0,fadeOutFrames:0};
const asset=(id:string)=>({id,kind:'media' as const,name:id,file:`${id}.mp4`,fingerprint:id,streams:[{index:0,kind:'video' as const,codec:'h264',duration:r(10),frameRate:r(30),width:320,height:180},{index:1,kind:'audio' as const,codec:'aac',duration:r(10),sampleRate:48000,channels:2}]});
function empty():SequenceDocument{return {schemaVersion:2,id:'plans',name:'空き',revision:3,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:0,background:'#000',
 assets:[asset('take'),asset('take2')],tracks:[{id:'v',kind:'visual',name:'映像',enabled:true},{id:'a',kind:'audio',name:'原音',enabled:true}],clips:[],transcripts:[],transitions:[],ducking:{enabled:false,strength:'mid'}};}
/** 1 行＝リンクした映像と原音の 1 組 [素材のコマ, 置く位置, 長さ]。窓は素材全体（300 コマ）。flow を渡すとその流れの名前にする。 */
function lane(rows:[number,number,number][],source='take',d=empty(),flow=source):SequenceDocument{
 for(const [from,start,duration] of rows){
  const n=d.clips.length/2,clock={offset:r(from),rate:r(1),duration:r(300)},link=`${flow}-link-${n}`;
  d.clips.push({id:`${flow}-v${n}`,name:'映像',trackId:'v',startFrame:start,durationFrames:duration,linkGroupId:link,continuationGroupId:`${flow}-v`,clock,content:{kind:'video',assetId:source,streamIndex:0,sourceIn:r(from,30),rate:r(1)}},
   {id:`${flow}-a${n}`,name:'原音',trackId:'a',startFrame:start,durationFrames:duration,linkGroupId:link,continuationGroupId:`${flow}-a`,clock:structuredClone(clock),content:{kind:'audio',assetId:source,streamIndex:1,sourceIn:r(from,30),rate:r(1),role:'speech',loop:false,settings}});
 }
 d.sequenceEndFrame=Math.max(0,...d.clips.map(c=>c.startFrame+c.durationFrames));return d;
}
const trimmed=()=>applySequenceCommand(lane([[0,0,90],[90,90,210]]),{type:'trim',clipId:'take-v0',edge:'end',frame:80});
const gapOf=(d:SequenceDocument)=>finishCutBands(d,'v').gaps[0]!;
const withoutRevision=(d:SequenceDocument)=>({...d,revision:0});
type Command=Parameters<typeof applySequenceCommand>[1];
const commandOf=(plan:ReturnType<typeof planFinishGapClose>)=>(plan as {command:Command}).command;
const placed=(d:SequenceDocument)=>d.cutArchive!.entries[0]!.clips.filter(c=>c.trackId==='v').map(c=>[c.startFrame,clipEnd(c)]).sort((x,y)=>x[0]!-y[0]!);
/** 同じ流れの take の 2 片（空き 80-120）と、その間の素材 95-105 を別の流れで生きて使う片（300 から）。途中の赤は差し引きで 2 片に割れる。 */
function split():SequenceDocument{
 const d=lane([[95,300,10]],'take',lane([[0,0,80],[120,120,180]]),'reuse');
 expect(d.clips.filter(c=>c.id.startsWith('reuse')).map(c=>c.continuationGroupId)).toEqual(['reuse-v','reuse-a']);
 return d;
}

it('pulls the left end into the red with a plain linked trim: nothing after it moves and nothing is recorded (§4.2)',()=>{
 const d=trimmed(),gap=gapOf(d);
 expect(finishGapEdgeRange(d,gap,'left')).toEqual({clipId:'take-v0',at:80,min:1,max:90,redStart:80,redEnd:90});
 const command=planFinishGapTrim(d,gap,'left',90);expect(command).toEqual({type:'trim',clipId:'take-v0',edge:'end',frame:90});
 const next=applySequenceCommand(d,command);
 expect(next.clips.filter(c=>c.id.endsWith('0')).map(c=>clipEnd(c))).toEqual([90,90]);   // 映像と原音
 expect(next.clips.filter(c=>c.id.endsWith('1')).map(c=>c.startFrame)).toEqual([90,90]);
 expect(next.sequenceEndFrame).toBe(d.sequenceEndFrame);expect(next.cutArchive).toBeUndefined();
 expect(finishCutBands(next,'v').gaps).toEqual([]);
});
it('pulls the right end into the red, and lets either end go further inward up to one frame of the clip',()=>{
 const d=trimmed(),gap=gapOf(d);
 expect(finishGapEdgeRange(d,gap,'right')).toEqual({clipId:'take-v1',at:90,min:80,max:299,redStart:80,redEnd:90});
 expect(planFinishGapTrim(d,gap,'right',85)).toEqual({type:'trim',clipId:'take-v1',edge:'start',frame:85});
 expect(planFinishGapTrim(d,gap,'left',1)).toEqual({type:'trim',clipId:'take-v0',edge:'end',frame:1});
});
it('refuses a frame beyond the red, below one frame, or unchanged',()=>{
 const d=trimmed(),gap=gapOf(d);
 expect(()=>planFinishGapTrim(d,gap,'left',91)).toThrow('赤い範囲の外');expect(()=>planFinishGapTrim(d,gap,'left',0)).toThrow('赤い範囲の外');
 expect(()=>planFinishGapTrim(d,gap,'left',80)).toThrow('変わっていません');
 const grayOnly=lane([[0,330,300]],'take2',lane([[0,0,300]]));   // どちらも素材を使い切っている（頭・尻なし）
 expect(finishGapEdgeRange(grayOnly,gapOf(grayOnly),'left')).toBeNull();expect(()=>planFinishGapTrim(grayOnly,gapOf(grayOnly),'left',310)).toThrow('引ける端');
});
it('finds the same gap again by its clips after the document changes',()=>{
 const d=trimmed(),key=finishGapKey(gapOf(d));
 expect(findFinishGap(finishCutBands(structuredClone(d),'v'),key)).toEqual(gapOf(d));
 expect(findFinishGap(finishCutBands(applySequenceCommand(d,{type:'trim',clipId:'take-v0',edge:'end',frame:90}),'v'),key)).toBeUndefined();
});
it('closes a gap by filling the red with material first, so the saved cut keeps the same order (§4.6)',()=>{
 // take は素材 0-9 秒（尻 30 コマ）、take2 は素材 1-4 秒（頭 30 コマ）。空き 270-350 のうち 300-320 が灰色
 const d=lane([[30,350,90]],'take2',lane([[0,0,270]])),gap=gapOf(d);
 const plan=planFinishGapClose(d,gap);
 expect(plan).toEqual({command:{type:'batch',commands:[
  {type:'trim',clipId:'take-v0',edge:'end',frame:300},{type:'trim',clipId:'take2-v1',edge:'start',frame:320},{type:'ripple-delete',startFrame:270,endFrame:350}]}});
 const next=applySequenceCommand(d,commandOf(plan));
 expect(next.sequenceEndFrame).toBe(d.sequenceEndFrame-80);
 const entry=next.cutArchive!.entries[0]!;expect(entry.durationFrames).toBe(80);
 expect(entry.clips.filter(c=>c.trackId==='v').map(c=>[c.startFrame,clipEnd(c),c.content.kind==='video'?c.content.assetId:'']).sort((x,y)=>Number(x[0])-Number(y[0]))).toEqual([[0,30,'take'],[50,80,'take2']]);
});
it('closes an all-empty gap into a trace',()=>{
 const d=lane([[0,330,300]],'take2',lane([[0,0,300]])),plan=planFinishGapClose(d,gapOf(d));
 expect(plan).toEqual({command:{type:'ripple-delete',startFrame:300,endFrame:330}});
 const next=applySequenceCommand(d,commandOf(plan));
 expect(isGapTrace(next.cutArchive!.entries[0]!)).toBe(true);
});
it('refuses to close when music or another track crosses the gap, and says the red can still be fixed (§4.6, decision 3)',()=>{
 const d=lane([[30,350,90]],'take2',lane([[0,0,270]]));d.tracks.push({id:'bgm',kind:'audio',name:'BGM',enabled:true});
 d.assets.push({id:'song',kind:'media',name:'song',file:'song.mp3',fingerprint:'s',streams:[{index:0,kind:'audio',codec:'mp3',duration:r(20),sampleRate:48000,channels:2}]});
 d.clips.push({id:'song',name:'曲',trackId:'bgm',startFrame:0,durationFrames:440,clock:{offset:r(0),rate:r(1),duration:r(600)},content:{kind:'audio',assetId:'song',streamIndex:0,sourceIn:r(0),rate:r(1),role:'music',loop:false,settings}});
 const before=withoutRevision(d);
 expect(planFinishGapClose(d,gapOf(d))).toEqual({notice:`${GAP_BLOCKED_NOTICE}${GAP_CLOSE_HINT}`});
 expect(withoutRevision(d)).toEqual(before);
});

// 段 1 からの申し送り (a): 途中の赤が、ほかの流れが生きて使う範囲の差し引きで 2 片に割れる時。
it('keeps each end inside its own piece when the red between two pieces of one flow is split by a live reuse (hand-off a)',()=>{
 const d=split(),gap=gapOf(d);
 expect(gap.reds.map(red=>[red.start,red.end,red.leftClipId??null,red.rightClipId??null])).toEqual([[80,95,'take-v0',null],[105,120,null,'take-v1']]);
 expect(new Set(gap.reds.map(red=>red.candidateId)).size).toBe(2);
 expect(finishGapEdgeRange(d,gap,'left')).toMatchObject({clipId:'take-v0',at:80,max:95,redStart:80,redEnd:95});
 expect(finishGapEdgeRange(d,gap,'right')).toMatchObject({clipId:'take-v1',at:120,min:105,redStart:105,redEnd:120});
 // 生きて使われている 95-105 へは、どちらの端も引けない（同じ素材が 2 か所に出てしまう）
 expect(()=>planFinishGapTrim(d,gap,'left',96)).toThrow('赤い範囲の外');expect(()=>planFinishGapTrim(d,gap,'right',104)).toThrow('赤い範囲の外');
 const plan=planFinishGapClose(d,gap);
 expect(plan).toEqual({command:{type:'batch',commands:[
  {type:'trim',clipId:'take-v0',edge:'end',frame:95},{type:'trim',clipId:'take-v1',edge:'start',frame:105},{type:'ripple-delete',startFrame:80,endFrame:120}]}});
 const next=applySequenceCommand(d,commandOf(plan));
 expect(placed(next)).toEqual([[0,15],[25,40]]);   // 2 片の赤だけが記録に入り、生きて使われている所は空きのまま
 expect(next.clips.find(c=>c.id==='reuse-v2')?.startFrame).toBe(260);
});
it('refuses a gap whose reds claim one end twice instead of choosing one of them (hand-off a)',()=>{
 const d=split(),gap=gapOf(d);
 const twice:FinishGap={...gap,reds:gap.reds.map(red=>({start:red.start,end:red.end,leftClipId:'take-v0',candidateId:red.candidateId,flowId:red.flowId}))};
 expect(finishGapEdgeRange(d,twice,'left')).toBeNull();
 expect(()=>planFinishGapTrim(d,twice,'left',90)).toThrow('引ける端');
 expect(()=>planFinishGapClose(d,twice)).toThrow('空きが変わりました');
});
// 段 1 からの申し送り (b): 置き場所が決まっていない候補（placement.frame が null）。空きの赤は境目の位置ではなく、接するクリップの端から作る。
it('builds the trim and the close from the clip next to the red, never from the placement of its candidate (hand-off b)',()=>{
 const inner=trimmed(),innerGap=gapOf(inner);
 expect(inspectNativeSourceGaps(inner).candidates.find(c=>c.id===innerGap.reds[0]!.candidateId)?.placement).toEqual({frame:null,reason:'boundary-mismatch'});
 const closed=planFinishGapClose(inner,innerGap);
 expect(closed).toEqual({command:{type:'batch',commands:[{type:'trim',clipId:'take-v0',edge:'end',frame:90},{type:'ripple-delete',startFrame:80,endFrame:90}]}});
 expect(placed(applySequenceCommand(inner,commandOf(closed)))).toEqual([[0,10]]);
 // 最初の片の頭（outer-edge・frame null）。0 コマ目からの空きは右の端だけが引ける
 const head=lane([[30,30,270]]),headGap=gapOf(head);
 expect(inspectNativeSourceGaps(head).candidates.find(c=>c.id===headGap.reds[0]!.candidateId)?.placement).toEqual({frame:null,reason:'outer-edge'});
 expect(finishGapEdgeRange(head,headGap,'left')).toBeNull();
 expect(finishGapEdgeRange(head,headGap,'right')).toEqual({clipId:'take-v0',at:30,min:0,max:299,redStart:0,redEnd:30});
 expect(planFinishGapClose(head,headGap)).toEqual({command:{type:'batch',commands:[{type:'trim',clipId:'take-v0',edge:'start',frame:0},{type:'ripple-delete',startFrame:0,endFrame:30}]}});
});
// Task 9 のレビューからの申し送り (i): リンク相手の段（原音）の空きの中に別のクリップ（効果音）がある時。
it('stops each end before another clip inside the gap on the linked track, so the plain trim never collides (hand-off i)',()=>{
 const d=trimmed();
 d.assets.push({id:'pop',kind:'media',name:'pop',file:'pop.wav',fingerprint:'p',streams:[{index:0,kind:'audio',codec:'pcm',duration:r(1),sampleRate:48000,channels:2}]});
 // 原音の段の空き 80-90 の中に効果音 84-88
 d.clips.push({id:'pop',name:'効果音',trackId:'a',startFrame:84,durationFrames:4,clock:{offset:r(0),rate:r(1),duration:r(30)},content:{kind:'audio',assetId:'pop',streamIndex:0,sourceIn:r(0),rate:r(1),role:'effect',loop:false,settings}});
 const gap=gapOf(d);
 expect(gap.reds.map(red=>[red.start,red.end])).toEqual([[80,90]]);
 expect(finishGapEdgeRange(d,gap,'left')).toEqual({clipId:'take-v0',at:80,min:1,max:84,redStart:80,redEnd:90});
 expect(finishGapEdgeRange(d,gap,'right')).toEqual({clipId:'take-v1',at:90,min:88,max:299,redStart:80,redEnd:90});
 expect(()=>applySequenceCommand(d,{type:'trim',clipId:'take-v0',edge:'end',frame:85})).toThrow('重なっています');   // 縮めないと既存の trim が断る所
 expect(()=>planFinishGapTrim(d,gap,'left',85)).toThrow('赤い範囲の外');expect(()=>planFinishGapTrim(d,gap,'right',87)).toThrow('赤い範囲の外');
 expect(clipEnd(applySequenceCommand(d,planFinishGapTrim(d,gap,'left',84)).clips.find(c=>c.id==='take-a0')!)).toBe(84);
 expect(applySequenceCommand(d,planFinishGapTrim(d,gap,'right',88)).clips.find(c=>c.id==='take-a1')!.startFrame).toBe(88);
});
it('refuses a gap taken from an older document instead of trimming from where the clip used to end',()=>{
 const d=trimmed(),stale=gapOf(d),next=applySequenceCommand(d,{type:'trim',clipId:'take-v0',edge:'end',frame:85});
 expect(finishGapEdgeRange(next,stale,'left')).toBeNull();
 expect(()=>planFinishGapTrim(next,stale,'left',90)).toThrow('引ける端');
 expect(()=>planFinishGapClose(next,stale)).toThrow('空きが変わりました');
});
