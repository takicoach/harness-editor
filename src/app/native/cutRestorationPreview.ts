import {previewCutRestoration,previewCutRestorationLength} from '../../core/sequence/commands';
import type {CutArchiveEntry,SequenceDocument} from '../../core/sequence/model';
import {validateSequenceDocument} from '../../core/sequence/validate';

/**
 * 「カットした部分」の各区間の下見（このカットを戻すと今の速度で何フレームか）を、クリップだけが変わった文書では使い回す（第7弾）。
 * 下見はカット記録の保存値（クリップ・トラック・尺・速度で今の文書を置き換える。cutArchive.ts の readArchivedCutGraph）と、
 * 今の文書のそれ以外の項目（素材・文字起こし・fps など。projectCutSpeed が今の文書から読むのは speed だけ）で決まる。
 * 字幕一覧は 1 操作ごとに全区間の下見を作り直していて、1 区間ごとに文書全体の検証と複製 2 回が走っていた（31 区間で約 900 ms）。
 * 使い回す条件は、カット記録の中身（境目を除く）が同じで、下見が読まない項目以外のすべての項目が前回と同じオブジェクトであること。
 * 新しい項目が増えた時は既定で比べる側に入る（安全側）。文書は書き換えずに差し替える前提（画面の状態と同じ）。
 *
 * 段を絞った帯（ロックした段を残して詰めた帯）だけは、本番と同じ復元を試す（第 3 段 d）。その答えは戻す位置と
 * 素材の役割・境目に依存するので、版と編集指示を除く全項目を比べ、位置ごとに直近の数件だけを覚える。
 * 版 3 の文書（完成尺の記録 rippleCompletion を持つ）でも、段の範囲を持たない旧来の帯は長さだけの下見と使い回しにする。
 * 全部の段を詰めた普通のカットの帯（restorePolicy が all-live）も、段の範囲を持つが同じく長さだけの下見と使い回しにする。
 * 戻す時は全部の段が動くので、本番の復元は旧来の帯と同じ形になる（restoreArchivedCut の scoped が偽）。
 */
export interface CutRestorationPreview {duration:number|null;error:string|null}
type Range={startFrame:number;endFrame:number};
type Compute=(document:SequenceDocument,entryId:string,range?:Range,atFrame?:number)=>{durationFrames:number};
/** 下見が読まない項目（カット記録の値で置き換えるか、使わない）。editNotes は下見の写しへそのまま渡るだけで尺に関わらず、
 *  検査も 1 件ずつの形だけ（尺の上限を見ない）なので、今の文書の検証が通れば下見の答えを変えない。命令ごとに新しい配列になる。
 *  schemaVersion と rippleCompletion は、カット記録の写し（readArchivedCutGraph）が版 2・記録なしに置き換える。
 *  版 3 の文書では rippleCompletion が命令ごとに新しいオブジェクトになる。 */
const UNREAD:ReadonlySet<string>=new Set(['clips','tracks','transitions','main','cutArchive','sequenceEndFrame','insertOwnSpeed','revision','editNotes','editNoteMarkerDetails','schemaVersion','rippleCompletion']);
/** カット記録のうち下見が読まない項目。境目は復元位置を決める時だけ使い、境目のクリップを消すたびに書き換わる。 */
const ENTRY_UNREAD:ReadonlySet<string>=new Set(['boundary','trackBoundaries']);
/** 本番と同じ復元を試す帯が読まない項目。 */
const RECORDED_UNREAD:ReadonlySet<string>=new Set(['revision','editNotes','editNoteMarkerDetails']);
/** 1 つの帯について覚える答えの数（範囲と位置の組）。再生位置へ戻す下見が上限なく溜まらないように。 */
const RESULT_LIMIT=16;
const entryKey=(entry:object)=>JSON.stringify(entry,function(this:unknown,key,value){return this===entry&&ENTRY_UNREAD.has(key)?undefined:value;});
/**
 * 戻す位置と本番の復元の試行を読む帯（段を絞った帯。第 3 段 d）。
 * それ以外は文書の版に関わらず、第 3 段 d の前と同じ長さだけの下見。
 */
