import { SequenceError } from './errors';
import { clipEnd, type SequenceDocument } from './model';
import { captionLedgers, captionPartWindow } from './speedCaptionLedger';
import { captionOwnershipEffects, clipOwnershipEffects, collectOwnershipMaterials, ownershipFragments, planCommandOwnershipEffects } from './rippleOwnershipContext';
import {applyOwnershipV2, type OwnershipEffect, type OwnershipMaterial} from './rippleOwnershipV2';
import type {SequenceCommand} from './commands';
import { snapshotOwnershipV2, type ArchiveOwnerBinding, type ArchiveMaterialSource, type ArchiveMaterialPiece, type ProjectedArchiveScope } from './rippleOwnershipV2Archive';
import type { OwnershipV2IdAllocator } from './rippleOwnershipV2Ids';
import type { CompletionV2Wire, OwnershipBindingV2Wire, ScopeV2Wire } from './rippleOwnershipV2Wire';
import { compareTime, multiplyTime, rational, subtractTime } from './time';

const key = (b: OwnershipBindingV2Wire) => b.kind === 'clip' ? JSON.stringify(['clip', b.clipId]) : b.kind === 'caption-part' ? JSON.stringify(['caption-part', b.captionId, b.partId]) : 'history';

export function remapOwnershipBinding(binding: Exclude<OwnershipBindingV2Wire, { kind: 'history' }>, remap: ReadonlyMap<string, string>) {
  return binding.kind === 'clip' ? { kind: 'clip' as const, clipId: remap.get(binding.clipId) ?? binding.clipId }
    : { kind: 'caption-part' as const, captionId: remap.get(binding.captionId) ?? binding.captionId, partId: remap.get(binding.partId) ?? binding.partId };
}

/** Binding lineage comes from the original slice recipes, before identity freshening. */
export function partitionDocumentBindings(scope: ScopeV2Wire, before: SequenceDocument, raw: SequenceDocument, saved: SequenceDocument, remap: ReadonlyMap<string, string>): ArchiveOwnerBinding[] {
  const receipt = ownershipFragments(raw);
  if (!receipt) throw new SequenceError('INVALID_DOCUMENT', '保存帯の分割対応がありません');
  const effects = [...clipOwnershipEffects(before, raw, receipt), ...captionOwnershipEffects(before, raw, receipt)];
  const output = new Map(collectOwnershipMaterials(saved).materials.map(m => [key(m.binding), m]));
  return scope.owners.flatMap<ArchiveOwnerBinding>(owner => {
    if (owner.binding.kind === 'history') return [];
    const effect = effects.find(e => 'binding' in e && e.binding && key(e.binding) === key(owner.binding));
    if (!effect || !['source', 'delete'].includes(effect.kind)) throw new SequenceError('INVALID_DOCUMENT', '保存帯の所有者との対応がありません', [owner.id]);
    const children = effect.kind === 'source' ? effect.children.flatMap(c => c.material ? [c.material] : []) : [];
    if (children.length > 1) throw new SequenceError('INVALID_RANGE', '保存帯の所有片が複数に分かれています', [owner.id]);
    if (!children.length) return [{ ownerId: owner.id, material: null }];
    const material = output.get(key(remapOwnershipBinding(children[0]!.binding, remap)));
    if (!material) throw new SequenceError('INVALID_DOCUMENT', '保存帯の新しい素材との対応がありません', [owner.id]);
    return [{ ownerId: owner.id, material }];
  });
}

/** Parent q0 geometry selects the historical provider independently of its ID.
 * Exact source identity and interval then verify that unique correspondence. */
