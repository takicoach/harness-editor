import { SequenceError } from './errors';
import { compareTime, type Rational } from './time';
import { parseCompletionV2Wire, type CompletionCreditV2Wire, type CompletionV2Wire, type OwnershipAxisV2Wire, type OwnershipBindingV2Wire, type OwnershipOwnerV2Wire } from './rippleOwnershipV2Wire';
import type { OwnershipV2IdAllocator } from './rippleOwnershipV2Ids';

type LiveBinding = Exclude<OwnershipBindingV2Wire, { kind: 'history' }>;
/** Explicit ordinary basis, supplied before own exposure / hidden-tail changes.
 * A latent registered part may have an equal projected start and end. */
export interface OwnershipMaterial {
  binding: LiveBinding;
  trackId: string;
  speedAxis: OwnershipAxisV2Wire;
  own: boolean;
  ordinaryInterval?: { startFrame: number; endFrame: number };
}
export interface CompletionV1Input {
  version: 1;
  reference: CompletionV2Wire['reference'];
  tracks: { trackId: string; endFrame: number; speedAxis: OwnershipAxisV2Wire }[];
}
export interface OwnershipSourceChild {
  /** null means deleted source material, not an absent/latent render clip. */
  material: OwnershipMaterial | null;
  sourceStart: Rational;
  sourceEnd: Rational;
  projectedStartFrame: number;
  projectedEndFrame: number;
}
type Target = { ownerId: string; binding?: never } | { binding: LiveBinding; ownerId?: never };
export type OwnershipEffect =
  | ({ kind: 'source'; sourceStart: Rational; sourceEnd: Rational; children: readonly OwnershipSourceChild[] } & Target)
  | { kind: 'merge'; sources: readonly { ownerId: string; sourceStart: Rational; sourceEnd: Rational }[]; material: OwnershipMaterial }
  | ({ kind: 'role'; speedAxis: OwnershipAxisV2Wire } & Target)
  | ({ kind: 'own'; own: boolean } & Target)
  | ({ kind: 'delete' } & Target)
  | ({ kind: 'grow'; endFrame: number } & Target)
  | ({ kind: 'remap'; binding: LiveBinding } & { ownerId: string })
  | ({ kind: 'intertrack'; material: OwnershipMaterial; explicitEndFrame?: number } & Target)
  | { kind: 'add'; material: OwnershipMaterial; explicitEndFrame?: number }
  | { kind: 'remove-track'; trackId: string }
  | { kind: 'reference-role'; speedAxis: OwnershipAxisV2Wire };
export type OwnershipTimeMap =
  | { kind: 'main-delta'; deltaFrames: number; trackIds: readonly string[]; referenceParticipates: boolean }
  | { kind: 'cut'; startFrame: number; endFrame: number; trackIds: readonly string[]; referenceParticipates: boolean }
  | { kind: 'push'; trackDeltas: readonly { trackId: string; pointFrame: number; deltaFrames: number }[]; referenceParticipates: boolean; referenceShift?: { pointFrame: number; deltaFrames: number } }
  | { kind: 'reorder'; trackIds: readonly string[]; ranges: readonly { startFrame: number; endFrame: number }[]; referenceParticipates: boolean };
