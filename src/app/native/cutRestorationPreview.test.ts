import {expect,it} from 'vitest';
import {applySequenceCommand,previewCutRestoration} from '../../core/sequence/commands';
import {fixture} from '../../core/sequence/fixtures';
import type {SequenceDocument} from '../../core/sequence/model';
import {createCutRestorationPreview} from './cutRestorationPreview';
import {F0,scopedCut} from '../../core/sequence/rippleScope.fixture';

/** カット記録が 2 区間ある文書。 */
const archived=()=>applySequenceCommand(applySequenceCommand(fixture(),{type:'ripple-delete',startFrame:10,endFrame:20}),{type:'ripple-delete',startFrame:30,endFrame:45});
function counting(){
  const calls:string[]=[];
  const preview=createCutRestorationPreview((document,entryId,range,atFrame)=>{calls.push(entryId);return previewCutRestoration(document,entryId,range,atFrame);});
  return {calls,preview};
}
const fresh=(document:SequenceDocument,id:string,range?:{startFrame:number;endFrame:number})=>{
  try{return {duration:previewCutRestoration(document,id,range).durationFrames,error:null};}
  catch(cause){return {duration:null,error:cause instanceof Error?cause.message:String(cause)};}
};

it('returns what the uncached preview returns, for each entry and range, including its errors',()=>{
  const d=archived(),{preview}=counting();
  for(const entry of d.cutArchive!.entries){
    expect(preview(d,entry.id)).toEqual(fresh(d,entry.id));
    expect(preview(d,entry.id,{startFrame:0,endFrame:5})).toEqual(fresh(d,entry.id,{startFrame:0,endFrame:5}));
    expect(preview(d,entry.id,{startFrame:0,endFrame:999})).toEqual(fresh(d,entry.id,{startFrame:0,endFrame:999}));
  }
  expect(preview(d,d.cutArchive!.entries[0]!.id,{startFrame:0,endFrame:999}).error).toBeTruthy();
  expect(preview(d,'missing')).toEqual(fresh(d,'missing'));
});

it('reuses the previews when an edit changed only clips, and still returns the same values',()=>{
  const d=archived(),{calls,preview}=counting(),ids=d.cutArchive!.entries.map(entry=>entry.id);
  for(const id of ids)preview(d,id);
  const computed=calls.length;
  // 適用（rebuild）と同じ形: クリップの並びとカット記録の写しは新しく、素材・文字起こしなどは同じオブジェクト。
  const next={...d,revision:d.revision+1,clips:d.clips.map(clip=>clip.id==='clip-6'?{...clip,name:'改名'}:clip),cutArchive:structuredClone(d.cutArchive)};
  for(const id of ids)expect(preview(next,id)).toEqual(fresh(next,id));
  expect(calls.length).toBe(computed);
  // 実際の Delete: 編集指示は命令ごとに新しい配列になり、消したクリップを境目に持つ区間は境目だけ書き換わる。どちらも下見は読まない。
  const noted=applySequenceCommand(next,{type:'add-edit-note',at:'2026-10-25T00:00:00.000Z',frame:5,text:'指示'} as never);
  for(const id of ids)expect(preview(noted,id)).toEqual(fresh(noted,id));
  const before=calls.length;
  const withDetails={...noted,editNoteMarkerDetails:{[noted.editNotes![0]!.id]:{durationFrames:12,comment:'続き'}}};
  for(const id of ids)expect(preview(withDetails,id)).toEqual(fresh(withDetails,id));
  expect(calls.length).toBe(before);
  const deleted=applySequenceCommand(noted,{type:'delete',clipIds:['music']});
  expect(deleted.transcripts).toBe(noted.transcripts);
  expect(deleted.editNotes).not.toBe(noted.editNotes);
  expect(deleted.cutArchive!.entries.some((entry,index)=>JSON.stringify(entry.boundary)!==JSON.stringify(noted.cutArchive!.entries[index]!.boundary))).toBe(true);
  for(const id of ids)expect(preview(deleted,id)).toEqual(fresh(deleted,id));
  expect(calls.length).toBe(before);
});

it('a band without a record or a track scope ignores the restore location, as before stage 3d',()=>{
  const d=archived(),entry=d.cutArchive!.entries[0]!;entry.boundary.ambiguous=true;
  const {preview,calls}=counting();
  // 曖昧な境目の理由は一覧の行が別に出す。下見は戻る長さだけを計算し、位置ごとに作り直さない。
  const light=preview(d,entry.id);
  expect(light).toEqual({duration:entry.durationFrames,error:null});
  expect(preview(d,entry.id,undefined,0)).toEqual(light);
  expect(preview(d,entry.id,undefined,40)).toEqual(light);
  expect(calls).toHaveLength(1);
});

