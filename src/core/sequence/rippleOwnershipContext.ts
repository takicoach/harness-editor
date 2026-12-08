import { SequenceError } from './errors';
import { clipEnd, type SequenceDocument, type SequenceClip, type SpeedCaptionPart, type CutArchiveEntry } from './model';
import { captionLedgers, captionPartWindow, speedProjectionForDocument, speedReservedIds } from './speedCaptionLedger';
import type { OwnershipMaterial, OwnershipEffect, OwnershipSourceChild } from './rippleOwnershipV2';
import { CompletionOwnershipUnknownError } from './rippleOwnershipV2';
import type { OwnershipGraphContext, CompletionV2Wire, OwnershipBindingV2Wire } from './rippleOwnershipV2Wire';
import { validateOwnershipV2References } from './rippleOwnershipV2Wire';
import { readOwnershipV2Scope } from './rippleOwnershipV2Clock';
import { createOwnershipV2IdAllocator, type OwnershipV2IdAllocator } from './rippleOwnershipV2Ids';
import type { SequenceCommand } from './commands';
import { addTime, compareTime, divideTime, rational, type Rational } from './time';
import { independentAudioMap } from './speedTopologyProjection';

export function withOwnershipErrors<T>(run: () => T): T {
  try { return run(); }
  catch (error) {
    if (error instanceof CompletionOwnershipUnknownError) throw new SequenceError(error.code, error.message, error.targets);
    if(error instanceof SequenceError&&error.message==='所有更新の入力が不正です: negative final completion')throw new SequenceError(error.code,'挿入の削除後に完成尺が負になります。先に主映像の速度または完成尺を調整してください',error.targets);
    throw error;
  }
}

export function ownershipSavedGraph(document: SequenceDocument, entry: CutArchiveEntry): SequenceDocument {
  return { ...document, schemaVersion: 2, rippleCompletion: undefined, cutArchive: undefined, main: undefined,
    clips: entry.clips, tracks: entry.tracks, transitions: [], speed: entry.speed, insertOwnSpeed: entry.insertOwnSpeed, sequenceEndFrame: entry.durationFrames };
}

/** Anonymous occupancy is formed only after the existing typed declarations
 * have been checked. Legacy archive graphs retain their historical local IDs;
 * their raw strings still block every new declaration. */
export function ownershipDocumentInventory(document: SequenceDocument) {
  const live = collectOwnershipMaterials(document);
  const scopes = (document.cutArchive?.entries ?? []).flatMap(entry => entry.rippleScope?.version === 2
    ? [{ scope: readOwnershipV2Scope(entry.rippleScope, entry.durationFrames), durationFrames: entry.durationFrames, graph: collectOwnershipMaterials(ownershipSavedGraph(document, entry)).graph }] : []);
  const domain = new Set<string>(), namespaces = new Map<string, Set<string>>();
  const declare = (kind: string, id: string) => {
    const used = namespaces.get(kind) ?? new Set<string>();
    if (used.has(id)) throw new SequenceError('INVALID_DOCUMENT', '既存素材のIDが重複しています', [id]);
    used.add(id); namespaces.set(kind, used); domain.add(id);
  };
  document.assets.forEach(a => declare('asset', a.id));
  document.transitions.forEach(t => declare('transition', t.id));
  (document.cutArchive?.groups ?? []).forEach(g => declare('cut-group', g.id));
  live.renderIds.forEach(id => declare('render', id));
  const references = (graph: SequenceDocument) => {
    for (const id of speedReservedIds(graph)) domain.add(id);
    if (graph.speed) domain.add(graph.speed.groupId);
    for (const clip of graph.clips) for (const id of [clip.linkGroupId, clip.continuationGroupId]) if (id) domain.add(id);
  };
  references(document);
  for (const entry of document.cutArchive?.entries ?? []) {
    declare('cut-entry', entry.id); domain.add(entry.origin.cutId);
    const saved = ownershipSavedGraph(document, entry);
    references(saved);
    if (entry.rippleScope?.version === 2) collectOwnershipMaterials(saved).renderIds.forEach(id => declare('render', id));
    else {
      for (const track of entry.tracks) domain.add(track.id);
      for (const clip of entry.clips) domain.add(clip.id);
    }
    for (const boundary of [entry.boundary, ...(entry.trackBoundaries ?? []).map(t => t.boundary)]) for (const ref of boundary.references) domain.add(ref.clipId);
    for (const track of entry.trackBoundaries ?? []) { domain.add(track.trackId); if (track.destinationTrackId) domain.add(track.destinationTrackId); }
  }
  // Known graph identities also appear as explicit references (caption render,
  // continuation, boundary). The graph declares them; the raw union occupies
  // them once. Ownership entities are never included in this domain union.
  return { graph: live.graph, scopes, domainIds: [...domain] };
}