export interface OwnershipUpdatePlan {
  /** All live materials before the operation, including own and latent parts. */
  materials: readonly OwnershipMaterial[];
  seedReference?: CompletionV2Wire['reference'];
  /** Complete expanded effects, including linked/provider/caption side effects.
   * No provider discovery, ID-based role inference or document traversal occurs here.
   * grow/explicitEndFrame use final coordinates and target the final live owner:
   * source-first/merge ID inheritance preserves that target; consumed/history targets
   * are invalid plans. O4 supplies final owner correspondence, never guessed here.
   * Final own material receives no ordinary contribution. */
  effects: readonly OwnershipEffect[];
  timeMaps?: readonly OwnershipTimeMap[];
  savedOpaqueCredits?: readonly { groupId: string; floorFrames: number }[];
  /** Caller has already proved an actual material/source edit (e.g. own speed).
   * Registry/migration metadata alone never proves an effective edit. */
  materialEdit?: boolean;
  /** Final explicit own support. Its absence is not inferred from visible clips. */
  ownEnds: readonly number[];
}
export class CompletionOwnershipUnknownError extends Error {
  readonly code = 'COMPLETION_OWNERSHIP_UNKNOWN';
  constructor(readonly targets: readonly string[]) {
    super('過去の完成尺の所有元を特定できないため、この役割変更はできません');
    this.name = 'CompletionOwnershipUnknownError';
  }
}
const fail = (reason: string): never => { throw new SequenceError('INVALID_DOCUMENT', `所有更新の入力が不正です: ${reason}`); };
function integer(n: number, min = Number.MIN_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(n) || n < min) fail('integer');
  return n;
}
function sum(a: number, b: number, subtract = 0): number {
  integer(a); integer(b); integer(subtract);
  const result = BigInt(a) + BigInt(b) - BigInt(subtract), limit = BigInt(Number.MAX_SAFE_INTEGER);
  if (result > limit || result < -limit) throw new SequenceError('TIME_OVERFLOW', '通常完成尺が整数の範囲を超えます');
  return Number(result);
}
function validId(id: string): void { if (typeof id !== 'string' || !id.length) fail('ID'); }
function axis(value: OwnershipAxisV2Wire): void { if (value !== 'fixed' && value !== 'main-offset') fail('axis'); }
function bindingKey(binding: OwnershipBindingV2Wire): string {
  if (binding.kind === 'clip') { validId(binding.clipId); return JSON.stringify(['clip', binding.clipId]); }
  if (binding.kind === 'caption-part') { validId(binding.captionId); validId(binding.partId); return JSON.stringify(['part', binding.captionId, binding.partId]); }
  if (binding.kind === 'history') return 'history';
  return fail('binding');
}
/** Returns each material's binding key, in input order, so callers never re-stringify it. */
function validateMaterials(materials: readonly OwnershipMaterial[]): string[] {
  const keys = new Set<string>(), parts = new Set<string>();
  const materialKeys: string[] = [];
  for (const m of materials) {
    validId(m.trackId); axis(m.speedAxis);
    if (typeof m.own !== 'boolean') fail('live material');
    const key = bindingKey(m.binding);
    if (key === 'history') fail('live material');
    if (keys.has(key)) fail('duplicate material');
    keys.add(key);
    materialKeys.push(key);
    if (m.binding.kind === 'caption-part') {
      if (parts.has(m.binding.partId)) fail('duplicate part entity'); parts.add(m.binding.partId);
    }
    if (m.ordinaryInterval) {
      const { startFrame: s, endFrame: e } = m.ordinaryInterval;
      integer(s); integer(e); if (e < s) fail('ordinary interval');
    }
  }
  return materialKeys;
}
function reserveMaterialIds(ids: OwnershipV2IdAllocator, materials: readonly OwnershipMaterial[]): void {
  const declare = (id: string): void => {
    validId(id);
    // validateMaterials owns binding/part uniqueness. Existing track and clip
    // namespaces may share a spelling; all new ownership IDs avoid both.
    if (!ids.has(id)) ids.reserve(id);
  };
  for (const m of materials) {
    declare(m.trackId);
    if (m.binding.kind === 'clip') declare(m.binding.clipId);
    else { declare(m.binding.captionId); declare(m.binding.partId); }
  }
}
function checkMaterialEntityIds(root: CompletionV2Wire, materials: readonly OwnershipMaterial[]): void {
  const entities = new Set([...root.owners.map(o => o.id), ...root.opaqueGroups.map(g => g.id), ...allCredits(root).map(c => c.id)]);
  for (const m of materials) {
    const domainIds = [m.trackId, ...(m.binding.kind === 'clip' ? [m.binding.clipId] : [m.binding.captionId, m.binding.partId])];
    if (domainIds.some(id => entities.has(id))) fail('material/ownership entity collision');
  }
}
function allCredits(root: CompletionV2Wire): CompletionCreditV2Wire[] { return root.tracks.flatMap(t => t.credits); }
function ownerCredits(root: CompletionV2Wire, id: string): CompletionCreditV2Wire[] {
  return allCredits(root).filter(c => c.owner.kind === 'known' && c.owner.ownerId === id);
}
function appendCredit(root: CompletionV2Wire, trackId: string, credit: CompletionCreditV2Wire): void {
  let row = root.tracks.find(t => t.trackId === trackId);
  if (!row) { row = { trackId, credits: [] }; root.tracks.push(row); }
  row.credits.push(credit);
}
function prune(root: CompletionV2Wire): void {
  root.tracks = root.tracks.filter(t => t.credits.length);
  const used = new Set(allCredits(root).flatMap(c => c.owner.kind === 'known' ? [c.owner.ownerId] : []));
  root.owners = root.owners.filter(o => o.binding.kind !== 'history' || o.opaqueGroups.length > 0 || used.has(o.id));
}

