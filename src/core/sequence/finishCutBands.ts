import {clipEnd,sourceTimeAt,type CutArchiveEntry,type SequenceClip,type SequenceDocument} from './model';
import {mainTracks} from './mainTrack';
import {referenceOnly,resolveCutBoundary} from './cutArchive';
import {inspectNativeSourceGaps,sourceFlowId,type NativeSourceGapCandidate,type NativeSourceGapInspection} from './sourceGapRecovery';
import {compareTime,type Rational} from './time';

/** 設計 §3.4: 赤い帯を出す映像の段。①主トラックに映像があればそこ ②無ければ映像の長さの合計が最長の段
 * ③同じなら文書で先の段（いちばん下）。映像が 1 本も無ければ null。段を画面で変える操作は持たない。 */
export function finishBandTrackId(doc:SequenceDocument):string|null{
 const totals=new Map<string,number>();
 for(const c of doc.clips)if(c.content.kind==='video')totals.set(c.trackId,(totals.get(c.trackId)??0)+c.durationFrames);
 const main=mainTracks(doc).videoTrackId;
 if(main&&totals.has(main))return main;
 let best:string|null=null,length=0;
 for(const t of doc.tracks)if(t.kind==='visual'&&(totals.get(t.id)??0)>length){best=t.id;length=totals.get(t.id)!;}
 return best;
}

/** 設計 §4.3: 空きを詰めた跡。クリップ 0 個・元素材の記録なし・参照の時間だけの記録（cutArchive.ts:99）でない。 */
export function isGapTrace(entry:CutArchiveEntry):boolean{
 return entry.clips.length===0&&!entry.sourceRecovery&&!entry.legacyRecovery&&!referenceOnly(entry);
}
export interface FinishGapTrace {entryId:string;frame:number|null;durationFrames:number}
/** 組に入っていない跡だけ（組の中の跡は段 3 まで今の帯のまま）。位置が決まらなければ frame は null（印を出さない）。 */
export function finishGapTraces(doc:SequenceDocument):FinishGapTrace[]{
 const grouped=new Set(doc.cutArchive?.groups?.flatMap(g=>g.entryIds)??[]);
 return (doc.cutArchive?.entries??[]).filter(e=>!grouped.has(e.id)&&isGapTrace(e))
  .map(e=>({entryId:e.id,frame:resolveCutBoundary(doc,e).frame,durationFrames:e.durationFrames}));
}

export type FinishBandReason='speed'|'transition'|'reorder'|'partial-link'|'unlinked-video-audio'|'unknown-duration'|'overlap'|'other';
/** 完成のコマ。leftClipId は終わりを引ける L、rightClipId は始まりを引ける R。 */
export interface FinishGapRed {start:number;end:number;leftClipId?:string;rightClipId?:string;candidateId:string;flowId:string}
export interface FinishGap {start:number;end:number;leftClipId:string|null;rightClipId:string;reds:FinishGapRed[];grays:{start:number;end:number}[];hiddenFrames:number}
export interface FinishBandIssue {flowId:string;clipId:string;reason:FinishBandReason}
export interface FinishCutBands {documentId:string;revision:number;trackId:string|null;gaps:FinishGap[];traces:FinishGapTrace[];unresolved:FinishBandIssue[]}
/** 計算した回数（試験と性能の確かめだけが読む）。 */
export const finishCutBandsStats={computed:0};

const ISSUE_REASONS:Record<string,FinishBandReason>={
 'registered-timing-needs-projection':'speed',
 'ambiguous-av-link':'partial-link','incomplete-av-link':'partial-link','mixed-av-lineage':'partial-link','incomplete-av-lineage':'partial-link',
 'av-window-mismatch':'partial-link','av-domain-mismatch':'partial-link','partial-av-archive':'partial-link','audio-link-needs-video-owner':'partial-link',
 'overlapping-other-use':'overlap','other-use-timing-unknown':'overlap','archived-other-use-timing-unknown':'overlap','no-compatible-owner-duration':'unknown-duration',
};
/** 検出が頭・尻の候補だけを落とし、内側の候補は残す理由（sourceGapRecovery.ts の §3.3 の差し引き）。頭と尻のどちらを落としたかは理由に残らないので、
 * 先に候補を探し、候補が見つからない外側の端だけで断る。 */
const OUTER_ONLY_ISSUES=new Set(['overlapping-other-use','archived-other-use-timing-unknown']);
const LABELS:Record<FinishBandReason,string>={speed:'速度',transition:'転換',reorder:'並べ替え','partial-link':'リンクの一部外れ','unlinked-video-audio':'リンクなしの映像','unknown-duration':'長さ不明',overlap:'他の使用と重なる',other:'その他'};
const inspections=new WeakMap<SequenceDocument,NativeSourceGapInspection>();
const results=new WeakMap<SequenceDocument,Map<string,FinishCutBands>>();
type Material={candidate:NativeSourceGapCandidate;frames:number};
/** 1 回の計算の文脈。issueFlows は、今の空きで検出の理由を積んだ流れ（同じ空きの中では流れごとに 1 件。空きごとに数え直す）。 */
interface Pass {doc:SequenceDocument;found:NativeSourceGapInspection;unresolved:FinishBandIssue[];issueFlows:Set<string>}

