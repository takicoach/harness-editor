import type { SequenceDocument, CutArchiveEntry } from './model';

/** Test-only projections for pre-v2 numeric regression assertions. Expected
 * values remain literal; ownership-specific suites assert each owner/credit. */
export function completionTracks(document: SequenceDocument) {
  const root = document.rippleCompletion!;
  return root.version === 1 ? root.tracks : root.tracks.map(track => ({ trackId: track.trackId,
    endFrame: Math.max(...track.credits.map(c => c.endFrame)),
    speedAxis: track.credits.some(c => c.speedAxis === 'main-offset') ? 'main-offset' as const : 'fixed' as const }));
}
export function completionView(document: SequenceDocument) {
  return { reference: document.rippleCompletion!.reference, tracks: completionTracks(document) };
}
export function scopeReference(entry: CutArchiveEntry) {
  const scope = entry.rippleScope!;
  return scope.version === 1 ? scope.referenceFloorFrames : scope.reference.floorFrames;
}
export function scopeTracks(entry: CutArchiveEntry) {
  const scope = entry.rippleScope!;
  return scope.version === 1 ? scope.completion : scope.completion.map(t => ({ trackId: t.trackId, floorFrames: Math.max(...t.credits.map(c => c.floorFrames)) }));
}
export function scopeView(entry: CutArchiveEntry) {
  const scope=entry.rippleScope!;
  return {version:scope.version,trackIds:scope.trackIds,referenceParticipates:scope.referenceParticipates,completion:scopeTracks(entry),referenceFloorFrames:scopeReference(entry)};
}