export function seedOwnershipV2(input: { reference: CompletionV2Wire['reference']; materials: readonly OwnershipMaterial[] }, ids: OwnershipV2IdAllocator): CompletionV2Wire {
  validateMaterials(input.materials);
  reserveMaterialIds(ids, input.materials);
  const root: CompletionV2Wire = { version: 2, reference: structuredClone(input.reference), opaqueGroups: [], owners: [], tracks: [] };
  const floor = integer(input.reference.endFrame); axis(input.reference.speedAxis);
  for (const m of input.materials) {
    const owner = { id: ids.fresh('owner'), binding: structuredClone(m.binding), opaqueGroups: [] };
    root.owners.push(owner);
    const interval = m.ordinaryInterval;
    if (!m.own && interval && floor > 0 && Math.max(0, interval.startFrame) < Math.min(interval.endFrame, floor)) {
      appendCredit(root, m.trackId, { id: ids.fresh('credit'), endFrame: Math.min(interval.endFrame, floor), speedAxis: m.speedAxis, owner: { kind: 'known', ownerId: owner.id } });
    }
  }
  return parseCompletionV2Wire(root);
}

export function migrateOwnershipV1(before: CompletionV1Input, materials: readonly OwnershipMaterial[], ids: OwnershipV2IdAllocator): CompletionV2Wire {
  validateMaterials(materials);
  reserveMaterialIds(ids, materials);
  if (before.version !== 1) fail('legacy version');
  const root: CompletionV2Wire = { version: 2, reference: structuredClone(before.reference), opaqueGroups: [], owners: materials.map(m => ({ id: ids.fresh('owner'), binding: structuredClone(m.binding), opaqueGroups: [] })), tracks: [] };
  const seen = new Set<string>();
  for (const row of before.tracks) {
    validId(row.trackId); axis(row.speedAxis); integer(row.endFrame);
    if (seen.has(row.trackId)) fail('legacy duplicate track'); seen.add(row.trackId);
    const groupId = ids.fresh('group'); root.opaqueGroups.push({ id: groupId });
    appendCredit(root, row.trackId, { id: ids.fresh('credit'), endFrame: row.endFrame, speedAxis: row.speedAxis, owner: { kind: 'opaque', groupId } });
    for (const [i, m] of materials.entries()) if (m.trackId === row.trackId) root.owners[i]!.opaqueGroups.push(groupId);
    root.owners.push({ id: ids.fresh('owner'), binding: { kind: 'history' }, opaqueGroups: [groupId] });
  }
  return parseCompletionV2Wire(root);
}

export function ordinaryOwnershipFloor(root: CompletionV2Wire): number {
  let floor = integer(root.reference.endFrame);
  for (const credit of allCredits(root)) floor = Math.max(floor, integer(credit.endFrame));
  return floor;
}
export function effectiveOwnershipEnd(root: CompletionV2Wire, ownEnds: readonly number[]): { ordinaryFloor: number; endFrame: number } {
  const ordinaryFloor = ordinaryOwnershipFloor(root);
  let endFrame = ordinaryFloor;
  for (const ownEnd of ownEnds) endFrame = Math.max(endFrame, integer(ownEnd, 0));
  if (endFrame < 0) fail('negative final completion');
  return { ordinaryFloor, endFrame };
}