export function archiveMaterialSource(document: SequenceDocument, material: OwnershipMaterial, projection: ProjectedArchiveScope): ArchiveMaterialSource {
  const origin = projection.scope.canonicalProjection.kind === 'main-clock' ? projection.scope.canonicalProjection.originFrame : 0;
  const providerFor = (clip: SequenceDocument['clips'][number]) => {
    if (clip.speed?.kind !== 'main' || !projection.clock) throw new SequenceError('INVALID_DOCUMENT', '保存時計の主映像対応がありません', [clip.id]);
    const basis = clip.speed, clock = projection.scope.clocks[0]!;
    const candidates = clock.input.providers.filter(provider => {
      const from = projection.clock!.from.entries.find(e => e.ownerId === provider.id)!;
      return from.startFrame <= origin + clip.startFrame && origin + clipEnd(clip) <= from.endFrame
        && provider.basis.source.assetId === basis.source.assetId && provider.basis.source.streamIndex === basis.source.streamIndex
        && compareTime(provider.basis.source.sourceStart, basis.source.sourceStart) <= 0 && compareTime(basis.source.sourceEnd, provider.basis.source.sourceEnd) <= 0;
    });
    if (candidates.length !== 1) throw new SequenceError('INVALID_RANGE', '保存時計と素材の親座標・ソース対応を一意に確認できません', [clip.id]);
    const provider = candidates[0]!, startOffset = multiplyTime(subtractTime(basis.source.sourceStart, provider.basis.source.sourceStart), clock.input.document.fpsBasis), endOffset = multiplyTime(subtractTime(basis.source.sourceEnd, provider.basis.source.sourceStart), clock.input.document.fpsBasis);
    if (projection.clock.from.point({ ownerId: provider.id, kind: 'clip', offset: startOffset }) !== origin + clip.startFrame || projection.clock.from.point({ ownerId: provider.id, kind: 'clip', offset: endOffset }) !== origin + clipEnd(clip)) throw new SequenceError('INVALID_RANGE', '保存時計のソース境界と親座標が一致しません', [clip.id]);
    return { providerId: provider.id, startOffset, endOffset };
  };
  if (material.binding.kind === 'caption-part') {
    const binding = material.binding, ledger = captionLedgers(document).find(l => l.captionId === binding.captionId)!, part = ledger.parts.find(p => p.partId === binding.partId)!;
    let window = captionPartWindow(document, part);
    {
      const provider = document.clips.find(c => c.id === part.providerId);
      const providerSpeed=provider?.speed;
      const main = providerSpeed?.kind === 'main-audio' ? document.clips.find(c => c.id === providerSpeed.providerId) : provider;
      if (main?.speed?.kind === 'main') {
        const source = providerFor(main), clock = projection.clock!, basis = projection.scope.clocks[0]!.input.providers.find(p => p.id === source.providerId)!.basis;
        const fps = projection.scope.clocks[0]!.input.document.fpsBasis, projectedOrigin = clock.point(origin);
        const a = compareTime(part.intentStart, main.speed.source.sourceStart) < 0 ? main.speed.source.sourceStart : part.intentStart;
        const b = compareTime(part.intentEnd, main.speed.source.sourceEnd) > 0 ? main.speed.source.sourceEnd : part.intentEnd;
        const startFrame = clock.to.point({ ownerId: source.providerId, kind: 'clip', offset: multiplyTime(subtractTime(a, basis.source.sourceStart), fps) }) - projectedOrigin;
        const endFrame = Math.max(startFrame, clock.to.point({ ownerId: source.providerId, kind: 'clip', offset: multiplyTime(subtractTime(b, basis.source.sourceStart), fps) }) - projectedOrigin);
        window = { startFrame, endFrame };
      }
    }
    return { kind: 'caption', ...window, latent: window.endFrame === window.startFrame, sourceIntent: { intentStart: part.intentStart, intentEnd: part.intentEnd } };
  }
  const binding = material.binding, clip = document.clips.find(c => c.id === binding.clipId)!;
  if (clip.speed?.kind === 'main' || clip.speed?.kind === 'main-audio') {
    const speed=clip.speed,main = speed.kind === 'main' ? clip : document.clips.find(c => c.id === speed.providerId)!;
    return { kind: clip.speed.kind === 'main' ? 'main' : 'audio', ...providerFor(main), sourceIntent: structuredClone(clip.speed.source) };
  }
  return { kind: material.own ? 'own' : 'fixed', startFrame: clip.startFrame, endFrame: clipEnd(clip), ...(clip.speed?.kind === 'independent-audio' ? { sourceIntent: structuredClone(clip.speed.source) } : {}) };
}

export function archivePieceId(material: OwnershipMaterial): string { return material.binding.kind === 'clip' ? material.binding.clipId : material.binding.partId; }