export function createDocumentOwnershipIds(document: SequenceDocument, isolated = false): OwnershipV2IdAllocator {
  if (!isolated && activeCommandIds) return activeCommandIds;
  const inventory = ownershipDocumentInventory(document);
  return createOwnershipV2IdAllocator({ domainIds: inventory.domainIds, graphs: [inventory.graph, ...inventory.scopes.map(s => s.graph)],
    ...(document.rippleCompletion?.version === 2 ? { root: document.rippleCompletion } : {}), scopes: inventory.scopes.map(s => s.scope) });
}
let activeCommandIds: OwnershipV2IdAllocator | undefined;
/** Ownership IDs exist only once a document carries a completion record or a
 * command plans protected tracks (both install a transaction). Ordinary schema-2
 * work keeps its earlier allocation and never builds the ownership inventory. */
export function ownershipIdsInUse(document: SequenceDocument): OwnershipV2IdAllocator | undefined {
  if (activeCommandIds) return activeCommandIds;
  if (!document.rippleCompletion) return undefined;
  return createDocumentOwnershipIds(document);
}
/** Synchronous command transaction. Nested batch/caption commands share every
 * issued and consumed ID; previews create an isolated transaction of their own. */
export function withOwnershipCommandIds<T>(document: SequenceDocument, run: () => T): T {
  if (activeCommandIds) return run();
  return withOwnershipIds(createDocumentOwnershipIds(document), run);
}
/** Install only during synchronous work; async preview checkpoints never retain
 * ambient state. The explicit allocator retains all issued IDs between steps. */
export function withOwnershipIds<T>(ids: OwnershipV2IdAllocator, run: () => T): T {
  const previous = activeCommandIds;
  activeCommandIds = ids;
  try { return run(); } finally { activeCommandIds = previous; }
}
const commandAllocators = new WeakMap<SequenceDocument, OwnershipV2IdAllocator>();
export function rememberOwnershipIds(document: SequenceDocument, ids: OwnershipV2IdAllocator): void { commandAllocators.set(document, ids); }
export function ownershipIdsFor(document: SequenceDocument): OwnershipV2IdAllocator | undefined { return commandAllocators.get(document); }

export function validateDocumentOwnership(document: SequenceDocument): void {
  if (document.rippleCompletion?.version !== 2) {
    if (document.cutArchive?.entries.some(e => e.rippleScope?.version === 2)) throw new SequenceError('INVALID_DOCUMENT', '保存所有v2には通常完成尺v2が必要です');
    return;
  }
  const inventory = ownershipDocumentInventory(document);
  validateOwnershipV2References(document.rippleCompletion, { graph: inventory.graph, scopes: inventory.scopes, reservedIds: inventory.domainIds });
}

export interface OwnershipClipFragment {
  original: SequenceClip;
  slice: { from: number; to: number; start: number; trackId?: string };
  clip: SequenceClip;
}
/** Holds only the fragment recipe and caption/merge rows. It never holds the
 * input document, so a chain of results does not retain earlier documents. */