/** Every map is applied once to saved F, including opaque and history. This API
 * has no last-provider end, insertion I or canonical D to accidentally substitute. */
export function mapOwnershipV2(before: CompletionV2Wire, map: OwnershipTimeMap): CompletionV2Wire {
  const root = parseCompletionV2Wire(before);
  let transform: (trackId: string | undefined, F: number, speedAxis: OwnershipAxisV2Wire, reference: boolean) => number;
  if (map.kind === 'push') {
    const rows = new Map<string, { pointFrame: number; deltaFrames: number }>();
    for (const row of map.trackDeltas) {
      validId(row.trackId); integer(row.pointFrame, 0); integer(row.deltaFrames, 0);
      if (rows.has(row.trackId)) fail('duplicate push track'); rows.set(row.trackId, row);
    }
    if (map.referenceParticipates && !map.referenceShift) fail('reference push requires explicit P/D');
    if (map.referenceShift) { integer(map.referenceShift.pointFrame, 0); integer(map.referenceShift.deltaFrames, 0); }
    transform = (track, F, _axis, reference) => {
      const shift = reference ? map.referenceParticipates ? map.referenceShift : undefined : track === undefined ? undefined : rows.get(track);
      return shift && F > shift.pointFrame ? sum(F, shift.deltaFrames) : F;
    };
  } else {
    const tracks = new Set(map.trackIds); if (tracks.size !== map.trackIds.length) fail('duplicate participating track'); map.trackIds.forEach(validId);
    if (map.kind === 'main-delta') integer(map.deltaFrames);
    if (map.kind === 'cut') { integer(map.startFrame, 0); integer(map.endFrame, 0); if (map.endFrame <= map.startFrame) fail('cut range'); }
    if (map.kind === 'reorder') {
      const sorted = [...map.ranges].sort((a, b) => a.startFrame - b.startFrame);
      for (const [i, range] of sorted.entries()) {
        integer(range.startFrame, 0); integer(range.endFrame, 0);
        if (range.endFrame <= range.startFrame || i > 0 && range.startFrame < sorted[i - 1]!.endFrame) fail('reorder range');
      }
    }
    transform = (track, F, speedAxis, reference) => {
      if (reference ? !map.referenceParticipates : track === undefined || !tracks.has(track)) return F;
      if (map.kind === 'main-delta') return speedAxis === 'main-offset' ? sum(F, map.deltaFrames) : F;
      if (map.kind === 'cut') return sum(F, 0, Math.max(0, Math.min(F, map.endFrame) - map.startFrame));
      if (F < 0) return F;
      let destination = 0, mapped = 0;
      for (const range of map.ranges) {
        const retained = Math.min(F, range.endFrame) - range.startFrame;
        if (retained > 0) mapped = Math.max(mapped, sum(destination, retained));
        destination = sum(destination, range.endFrame, range.startFrame);
      }
      return mapped;
    };
  }
  root.reference.endFrame = transform(root.reference.trackId, root.reference.endFrame, root.reference.speedAxis, true);
  for (const row of root.tracks) for (const c of row.credits) c.endFrame = transform(row.trackId, c.endFrame, c.speedAxis, false);
  return root;
}

/** Pure candidate transaction. It never writes a document, archive, revision or
 * allocator reservation field. The O4 coordinator alone decides publication. */
