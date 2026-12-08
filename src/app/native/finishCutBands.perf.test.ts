import {beforeAll,expect,it} from 'vitest';
import {applySequenceCommand} from '../../core/sequence/commands';
import {finishBandTrackId,finishCutBands,finishCutBandsStats} from '../../core/sequence/finishCutBands';
import type {SequenceClip,SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';
import {buildFinishDisplayMap} from './finishDisplayMap';

/** 実案件の大きさ（設計書 §8）: 60 分の 1 本撮り・保存カット 150 件・空き 30 か所・字幕 100 本・BGM。 */
function large():SequenceDocument{
 const settings={gainDb:0,muted:false,fadeInFrames:0,fadeOutFrames:0},seconds=3600,frames=seconds*30;
 let d:SequenceDocument={schemaVersion:2,id:'large',name:'大きい案件',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:frames,background:'#000',
  assets:[{id:'take',kind:'media',name:'take',file:'take.mp4',fingerprint:'t',streams:[{index:0,kind:'video',codec:'h264',duration:r(seconds),frameRate:r(30),width:320,height:180},{index:1,kind:'audio',codec:'aac',duration:r(seconds),sampleRate:48000,channels:2}]},
   {id:'song',kind:'media',name:'song',file:'song.mp3',fingerprint:'s',streams:[{index:0,kind:'audio',codec:'mp3',duration:r(seconds),sampleRate:48000,channels:2}]}],
  tracks:[{id:'v',kind:'visual',name:'映像',enabled:true},{id:'t',kind:'visual',name:'字幕',enabled:true},{id:'a',kind:'audio',name:'原音',enabled:true},{id:'bgm',kind:'audio',name:'BGM',enabled:true}],
  clips:[
   {id:'v',name:'映像',trackId:'v',startFrame:0,durationFrames:frames,linkGroupId:'av',clock:{offset:r(0),rate:r(1),duration:r(frames)},content:{kind:'video',assetId:'take',streamIndex:0,sourceIn:r(0),rate:r(1)}},
   {id:'a',name:'原音',trackId:'a',startFrame:0,durationFrames:frames,linkGroupId:'av',clock:{offset:r(0),rate:r(1),duration:r(frames)},content:{kind:'audio',assetId:'take',streamIndex:1,sourceIn:r(0),rate:r(1),role:'speech',loop:false,settings}},
   {id:'song',name:'曲',trackId:'bgm',startFrame:0,durationFrames:frames,clock:{offset:r(0),rate:r(1),duration:r(frames)},content:{kind:'audio',assetId:'song',streamIndex:0,sourceIn:r(0),rate:r(1),role:'music',loop:false,settings}},
   ...Array.from({length:100},(_,i):SequenceClip=>({id:`caption-${i}`,name:'字幕',trackId:'t',startFrame:i*900,durationFrames:60,clock:{offset:r(0),rate:r(1),duration:r(60)},content:{kind:'telop',data:{text:`字幕 ${i}`}}}))],
  transcripts:[],transitions:[],ducking:{enabled:false,strength:'mid'}};
 // 後ろから詰めて消す（前の位置がずれない）。保存カット 150 件・映像の片 151 本
 for(let k=149;k>=0;k--)d=applySequenceCommand(d,{type:'ripple-delete',startFrame:k*600+300,endFrame:k*600+330});
 // 5 本に 1 本を隙間を残して消す（リンクした原音も消える）。空き 30 か所
 const pieces=d.clips.filter(c=>c.trackId==='v').sort((x,y)=>x.startFrame-y.startFrame);
 return applySequenceCommand(d,{type:'delete',clipIds:pieces.filter((_,i)=>i%5===2).map(c=>c.id)});
}
const sorted=(values:number[])=>[...values].sort((a,b)=>a-b);
const median=(values:number[])=>sorted(values)[Math.floor(values.length/2)]!;
let doc:SequenceDocument;
beforeAll(()=>{doc=large();},120000);

/**
 * 合格線（2026-11-18 の監督の決定）: finishCutBands の中央値 16ms 以内（60Hz の 1 コマ）。絶対値の 1 本だけ。
 *  決め方: Task 6 の実測（493 クリップ・保存カット 150・空き 30、15 回ずつを 9 回。task6-perf.txt）で
 *  finishCutBands 中央値 2.42〜2.65ms（最大 4.9〜7.3ms）、buildFinishDisplayMap 中央値 0.57〜1.27ms。
 *  設計書 §8 の「今の表示の計算の 2 倍以内」は比べる相手が約 1ms と小さく 6 回中 5 回落ちたので外した。
 *  16ms は実測の中央値の約 6 倍・最大の約 2 倍。表示の計算の時間は比べずに記録だけ残す。
 *  段 1 のレビュー指摘の直しの後（2026-11-18・6 回。stage1-fix-perf.txt）: finishCutBands 中央値 2.43〜3.96ms（最大 5.0〜8.4ms）。
 */
it('stays within one 60 Hz frame on a project of real size (§8)',()=>{
 const track=finishBandTrackId(doc);expect(track).toBe('v');
 expect(doc.clips.length).toBeGreaterThan(300);expect(doc.cutArchive!.entries).toHaveLength(150);
 const map:number[]=[],bands:number[]=[];
 for(let i=0;i<15;i++){
  const copy=structuredClone(doc);   // 毎回新しい文書（使い回しを効かせない）
  let at=performance.now();buildFinishDisplayMap(copy);map.push(performance.now()-at);
  at=performance.now();finishCutBands(copy,track);bands.push(performance.now()-at);
 }
 const range=(v:number[])=>({min:sorted(v)[0],median:median(v),max:sorted(v)[v.length-1]});
 const measured={displayMapMs:range(map),bandsMs:range(bands),clips:doc.clips.length,entries:doc.cutArchive!.entries.length,gaps:finishCutBands(doc,track).gaps.length};
 console.log(`finish-cut-bands-perf ${JSON.stringify(measured)}`);
 expect(measured.gaps).toBe(30);
 expect(measured.bandsMs.median).toBeLessThanOrEqual(16);
},60000);

it('does not calculate again for the same document while dragging or scrolling (§8)',()=>{
 const track=finishBandTrackId(doc),first=finishCutBands(doc,track),count=finishCutBandsStats.computed;
 for(let i=0;i<100;i++)expect(finishCutBands(doc,track)).toBe(first);
 expect(finishCutBandsStats.computed).toBe(count);
});
