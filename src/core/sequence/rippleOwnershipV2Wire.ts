import { SequenceError } from './errors';
import { addTime, compareTime, divideTime, isRational, rational, subtractTime, type Rational } from './time';

/** Isolated O1 wire contract. No production document reader or command imports this module. */
export type OwnershipAxisV2Wire = 'main-offset' | 'fixed';
export type OwnershipBindingV2Wire =
  | { kind: 'clip'; clipId: string }
  | { kind: 'caption-part'; captionId: string; partId: string }
  | { kind: 'history' };
export interface OwnershipOwnerV2Wire { id: string; binding: OwnershipBindingV2Wire; opaqueGroups: string[] }
export type CreditOwnerV2Wire = { kind: 'known'; ownerId: string } | { kind: 'opaque'; groupId: string };
export interface CompletionCreditV2Wire { id: string; endFrame: number; speedAxis: OwnershipAxisV2Wire; owner: CreditOwnerV2Wire }
export interface CompletionV2Wire {
  version: 2;
  reference: { trackId?: string; endFrame: number; speedAxis: OwnershipAxisV2Wire };
  opaqueGroups: { id: string }[];
  owners: OwnershipOwnerV2Wire[];
  tracks: { trackId: string; credits: CompletionCreditV2Wire[] }[];
}
export type SavedProjectionV2Wire = { kind: 'fixed' } | { kind: 'main-clock'; clockId: string; originFrame: number };
export interface SavedCreditV2Wire { id: string; floorFrames: number; speedAxis: OwnershipAxisV2Wire; owner: CreditOwnerV2Wire; projection: SavedProjectionV2Wire }
export interface SavedReferenceV2Wire { floorFrames: number; speedAxis: OwnershipAxisV2Wire; projection: SavedProjectionV2Wire }
export interface ClockDocumentV2Wire {
  version: 2; family: 'native-exact-v1'; projectionPolicy?: 'split-rate-v1'; groupId: string;
  originFrame: number; fpsBasis: Rational; globalRate: Rational;
  sequenceEndBasis: { kind: 'main-offset'; offsetFrames: number };
}
export interface ClockBasisV2Wire { offset: Rational; slope: Rational; duration: Rational }
export interface ClockMainV2Wire {
  kind: 'main'; groupId: string; order: number; span: Rational; override?: Rational;
  runHead?: { phase: Rational; gapFrames: number }; overlapBefore?: Rational;
  projectionExtent?: Rational; projectionOffset?: Rational; evaluationSourceStart?: Rational;
  structuralPlacement?: { phase: Rational; gapFrames: number; anchorStart: Rational; anchorEnd: Rational };
  evaluationOwnerId?: string;
  source: { assetId: string; streamIndex: number; sourceStart: Rational; sourceEnd: Rational };
  clock: ClockBasisV2Wire; keyframeClock?: ClockBasisV2Wire;
}
export interface SavedClockV2Wire {
  id: string; extentFrames: number;
  input: { document: ClockDocumentV2Wire; providers: { id: string; basis: ClockMainV2Wire }[] };
}
export interface ScopeV2Wire {
  version: 2; trackIds: string[]; referenceParticipates: boolean;
  restorePolicy?: 'all-live';
  canonicalProjection: SavedProjectionV2Wire; reference: SavedReferenceV2Wire;
  owners: OwnershipOwnerV2Wire[];
  completion: { trackId: string; credits: SavedCreditV2Wire[] }[];
  clocks: SavedClockV2Wire[];
}

/** Explicit caller-owned graph declarations, including own clips and latent parts.
 * registeredCaptionRender clips are represented by their ledger parts, never a clip owner.
 * These are identity/track declarations, not a substitute SequenceDocument or media graph. */
export interface OwnershipGraphContext {
  trackIds: readonly string[];
  clips: readonly { id: string; trackId: string; registeredCaptionRender?: boolean }[];
  captionParts: readonly { captionId: string; partId: string; trackId: string }[];
}
export interface OwnershipV2ReferenceContext {
  graph: OwnershipGraphContext;
  /** All other product identity declarations: asset/entry/etc, including consumed IDs.
   * Do not repeat graph or v2 entity declarations supplied here. Clock input strings
   * (including local providers and historical sources) are not global declarations. */
  reservedIds?: readonly string[];
  scopes?: readonly { scope: unknown; durationFrames: number; graph: OwnershipGraphContext }[];
}