export interface OwnershipRebuildCorrespondence {
  fragments: ReadonlyMap<string, readonly OwnershipClipFragment[]>;
  captionParts: readonly OwnershipCaptionCorrespondence[];
  merges: readonly OwnershipMergeCorrespondence[];
}
interface OwnershipMergeCorrespondence {
  sources: { binding: Exclude<OwnershipBindingV2Wire, { kind: 'history' }>; sourceStart: Rational; sourceEnd: Rational }[];
  binding: Exclude<OwnershipBindingV2Wire, { kind: 'history' }>;
}
const mergeCorrespondence = new WeakMap<SequenceDocument, OwnershipMergeCorrespondence[]>();
export function rememberOwnershipMerge(after: SequenceDocument, merge: OwnershipMergeCorrespondence): void {
  const rows = mergeCorrespondence.get(after) ?? [];
  rows.push(structuredClone(merge)); mergeCorrespondence.set(after, rows);
  const receipt = rebuildCorrespondence.get(after);
  if (receipt) rebuildCorrespondence.set(after, { ...receipt, merges: rows });
}
interface OwnershipCaptionCorrespondence {
  fromCaptionId: string; fromPartId: string; captionId: string; part: SpeedCaptionPart;
}
const captionCorrespondence = new WeakMap<SequenceDocument, OwnershipCaptionCorrespondence[]>();
export function rememberOwnershipCaptionPart(after: SequenceDocument, fromCaptionId: string, fromPartId: string, captionId: string, part: SpeedCaptionPart): void {
  const rows = captionCorrespondence.get(after) ?? [];
  rows.push({ fromCaptionId, fromPartId, captionId, part: structuredClone(part) });
  captionCorrespondence.set(after, rows);
}
/** Like timing's existing fragment receipts, this is command-local metadata.
 * Nothing is attached to clip payloads or serialized into the document. */
const rebuildCorrespondence = new WeakMap<SequenceDocument, OwnershipRebuildCorrespondence>();
export function rememberOwnershipFragments(after: SequenceDocument, fragments: ReadonlyMap<string, readonly OwnershipClipFragment[]>, captionParts: readonly OwnershipCaptionCorrespondence[] = captionCorrespondence.get(after) ?? [], merges: readonly OwnershipMergeCorrespondence[] = mergeCorrespondence.get(after) ?? []): SequenceDocument {
  rebuildCorrespondence.set(after, { fragments, captionParts, merges });
  return after;
}
export function ownershipFragments(after: SequenceDocument): OwnershipRebuildCorrespondence | undefined {
  return rebuildCorrespondence.get(after);
}

const materialKey = (m: OwnershipMaterial): string => m.binding.kind === 'clip'
  ? JSON.stringify(['clip', m.binding.clipId]) : JSON.stringify(['caption-part', m.binding.captionId, m.binding.partId]);
/** Same answer as `items.find(item => keyOf(item) === key)` for every key, in one pass. */
function firstByKey<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T> {
  const table = new Map<string, T>();
  for (const item of items) {
    const key = keyOf(item);
    if (!table.has(key)) table.set(key, item);
  }
  return table;
}

/** Ordinary clip fragments retain the exact pre-edit recipe, including discarded
 * prefix/interior/suffix source. Caption intent uses its separate Rational events. */