export function archiveActualPiece(document: SequenceDocument, binding: OwnershipMaterial['binding'], finalMaterial: OwnershipMaterial, expected: ArchiveMaterialSource, projection: ProjectedArchiveScope): ArchiveMaterialPiece {
  const id = archivePieceId(finalMaterial);
  if (binding.kind === 'caption-part') {
    const ledger = captionLedgers(document).find(l => l.captionId === binding.captionId)!, part = ledger.parts.find(p => p.partId === binding.partId)!;
    const window = captionPartWindow(document, part);
    return { kind: 'caption', id, ...window, latent: window.startFrame === window.endFrame, sourceIntent: { intentStart: part.intentStart, intentEnd: part.intentEnd } };
  }
  const clip = document.clips.find(c => c.id === binding.clipId)!;
  if (clip.speed?.kind === 'main' || clip.speed?.kind === 'main-audio') {
    if (expected.kind !== 'main' && expected.kind !== 'audio') throw new SequenceError('INVALID_DOCUMENT', '復元素材の速度役割が保存計画と異なります', [clip.id]);
    const speed=clip.speed,provider = speed.kind === 'main' ? clip : document.clips.find(c => c.id === speed.providerId)!;
    const basis = projection.scope.clocks[0]!.input.providers.find(p => p.id === expected.providerId)!.basis;
    const fps = projection.scope.clocks[0]!.input.document.fpsBasis;
    return { kind: clip.speed.kind === 'main' ? 'main' : 'audio', id, providerId: expected.providerId,
      startOffset: multiplyTime(subtractTime(provider.speed!.source.sourceStart, basis.source.sourceStart), fps), endOffset: multiplyTime(subtractTime(provider.speed!.source.sourceEnd, basis.source.sourceStart), fps), sourceIntent: structuredClone(clip.speed.source) };
  }
  return { kind: clip.insertOwnSpeed ? 'own' : 'fixed', id, startFrame: clip.startFrame, endFrame: clipEnd(clip), ...(clip.speed?.kind === 'independent-audio' ? { sourceIntent: structuredClone(clip.speed.source) } : {}) };
}

/** Snapshot's expected source comes from the immutable cut recipes. The saved
 * graph supplies only the separately remapped final material role and binding. */