/** Existing product declarations have typed namespaces. Validate each namespace
 * before composing its raw occupancy; new ownership declarations then use strict
 * global reservation against that occupancy. The anonymous list is an already
 * namespace-validated raw union supplied by the product collector. */
export function ownershipDomainOccupancy(graphs: readonly OwnershipGraphContext[], domainIds: readonly string[] = []): string[] {
  unique(domainIds, 'domain IDs');
  const occupied = new Set<string>();
  for (const value of domainIds) { id(value, 'domain ID'); occupied.add(value); }
  const clips = new Set<string>(), captions = new Set<string>(), parts = new Set<string>();
  const declare = (value: string, namespace: Set<string>, label: string) => {
    id(value, label); if (namespace.has(value)) fail(`duplicate ${label}`);
    namespace.add(value); occupied.add(value);
  };
  for (const graph of graphs) {
    unique(graph.trackIds, 'graph tracks');
    for (const track of graph.trackIds) { id(track, 'track'); occupied.add(track); }
    for (const clip of graph.clips) declare(clip.id, clips, 'clip ID');
    const localCaptions = new Set<string>();
    for (const part of graph.captionParts) {
      if (!localCaptions.has(part.captionId)) { declare(part.captionId, captions, 'caption ID'); localCaptions.add(part.captionId); }
      declare(part.partId, parts, 'part ID');
    }
  }
  return [...occupied];
}