function inspection(doc:SequenceDocument):NativeSourceGapInspection{
 let found=inspections.get(doc);if(!found){found=inspectNativeSourceGaps(doc);inspections.set(doc,found);}return found;
}
const sourceIn=(clip:SequenceClip):Rational=>(clip.content as {sourceIn:Rational}).sourceIn;
/** clip の edge（end＝終わりの続き、start＝始まりの手前）に続く未使用の素材。断った時は理由を積んで 'refused'、素材が無ければ null。 */
function material(pass:Pass,clip:SequenceClip,edge:'start'|'end'):Material|null|'refused'{
 const {doc,found,unresolved,issueFlows}=pass;
 if(clip.content.kind!=='video')return null;
 const flowId=sourceFlowId(clip),refuse=(reason:FinishBandReason)=>{unresolved.push({flowId,clipId:clip.id,reason});return 'refused' as const;};
  // 検出の理由は流れの性質なので、同じ空きの中では 1 件と数え、空きごとに 1 件ずつ数える（出せなかった切り口の数。最終レビュー Important 2）。
 const refuseIssue=(reason:string)=>{if(issueFlows.has(flowId))return 'refused' as const;issueFlows.add(flowId);return refuse(ISSUE_REASONS[reason]??'other');};
 const pieces=doc.clips.filter(c=>c.content.kind==='video'&&sourceFlowId(c)===flowId).sort((a,b)=>compareTime(sourceIn(a),sourceIn(b)));
 const issue=found.issues.find(i=>i.continuationGroupId===flowId&&!OUTER_ONLY_ISSUES.has(i.reason));
 if(issue)return refuseIssue(issue.reason);
 if(doc.transitions.some(t=>edge==='end'?t.outClipId===clip.id:t.inClipId===clip.id))return refuse('transition');
 if(pieces.some((p,i)=>i>0&&p.startFrame<clipEnd(pieces[i-1]!)))return refuse('reorder');
 const linked=!!clip.linkGroupId&&doc.clips.some(c=>c.id!==clip.id&&c.linkGroupId===clip.linkGroupId);
 const assetId=clip.content.assetId;
 if(!linked&&doc.clips.some(c=>c.content.kind==='audio'&&c.content.assetId===assetId))return refuse('unlinked-video-audio');
 const at=edge==='end'?sourceTimeAt(clip,clipEnd(clip),doc.fps):clip.content.sourceIn;
 const candidate=found.candidates.find(c=>edge==='end'
  ?c.leftOwnerIds.includes(clip.id)&&compareTime(c.source.start,at)===0
  :c.rightOwnerIds.includes(clip.id)&&compareTime(c.source.end,at)===0);
 if(!candidate){
  const outer=edge==='start'?pieces[0]?.id===clip.id:pieces.at(-1)?.id===clip.id;
  const dropped=outer&&found.issues.find(i=>i.continuationGroupId===flowId&&OUTER_ONLY_ISSUES.has(i.reason));
  return dropped?refuseIssue(dropped.reason):null;
 }
 const choice=candidate.ownerChoices.find(o=>o.side===(edge==='end'?'left':'right')&&o.ownerClipId===clip.id);
 if(!choice||choice.durationFrames===null)return refuse('unknown-duration');
 return {candidate,frames:choice.durationFrames};
}
function minus(parts:{start:number;end:number}[],covers:readonly {start:number;end:number}[]):{start:number;end:number}[]{
 return covers.reduce((list,cover)=>list.flatMap(p=>cover.end<=p.start||cover.start>=p.end?[p]:[
  ...(cover.start>p.start?[{start:p.start,end:cover.start}]:[]),...(cover.end<p.end?[{start:cover.end,end:p.end}]:[])]),parts);
}
function gapAt(pass:Pass,left:SequenceClip|null,right:SequenceClip,start:number):FinishGap{
 pass.issueFlows=new Set();
 const end=right.startFrame,g=end-start,reds:FinishGapRed[]=[];let hiddenFrames=0;
 const mark=(from:number,to:number,m:Material,ends:{leftClipId?:string;rightClipId?:string})=>{if(to>from)reds.push({start:from,end:to,...ends,candidateId:m.candidate.id,flowId:m.candidate.continuationGroupId});};
 const sameFlow=!!left&&left.content.kind==='video'&&right.content.kind==='video'&&sourceFlowId(left)===sourceFlowId(right);
 if(sameFlow){
  const l=material(pass,left!,'end');
  if(l!=='refused'){
   // L の続きが R の頭まで続く時は uL＝uR（1 つの素材）。続かない時（間に記録済みが挟まる）は R の手前の素材を別に見て右から置く。
   const touchesRight=!!l&&l.candidate.rightOwnerIds.includes(right.id)&&compareTime(l.candidate.source.end,sourceIn(right))===0;
   let a=0;
   if(l&&l.frames>=g&&touchesRight){mark(start,end,l,{leftClipId:left!.id,rightClipId:right.id});hiddenFrames=l.frames-g;}
   else if(l){a=Math.min(l.frames,g);mark(start,start+a,l,{leftClipId:left!.id});}
   if(!touchesRight){
    const r=material(pass,right,'start');
    if(r&&r!=='refused')mark(end-Math.min(r.frames,g-a),end,r,{rightClipId:right.id});
   }
  }
 }else{
  const l=left?material(pass,left,'end'):null;
  const a=l&&l!=='refused'?Math.min(l.frames,g):0;if(l&&l!=='refused')mark(start,start+a,l,{leftClipId:left!.id});
  const r=material(pass,right,'start');
  if(r&&r!=='refused')mark(end-Math.min(r.frames,g-a),end,r,{rightClipId:right.id});
 }
 return {start,end,leftClipId:left?.id??null,rightClipId:right.id,reds,grays:minus([{start,end}],reds),hiddenFrames};
}