export function clipOwnershipEffects(before: SequenceDocument, after: SequenceDocument, correspondence: OwnershipRebuildCorrespondence, skip: ReadonlySet<string> = new Set()): OwnershipEffect[] {
  const previous = collectOwnershipMaterials(before), current = collectOwnershipMaterials(after);
  const afterMaterials = new Map(current.materials.map(m => [materialKey(m), m]));
  const afterLedgers = captionLedgers(after);
  const firstAfterMaterials = afterLedgers.length ? firstByKey(current.materials, materialKey) : undefined;
  const renderedParts = new Map(afterLedgers.flatMap(l => l.parts.map(p => [p.reservedRenderId, firstAfterMaterials!.get(JSON.stringify(['caption-part', l.captionId, p.partId]))!] as const)));
  const beforeClips = firstByKey(before.clips, clip => clip.id);
  const effects: OwnershipEffect[] = [];
  for (const material of previous.materials) {
    const binding = material.binding;
    if (binding.kind !== 'clip' || skip.has(materialKey(material))) continue;
    const original = beforeClips.get(binding.clipId)!;
    const basis = original.speed;
    const sourceAt = (frame: number) => {
      if (!basis || !before.speed) return rational(frame);
      if (frame === original.startFrame) return basis.source.sourceStart;
      if (frame === clipEnd(original)) return basis.source.sourceEnd;
      if (basis.kind === 'independent-audio') return addTime(basis.evaluationSourceStart, divideTime(independentAudioMap(before, original).inverse(frame), before.speed.fpsBasis));
      const providerId = basis.kind === 'main' ? original.id : basis.providerId;
      return addTime(basis.source.sourceStart, divideTime(speedProjectionForDocument(before).inverse(providerId, frame), before.speed.fpsBasis));
    };
    const fragments = correspondence.fragments.get(original.id);
    if (!fragments) throw new SequenceError('INVALID_DOCUMENT', '素材の分割元との対応がありません', [original.id]);
    if (!fragments.length) { effects.push({ kind: 'delete', binding: material.binding }); continue; }
    const ordered = [...fragments].sort((a, b) => a.slice.from - b.slice.from);
    const children: OwnershipSourceChild[] = [];
    const intertracks: OwnershipEffect[] = [];
    let cursor = original.startFrame;
    const child = (from: number, to: number, next: OwnershipMaterial | null) => {
      if (from < to) children.push({ material: next, sourceStart: sourceAt(from), sourceEnd: sourceAt(to), projectedStartFrame: from, projectedEndFrame: to });
    };
    for (const fragment of ordered) {
      // Extension is explicit growth, not another descendant of old source.
      const from = Math.max(original.startFrame, fragment.slice.from), to = Math.min(clipEnd(original), fragment.slice.to);
      if (from < cursor || to <= from) throw new SequenceError('INVALID_DOCUMENT', '素材の分割元区間が重複しています', [original.id]);
      child(cursor, from, null);
      const final = afterMaterials.get(JSON.stringify(['clip', fragment.clip.id])) ?? renderedParts.get(fragment.clip.id);
      if (!final) throw new SequenceError('INVALID_DOCUMENT', '分割後の素材所有者がありません', [fragment.clip.id]);
      const sameTrack = final.trackId === material.trackId ? final : { ...final, trackId: material.trackId };
      child(from, to, sameTrack);
      if (final.trackId !== material.trackId) intertracks.push({ kind: 'intertrack', binding: final.binding, material: final, explicitEndFrame: final.ordinaryInterval?.endFrame });
      cursor = to;
    }
    child(cursor, clipEnd(original), null);
    effects.push({ kind: 'source', binding: material.binding, sourceStart: sourceAt(original.startFrame), sourceEnd: sourceAt(clipEnd(original)), children }, ...intertracks);
  }
  return effects;
}

