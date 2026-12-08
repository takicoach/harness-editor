import type {SequenceCommand} from '../../core/sequence/commands';
import type {FinishCutBands,FinishGap,FinishGapRed} from '../../core/sequence/finishCutBands';
import {clipEnd,type SequenceClip,type SequenceDocument} from '../../core/sequence/model';
import type {TrimCommand} from '../../core/sequence/rippleTrim';
import {GAP_BLOCKED_NOTICE} from './trackEditing/deleteOps';

/** left＝空きの左のクリップ L の終わり、right＝右のクリップ R の始まり。 */
export type FinishGapEdge='left'|'right';
/** 設計 §4.6・持ち主の決定 3: 詰めるのを断る時に添える 1 行。 */
export const GAP_CLOSE_HINT='赤い所は詰めずに直せます。詰めるには編集タブで BGM の段をロックしてください';
const GAP_CHANGED='空きが変わりました。選び直してください';

/** 空きは左右のクリップで見分ける（文書が変わっても、同じクリップの間なら同じ空き）。保存しない。 */
export const finishGapKey=(gap:Pick<FinishGap,'leftClipId'|'rightClipId'>):string=>JSON.stringify([gap.leftClipId,gap.rightClipId]);
export function findFinishGap(bands:FinishCutBands,key:string):FinishGap|undefined{return bands.gaps.find(gap=>finishGapKey(gap)===key);}

/** その端に接する赤。1 つの端を 2 つの赤が名乗る・接するクリップが文書で空きに接していない（古い空き）時は null（どちらかを選ばない）。 */
function edgeRed(doc:SequenceDocument,gap:FinishGap,edge:FinishGapEdge):FinishGapRed|null{
 const reds=gap.reds.filter(red=>edge==='left'?red.leftClipId:red.rightClipId);
 const red=reds.length===1?reds[0]!:null,clipId=edge==='left'?gap.leftClipId:gap.rightClipId;
 if(!red||(edge==='left'?red.leftClipId:red.rightClipId)!==clipId)return null;
 const clip=doc.clips.find(c=>c.id===clipId);
 const touches=!!clip&&(edge==='left'?clipEnd(clip)===gap.start&&red.start===gap.start:clip.startFrame===gap.end&&red.end===gap.end);
 return touches&&red.start<red.end?red:null;
}

/** ふつうのトリムで一緒に動くクリップ（リンクした相手を含む）が、それぞれの段の隣のクリップに当たるまでに動ける量。
 * left は伸ばせるコマ数（0 以上）、right は手前へ伸ばせるコマ数（0 以上）。隣が無ければ Infinity。 */
function roomBeside(doc:SequenceDocument,clip:SequenceClip,edge:FinishGapEdge):number{
 const moving=clip.linkGroupId===undefined?[clip]:doc.clips.filter(c=>c.id===clip.id||c.linkGroupId===clip.linkGroupId);
 const ids=new Set(moving.map(c=>c.id));
 let room=Infinity;
 for(const m of moving)for(const other of doc.clips){
  if(ids.has(other.id)||other.trackId!==m.trackId)continue;
  if(edge==='left'&&other.startFrame>=clipEnd(m))room=Math.min(room,other.startFrame-clipEnd(m));
  if(edge==='right'&&clipEnd(other)<=m.startFrame)room=Math.min(room,m.startFrame-clipEnd(other));
 }
 return room;
}

/** 設計 §4.2: 引ける範囲。left は L の始まり+1 〜 赤の終わり、right は赤の始まり 〜 R の終わり-1。引ける赤が無ければ null。
 * 赤の位置は接するクリップの端から決まる（検出の候補の置き場所 placement は使わない）。
 * 赤の側は、同じ段・リンク相手の段の空きの中にある別のクリップ（効果音など）の手前までに縮める（既存の trim が重なりで断らない範囲）。 */
export function finishGapEdgeRange(doc:SequenceDocument,gap:FinishGap,edge:FinishGapEdge):{clipId:string;at:number;min:number;max:number;redStart:number;redEnd:number}|null{
 const red=edgeRed(doc,gap,edge);
 const clip=red&&doc.clips.find(c=>c.id===(edge==='left'?gap.leftClipId:gap.rightClipId));
 if(!red||!clip)return null;
 const room=roomBeside(doc,clip,edge);
 return edge==='left'
  ?{clipId:clip.id,at:clipEnd(clip),min:clip.startFrame+1,max:Math.min(red.end,clipEnd(clip)+room),redStart:red.start,redEnd:red.end}
  :{clipId:clip.id,at:clip.startFrame,min:Math.max(red.start,clip.startFrame-room),max:clipEnd(clip)-1,redStart:red.start,redEnd:red.end};
}

/** 端を引く＝詰めないふつうのトリム（ripple なし・リンクした相手も一緒）。記録は作らない。 */
export function planFinishGapTrim(doc:SequenceDocument,gap:FinishGap,edge:FinishGapEdge,frame:number):TrimCommand{
 const range=finishGapEdgeRange(doc,gap,edge);
 if(!range)throw new Error('この空きには引ける端がありません');
 if(!Number.isSafeInteger(frame)||frame<range.min||frame>range.max)throw new Error('赤い範囲の外へは引けません');
 if(frame===range.at)throw new Error('端の位置が変わっていません');
 return {type:'trim',clipId:range.clipId,edge:edge==='left'?'end':'start',frame};
}

/** 設計 §4.6:「詰める」。赤の分だけ L・R を伸ばして素材で埋め、空き全体を詰める（記録に赤だった素材と残りの空きが並ぶ）。
 * ほかの段（BGM・字幕・上の段の映像）が空きに掛かれば、編集タブと同じ文で断る。
 * 空きが文書と合わない・どの端にも接しない赤がある・1 つの端を 2 つの赤が名乗る時は、命令を作らずに Error。 */
export function planFinishGapClose(doc:SequenceDocument,gap:FinishGap):{command:SequenceCommand}|{notice:string}{
 const left=gap.leftClipId?edgeRed(doc,gap,'left'):null,right=edgeRed(doc,gap,'right');
 const leftClip=gap.leftClipId?doc.clips.find(c=>c.id===gap.leftClipId):undefined,rightClip=doc.clips.find(c=>c.id===gap.rightClipId);
 const fits=!!rightClip&&rightClip.startFrame===gap.end&&(gap.leftClipId?!!leftClip&&clipEnd(leftClip)===gap.start:gap.start===0)&&gap.start<gap.end;
 if(!fits||gap.reds.some(red=>red!==left&&red!==right))throw new Error(GAP_CHANGED);
 if(doc.clips.some(c=>c.startFrame<gap.end&&gap.start<clipEnd(c)))return {notice:`${GAP_BLOCKED_NOTICE}${GAP_CLOSE_HINT}`};
 const commands:SequenceCommand[]=[];
 if(left)commands.push({type:'trim',clipId:left.leftClipId!,edge:'end',frame:left.end});
 if(right&&right!==left)commands.push({type:'trim',clipId:right.rightClipId!,edge:'start',frame:right.start});
 commands.push({type:'ripple-delete',startFrame:gap.start,endFrame:gap.end});
 return {command:commands.length===1?commands[0]!:{type:'batch',commands}};
}