function fail(path: string): never { throw new SequenceError('INVALID_DOCUMENT', `所有 v2 の保存形式または参照が不正です: ${path}`); }
function jsonDataProperty(value: object, key: PropertyKey): boolean {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return Boolean(descriptor?.enumerable && Object.hasOwn(descriptor, 'value'));
}
function object(value: unknown, required: string[], optional: string[] = [], path = 'object'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(path);
  const v = value as Record<string, unknown>, allowed = new Set([...required, ...optional]);
  if (Reflect.ownKeys(v).some(k => typeof k !== 'string' || !allowed.has(k) || !jsonDataProperty(v, k)) || required.some(k => !Object.hasOwn(v, k) || v[k] === undefined)) fail(path);
  return v;
}
function list(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) fail(path);
  const keys = Reflect.ownKeys(value).filter(key => key !== 'length');
  if (keys.length !== value.length || keys.some((key, i) => key !== String(i) || !jsonDataProperty(value, key))) fail(path);
  return value;
}
function id(v: unknown, path: string): asserts v is string { if (typeof v !== 'string' || !v.length) fail(path); }
function integer(v: unknown, path: string, min = Number.MIN_SAFE_INTEGER): asserts v is number { if (!Number.isSafeInteger(v) || (v as number) < min) fail(path); }
function axis(v: unknown, path: string): void { if (v !== 'main-offset' && v !== 'fixed') fail(path); }
function ids(v: unknown, path: string): string[] { const a = list(v, path); for (const x of a) id(x, path); unique(a as string[], path); return a as string[]; }
function unique(values: readonly (string | number)[], path: string): void { if (new Set(values).size !== values.length) fail(path); }
function time(v: unknown, path: string, sign: 'signed' | 'nonnegative' | 'positive' = 'signed'): asserts v is Rational {
  object(v, ['num', 'den'], [], path);
  if (!isRational(v) || (sign === 'nonnegative' && v.num < 0) || (sign === 'positive' && v.num <= 0)) fail(path);
}
function rate(v: unknown, path: string): asserts v is Rational { time(v, path, 'positive'); if (compareTime(v, rational(1, 10)) < 0 || compareTime(v, rational(16)) > 0) fail(path); }
function equal(a: Rational, b: Rational, path: string): void { if (compareTime(a, b)) fail(path); }
function clockBasis(v: unknown, path: string): void { const b = object(v, ['offset', 'slope', 'duration'], [], path); time(b.offset, path); time(b.slope, path, 'positive'); time(b.duration, path, 'positive'); }
function binding(v: unknown, path: string): void {
  const tag = object(v, ['kind'], ['clipId', 'captionId', 'partId'], path).kind;
  if (tag === 'clip') { const b = object(v, ['kind', 'clipId'], [], path); id(b.clipId, path); }
  else if (tag === 'caption-part') { const b = object(v, ['kind', 'captionId', 'partId'], [], path); id(b.captionId, path); id(b.partId, path); }
  else if (tag === 'history') object(v, ['kind'], [], path);
  else fail(path);
}
function bindingKey(b: OwnershipBindingV2Wire): string | undefined {
  return b.kind === 'history' ? undefined : b.kind === 'clip' ? JSON.stringify(['clip', b.clipId]) : JSON.stringify(['caption-part', b.captionId, b.partId]);
}
function owners(v: unknown): OwnershipOwnerV2Wire[] {
  const rows = list(v, 'owners');
  for (const row of rows) { const o = object(row, ['id', 'binding', 'opaqueGroups'], [], 'owner'); id(o.id, 'owner.id'); binding(o.binding, 'owner.binding'); ids(o.opaqueGroups, 'owner.opaqueGroups'); }
  const typed = rows as OwnershipOwnerV2Wire[];
  unique(typed.map(o => o.id), 'owner IDs'); unique(typed.map(o => bindingKey(o.binding)).filter((k): k is string => k !== undefined), 'owner bindings');
  return typed;
}
function creditOwner(v: unknown): void {
  const o = object(v, ['kind'], ['ownerId', 'groupId'], 'credit.owner');
  if (o.kind === 'known') id(object(v, ['kind', 'ownerId'], [], 'known owner').ownerId, 'ownerId');
  else if (o.kind === 'opaque') id(object(v, ['kind', 'groupId'], [], 'opaque owner').groupId, 'groupId');
  else fail('credit owner kind');
}
function projection(v: unknown): void {
  const p = object(v, ['kind'], ['clockId', 'originFrame'], 'projection');
  if (p.kind === 'fixed') object(v, ['kind'], [], 'fixed projection');
  else if (p.kind === 'main-clock') { object(v, ['kind', 'clockId', 'originFrame'], [], 'main projection'); id(p.clockId, 'clockId'); integer(p.originFrame, 'originFrame', 0); }
  else fail('projection.kind');
}
function checkOwners(registry: OwnershipOwnerV2Wire[], credits: readonly { owner: CreditOwnerV2Wire }[], groups?: ReadonlySet<string>): void {
  const byId = new Map(registry.map(o => [o.id, o])), used = new Set<string>();
  for (const c of credits) {
    if (c.owner.kind === 'known') { if (!byId.has(c.owner.ownerId)) fail('known owner resolution'); used.add(c.owner.ownerId); }
    else if (groups && !groups.has(c.owner.groupId)) fail('opaque group resolution');
  }
  for (const o of registry) {
    if (groups && o.opaqueGroups.some(g => !groups.has(g))) fail('coverage group resolution');
    if (o.binding.kind === 'history' && !o.opaqueGroups.length && !used.has(o.id)) fail('unreferenced history');
  }
}
function mainBasis(v: unknown, document: ClockDocumentV2Wire): void {
  const b = object(v, ['kind', 'groupId', 'order', 'span', 'source', 'clock'], ['override', 'runHead', 'overlapBefore', 'projectionExtent', 'projectionOffset', 'evaluationSourceStart', 'structuralPlacement', 'evaluationOwnerId', 'keyframeClock'], 'main basis');
  if (b.kind !== 'main' || b.groupId !== document.groupId) fail('main kind/group');
  integer(b.order, 'main order', 0); time(b.span, 'main span', 'positive');
  if (Object.hasOwn(b, 'override')) rate(b.override, 'main override');
  if (Object.hasOwn(b, 'overlapBefore')) time(b.overlapBefore, 'overlapBefore', 'positive');
  if (Object.hasOwn(b, 'runHead')) { const h = object(b.runHead, ['phase', 'gapFrames'], [], 'runHead'); time(h.phase, 'run phase', 'nonnegative'); integer(h.gapFrames, 'run gap', 0); }
  for (const k of ['projectionOffset', 'projectionExtent', 'evaluationSourceStart'] as const) if (Object.hasOwn(b, k)) time(b[k], k, k === 'projectionOffset' ? 'signed' : k === 'projectionExtent' ? 'positive' : 'nonnegative');
  if (Object.hasOwn(b, 'evaluationOwnerId')) id(b.evaluationOwnerId, 'evaluationOwnerId');
  if (Object.hasOwn(b, 'structuralPlacement')) {
    const p = object(b.structuralPlacement, ['phase', 'gapFrames', 'anchorStart', 'anchorEnd'], [], 'structuralPlacement');
    time(p.phase, 'structural phase'); integer(p.gapFrames, 'structural gap', 0); time(p.anchorStart, 'anchor start'); time(p.anchorEnd, 'anchor end');
    if (compareTime(p.anchorStart, p.anchorEnd) >= 0 || Object.hasOwn(b, 'runHead')) fail('structural anchors/runHead');
  }
  const s = object(b.source, ['assetId', 'streamIndex', 'sourceStart', 'sourceEnd'], [], 'source');
  id(s.assetId, 'historical source asset'); integer(s.streamIndex, 'streamIndex', 0); time(s.sourceStart, 'sourceStart', 'nonnegative'); time(s.sourceEnd, 'sourceEnd', 'positive');
  if (compareTime(s.sourceStart, s.sourceEnd) >= 0) fail('source interval');
  equal(s.sourceEnd, addTime(s.sourceStart, divideTime(b.span, document.fpsBasis)), 'source span/fps');
  clockBasis(b.clock, 'clock'); if (Object.hasOwn(b, 'keyframeClock')) clockBasis(b.keyframeClock, 'keyframeClock');
}
function savedClock(v: unknown): void {
  const c = object(v, ['id', 'extentFrames', 'input'], [], 'savedClock'); id(c.id, 'clock.id'); integer(c.extentFrames, 'clock extent', 1);
  const input = object(c.input, ['document', 'providers'], [], 'clock input');
  const d = object(input.document, ['version', 'family', 'groupId', 'originFrame', 'fpsBasis', 'globalRate', 'sequenceEndBasis'], ['projectionPolicy'], 'clock document');
  if (d.version !== 2 || d.family !== 'native-exact-v1' || (Object.hasOwn(d, 'projectionPolicy') && d.projectionPolicy !== 'split-rate-v1')) fail('clock version/family/policy');
  id(d.groupId, 'clock group'); integer(d.originFrame, 'clock document origin', 0); time(d.fpsBasis, 'fpsBasis', 'positive'); rate(d.globalRate, 'globalRate');
  const end = object(d.sequenceEndBasis, ['kind', 'offsetFrames'], [], 'clock sequenceEndBasis'); if (end.kind !== 'main-offset') fail('clock end kind'); integer(end.offsetFrames, 'clock end offset');
  const providers = list(input.providers, 'providers'); if (!providers.length) fail('empty clock providers');
  for (const p of providers) { const row = object(p, ['id', 'basis'], [], 'provider'); id(row.id, 'local provider ID'); mainBasis(row.basis, d as unknown as ClockDocumentV2Wire); }
  const rows = providers as { id: string; basis: ClockMainV2Wire }[];
  unique(rows.map(p => p.id), 'provider IDs'); unique(rows.map(p => p.basis.order), 'provider orders');
  const sorted = [...rows].sort((a, b) => a.basis.order - b.basis.order);
  if (sorted.some((p, i) => p.basis.order !== i)) fail('provider order continuity');
  const byId = new Map(rows.map(p => [p.id, p.basis]));
  for (const p of rows) {
    const b = p.basis, owner = b.evaluationOwnerId === undefined ? undefined : byId.get(b.evaluationOwnerId);
    if (b.evaluationOwnerId !== undefined && (!owner || owner.evaluationOwnerId !== b.evaluationOwnerId || owner.order > b.order || owner.source.assetId !== b.source.assetId || owner.source.streamIndex !== b.source.streamIndex)) fail('local evaluation owner');
    if (b.evaluationSourceStart !== undefined && (b.evaluationOwnerId !== p.id || b.projectionExtent === undefined)) fail('evaluation source owner/extent');
    if (b.projectionOffset !== undefined || b.projectionExtent !== undefined) {
      if (b.projectionOffset === undefined || !owner) fail('projection window owner/offset');
      if (b.evaluationOwnerId === p.id) {
        if (b.projectionExtent === undefined || b.evaluationSourceStart === undefined) fail('projection root basis');
        equal(b.evaluationSourceStart, subtractTime(b.source.sourceStart, divideTime(b.projectionOffset, d.fpsBasis as Rational)), 'evaluation source origin');
      } else if (b.projectionExtent !== undefined || owner.projectionExtent === undefined) fail('projection child extent');
    }
    if (b.structuralPlacement && (b.evaluationOwnerId !== p.id || b.projectionExtent === undefined)) fail('structural owner/extent');
    if (owner) {
      for (const k of ['offset', 'slope', 'duration'] as const) equal(b.clock[k], owner.clock[k], 'evaluation clock');
      if (Boolean(b.keyframeClock) !== Boolean(owner.keyframeClock)) fail('evaluation key clock');
      if (b.keyframeClock && owner.keyframeClock) for (const k of ['offset', 'slope', 'duration'] as const) equal(b.keyframeClock[k], owner.keyframeClock[k], 'evaluation key clock');
      if (d.projectionPolicy !== 'split-rate-v1') equal(b.override ?? d.globalRate as Rational, owner.override ?? d.globalRate as Rational, 'evaluation family rates');
    }
  }
  const roots = sorted.filter(p => p.basis.evaluationOwnerId === undefined || p.basis.evaluationOwnerId === p.id);
  const cumulative = sorted.some(p => compareTime(p.basis.override ?? d.globalRate as Rational, d.globalRate as Rational) !== 0);
  const structural = roots.some(p => p.basis.structuralPlacement !== undefined);
  for (const [i, p] of roots.entries()) if (p.basis.overlapBefore !== undefined) {
    const b = p.basis, previous = roots[i - 1];
    if (!previous || cumulative || (b.structuralPlacement?.gapFrames ?? b.runHead?.gapFrames ?? 0) > 0 || (!structural && b.runHead !== undefined)) fail('overlap root/mode/gap');
  }
  for (const p of sorted.filter(p => p.basis.evaluationOwnerId === p.id)) {
    const family = sorted.filter(x => x.basis.evaluationOwnerId === p.id); let source = p.basis.source.sourceStart;
    for (const [i, child] of family.entries()) {
      const b = child.basis;
      if (b.order !== p.basis.order + i) fail('evaluation family continuity');
      if (i > 0 && (b.runHead !== undefined || b.overlapBefore !== undefined || b.structuralPlacement !== undefined)) fail('interior evaluation placement');
      if (p.basis.projectionExtent === undefined) equal(b.source.sourceStart, source, 'family source chain');
      else {
        if (b.projectionOffset === undefined) fail('family window offset');
        equal(b.source.sourceStart, addTime(p.basis.evaluationSourceStart!, divideTime(b.projectionOffset, d.fpsBasis as Rational)), 'family window source');
        if (i > 0 && compareTime(b.source.sourceStart, source) < 0) fail('overlapping family windows');
      }
      source = b.source.sourceEnd;
    }
  }
}