export function captionOwnershipEffects(before: SequenceDocument, after: SequenceDocument, correspondence: OwnershipRebuildCorrespondence, skip: ReadonlySet<string> = new Set()): OwnershipEffect[] {
  const current = collectOwnershipMaterials(after);
  const materials = new Map(current.materials.map(m => [materialKey(m), m]));
  const newParts = captionLedgers(after).flatMap(l => l.parts.map(part => ({ captionId: l.captionId, part })));
  const effects: OwnershipEffect[] = [];
  const projection = captionLedgers(before).length ? speedProjectionForDocument(before) : undefined;
  for (const ledger of captionLedgers(before)) for (const part of ledger.parts) {
    const binding = { kind: 'caption-part' as const, captionId: ledger.captionId, partId: part.partId };
    if (skip.has(JSON.stringify(['caption-part', ledger.captionId, part.partId]))) continue;
    const declared = correspondence.captionParts.filter(p => p.fromCaptionId === ledger.captionId && p.fromPartId === part.partId);
    const descendants = declared.length ? declared : newParts.filter(p => p.captionId === ledger.captionId && p.part.partId === part.partId);
    const pieces: { start: Rational; end: Rational; material: OwnershipMaterial }[] = descendants.map(p => ({
      start: p.part.intentStart, end: p.part.intentEnd,
      material: materials.get(JSON.stringify(['caption-part', p.captionId, p.part.partId]))!,
    }));
    const provider = before.clips.find(c => c.id === part.providerId)!;
    const basis = provider.speed!;
    const window = captionPartWindow(before, part, projection!);
    const intentAt = (frame: number): Rational => {
      if (frame === window.startFrame) return part.intentStart;
      if (frame === window.endFrame) return part.intentEnd;
      if (basis.kind === 'independent-audio') return addTime(basis.evaluationSourceStart, divideTime(independentAudioMap(before, provider).inverse(frame), before.speed!.fpsBasis));
      return addTime(basis.source.sourceStart, divideTime(projection!.inverse(basis.kind === 'main' ? provider.id : basis.providerId, frame), before.speed!.fpsBasis));
    };
    for (const fragment of correspondence.fragments.get(part.reservedRenderId) ?? []) {
      const material = materials.get(JSON.stringify(['clip', fragment.clip.id]));
      if (material && fragment.clip.anchor?.kind === 'timeline') pieces.push({ start: intentAt(fragment.slice.from), end: intentAt(fragment.slice.to), material });
    }
    if (!pieces.length) { effects.push({ kind: 'delete', binding }); continue; }
    pieces.sort((a, b) => compareTime(a.start, b.start) || compareTime(a.end, b.end));
    const children: OwnershipSourceChild[] = [];
    const append = (start: Rational, end: Rational, material: OwnershipMaterial | null) => {
      if (compareTime(start, end) < 0) {
        const projected = captionPartWindow(before, { ...part, intentStart: start, intentEnd: end }, projection!);
        children.push({ material, sourceStart: start, sourceEnd: end, projectedStartFrame: projected.startFrame, projectedEndFrame: projected.endFrame });
      }
    };
    let cursor = part.intentStart;
    for (const piece of pieces) {
      if (!piece.material) throw new SequenceError('INVALID_DOCUMENT', '字幕の分割後所有者がありません', [part.partId]);
      const start = compareTime(piece.start, part.intentStart) < 0 ? part.intentStart : piece.start;
      const end = compareTime(piece.end, part.intentEnd) > 0 ? part.intentEnd : piece.end;
      if (compareTime(start, cursor) < 0 || compareTime(start, end) >= 0) throw new SequenceError('INVALID_DOCUMENT', '字幕の分割元区間が重複しています', [part.partId]);
      append(cursor, start, null); append(start, end, piece.material); cursor = end;
    }
    append(cursor, part.intentEnd, null);
    effects.push({ kind: 'source', binding, sourceStart: part.intentStart, sourceEnd: part.intentEnd, children });
  }
  return effects;
}