/** 設計 §4.1: 仕上げタブの帯の段の空きを 1 回で読む。文書は書き換えない。同じ文書オブジェクト・同じ段なら同じ結果を返す。 */
export function finishCutBands(doc:SequenceDocument,trackId:string|null):FinishCutBands{
 const key=trackId??'',cached=results.get(doc)?.get(key);if(cached)return cached;
 finishCutBandsStats.computed++;
 const result:FinishCutBands={documentId:doc.id,revision:doc.revision,trackId,gaps:[],traces:finishGapTraces(doc),unresolved:[]};
 if(trackId){
  const pass:Pass={doc,found:inspection(doc),unresolved:result.unresolved,issueFlows:new Set()},index=doc.tracks.findIndex(t=>t.id===trackId);
  const upper=new Set(doc.tracks.slice(index+1).filter(t=>t.kind==='visual').map(t=>t.id));
  const covers=doc.clips.filter(c=>upper.has(c.trackId)&&(c.content.kind==='video'||c.content.kind==='image')).map(c=>({start:c.startFrame,end:clipEnd(c)}));
  const lane=doc.clips.filter(c=>c.trackId===trackId).sort((a,b)=>a.startFrame-b.startFrame||clipEnd(a)-clipEnd(b));
  let previous:SequenceClip|null=null,reach=0;
  for(const clip of lane){
   if(clip.startFrame>reach){const gap=gapAt(pass,previous,clip,reach);gap.grays=minus(gap.grays,covers);result.gaps.push(gap);}
   if(clipEnd(clip)>reach){reach=clipEnd(clip);previous=clip;}
  }
 }
 let byTrack=results.get(doc);if(!byTrack){byTrack=new Map();results.set(doc,byTrack);}byTrack.set(key,result);
 return result;
}
/** 検出が流れ全体を断る理由（速度・映像と音のずれ）と、その文。これらは検出の理由からだけ来るので、理由だけで流れ全体と分かる。
 * 片ごとに断る（赤を出せる所は出す）のは段 3 で持ち主に確かめてから（設計 §4.1）。 */
const WHOLE_FLOW:Partial<Record<FinishBandReason,string>>={speed:'速度を変えた所がある','partial-link':'映像と音を別々に編集した所（リンク解除・連動しないトリム）がある'};
/** 設計 §4.1 の案内の 1 行。0 件なら空文字。 */
export function finishBandNotice(issues:readonly FinishBandIssue[]):string{
 if(!issues.length)return '';
 const sentences:string[]=[],rest=issues.filter(i=>!WHOLE_FLOW[i.reason]);
 for(const [reason,cause] of Object.entries(WHOLE_FLOW) as [FinishBandReason,string][]){
  const these=issues.filter(i=>i.reason===reason);if(!these.length)continue;
  const flows=new Set(these.map(i=>i.flowId)).size;
  sentences.push(`${flows===1?'この動画':`${flows} 本の動画`}は、${cause}ため、赤を出せません（${these.length} か所）`);
 }
 if(rest.length){
  const counts=new Map<FinishBandReason,number>();for(const i of rest)counts.set(i.reason,(counts.get(i.reason)??0)+1);
  sentences.push(`${sentences.length?'ほかに':''}赤く出せない切り口が ${rest.length} か所あります（${[...counts].map(([reason,n])=>`${LABELS[reason]} ${n}`).join('・')}）`);
 }
 return sentences.join('。');
}