function assertCompletion(value: unknown): asserts value is CompletionV2Wire {
  const v = object(value, ['version', 'reference', 'opaqueGroups', 'owners', 'tracks'], [], 'completion'); if (v.version !== 2) fail('completion version');
  const ref = object(v.reference, ['endFrame', 'speedAxis'], ['trackId'], 'reference'); integer(ref.endFrame, 'reference floor'); axis(ref.speedAxis, 'reference axis'); if (Object.hasOwn(ref, 'trackId')) id(ref.trackId, 'reference track');
  const groups = list(v.opaqueGroups, 'opaqueGroups'); for (const g of groups) id(object(g, ['id'], [], 'opaque group').id, 'group ID');
  const registry = owners(v.owners), rows = list(v.tracks, 'tracks');
  for (const row of rows) {
    const t = object(row, ['trackId', 'credits'], [], 'completion track'); id(t.trackId, 'trackId'); const credits = list(t.credits, 'credits'); if (!credits.length) fail('empty credit row');
    for (const credit of credits) { const c = object(credit, ['id', 'endFrame', 'speedAxis', 'owner'], [], 'credit'); id(c.id, 'credit ID'); integer(c.endFrame, 'credit floor'); axis(c.speedAxis, 'credit axis'); creditOwner(c.owner); }
  }
  const typed = value as CompletionV2Wire, credits = typed.tracks.flatMap(t => t.credits);
  unique(typed.tracks.map(t => t.trackId), 'track rows'); unique([...typed.opaqueGroups.map(g => g.id), ...registry.map(o => o.id), ...credits.map(c => c.id)], 'root entity IDs');
  checkOwners(registry, credits, new Set(typed.opaqueGroups.map(g => g.id)));
}
function assertScope(value: unknown, duration: number): asserts value is ScopeV2Wire {
  integer(duration, 'entry duration', 1);
  const v = object(value, ['version', 'trackIds', 'referenceParticipates', 'canonicalProjection', 'reference', 'owners', 'completion', 'clocks'], ['restorePolicy'], 'scope');
  if (v.version !== 2 || typeof v.referenceParticipates !== 'boolean') fail('scope version/participation');
  if ('restorePolicy' in v && v.restorePolicy !== 'all-live') fail('restore policy');
  const tracks = ids(v.trackIds, 'scope tracks'); projection(v.canonicalProjection);
  const registry = owners(v.owners), ref = object(v.reference, ['floorFrames', 'speedAxis', 'projection'], [], 'saved reference');
  integer(ref.floorFrames, 'reference portion', 0); if (ref.floorFrames > duration) fail('reference portion bound'); axis(ref.speedAxis, 'saved reference axis'); projection(ref.projection);
  const rows = list(v.completion, 'scope completion');
  if (!tracks.length && (!v.referenceParticipates || registry.length || rows.length)) fail('reference-only scope');
  for (const row of rows) {
    const t = object(row, ['trackId', 'credits'], [], 'saved track'); id(t.trackId, 'saved track ID'); if (!tracks.includes(t.trackId)) fail('nonparticipant credit track');
    const credits = list(t.credits, 'saved credits'); if (!credits.length) fail('empty saved credit row');
    for (const credit of credits) { const c = object(credit, ['id', 'floorFrames', 'speedAxis', 'owner', 'projection'], [], 'saved credit'); id(c.id, 'saved credit ID'); integer(c.floorFrames, 'saved portion', 0); if (c.floorFrames > duration) fail('saved portion bound'); axis(c.speedAxis, 'saved axis'); creditOwner(c.owner); projection(c.projection); }
  }
  const clocks = list(v.clocks, 'clocks'); if (clocks.length > 1) fail('multiple clocks'); clocks.forEach(savedClock);
  const typed = value as ScopeV2Wire, credits = typed.completion.flatMap(t => t.credits), projections = [typed.canonicalProjection, typed.reference.projection, ...credits.map(c => c.projection)];
  unique(typed.completion.map(t => t.trackId), 'saved track rows'); unique([...registry.map(o => o.id), ...credits.map(c => c.id), ...typed.clocks.map(c => c.id)], 'scope entity IDs'); checkOwners(registry, credits);
  if (!typed.referenceParticipates && (typed.reference.floorFrames !== 0 || typed.reference.projection.kind !== 'fixed')) fail('nonparticipant reference');
  const canonical = typed.canonicalProjection;
  if (!typed.clocks.length) { if (projections.some(p => p.kind !== 'fixed')) fail('missing clock'); }
  else {
    const clock = typed.clocks[0]!;
    if (canonical.kind !== 'main-clock' || canonical.clockId !== clock.id) fail('canonical clock');
    for (const p of projections) if (p.kind === 'main-clock') {
      if (p.clockId !== canonical.clockId || p.originFrame !== canonical.originFrame || BigInt(p.originFrame) + BigInt(duration) > BigInt(Number.MAX_SAFE_INTEGER) || BigInt(p.originFrame) + BigInt(duration) > BigInt(clock.extentFrames)) fail('projection clock/origin/extent');
    }
  }
}
function input(value: unknown): unknown { if (typeof value !== 'string') return value; try { return JSON.parse(value); } catch { return fail('JSON'); } }
/** Structural parse includes closed objects and local owner/group/clock references.
 * External graph completeness, track resolution and cross-entry IDs require validateOwnershipV2References.
 * Saved clock checks here are static basis checks only. Building from(q0), historical
 * point evaluation and current-rate materialization are O3 responsibilities; this is
 * not a complete saved-clock semantic reader. O4 must compose both validation stages. */