export function planCommandOwnershipEffects(before: SequenceDocument, after: SequenceDocument, root: CompletionV2Wire, command: SequenceCommand, receipt?: OwnershipRebuildCorrespondence): OwnershipEffect[] {
  const previous = collectOwnershipMaterials(before), current = collectOwnershipMaterials(after);
  const final = new Map(current.materials.map(m => [materialKey(m), m]));
  const key = (binding: OwnershipBindingV2Wire): string => binding.kind === 'clip' ? JSON.stringify(['clip', binding.clipId]) : binding.kind === 'caption-part' ? JSON.stringify(['caption-part', binding.captionId, binding.partId]) : 'history';
  const renderIds = new Set(captionLedgers(after).flatMap(l => l.parts.map(p => p.reservedRenderId)));
  const afterClips = receipt ? undefined : firstByKey(after.clips, clip => clip.id);
  const source = receipt ?? {
    before, fragments: new Map(before.clips.map(original => {
      const clip = afterClips!.get(original.id) ?? (renderIds.has(original.id) ? original : undefined);
      return [original.id, clip ? [{ original, clip, slice: { from: original.startFrame, to: clipEnd(original), start: clip.startFrame } }] : []];
    })), captionParts: captionCorrespondence.get(after) ?? [], merges: mergeCorrespondence.get(after) ?? [],
  };
  const merged = new Set(source.merges.flatMap(m => m.sources.map(s => key(s.binding))));
  const oldMaterials=new Map(previous.materials.map(m=>[materialKey(m),m]));
  const retained=new Set<string>();
  const effects:OwnershipEffect[] = [...clipOwnershipEffects(before, after, source, merged), ...captionOwnershipEffects(before, after, source, merged)].flatMap<OwnershipEffect>(effect=>{
    if(effect.kind!=='source'||!effect.binding||effect.children.length!==1)return [effect];
    const child=effect.children[0]!,original=oldMaterials.get(key(effect.binding));
    if(!original||!child.material||key(child.material.binding)!==key(effect.binding)||compareTime(effect.sourceStart,child.sourceStart)!==0||compareTime(effect.sourceEnd,child.sourceEnd)!==0)return [effect];
    // Whole retained intent is the same owner. A speed/move/metadata command
    // must not manufacture a source split or reorder its persisted credits.
    retained.add(key(child.material.binding));
    return [...(original.speedAxis!==child.material.speedAxis?[{kind:'role' as const,binding:child.material.binding,speedAxis:child.material.speedAxis}]:[]),...(original.own!==child.material.own?[{kind:'own' as const,binding:child.material.binding,own:child.material.own}]:[])];
  });
  const ownersByKey = source.merges.length ? firstByKey(root.owners, owner => key(owner.binding)) : undefined;
  for (const merge of source.merges) {
    const material = final.get(key(merge.binding));
    if (!material) throw new SequenceError('INVALID_DOCUMENT', '結合後の素材所有者がありません');
    effects.push({ kind: 'merge', material, sources: merge.sources.map(s => {
      const owner = ownersByKey!.get(key(s.binding));
      if (!owner) throw new SequenceError('INVALID_DOCUMENT', '結合前の素材所有者がありません');
      return { ownerId: owner.id, sourceStart: s.sourceStart, sourceEnd: s.sourceEnd };
    }) });
  }
  const output = new Set([...retained,...effects.flatMap(e => e.kind === 'source' ? e.children.flatMap(c => c.material ? [materialKey(c.material)] : []) : e.kind === 'merge' || e.kind === 'intertrack' ? [materialKey(e.material)] : [])]);
  for (const material of current.materials) if (!output.has(materialKey(material))) effects.push({ kind: 'add', material });
  for (const track of before.tracks) if (!after.tracks.some(t => t.id === track.id)) effects.push({ kind: 'remove-track', trackId: track.id });
  if (command.type === 'register-native-speed') effects.push({ kind: 'reference-role', speedAxis: after.speed ? 'main-offset' : 'fixed' });
  // Selection is explicit command identity, expanded through the immutable link
  // groups. Source descendants are already bound before pending growth runs.
  if (command.type === 'insert' || command.type === 'move' || command.type === 'trim') {
    const selected = new Set(command.type === 'insert' ? command.clips.map(c => c.id) : command.type === 'move' ? command.clipIds : [command.clipId]);
    if (command.type !== 'insert' && command.linked !== false) {
      const links = new Set(before.clips.filter(c => selected.has(c.id) && c.linkGroupId).map(c => c.linkGroupId));
      for (const clip of before.clips) if (clip.linkGroupId && links.has(clip.linkGroupId)) selected.add(clip.id);
    }
    const beforeClips = firstByKey(before.clips, clip => clip.id);
    const firstFinal = firstByKey(current.materials, materialKey);
    for (const clip of after.clips) {
      if (!selected.has(clip.id) || clip.insertOwnSpeed) continue;
      const old = beforeClips.get(clip.id);
      if (old && old.trackId === clip.trackId && clipEnd(clip) <= clipEnd(old)) continue;
      // Join extension has a separate explicit contribution plan; joining its
      // existing right fragment is never grounds for ordinary growth.
      if (source.merges.some(m => m.binding.kind === 'clip' && m.binding.clipId === clip.id)) continue;
      const material = firstFinal.get(JSON.stringify(['clip', clip.id]))
        ?? current.materials.find(m => { const binding=m.binding;return binding.kind === 'caption-part' && captionLedgers(after).some(l => l.captionId === binding.captionId && l.parts.some(p => p.partId === binding.partId && p.reservedRenderId === clip.id)); });
      if (material) effects.push({ kind: 'grow', binding: material.binding, endFrame: clipEnd(clip) });
    }
  }
  return effects;
}

