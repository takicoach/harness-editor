import {applySequenceCommand,type SequenceCommand} from '../../../core/sequence/commands';
import type {CutArchiveEntry,SequenceDocument} from '../../../core/sequence/model';

/**
 * カット一覧の帯の 3 種類。
 * legacy は段の範囲を持たない旧来の帯、all-live は全部の段を詰めた普通のカットの帯、scoped はロックした段を残して詰めた（段を絞った）帯。
 */
export type CutBandKind='legacy'|'all-live'|'scoped';

/** 帯の種類（restoreArchivedCut の scoped と同じ見分け方）。 */
export function cutBandKind(entry:CutArchiveEntry):CutBandKind{
  const scope=entry.rippleScope;
  if(!scope)return 'legacy';
  return scope.version===2&&scope.restorePolicy==='all-live'?'all-live':'scoped';
}

export interface CutBandLayout {
  /** 1 つ目の帯の開始フレーム。 */
  first:number;
  /** 帯の開始の間隔（フレーム）。 */
  spacing:number;
  /** 1 つの帯の長さ（フレーム）。 */
  width:number;
  /** ロックで詰める時に残す段。 */
  preserveTrackIds:string[];
}

/**
 * 旧来 10・段を絞った帯 10・all-live 10、合わせて 30 件の帯を持つ版 3 の文書を、本物の命令だけで作る。
 * 1 回目のロックで版 3 になり、その後の普通のカットが all-live の帯になる。
 * 後ろから詰めるので、前の位置はずれない。
 */
export function withThreeBandKinds(document:SequenceDocument,layout:CutBandLayout):SequenceDocument{
  const cut=(index:number,preserveTrackIds?:string[])=>({type:'ripple-delete',startFrame:layout.first+index*layout.spacing,endFrame:layout.first+index*layout.spacing+layout.width,...(preserveTrackIds?{preserveTrackIds}:{})}) as SequenceCommand;
  let next=document;
  for(let index=29;index>=20;index--)next=applySequenceCommand(next,cut(index));
  for(let index=19;index>=10;index--)next=applySequenceCommand(next,cut(index,layout.preserveTrackIds));
  for(let index=9;index>=0;index--)next=applySequenceCommand(next,cut(index));
  return next;
}
