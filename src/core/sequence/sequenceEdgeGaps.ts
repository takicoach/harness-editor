import type { SequenceDocument } from './model';

export type GapEdge = 'leading' | 'trailing';
type Span = { startFrame: number; endFrame: number };

export function sequenceEdgeGaps(doc: SequenceDocument) {
  let start = doc.sequenceEndFrame, end = 0, hasHidden = false;
  for (const span of [...doc.clips, ...doc.transitions]) {
    if (span.startFrame >= doc.sequenceEndFrame) {
      hasHidden = true;
      continue;
    }
    start = Math.min(start, span.startFrame);
    end = Math.max(end, Math.min(doc.sequenceEndFrame, span.startFrame + span.durationFrames));
  }
  const visible = start < end;
  return {
    visible, hasHidden,
    leading: visible && start > 0 ? { startFrame: 0, endFrame: start } : undefined,
    trailing: visible && end < doc.sequenceEndFrame ? { startFrame: end, endFrame: doc.sequenceEndFrame } : undefined,
  };
}

export const EDGE_GAP_MARKER_NOTICE = 'マーカーや編集メモの位置・長さを保つため、この余白は詰められません。';

export function edgeGapMovesNotes(doc: SequenceDocument, edge: GapEdge, gap: Span): boolean {
  return doc.editNotes?.some(note => edge === 'leading'
    || note.frame + Math.max(1, doc.editNoteMarkerDetails?.[note.id]?.durationFrames ?? 0) > gap.startFrame) ?? false;
}

export function canTrimHiddenTail(doc: SequenceDocument): boolean {
  return !doc.speed && !doc.insertOwnSpeed && !doc.rippleCompletion && !doc.cutArchive?.entries.length;
}