/** An editable registered caption is its intent part. Its current render is a
 * projection of that same declaration, including the historical captionId alias.
 * Keep this explicit correspondence separate from ownership entity declarations. */
export interface OwnershipDocumentMaterials {
  graph: OwnershipGraphContext;
  materials: OwnershipMaterial[];
  renderIds: string[];
}

export function collectOwnershipMaterials(document: SequenceDocument): OwnershipDocumentMaterials {
  const ledgers = captionLedgers(document);
  const clips = new Map(document.clips.map(c => [c.id, c]));
  const renderOwners = new Map<string, string>();
  const captionIds = new Set<string>();
  const parts = new Set<string>();
  const fail = (): never => { throw new SequenceError('INVALID_DOCUMENT', '字幕の表示と所有元の対応が不正です'); };
  for (const ledger of ledgers) {
    if (captionIds.has(ledger.captionId)) fail();
    captionIds.add(ledger.captionId);
    for (const part of ledger.parts) {
      if (renderOwners.has(part.reservedRenderId) || parts.has(part.partId)) fail();
      parts.add(part.partId);
      renderOwners.set(part.reservedRenderId, ledger.captionId);
      const render = clips.get(part.reservedRenderId);
      if (render && (render.content.kind !== 'telop' || render.trackId !== ledger.template.trackId || render.anchor?.kind !== 'source' || render.anchor.clipOccurrenceId !== part.providerId)) fail();
    }
  }
  // Only a ledger's own explicitly reserved render may alias its caption ID.
  for (const id of captionIds) {
    if (parts.has(id) || renderOwners.has(id) && renderOwners.get(id) !== id || clips.has(id) && renderOwners.get(id) !== id) fail();
  }
  for (const id of parts) if (clips.has(id) || renderOwners.has(id)) fail();
  const followsMain = (id: string): boolean => {
    const provider = clips.get(id);
    return provider?.speed?.kind === 'main' || provider?.speed?.kind === 'main-audio';
  };
  const ordinary = document.clips.filter(c => !renderOwners.has(c.id));
  const materials: OwnershipMaterial[] = ordinary.map(c => ({
    binding: { kind: 'clip', clipId: c.id }, trackId: c.trackId,
    speedAxis: followsMain(c.id) || c.anchor?.kind === 'source' && followsMain(c.anchor.clipOccurrenceId) ? 'main-offset' : 'fixed',
    own: Boolean(c.insertOwnSpeed), ordinaryInterval: { startFrame: c.startFrame, endFrame: clipEnd(c) },
  }));
  const projection = ledgers.length ? speedProjectionForDocument(document) : undefined;
  for (const ledger of ledgers) for (const part of ledger.parts) {
    materials.push({
      binding: { kind: 'caption-part', captionId: ledger.captionId, partId: part.partId },
      trackId: ledger.template.trackId, speedAxis: followsMain(part.providerId) ? 'main-offset' : 'fixed', own: false,
      ordinaryInterval: captionPartWindow(document, part, projection!),
    });
  }
  return {
    graph: {
      trackIds: document.tracks.map(t => t.id),
      clips: ordinary.map(c => ({ id: c.id, trackId: c.trackId })),
      captionParts: ledgers.flatMap(l => l.parts.map(p => ({ captionId: l.captionId, partId: p.partId, trackId: l.template.trackId }))),
    },
    materials,
    // captionId is already a graph declaration; only separate render identities
    // need an additional reservation. Latent reserved renders remain reserved.
    renderIds: [...renderOwners.keys()].filter(id => !captionIds.has(id)),
  };
}