export function snapshotDocumentOwnership(before: SequenceDocument, raw: SequenceDocument, saved: SequenceDocument, remap: ReadonlyMap<string, string>, startFrame: number, endFrame: number, trackIds: readonly string[], completion: CompletionV2Wire, ids: OwnershipV2IdAllocator, restorePolicy?: 'all-live') {
  const receipt = ownershipFragments(raw);
  if (!receipt) throw new SequenceError('INVALID_DOCUMENT', '保存帯の分割元との対応がありません');
  const initial = collectOwnershipMaterials(before).materials, sourceMaterials = new Map(initial.map(m => [key(m.binding), m]));
  const planned = [...clipOwnershipEffects(before, raw, receipt), ...captionOwnershipEffects(before, raw, receipt)];
  const effects: Extract<OwnershipEffect, { kind: 'source' }>[] = [];
  for (const effect of planned) {
    if (effect.kind !== 'source' && effect.kind !== 'delete') throw new SequenceError('INVALID_DOCUMENT', '保存帯に未展開の所有変更があります');
    if (!effect.binding) throw new SequenceError('INVALID_DOCUMENT', '保存帯の素材対応がありません');
    const original = sourceMaterials.get(key(effect.binding));
    if (!original) throw new SequenceError('INVALID_DOCUMENT', '保存帯の元所有者がありません');
    if (effect.kind === 'source') {
      effects.push({ ...effect, children: effect.children.map(child => ({ ...child, material: child.material ? { ...child.material, speedAxis: original.speedAxis, own: original.own } : null })) });
    } else if (original.binding.kind === 'clip') {
      const binding = original.binding, clip = before.clips.find(c => c.id === binding.clipId)!;
      // A whole deletion only transfers its owner to history. Its exact original
      // endpoints still form the source interval; no new ownership is inferred.
      effects.push({ kind: 'source', binding, sourceStart: clip.speed?.source.sourceStart ?? rational(clip.startFrame), sourceEnd: clip.speed?.source.sourceEnd ?? rational(clipEnd(clip)), children: [{ material: null, sourceStart: clip.speed?.source.sourceStart ?? rational(clip.startFrame), sourceEnd: clip.speed?.source.sourceEnd ?? rational(clipEnd(clip)), projectedStartFrame: clip.startFrame, projectedEndFrame: clipEnd(clip) }] });
    } else {
      const binding = original.binding, ledger = captionLedgers(before).find(l => l.captionId === binding.captionId)!, part = ledger.parts.find(p => p.partId === binding.partId)!, window = captionPartWindow(before, part);
      effects.push({ kind: 'source', binding, sourceStart: part.intentStart, sourceEnd: part.intentEnd, children: [{ material: null, sourceStart: part.intentStart, sourceEnd: part.intentEnd, projectedStartFrame: window.startFrame, projectedEndFrame: window.endFrame }] });
    }
  }
  const afterMaterials = effects.flatMap(effect => effect.children.flatMap(child => child.material ? [child.material] : []));
  const final = new Map(collectOwnershipMaterials(saved).materials.map(m => [key(m.binding), m]));
  const savedBindings = afterMaterials.map(material => {
    const binding = material.binding.kind === 'clip' ? { kind: 'clip' as const, clipId: remap.get(material.binding.clipId)! }
      : { kind: 'caption-part' as const, captionId: remap.get(material.binding.captionId)!, partId: remap.get(material.binding.partId)! };
    const destination = final.get(key(binding));
    if (!destination) throw new SequenceError('INVALID_DOCUMENT', '保存素材の新しいIDとの対応がありません');
    return { from: material.binding, material: destination };
  });
  const providers = raw.clips.flatMap(clip => {
    if (clip.speed?.kind !== 'main') return [];
    const { captions: _captions, captionBaselines: _baselines, operationBasis: _operations, ...basis } = clip.speed;
    return [{ id: clip.id, basis }];
  });
  return snapshotOwnershipV2({ completion, materials: initial, ownEnds: before.clips.filter(c => c.insertOwnSpeed).map(clipEnd), startFrame, endFrame, trackIds,
    ...(restorePolicy ? { restorePolicy } : {}),
    referenceParticipates: !completion.reference.trackId || trackIds.includes(completion.reference.trackId),
    ...(raw.speed && providers.length ? { clockInput: { document: raw.speed, providers } } : {}),
    sourcePlan: { effects, afterMaterials }, savedBindings,
    savedOpaqueCredits: (before.cutArchive?.entries ?? []).flatMap(e => e.rippleScope?.version === 2 ? e.rippleScope.completion.flatMap(t => t.credits.flatMap(c => c.owner.kind === 'opaque' ? [{ groupId: c.owner.groupId, floorFrames: c.floorFrames }] : [])) : []),
  }, ids);
}

/** Preflight all live side effects before the saved fragment planner sees their
 * final roles. Both scope2 and legacy restoration enter this boundary. */
export function preflightArchiveLiveOwnership(before:SequenceDocument,after:SequenceDocument,command:SequenceCommand,root:CompletionV2Wire,ids:OwnershipV2IdAllocator):CompletionV2Wire {
  const effects=planCommandOwnershipEffects(before,after,root,command,ownershipFragments(after)).filter(e=>e.kind!=='add'&&e.kind!=='grow');
  // Capture all immutable-before scopes, including the entry consumed by this
  // restoration. After scopes can no longer prove an active group's old role.
  const savedOpaqueCredits=(before.cutArchive?.entries??[]).flatMap(entry=>entry.rippleScope?.version===2?entry.rippleScope.completion.flatMap(track=>track.credits.flatMap(credit=>credit.owner.kind==='opaque'?[{groupId:credit.owner.groupId,floorFrames:credit.floorFrames}]:[])):[]);
  const result=applyOwnershipV2(root,{materials:collectOwnershipMaterials(before).materials,effects,materialEdit:true,ownEnds:after.clips.filter(c=>c.insertOwnSpeed).map(clipEnd),savedOpaqueCredits},ids).completion;
  if(result?.version!==2)throw new SequenceError('INVALID_DOCUMENT','復元前の所有計画がありません');
  return result;
}