export function parseCompletionV2Wire(value: unknown): CompletionV2Wire { const parsed = input(value); assertCompletion(parsed); return structuredClone(parsed); }
export function parseScopeV2Wire(value: unknown, durationFrames: number): ScopeV2Wire { const parsed = input(value); assertScope(parsed, durationFrames); return structuredClone(parsed); }
export function serializeCompletionV2Fixture(value: unknown): string { assertCompletion(value); return JSON.stringify(value); }
export function serializeScopeV2Fixture(value: unknown, durationFrames: number): string { assertScope(value, durationFrames); return JSON.stringify(value); }

/** Validates the entire supplied root + all saved/remnant scopes as one identity space.
 * The caller must supply every saved scope and every pre-existing reservation; no lookup/I/O occurs. */
export function validateOwnershipV2References(value: unknown, context: OwnershipV2ReferenceContext): void {
  assertCompletion(value);
  const scopes = (context.scopes ?? []).map(s => { assertScope(s.scope, s.durationFrames); return { ...s, scope: s.scope }; });
  const used = new Set<string>();
  const reserve = (s: string) => { id(s, 'reserved ID'); if (used.has(s)) fail(`entity ID collision ${s}`); used.add(s); };
  ownershipDomainOccupancy([context.graph, ...scopes.map(s => s.graph)], context.reservedIds).forEach(reserve);
  const groups = new Set(value.opaqueGroups.map(g => g.id)); value.opaqueGroups.forEach(g => reserve(g.id));
  function graphRegistry(graph: OwnershipGraphContext, registry: OwnershipOwnerV2Wire[], rows: readonly { trackId: string; credits: readonly { owner: CreditOwnerV2Wire }[] }[]): void {
    unique(graph.trackIds, 'graph tracks');
    const graphTracks = new Set(graph.trackIds), bindings = new Map<string, string>(), captions = new Set<string>();
    for (const c of graph.clips) { if (!graphTracks.has(c.trackId)) fail('graph clip track'); if (!c.registeredCaptionRender) bindings.set(bindingKey({ kind: 'clip', clipId: c.id })!, c.trackId); }
    for (const p of graph.captionParts) {
      captions.add(p.captionId);
      if (!graphTracks.has(p.trackId)) fail('graph part track'); bindings.set(bindingKey({ kind: 'caption-part', captionId: p.captionId, partId: p.partId })!, p.trackId);
    }
    const ownerTrack = new Map<string, string>();
    for (const o of registry) { const key = bindingKey(o.binding); if (key !== undefined) { const track = bindings.get(key); if (!track) fail('owner graph binding'); ownerTrack.set(o.id, track); bindings.delete(key); } }
    if (bindings.size) fail('missing material owner');
    for (const row of rows) { if (!graphTracks.has(row.trackId)) fail('credit track'); for (const c of row.credits) if (c.owner.kind === 'known' && ownerTrack.has(c.owner.ownerId) && ownerTrack.get(c.owner.ownerId) !== row.trackId) fail('credit/binding track mismatch'); }
  }
  graphRegistry(context.graph, value.owners, value.tracks);
  if (value.reference.trackId !== undefined && !context.graph.trackIds.includes(value.reference.trackId)) fail('reference track');
  for (const o of value.owners) reserve(o.id); for (const c of value.tracks.flatMap(t => t.credits)) reserve(c.id);
  for (const { scope, graph } of scopes) {
    if (scope.trackIds.length !== graph.trackIds.length || scope.trackIds.some(t => !graph.trackIds.includes(t))) fail('scope track resolution');
    graphRegistry(graph, scope.owners, scope.completion); checkOwners(scope.owners, scope.completion.flatMap(t => t.credits), groups);
    for (const o of scope.owners) reserve(o.id); for (const c of scope.completion.flatMap(t => t.credits)) reserve(c.id); for (const c of scope.clocks) reserve(c.id);
  }
}
