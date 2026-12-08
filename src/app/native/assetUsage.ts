import type {SequenceClip,SequenceDocument} from '../../core/sequence/model';
import {sequenceAssetReferences, type AssetReference} from '../../core/sequence/assetReferences';

export interface AssetUsage {count:number;places:string[];action:string}

function findClip(doc:SequenceDocument,clipId:string|undefined):SequenceClip|undefined{
  if(!clipId)return undefined;
  return doc.clips.find(c=>c.id===clipId)
    ?? doc.cutArchive?.entries.flatMap(entry=>entry.clips).find(c=>c.id===clipId);
}

/** core の構造走査（sequenceAssetReferences）が返す場所を、UI 通知向けの日本語ラベルへ写すだけ。走査そのものは持たない（I3）。 */
type ClipLookup=(clipId:string|undefined)=>SequenceClip|undefined;
/** タイムラインとカット履歴のクリップを 1 回だけ索引にする。findClip と同じ優先順（タイムライン → 履歴の先頭一致）。 */
function clipLookup(doc:SequenceDocument):ClipLookup{
  const index=new Map<string,SequenceClip>();
  for(const clip of doc.clips)index.set(clip.id,clip);
  for(const entry of doc.cutArchive?.entries??[])for(const clip of entry.clips)if(!index.has(clip.id))index.set(clip.id,clip);
  return clipId=>clipId===undefined?undefined:index.get(clipId);
}
function label(ref:AssetReference,find:ClipLookup):string{
  // T28 Minor: clip を要らない枝（文字起こし・既定部品・カットした部分）でも先に引いていた。
  // findClip は旧カット記録まで辿るので、参照ごとの空振りが積み上がる。必要な枝でだけ引く。
  const named=()=>{const clip=find(ref.clipId);return {clip,name:clip?.name??ref.detail};};
  switch(ref.place){
    case 'clip-content': {const {clip,name}=named();return clip?.content.kind==='telop' ? `字幕のスタイル（${name}）` : `タイムライン（${name}）`;}
    case 'clip-anchor': return `タイムライン（${named().name}・使用箇所）`;
    case 'clip-lut': return `カラー設定（${named().name}）`;
    case 'clip-witness': return `旧編集の証拠（${named().name}）`;
    case 'speed-basis': return `速度の基準（${named().name}）`;
    case 'transcript': return '文字起こし';
    case 'rendering': return '案件の既定部品';
    case 'cut-archive': return 'カットした部分';
    // R3-M6: 固定文言「音声補正の元」だけでは、複数の由来があるとき・通知を見た人が
    // どの素材を先に外せばいいのか分からない。detail（`${補正後の素材名}（音声補正の元）`）
    // をそのまま出す。
    case 'audio-fix-origin': return ref.detail;
    case 'legacy-static-file': return `旧テロップ・画像の部品（${named().name}）`;
    case 'legacy-primary': return '移行元の主映像';
    default: return ref.detail;
  }
}

/**
 * R3-M6: 「先にタイムラインから外してください」は timeline 上の参照にしか当てはまらない。
 * audio-fix-origin は別素材の origin.from（＝補正後の素材がこれを元にしている）なので、
 * タイムラインを触っても解消しない。参照が audio-fix-origin だけのときは、その補正後の
 * 素材を戻す・外す方を案内する。
 */
function actionFor(refs:readonly AssetReference[]):string{
  if(refs.length>0&&refs.every(ref=>ref.place==='legacy-primary'))return '移行元の主映像は案件から外せません。';
  const fixOrigins=refs.filter(ref=>ref.place==='audio-fix-origin');
  if(refs.length>0&&fixOrigins.length===refs.length){
    const holders=[...new Set(fixOrigins.map(ref=>ref.detail.replace(/（音声補正の元）$/,'')))];
    return `補正後の素材『${holders.join('・')}』の元になっています。先にその補正を戻すか外してください。`;
  }
  return '先にタイムラインから外してください。';
}

/**
 * document のどこから参照されているかを、UI がそのまま通知文へ出せる形で返す。
 * サーバー側の唯一の正は SequenceError('BROKEN_REFERENCE', …)（remove-asset コマンド）。
 * これはその手前でユーザーへ場所を示すための、拒否理由の説明用の集計。
 */
export function assetUsage(doc:SequenceDocument,assetId:string):AssetUsage{
  return usage(doc,assetId,clipId=>findClip(doc,clipId));
}
/** 全素材（既定は doc.assets の全部）の使用数を、クリップ索引を 1 回だけ作って集計する。
 *  素材一覧の行数ぶん assetUsage を呼ぶと、参照ごとに doc.clips を線形探索していた（実案件 2,039 クリップで 1 操作 29 ms。第2弾）。 */
export function assetUsages(doc:SequenceDocument,assetIds:readonly string[]=doc.assets.map(asset=>asset.id)):Map<string,AssetUsage>{
  const find=clipLookup(doc);
  return new Map(assetIds.map(assetId=>[assetId,usage(doc,assetId,find)]));
}
function usage(doc:SequenceDocument,assetId:string,find:ClipLookup):AssetUsage{
  const refs=sequenceAssetReferences(doc,assetId);
  return {count:refs.length,places:[...new Set(refs.map(ref=>label(ref,find)))],action:actionFor(refs)};
}

/** 使用中の素材を外す・ゴミ箱へ移す操作を止める時の案内（「案件から外す」と「ゴミ箱へ移す」で同じ文にする）。 */
export function assetUsageNotice(usage:AssetUsage):string{
  return `この素材は ${usage.count} 箇所で使われています（${usage.places.join('・')}）。${usage.action}`;
}