export function applyOwnershipV2(
  before: CompletionV2Wire | CompletionV1Input | undefined,
  plan: OwnershipUpdatePlan,
  ids: OwnershipV2IdAllocator,
): { completion: CompletionV2Wire | CompletionV1Input | undefined; changed: boolean } {
  const materialKeys = validateMaterials(plan.materials);
  const declaredMaterials = [...plan.materials];
  // Each owner's binding key is stringified once, on first use (the order the per-material search used).
  const rawOwnerKeys = new Map<OwnershipOwnerV2Wire, string>();
  const rawOwnerKey = (owner: OwnershipOwnerV2Wire): string => {
    let key = rawOwnerKeys.get(owner);
    if (key === undefined) {
      key = bindingKey(owner.binding);
      rawOwnerKeys.set(owner, key);
    }
    return key;
  };
  for (const effect of plan.effects) {
    if (effect.kind === 'source') declaredMaterials.push(...effect.children.flatMap(c => c.material ? [c.material] : []));
    else if (effect.kind === 'add' || effect.kind === 'merge' || effect.kind === 'intertrack') declaredMaterials.push(effect.material);
    else if (effect.kind === 'remap') {
      // Binding identity slots only; no invented ordinary/source basis.
      const remapped = before?.version === 2 ? before.owners.filter(o => o.id === effect.ownerId) : [];
      const old = plan.materials.find((_, index) => remapped.some(o => rawOwnerKey(o) === materialKeys[index]));
      if (old) declaredMaterials.push({ ...old, binding: effect.binding });
    }
  }
  reserveMaterialIds(ids, declaredMaterials);
  let root = before?.version === 2 ? parseCompletionV2Wire(before) : before?.version === 1 ? migrateOwnershipV1(before, plan.materials, ids) : seedOwnershipV2({ materials: plan.materials, reference: plan.seedReference ?? fail('seed reference') }, ids);
  checkMaterialEntityIds(root, declaredMaterials);
  const baseline = JSON.stringify(root);
  const active = new Set(allCredits(root).flatMap(c => c.owner.kind === 'opaque' ? [c.owner.groupId] : []));
  const declared = new Set(root.opaqueGroups.map(g => g.id));
  for (const saved of plan.savedOpaqueCredits ?? []) {
    validId(saved.groupId); integer(saved.floorFrames, 0);
    if (!declared.has(saved.groupId)) fail('saved opaque group');
    if (saved.floorFrames > 0) active.add(saved.groupId);
  }
  const live = new Map<string, OwnershipMaterial>();
  // Live owners by binding key, and each live owner's key. Live bindings are unique, so a key
  // finds the same owner the first-match search over root.owners found. Kept in step with `live`.
  const liveOwnerByKey = new Map<string, OwnershipOwnerV2Wire>();
  const liveKeyByOwner = new Map<string, string>();
  const setLive = (owner: OwnershipOwnerV2Wire, material: OwnershipMaterial, key: string): void => {
    live.set(owner.id, material);
    liveKeyByOwner.set(owner.id, key);
    liveOwnerByKey.set(key, owner);
  };
  const dropLive = (ownerId: string): void => {
    live.delete(ownerId);
    const key = liveKeyByOwner.get(ownerId);
    if (key === undefined) return;
    liveKeyByOwner.delete(ownerId);
    if (liveOwnerByKey.get(key)?.id === ownerId) liveOwnerByKey.delete(key);
  };
  /** A remap renames the key only; the material keeps its place in `live`. */
  const rekeyLive = (owner: OwnershipOwnerV2Wire, key: string): void => {
    const previous = liveKeyByOwner.get(owner.id);
    if (previous !== undefined && liveOwnerByKey.get(previous)?.id === owner.id) liveOwnerByKey.delete(previous);
    liveKeyByOwner.set(owner.id, key);
    liveOwnerByKey.set(key, owner);
  };
  const firstOwnerByKey = new Map<string, OwnershipOwnerV2Wire>();
  if (plan.materials.length) {
    for (const owner of root.owners) {
      const key = bindingKey(owner.binding);
      if (!firstOwnerByKey.has(key)) firstOwnerByKey.set(key, owner);
    }
  }
  for (const [index, m] of plan.materials.entries()) {
    const key = materialKeys[index]!;
    const found = firstOwnerByKey.get(key) ?? fail('missing material owner');
    setLive(found, structuredClone(m), key);
  }
  if (root.owners.some(o => o.binding.kind !== 'history' && !live.has(o.id))) fail('incomplete material registry');
  const checkTrackClosure = (): void => {
    for (const row of root.tracks) for (const c of row.credits) if (c.owner.kind === 'known') {
      const m = live.get(c.owner.ownerId); if (m && m.trackId !== row.trackId) fail('material credit track');
    }
  };
  checkTrackClosure();
  const roleChanges: { ownerId: string; groups: readonly string[] }[] = [];
  const pendingGrowth: { ownerId: string; endFrame: number }[] = [];
  const deferGrowth = (ownerId: string, endFrame: number): void => { pendingGrowth.push({ ownerId, endFrame: integer(endFrame) }); };
  let materialEffect = Boolean(plan.materialEdit);
  const changing = (o: OwnershipOwnerV2Wire): void => { roleChanges.push({ ownerId: o.id, groups: [...o.opaqueGroups] }); };
  const ownerOfBinding = (binding: LiveBinding): OwnershipOwnerV2Wire | undefined => {
    if (!root.owners.length) return undefined;
    const key = bindingKey(binding);
    if (key === 'history') return root.owners.find(o => o.binding.kind === 'history');
    return liveOwnerByKey.get(key);
  };
  const lookup = (target: { ownerId?: string; binding?: LiveBinding }): { o: OwnershipOwnerV2Wire; m: OwnershipMaterial } => {
    const o = 'ownerId' in target && target.ownerId !== undefined ? root.owners.find(o => o.id === target.ownerId) : ownerOfBinding(target.binding!);
    if (!o) return fail('target owner');
    const m = live.get(o.id); if (!m) return fail('target is not live material');
    return { o, m };
  };
  const add = (m: OwnershipMaterial, coverage: readonly string[] = []): OwnershipOwnerV2Wire => {
    const [key] = validateMaterials([m]);
    if (liveOwnerByKey.has(key!)) fail('duplicate destination binding');
    const o = { id: ids.fresh('owner'), binding: structuredClone(m.binding), opaqueGroups: [...coverage] };
    root.owners.push(o); setLive(o, structuredClone(m), key!); return o;
  };
  const grow = (o: OwnershipOwnerV2Wire, m: OwnershipMaterial, endFrame: number): void => {
    integer(endFrame); if (m.own) return;
    const prior = ownerCredits(root, o.id).sort((a, b) => b.endFrame - a.endFrame || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (prior.length) prior[0]!.endFrame = Math.max(prior[0]!.endFrame, endFrame);
    else appendCredit(root, m.trackId, { id: ids.fresh('credit'), endFrame, speedAxis: m.speedAxis, owner: { kind: 'known', ownerId: o.id } });
  };
  for (const effect of plan.effects) {
    if (effect.kind === 'reference-role') { axis(effect.speedAxis); root.reference.speedAxis = effect.speedAxis; continue; }
    if (effect.kind === 'remove-track') {
      validId(effect.trackId);
      root.tracks = root.tracks.filter(t => t.trackId !== effect.trackId);
      for (const [id, m] of live) if (m.trackId === effect.trackId) {
        const o = root.owners.find(o => o.id === id)!; o.binding = { kind: 'history' }; dropLive(id); materialEffect = true;
      }
      if (root.reference.trackId === effect.trackId) delete root.reference.trackId;
      continue;
    }
    if (effect.kind === 'add') {
      const o = add(effect.material);
      if (effect.explicitEndFrame !== undefined) deferGrowth(o.id, effect.explicitEndFrame);
      // A new material declaration is an explicit insertion event.
      materialEffect = true; continue;
    }
    if (effect.kind === 'merge') {
      if (!effect.sources.length || new Set(effect.sources.map(s => s.ownerId)).size !== effect.sources.length) fail('merge sources');
      const sorted = effect.sources.map((s, i) => ({ ...s, i })).sort((a, b) => compareTime(a.sourceStart, b.sourceStart) || compareTime(a.sourceEnd, b.sourceEnd) || a.i - b.i);
      const sources = sorted.map(s => { if (compareTime(s.sourceStart, s.sourceEnd) >= 0) fail('merge source interval'); return lookup({ ownerId: s.ownerId }); });
      const [mergedKey] = validateMaterials([effect.material]);
      const first = sources[0]!;
      for (const { o, m } of sources) {
        if (m.trackId !== effect.material.trackId) fail('merge cannot substitute intertrack move');
        if (m.speedAxis !== effect.material.speedAxis || m.own !== effect.material.own) changing(o);
      }
      first.o.opaqueGroups = [...new Set(sources.flatMap(s => s.o.opaqueGroups))];
      for (const { o } of sources) {
        for (const c of ownerCredits(root, o.id)) c.owner = { kind: 'known', ownerId: first.o.id };
        dropLive(o.id);
      }
      root.owners = root.owners.filter(o => o.id === first.o.id || !sources.some(s => s.o.id === o.id));
      if (liveOwnerByKey.has(mergedKey!)) fail('merge destination binding');
      first.o.binding = structuredClone(effect.material.binding); setLive(first.o, structuredClone(effect.material), mergedKey!);
      if (effect.material.own) {
        const prior = ownerCredits(root, first.o.id);
        if (prior.length) {
          const history = { id: ids.fresh('owner'), binding: { kind: 'history' as const }, opaqueGroups: [...first.o.opaqueGroups] };
          root.owners.push(history); for (const c of prior) c.owner = { kind: 'known', ownerId: history.id };
        }
      }
      materialEffect = true; continue;
    }
    const { o, m } = lookup(effect);
    if (effect.kind === 'delete') { o.binding = { kind: 'history' }; dropLive(o.id); materialEffect = true; continue; }
    if (effect.kind === 'grow') { deferGrowth(o.id, effect.endFrame); continue; }
    if (effect.kind === 'role') {
      axis(effect.speedAxis);
      if (m.speedAxis !== effect.speedAxis || ownerCredits(root, o.id).some(c => c.speedAxis !== effect.speedAxis)) changing(o);
      if (m.speedAxis !== effect.speedAxis) materialEffect = true;
      m.speedAxis = effect.speedAxis; for (const c of ownerCredits(root, o.id)) c.speedAxis = effect.speedAxis; continue;
    }
    if (effect.kind === 'own') {
      if (typeof effect.own !== 'boolean') fail('own role');
      if (m.own === effect.own) continue;
      changing(o);
      if (effect.own) {
        const prior = ownerCredits(root, o.id);
        if (prior.length) {
          const history = { id: ids.fresh('owner'), binding: { kind: 'history' as const }, opaqueGroups: [...o.opaqueGroups] };
          root.owners.push(history); for (const c of prior) c.owner = { kind: 'known', ownerId: history.id };
        }
      }
      m.own = effect.own; materialEffect = true; continue;
    }
    if (effect.kind === 'remap') {
      const key = bindingKey(effect.binding);
      const holder = liveOwnerByKey.get(key);
      if (holder && holder.id !== o.id) fail('remap binding collision');
      if (liveKeyByOwner.get(o.id) !== key) materialEffect = true;
      o.binding = structuredClone(effect.binding); m.binding = structuredClone(effect.binding);
      rekeyLive(o, key);
      continue;
    }
    if (effect.kind === 'intertrack') {
      if (m.trackId === effect.material.trackId) fail('intertrack destination');
      changing(o); o.binding = { kind: 'history' }; dropLive(o.id);
      const destination = add(effect.material, o.opaqueGroups);
      if (effect.explicitEndFrame !== undefined) deferGrowth(destination.id, effect.explicitEndFrame);
      materialEffect = true; continue;
    }
    const sorted = effect.children.map((c, i) => ({ ...c, i })).sort((a, b) => compareTime(a.sourceStart, b.sourceStart) || compareTime(a.sourceEnd, b.sourceEnd) || a.i - b.i);
    if (!sorted.length || compareTime(effect.sourceStart, effect.sourceEnd) >= 0) fail('source interval');
    let cursor = effect.sourceStart, projected: number | undefined;
    const childKeys = new Map<OwnershipMaterial, string>();
    for (const c of sorted) {
      if (compareTime(cursor, c.sourceStart) || compareTime(c.sourceStart, c.sourceEnd) >= 0) fail('source partition');
      integer(c.projectedStartFrame); integer(c.projectedEndFrame);
      if (c.projectedEndFrame < c.projectedStartFrame || projected !== undefined && projected !== c.projectedStartFrame) fail('projected partition');
      if (c.material) {
        childKeys.set(c.material, validateMaterials([c.material])[0]!);
        if (c.material.trackId !== m.trackId) fail('source child track requires explicit intertrack event');
        if (c.material.speedAxis !== m.speedAxis || c.material.own !== m.own) changing(o);
      }
      cursor = c.sourceEnd; projected = c.projectedEndFrame;
    }
    if (compareTime(cursor, effect.sourceEnd)) fail('source partition end');
    if (sorted.length === 1 && JSON.stringify(sorted[0]!.material) === JSON.stringify(m)) continue;
    if (sorted.every(child => child.material === null)) {
      // Whole-material deletion has no surviving source child to distribute to.
      o.binding = { kind: 'history' }; dropLive(o.id); materialEffect = true; continue;
    }
    const prior = ownerCredits(root, o.id).map(c => structuredClone(c));
    root.tracks.forEach(t => { t.credits = t.credits.filter(c => !(c.owner.kind === 'known' && c.owner.ownerId === o.id)); });
    dropLive(o.id);
    const childOwners = sorted.map((c, i) => {
      const childOwner: OwnershipOwnerV2Wire = i === 0 ? o : { id: ids.fresh('owner'), binding: { kind: 'history' }, opaqueGroups: [...o.opaqueGroups] };
      if (i !== 0) root.owners.push(childOwner);
      childOwner.binding = c.material ? structuredClone(c.material.binding) : { kind: 'history' };
      if (c.material) {
        const key = childKeys.get(c.material)!;
        if (liveOwnerByKey.has(key)) fail('source child duplicate binding');
        setLive(childOwner, structuredClone(c.material), key);
      }
      return childOwner;
    });
    const start = sorted[0]!.projectedStartFrame, end = sorted.at(-1)!.projectedEndFrame;
    for (const c of prior) {
      const F = c.endFrame;
      const closing = F <= start ? 0 : F > end ? sorted.length - 1 : sorted.findIndex(child => F <= child.projectedEndFrame);
      if (closing < 0) fail('credit closing child');
      for (let i = 0; i <= closing; i++) {
        const child = sorted[i]!, childOwner = childOwners[i]!;
        if (i !== closing && child.projectedEndFrame <= child.projectedStartFrame) continue;
        const childMaterial = child.material;
        let targetOwner = childOwner;
        if (childMaterial?.own) {
          // Normal contributions become history; own descendants retain coverage.
          targetOwner = { id: ids.fresh('owner'), binding: { kind: 'history' }, opaqueGroups: [...childOwner.opaqueGroups] };
          root.owners.push(targetOwner);
        }
        appendCredit(root, m.trackId, {
          id: i === closing ? c.id : ids.fresh('credit'), endFrame: i === closing ? F : child.projectedEndFrame,
          speedAxis: childMaterial && !childMaterial.own && childMaterial.speedAxis !== m.speedAxis ? childMaterial.speedAxis : c.speedAxis,
          owner: { kind: 'known', ownerId: targetOwner.id },
        });
      }
    }
    materialEffect ||= sorted.length !== 1 || JSON.stringify(sorted[0]!.material) !== JSON.stringify(m);
  }
  // All explicitly expanded effects have now contributed their role changes.
  // Activity remains the immutable before/candidate-migration activity, even if
  // the operation removed an opaque row or converted other owners to history.
  const unknown = [...new Set(roleChanges.filter(change => change.groups.some(g => active.has(g))).map(change => change.ownerId))];
  if (unknown.length) throw new CompletionOwnershipUnknownError(unknown);
  prune(root); checkTrackClosure();
  for (const map of plan.timeMaps ?? []) root = mapOwnershipV2(root, map);
  // Maps clone root. Resolve final owner/credits again; final-coordinate growth
  // must neither be mapped twice nor revive a consumed/history owner.
  for (const pending of pendingGrowth) {
    const { o, m } = lookup({ ownerId: pending.ownerId });
    grow(o, m, pending.endFrame);
  }
  root = parseCompletionV2Wire(root);
  validateMaterials([...live.values()]); checkMaterialEntityIds(root, [...live.values()]);
  effectiveOwnershipEnd(root, plan.ownEnds);
  const changed = materialEffect || JSON.stringify(root) !== baseline;
  return changed ? { completion: root, changed: true } : { completion: before, changed: false };
}
