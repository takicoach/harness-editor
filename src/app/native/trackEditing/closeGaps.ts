import {MAX_SEQUENCE_COMMAND_LEAVES} from '../../../core/sequence/commandTypes';
import {applySequenceCommand,type SequenceCommand} from '../../../core/sequence/commands';
import type {SequenceDocument} from '../../../core/sequence/model';
import {canTrimHiddenTail,EDGE_GAP_MARKER_NOTICE,edgeGapMovesNotes,sequenceEdgeGaps,type GapEdge} from '../../../core/sequence/sequenceEdgeGaps';
import type {InOutMarks} from './inOut';
import type {OpPlan,Span} from './opPlan';

export {sequenceEdgeGaps,type GapEdge};

/** Keep leading and trailing space. Disabled clips and transitions still occupy their spans. */
function findGaps(occupied: Array<{startFrame:number;durationFrames:number}>): Span[] {
  occupied.sort((a,b)=>a.startFrame-b.startFrame);
  const first=occupied[0];
  if (!first) return [];
  let right=first.startFrame+first.durationFrames;
  const gaps:Span[]=[];
  for (const span of occupied.slice(1)) {
    if (span.startFrame>right) gaps.push({startFrame:right,endFrame:span.startFrame});
    right=Math.max(right,span.startFrame+span.durationFrames);
  }
  return gaps;
}

export function commonGaps(doc:SequenceDocument): Span[] {
  return findGaps([...doc.clips,...doc.transitions]);
}

export function planCloseEdgeGap(doc: SequenceDocument, edge: GapEdge, locks: ReadonlySet<string>, marks?: InOutMarks): OpPlan {
  const edges = sequenceEdgeGaps(doc);
  if (!edges.visible && edges.hasHidden) return { notice: '再生範囲に素材がないため、余白を詰められません。' };
  const gap = edges[edge];
  if (!gap) return null;
  if (edges.hasHidden && (edge === 'leading' || !canTrimHiddenTail(doc))) {
    return { notice: '再生範囲外の素材や編集記録を保護するため、この余白は詰められません。' };
  }
  if (edge === 'leading' && [...doc.clips, ...doc.transitions].some(span => locks.has(span.trackId))) {
    return { notice: '先頭の余白を詰めるには、素材があるトラックのロックを外してください。' };
  }
  if (edgeGapMovesNotes(doc,edge,gap)) return { notice: EDGE_GAP_MARKER_NOTICE };
  if ([marks?.inFrame, marks?.outFrame].some(at => at != null && (edge === 'leading' || at >= gap.startFrame))) {
    return { notice: '開始点・終了点の位置を保つため、この余白は詰められません。印を外してから試してください。' };
  }
  const command: SequenceCommand = edges.hasHidden
    ? { type: 'trim-visible-tail-gap', endFrame: gap.startFrame }
    : { type: 'ripple-delete', ...gap };
  if (command.type === 'ripple-delete' && doc.editNotes?.length) {
    // 通常の詰める処理は素材に結び付いたマーカーを引き直すため、残る範囲も確認する。
    try {
      const after = applySequenceCommand(doc, command);
      const retained = new Map(after.editNotes?.map(note => [note.id, note.frame]));
      if (doc.editNotes.some(note => retained.get(note.id) !== note.frame
        || after.editNoteMarkerDetails?.[note.id]?.durationFrames !== doc.editNoteMarkerDetails?.[note.id]?.durationFrames)) {
        return { notice: EDGE_GAP_MARKER_NOTICE };
      }
    } catch (error) {
      return { notice: error instanceof Error ? error.message : '余白を詰められませんでした。' };
    }
  }
  return {
    command,
    seekTo: edge === 'leading' ? 0 : gap.startFrame - 1,
  };
}

export function planCloseGaps(doc: SequenceDocument, locks: ReadonlySet<string>): OpPlan {
  const occupied=[...doc.clips,...doc.transitions];
  const gaps=findGaps(occupied), first=gaps[0];
  if (!first) return null;
  if (occupied.some(span=>span.startFrame>=first.endFrame&&locks.has(span.trackId)))
    return {notice:'後ろに動かせないトラックがあります。ロックを外してから隙間を詰めてください。'};
  if (gaps.length>MAX_SEQUENCE_COMMAND_LEAVES)
    return {notice:`一度に詰められる隙間は ${MAX_SEQUENCE_COMMAND_LEAVES} 個までです。`};
  return {command:{type:'batch',commands:gaps.reverse().map(gap=>({type:'ripple-delete',...gap}))},seekTo:first.startFrame};
}