it('weight watch: with 30 cut bands, one live edit rebuilds none of the previews',()=>{
  let d=fixture();
  // 後ろから詰めるので、前の位置はずれない。
  for(let index=29;index>=0;index--)d=applySequenceCommand(d,{type:'ripple-delete',startFrame:index*9+5,endFrame:index*9+7});
  const ids=d.cutArchive!.entries.map(entry=>entry.id);
  expect(ids).toHaveLength(30);
  const {calls,preview}=counting();
  for(const id of ids)preview(d,id);
  expect(calls).toHaveLength(30);
  const music=d.clips.find(clip=>clip.trackId==='a2'&&clip.startFrame<100&&100<clip.startFrame+clip.durationFrames)!;
  const edited=applySequenceCommand(d,{type:'split',clipIds:[music.id],frame:100});
  expect(edited.clips).toHaveLength(d.clips.length+1);
  for(const id of ids)expect(preview(edited,id)).toEqual(fresh(edited,id));
  expect(calls).toHaveLength(30);
});

/** ロックで詰めた（版 3 の）文書。帯は段の範囲を持つ。 */
const recorded=()=>scopedCut(F0(),30,60,['bgm']);
it('O4-P01 cache separates ambiguous/original and explicit playhead locations',()=>{
  const d=recorded(),entry=d.cutArchive!.entries[0]!;entry.boundary.ambiguous=true;
  const {preview,calls}=counting();
  expect(preview(d,entry.id).error).toBeTruthy();
  expect(preview(d,entry.id,undefined,0)).toEqual({duration:entry.durationFrames,error:null});
  expect(preview(d,entry.id,undefined,d.sequenceEndFrame+1).error).toBeTruthy();
  expect(preview(d,entry.id,undefined,0)).toEqual({duration:entry.durationFrames,error:null});
  expect(calls).toHaveLength(3);
});
it('keeps only the recent locations of a recorded band',()=>{
  const d=recorded(),entry=d.cutArchive!.entries[0]!;
  const {preview,calls}=counting();
  for(let at=0;at<=40;at++)preview(d,entry.id,undefined,at);
  expect(calls).toHaveLength(41);
  preview(d,entry.id,undefined,40);
  expect(calls).toHaveLength(41);
  preview(d,entry.id,undefined,0);
  expect(calls).toHaveLength(42);
});
it('O4-P02 actual source/timeline role dependencies invalidate success and refusal cache',()=>{
  let base=scopedCut(F0(),30,60,['bgm']);
  base=applySequenceCommand(base,{type:'add-track',track:{id:'new',kind:'visual',name:'追加字幕',enabled:true}});
  const source=structuredClone(base.clips.find(c=>c.trackId==='t'&&c.startFrame===30)!);source.id='new-caption';source.trackId='new';
  const blocked=applySequenceCommand(base,{type:'insert',clips:[source]});
  const allowed=applySequenceCommand(base,{type:'insert',clips:[{...source,anchor:{kind:'timeline'}}]});
  const entry=base.cutArchive!.entries[0]!,{preview,calls}=counting();
  expect(preview(allowed,entry.id).error).toBeNull();
  expect(preview(blocked,entry.id).error).toBeTruthy();
  expect(preview(allowed,entry.id).error).toBeNull();
  expect(calls).toHaveLength(3);
});

it('computes again when a field the preview reads is a different object, or the entry changed',()=>{
  const d=archived(),{calls,preview}=counting(),id=d.cutArchive!.entries[0]!.id;
  preview(d,id);
  const transcripts={...d,transcripts:structuredClone(d.transcripts)};
  expect(preview(transcripts,id)).toEqual(fresh(transcripts,id));
  expect(calls).toHaveLength(2);
  const entry=d.cutArchive!.entries[0]!,renamed={...d,cutArchive:{...d.cutArchive!,entries:[{...entry,clips:entry.clips.map((clip,index)=>index?clip:{...clip,name:'別名'})},...d.cutArchive!.entries.slice(1)]}};
  expect(preview(renamed,id)).toEqual(fresh(renamed,id));
  expect(calls).toHaveLength(3);
});

it('reports an invalid current document like the uncached preview and does not keep that answer',()=>{
  const d=archived(),{preview}=counting(),id=d.cutArchive!.entries[0]!.id;
  preview(d,id);
  const broken={...d,clips:[...d.clips,{...d.clips[0]!}]};
  const answer=preview(broken,id);
  expect(answer).toEqual(fresh(broken,id));expect(answer.duration).toBeNull();
  const repaired={...broken,clips:d.clips};
  expect(preview(repaired,id)).toEqual(fresh(repaired,id));
});