export function readsRestoreLocation(entry:CutArchiveEntry):boolean{
  const scope=entry.rippleScope;
  if(scope===undefined)return false;
  // 全部の段を詰めた普通のカットの帯は、戻す時に全部の段が動く（restoreArchivedCut の scoped と同じ見分け方）。
  return !(scope.version===2&&scope.restorePolicy==='all-live');
}
/** 一覧の下見で、段を絞った帯は本番と同じ復元を試し、それ以外は長さだけを計算する（本番の復元を試さない）。 */
export const previewForCutList:Compute=(document,entryId,range,atFrame)=>{
  const entry=document.cutArchive?.entries.find(item=>item.id===entryId);
  if(entry&&!readsRestoreLocation(entry))return previewCutRestorationLength(document,entryId,range);
  return previewCutRestoration(document,entryId,range,atFrame);
};
function sameBasis(a:SequenceDocument,b:SequenceDocument,unread:ReadonlySet<string>):boolean{
  if(a===b)return true;
  const left=a as unknown as Record<string,unknown>,right=b as unknown as Record<string,unknown>;
  for(const key of new Set([...Object.keys(left),...Object.keys(right)]))if(!unread.has(key)&&left[key]!==right[key])return false;
  return true;
}
const message=(cause:unknown)=>cause instanceof Error?cause.message:String(cause);
interface Slot {basis:SequenceDocument;entry:string;results:Map<string,CutRestorationPreview>}

export function createCutRestorationPreview(compute:Compute=previewForCutList,limit=500){
  const slots=new Map<string,Slot>();
  // 今の文書の検証（従来の下見が最初に行うもの）は文書ごとに 1 回。使い回す時は前回の文書を基準にした差分検証で足りる。
  const validity=new WeakMap<SequenceDocument,string|null>();
  const invalid=(document:SequenceDocument,trusted?:SequenceDocument)=>{
    let known=validity.get(document);
    if(known===undefined){try{validateSequenceDocument(document,trusted);known=null;}catch(cause){known=message(cause);}validity.set(document,known);}
    return known;
  };
  return (document:SequenceDocument,entryId:string,range?:Range,atFrame?:number):CutRestorationPreview=>{
    const entry=document.cutArchive?.entries.find(item=>item.id===entryId);
    const recorded=entry!==undefined&&readsRestoreLocation(entry);
    // 長さだけの下見は戻す位置を読まない。位置を渡さないので、位置が変わっても同じ答えを使い回す。
    const at=recorded?atFrame:undefined;
    const run=():CutRestorationPreview=>{try{return {duration:compute(document,entryId,range,at).durationFrames,error:null};}catch(cause){return {duration:null,error:message(cause)};}};
    if(!entry)return run();
    const key=recorded?`recorded:${JSON.stringify(entry)}`:entryKey(entry);
    const unread=recorded?RECORDED_UNREAD:UNREAD;
    const part=recorded?JSON.stringify([range?.startFrame,range?.endFrame,at]):range?`${range.startFrame}:${range.endFrame}`:'';
    let slot=slots.get(entryId);
    if(slot&&slot.entry===key&&sameBasis(slot.basis,document,unread)){
      if(slot.basis!==document){const error=invalid(document,slot.basis);if(error!==null)return {duration:null,error};slot.basis=document;}
    }else{
      // 無効な文書での答えは覚えない（直った次の文書に誤りを返さないように）。
      const error=invalid(document);if(error!==null)return {duration:null,error};
      slot={basis:document,entry:key,results:new Map()};slots.delete(entryId);slots.set(entryId,slot);
      if(slots.size>limit)slots.delete(slots.keys().next().value!);
    }
    const known=slot.results.get(part);
    if(known){
      // 最近使った答えを後ろへ回す（上限を超えた時は、いちばん長く使っていない答えから消す）。
      slot.results.delete(part);
      slot.results.set(part,known);
      return known;
    }
    const result=run();
    slot.results.set(part,result);
    if(slot.results.size>RESULT_LIMIT)slot.results.delete(slot.results.keys().next().value!);
    return result;
  };
}
/** 画面全体で共有する使い回し（区間 ID ごとに直近の 1 組を覚える）。 */
export const reusedCutRestorationPreview=createCutRestorationPreview();
