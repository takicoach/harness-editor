import { describe, expect, it } from 'vitest';
import {
  applyOwnershipV2, seedOwnershipV2, migrateOwnershipV1, ordinaryOwnershipFloor,
  effectiveOwnershipEnd, mapOwnershipV2, type OwnershipMaterial, type OwnershipEffect,
  type OwnershipSourceChild, type CompletionV1Input,
} from './rippleOwnershipV2';
import { createOwnershipV2IdAllocator } from './rippleOwnershipV2Ids';
import { parseCompletionV2Wire, serializeCompletionV2Fixture, type CompletionV2Wire } from './rippleOwnershipV2Wire';
import { rational as r } from './time';
import { CUT_COMPLETION_WIRE, NEW_N_COMPLETION_WIRE, OLD_C_COMPLETION_WIRE, SPLIT_ORACLE, ROLE_CHAIN_ORACLE } from './rippleOwnershipV2.fixture';

const material = (id: string, startFrame = 0, endFrame = 90, speedAxis: 'fixed' | 'main-offset' = 'main-offset', trackId = 'a', own = false): OwnershipMaterial => ({ binding: { kind: 'clip', clipId: id }, trackId, speedAxis, own, ordinaryInterval: { startFrame, endFrame } });
const part = (id: string, start = 2, end = 3): OwnershipMaterial => ({ ...material(id, start, end), binding: { kind: 'caption-part', captionId: 'caption', partId: id } });
const ref = (endFrame = 90) => ({ endFrame, speedAxis: 'main-offset' as const });
const ids = (root?: CompletionV2Wire) => createOwnershipV2IdAllocator({ domainIds: ['a', 'v', 'bgm'], ...(root ? { root } : {}) });
function seed(m: OwnershipMaterial[], floor = 90) { return seedOwnershipV2({ reference: ref(floor), materials: m }, ids()); }
function owner(root: CompletionV2Wire, clip: string) { return root.owners.find(o => o.binding.kind === 'clip' && o.binding.clipId === clip)!; }
function credits(root: CompletionV2Wire, ownerId: string) { return root.tracks.flatMap(t => t.credits).filter(c => c.owner.kind === 'known' && c.owner.ownerId === ownerId); }
function run(root: CompletionV2Wire, materials: OwnershipMaterial[], effects: OwnershipEffect[], ownEnds: number[] = []) {
  const result = applyOwnershipV2(root, { materials, effects, ownEnds }, ids(root));
  if (!result.completion || result.completion.version !== 2) throw new Error('v2 expected');
  return result.completion;
}
function sourceChild(m: OwnershipMaterial | null, start: number, end: number, projectedStartFrame = start, projectedEndFrame = end): OwnershipSourceChild {
  return { material: m, sourceStart: r(start), sourceEnd: r(end), projectedStartFrame, projectedEndFrame };
}
function one(floor: number | null = 90, m = material('C')) {
  const root = seed([m]); const o = root.owners[0]!;
  if (floor === null) root.tracks = []; else root.tracks[0]!.credits[0]!.endFrame = floor;
  return { root, m, ownerId: o.id, creditId: floor === null ? undefined : root.tracks[0]!.credits[0]!.id };
}
function freeze<T>(value: T): T { if (value && typeof value === 'object') { Object.freeze(value); Object.values(value).forEach(freeze); } return value; }

describe('O2 final-coordinate growth after all structural time maps', () => {
  it('keeps strict F=P unchanged before growing to the explicit final end', () => {
    const base = one(90, material('C', 0, 90, 'fixed'));
    const before = structuredClone(base.root);
    const result = applyOwnershipV2(freeze(base.root), {
      materials: [base.m], effects: [{ kind: 'grow', ownerId: base.ownerId, endFrame: 110 }], ownEnds: [],
      timeMaps: [{ kind: 'push', trackDeltas: [{ trackId: 'a', pointFrame: 90, deltaFrames: 20 }], referenceParticipates: true, referenceShift: { pointFrame: 90, deltaFrames: 20 } }],
    }, ids(base.root));
    if (result.completion?.version !== 2) throw new Error('v2 expected');
    expect(credits(result.completion, base.ownerId)[0]).toMatchObject({ id: base.creditId, endFrame: 110 });
    expect(result.completion.reference.endFrame).toBe(90);
    expect(base.root).toEqual(before);
  });

  it('adds a new owner before maps but adds its final credit only afterwards', () => {
    const root = seed([], 0), inserted = material('N', 0, 20, 'fixed');
    const result = applyOwnershipV2(root, {
      materials: [], effects: [{ kind: 'add', material: inserted, explicitEndFrame: 20 }], ownEnds: [],
      timeMaps: [
        { kind: 'push', trackDeltas: [{ trackId: 'a', pointFrame: 0, deltaFrames: 20 }], referenceParticipates: false },
        { kind: 'cut', trackIds: ['a'], startFrame: 5, endFrame: 10, referenceParticipates: false },
      ],
    }, ids(root));
    if (result.completion?.version !== 2) throw new Error('v2 expected');
    expect(credits(result.completion, owner(result.completion, 'N').id).map(c => c.endFrame)).toEqual([20]);
    expect(root.tracks).toEqual([]);
  });

  it('maps original intertrack history once and creates a destination contribution in final coordinates', () => {
    const base = one(90, material('C', 0, 90, 'fixed'));
    const before = structuredClone(base.root);
    const destination = material('destination', 0, 110, 'main-offset', 'destination-track');
    const result = applyOwnershipV2(freeze(base.root), {
      materials: [base.m], effects: [{ kind: 'intertrack', ownerId: base.ownerId, material: destination, explicitEndFrame: 110 }], ownEnds: [],
      timeMaps: [
        { kind: 'push', trackDeltas: [{ trackId: 'a', pointFrame: 90, deltaFrames: 20 }, { trackId: 'destination-track', pointFrame: 0, deltaFrames: 20 }], referenceParticipates: false },
        { kind: 'main-delta', trackIds: ['a', 'destination-track'], deltaFrames: -5, referenceParticipates: false },
      ],
    }, ids(base.root));
    if (result.completion?.version !== 2) throw new Error('v2 expected');
    expect(credits(result.completion, base.ownerId)[0]).toMatchObject({ id: base.creditId, endFrame: 90, speedAxis: 'fixed' });
    const newOwner = owner(result.completion, 'destination');
    expect(newOwner.id).not.toBe(base.ownerId);
    expect(credits(result.completion, newOwner.id)[0]).toMatchObject({ endFrame: 110, speedAxis: 'main-offset' });
    expect(base.root).toEqual(before);
  });

  it('chooses the maximum existing credit after multiple maps, using current-root objects', () => {
    const base = one(90);
    base.root.tracks[0]!.credits.push({ id: 'aaa-fixed', endFrame: 95, speedAxis: 'fixed', owner: { kind: 'known', ownerId: base.ownerId } });
    const before = structuredClone(base.root);
    const result = applyOwnershipV2(freeze(base.root), {
      materials: [base.m], effects: [{ kind: 'grow', ownerId: base.ownerId, endFrame: 120 }], ownEnds: [],
      timeMaps: [
        { kind: 'push', trackDeltas: [{ trackId: 'a', pointFrame: 90, deltaFrames: 10 }], referenceParticipates: false },
        { kind: 'main-delta', trackIds: ['a'], deltaFrames: 20, referenceParticipates: false },
      ],
    }, ids(base.root));
    if (result.completion?.version !== 2) throw new Error('v2 expected');
    expect(credits(result.completion, base.ownerId).map(c => [c.id, c.endFrame])).toEqual([[base.creditId, 120], ['aaa-fixed', 105]]);
    expect(base.root).toEqual(before);
  });

  it('grows the retained source-first merge owner using the maximum merged credit after maps', () => {
    const a = material('A', 0, 30, 'fixed'), b = material('B', 30, 90, 'fixed');
    const root = seed([a, b]); const ownerA = owner(root, 'A').id, ownerB = owner(root, 'B').id;
    const prior = root.tracks[0]!.credits.map(c => c.id), before = structuredClone(root);
    const result = applyOwnershipV2(freeze(root), {
      materials: [a, b], ownEnds: [], effects: [
        { kind: 'grow', ownerId: ownerA, endFrame: 110 },
        { kind: 'merge', sources: [{ ownerId: ownerB, sourceStart: r(30), sourceEnd: r(90) }, { ownerId: ownerA, sourceStart: r(0), sourceEnd: r(30) }], material: material('merged', 0, 90, 'fixed') },
      ],
      timeMaps: [{ kind: 'push', trackDeltas: [{ trackId: 'a', pointFrame: 90, deltaFrames: 20 }], referenceParticipates: false }],
    }, ids(root));
    if (result.completion?.version !== 2) throw new Error('v2 expected');
    expect(owner(result.completion, 'merged').id).toBe(ownerA);
    expect(credits(result.completion, ownerA).map(c => [c.id, c.endFrame])).toEqual([[prior[0], 30], [prior[1], 110]]);
    expect(root).toEqual(before);
  });

  it('targets the inherited source-first child after splitting instead of redistributing the new end', () => {
    const base = one();
    const result = applyOwnershipV2(base.root, {
      materials: [base.m], ownEnds: [], effects: [
        { kind: 'grow', ownerId: base.ownerId, endFrame: 110 },
        { kind: 'source', ownerId: base.ownerId, sourceStart: r(0), sourceEnd: r(90), children: [sourceChild(material('left', 0, 30), 0, 30), sourceChild(material('right', 30, 90), 30, 90)] },
      ],
      timeMaps: [{ kind: 'cut', trackIds: ['a'], startFrame: 30, endFrame: 60, referenceParticipates: true }],
    }, ids(base.root));
    if (result.completion?.version !== 2) throw new Error('v2 expected');
    expect(owner(result.completion, 'left').id).toBe(base.ownerId);
    expect(credits(result.completion, base.ownerId).map(c => c.endFrame)).toEqual([110]);
    expect(credits(result.completion, owner(result.completion, 'right').id)[0]).toMatchObject({ id: base.creditId, endFrame: 60 });
  });

  it.each(['delete', 'merge', 'source-history', 'remove-track'] as const)('atomically refuses a pending target consumed by %s', kind => {
    const a = material('A', 0, 30, 'fixed'), b = material('B', 30, 90, 'fixed');
    const root = seed([a, b]), ownerA = owner(root, 'A').id, ownerB = owner(root, 'B').id;
    const target = kind === 'merge' ? ownerB : ownerA, before = structuredClone(root);
    const removal: OwnershipEffect = kind === 'delete' ? { kind: 'delete', ownerId: target }
      : kind === 'merge' ? { kind: 'merge', sources: [{ ownerId: ownerA, sourceStart: r(0), sourceEnd: r(30) }, { ownerId: ownerB, sourceStart: r(30), sourceEnd: r(90) }], material: material('merged', 0, 90, 'fixed') }
      : kind === 'source-history' ? { kind: 'source', ownerId: target, sourceStart: r(0), sourceEnd: r(30), children: [sourceChild(null, 0, 30)] }
      : { kind: 'remove-track', trackId: 'a' };
    expect(() => applyOwnershipV2(freeze(root), {
      materials: [a, b], effects: [{ kind: 'grow', ownerId: target, endFrame: 110 }, removal], ownEnds: [],
      timeMaps: [{ kind: 'push', trackDeltas: [{ trackId: 'a', pointFrame: 90, deltaFrames: 20 }], referenceParticipates: false }],
    }, ids(root))).toThrowError(expect.objectContaining({ code: 'INVALID_DOCUMENT' }));
    expect(root).toEqual(before);
  });

  it('uses the final role and never adds pending ordinary growth to material converted to own', () => {
    const base = one();
    const result = applyOwnershipV2(base.root, {
      materials: [base.m], effects: [{ kind: 'grow', ownerId: base.ownerId, endFrame: 110 }, { kind: 'own', ownerId: base.ownerId, own: true }], ownEnds: [150],
      timeMaps: [{ kind: 'main-delta', trackIds: ['a'], deltaFrames: -45, referenceParticipates: true }],
    }, ids(base.root));
    if (result.completion?.version !== 2) throw new Error('v2 expected');
    expect(credits(result.completion, base.ownerId)).toEqual([]);
    const history = result.completion.owners.find(o => o.binding.kind === 'history')!;
    expect(credits(result.completion, history.id)[0]).toMatchObject({ id: base.creditId, endFrame: 45 });
    expect(effectiveOwnershipEnd(result.completion, [150]).endFrame).toBe(150);
    const inserted = material('N', 0, 20), empty = seed([], 0);
    const changedRole = applyOwnershipV2(empty, {
      materials: [], ownEnds: [], effects: [{ kind: 'add', material: inserted, explicitEndFrame: 20 }, { kind: 'role', binding: inserted.binding, speedAxis: 'fixed' }],
      timeMaps: [{ kind: 'main-delta', trackIds: ['a'], deltaFrames: 10, referenceParticipates: false }],
    }, ids(empty));
    if (changedRole.completion?.version !== 2) throw new Error('v2 expected');
    expect(changedRole.completion.tracks[0]!.credits[0]).toMatchObject({ speedAxis: 'fixed', endFrame: 20 });
  });

  it('retains no-op identity and checks all opaque role effects before pending growth', () => {
    const base = one(90, material('C', 0, 90, 'fixed'));
    const unchanged = applyOwnershipV2(base.root, {
      materials: [base.m], effects: [{ kind: 'grow', ownerId: base.ownerId, endFrame: 80 }], ownEnds: [],
      timeMaps: [{ kind: 'cut', trackIds: ['a'], startFrame: 100, endFrame: 110, referenceParticipates: false }],
    }, ids(base.root));
    expect(unchanged).toEqual({ completion: base.root, changed: false });
    expect(unchanged.completion).toBe(base.root);
    const opaque = parseCompletionV2Wire(OLD_C_COMPLETION_WIRE), before = structuredClone(opaque);
    expect(() => applyOwnershipV2(freeze(opaque), {
      materials: [material('C', 0, 80, 'fixed')], effects: [{ kind: 'grow', ownerId: 'rco-C', endFrame: 110 }, { kind: 'role', ownerId: 'rco-C', speedAxis: 'main-offset' }], ownEnds: [],
      timeMaps: [{ kind: 'push', trackDeltas: [{ trackId: 'a', pointFrame: 90, deltaFrames: 20 }], referenceParticipates: false }],
    }, ids(opaque))).toThrowError(expect.objectContaining({ code: 'COMPLETION_OWNERSHIP_UNKNOWN' }));
    expect(opaque).toEqual(before);
  });
});

describe('O2 pure ownership seed and candidate publication', () => {
  it('registers all normal, own and latent material, excluding own exposure and absence from seed', () => {
    const m = [material('main', 0, 120), material('own', 0, 400, 'fixed', 'a', true), part('latent', 2, 2), material('hidden', 90, 150), material('fixed', 0, 20, 'fixed')];
    const root = seed(m);
    expect(root.owners).toHaveLength(5);
    expect(credits(root, owner(root, 'main').id)[0]).toMatchObject({ endFrame: 90, speedAxis: 'main-offset' });
    for (const id of ['own', 'hidden']) expect(credits(root, owner(root, id).id)).toEqual([]);
    expect(credits(root, root.owners.find(o => o.binding.kind === 'caption-part')!.id)).toEqual([]);
    expect(ordinaryOwnershipFloor(root)).toBe(90);
    expect(effectiveOwnershipEnd(root, [400])).toEqual({ ordinaryFloor: 90, endFrame: 400 });
    expect(seed(m, 0).tracks).toEqual([]);
    expect(seed(m, -4).tracks).toEqual([]);
  });

  it('migrates each legacy track/class to opaque and covers all old own/latent plus unknown history', () => {
    const legacy: CompletionV1Input = { version: 1, reference: ref(-4), tracks: [{ trackId: 'a', endFrame: 0, speedAxis: 'fixed' }] };
    const m = [material('C'), material('own', 0, 100, 'fixed', 'a', true), part('latent', 2, 2)];
    const copy = structuredClone(legacy);
    const root = migrateOwnershipV1(freeze(legacy), m, ids());
    expect(root.reference.endFrame).toBe(-4);
    expect(root.tracks[0]!.credits[0]).toMatchObject({ endFrame: 0, speedAxis: 'fixed', owner: { kind: 'opaque' } });
    const group = root.opaqueGroups[0]!.id;
    expect(root.owners).toHaveLength(4);
    expect(root.owners.every(o => o.opaqueGroups[0] === group)).toBe(true);
    expect(root.owners.filter(o => o.binding.kind === 'history')).toHaveLength(1);
    expect(legacy).toEqual(copy);
  });

  it('does not publish a v1 migration or registry-only seed on no-op or refusal', () => {
    const legacy: CompletionV1Input = { version: 1, reference: ref(90), tracks: [{ trackId: 'a', endFrame: 90, speedAxis: 'fixed' }] };
    const m = material('C', 0, 90, 'fixed');
    const before = JSON.stringify(legacy);
    const noOp = applyOwnershipV2(legacy, { materials: [m], effects: [], ownEnds: [] }, ids());
    expect(noOp).toEqual({ completion: legacy, changed: false });
    expect(noOp.completion).toBe(legacy);
    expect(applyOwnershipV2(undefined, { materials: [m], seedReference: ref(90), effects: [], ownEnds: [] }, ids())).toEqual({ completion: undefined, changed: false });
    expect(() => applyOwnershipV2(legacy, { materials: [m], effects: [{ kind: 'role', binding: m.binding, speedAxis: 'main-offset' }], ownEnds: [] }, ids())).toThrowError(expect.objectContaining({ code: 'COMPLETION_OWNERSHIP_UNKNOWN' }));
    expect(JSON.stringify(legacy)).toBe(before);
  });

  it('counts a no-credit role change as an effective edit and reserves all supplied material identity slots', () => {
    const m = material('rco-1', 0, 90, 'fixed');
    const root = seed([m], 0);
    const result = applyOwnershipV2(root, { materials: [m], effects: [{ kind: 'role', ownerId: root.owners[0]!.id, speedAxis: 'main-offset' }], ownEnds: [] }, ids(root));
    expect(result.changed).toBe(true);
    expect(root.owners[0]!.id).not.toBe('rco-1');
    const initial = applyOwnershipV2(undefined, { materials: [m], seedReference: ref(0), effects: [], materialEdit: true, ownEnds: [] }, ids());
    expect(initial.completion?.version === 2 && initial.completion.owners[0]!.id).not.toBe('rco-1');
  });

  it('a one-child identity source event does not reorder credits or publish a false effect', () => {
    const a = material('A', 0, 30), b = material('B', 30, 90);
    const root = seed([a, b]);
    const result = applyOwnershipV2(root, { materials: [a, b], effects: [{ kind: 'source', ownerId: owner(root, 'A').id, sourceStart: r(0), sourceEnd: r(30), children: [sourceChild(a, 0, 30)] }], ownEnds: [] }, ids(root));
    expect(result).toEqual({ completion: root, changed: false });
    expect(result.completion).toBe(root);
  });
});

describe('O2 explicit source correspondence and inherited identity', () => {
  it.each(SPLIT_ORACLE)('distributes saved F=$floor with literal boundary oracle', row => {
    const { root, m, ownerId, creditId } = one(row.floor);
    const snapshot = structuredClone(root);
    const left = material('left', 0, 30), right = material('right', 30, 90);
    const next = run(freeze(root), [m], [{ kind: 'source', ownerId, sourceStart: r(0), sourceEnd: r(90), children: [sourceChild(right, 30, 90), sourceChild(left, 0, 30)] }]);
    expect(owner(next, 'left').id).toBe(ownerId);
    expect(credits(next, owner(next, 'left').id).map(c => c.endFrame)).toEqual(row.left === null ? [] : [row.left]);
    expect(credits(next, owner(next, 'right').id).map(c => c.endFrame)).toEqual(row.right === null ? [] : [row.right]);
    expect(credits(next, owner(next, row.inheritedCredit).id)[0]!.id).toBe(creditId);
    expect(ordinaryOwnershipFloor(next)).toBe(ordinaryOwnershipFloor(root));
    expect(root).toEqual(snapshot);
  });

  it.each(SPLIT_ORACLE)('retains original F=$floor and credit identity when its closing source child is deleted', row => {
    const base = one(row.floor);
    const holdingLeft = row.inheritedCredit === 'left';
    const next = run(base.root, [base.m], [{ kind: 'source', ownerId: base.ownerId, sourceStart: r(0), sourceEnd: r(90), children: [sourceChild(holdingLeft ? null : material('left', 0, 30), 0, 30), sourceChild(holdingLeft ? material('right', 30, 90) : null, 30, 90)] }]);
    const inherited = next.tracks.flatMap(t => t.credits).find(c => c.id === base.creditId)!;
    expect(inherited.endFrame).toBe(row.floor);
    expect(inherited.owner.kind).toBe('known');
    if (inherited.owner.kind !== 'known') throw new Error('known required');
    const inheritedOwnerId = inherited.owner.ownerId;
    expect(next.owners.find(o => o.id === inheritedOwnerId)!.binding).toEqual({ kind: 'history' });
  });

  it('preserves F=s on the first source child, all deleted child history, every prior credit, and absence', () => {
    const m = material('C', 10, 90); const base = one(10, m);
    const next = run(base.root, [m], [{ kind: 'source', ownerId: base.ownerId, sourceStart: r(10), sourceEnd: r(90), children: [sourceChild(null, 10, 30), sourceChild(material('right', 30, 90), 30, 90)] }]);
    expect(next.owners.find(o => o.id === base.ownerId)!.binding).toEqual({ kind: 'history' });
    expect(credits(next, base.ownerId)[0]).toMatchObject({ id: base.creditId, endFrame: 10 });
    const absent = one(null);
    const split = run(absent.root, [absent.m], [{ kind: 'source', ownerId: absent.ownerId, sourceStart: r(0), sourceEnd: r(90), children: [sourceChild(material('left'), 0, 30), sourceChild(null, 30, 90)] }]);
    expect(split.tracks).toEqual([]);
    expect(split.owners).toHaveLength(1); // Unreferenced history with empty coverage is removed.
  });

  it('merge uses source-first owner, unions coverage and retains every credit ID and class', () => {
    const root = parseCompletionV2Wire(NEW_N_COMPLETION_WIRE);
    const m = [material('C', 0, 40, 'fixed'), material('N', 40, 80, 'fixed')];
    const next = run(root, m, [{ kind: 'merge', sources: [{ ownerId: 'rco-N', sourceStart: r(40), sourceEnd: r(80) }, { ownerId: 'rco-C', sourceStart: r(0), sourceEnd: r(40) }], material: material('merged', 0, 80, 'fixed') }]);
    expect(owner(next, 'merged')).toEqual({ id: 'rco-C', binding: { kind: 'clip', clipId: 'merged' }, opaqueGroups: ['rcg-G'] });
    expect(credits(next, 'rco-C')[0]!.id).toBe('rcc-N80');
    expect(() => run(next, [material('merged', 0, 80, 'fixed')], [{ kind: 'role', ownerId: 'rco-C', speedAxis: 'main-offset' }])).toThrowError(expect.objectContaining({ code: 'COMPLETION_OWNERSHIP_UNKNOWN' }));
  });

  it('whole source removal keeps the original owner/credit without prefix distribution', () => {
    const base = one();
    const next = run(base.root, [base.m], [{ kind: 'source', ownerId: base.ownerId, sourceStart: r(0), sourceEnd: r(90), children: [sourceChild(null, 0, 30), sourceChild(null, 30, 90)] }]);
    expect(next.owners).toEqual([{ id: base.ownerId, binding: { kind: 'history' }, opaqueGroups: [] }]);
    expect(next.tracks[0]!.credits).toEqual([{ id: base.creditId, endFrame: 90, speedAxis: 'main-offset', owner: { kind: 'known', ownerId: base.ownerId } }]);
  });

  it('merge preserves different credit classes and normal→own source transfer archives ordinary credits', () => {
    const a = material('A', 0, 30), b = material('B', 30, 90, 'fixed');
    const root = seed([a, b]); const priorIds = root.tracks[0]!.credits.map(c => c.id);
    const merged = run(root, [a, b], [{ kind: 'merge', sources: root.owners.map((o, i) => ({ ownerId: o.id, sourceStart: r(i * 30), sourceEnd: r(i ? 90 : 30) })), material: material('merged', 0, 90) }]);
    expect(merged.tracks[0]!.credits.map(c => [c.id, c.speedAxis])).toEqual([[priorIds[0], 'main-offset'], [priorIds[1], 'fixed']]);
    const splitMixed = run(merged, [material('merged', 0, 90)], [{ kind: 'source', ownerId: merged.owners[0]!.id, sourceStart: r(0), sourceEnd: r(90), children: [sourceChild(material('mixed-left', 0, 30), 0, 30), sourceChild(material('mixed-right', 30, 90), 30, 90)] }]);
    expect(credits(splitMixed, owner(splitMixed, 'mixed-right').id).map(c => [c.id, c.speedAxis])).toEqual([[priorIds[1], 'fixed']]);
    const ownMerged = run(root, [a, b], [{ kind: 'merge', sources: root.owners.map((o, i) => ({ ownerId: o.id, sourceStart: r(i * 30), sourceEnd: r(i ? 90 : 30) })), material: material('own-merged', 0, 90, 'fixed', 'a', true) }], [90]);
    expect(credits(ownMerged, owner(ownMerged, 'own-merged').id)).toEqual([]);
    expect(ownMerged.tracks[0]!.credits.map(c => [c.id, c.speedAxis])).toEqual([[priorIds[0], 'main-offset'], [priorIds[1], 'fixed']]);
    const base = one();
    const own = material('own', 0, 150, 'fixed', 'a', true);
    const converted = run(base.root, [base.m], [{ kind: 'source', ownerId: base.ownerId, sourceStart: r(0), sourceEnd: r(90), children: [sourceChild(own, 0, 90)] }], [150]);
    expect(credits(converted, owner(converted, 'own').id)).toEqual([]);
    expect(converted.tracks[0]!.credits[0]).toMatchObject({ id: base.creditId, endFrame: 90, speedAxis: 'main-offset' });
    expect(converted.owners.find(o => o.id === (converted.tracks[0]!.credits[0]!.owner as { ownerId: string }).ownerId)!.binding.kind).toBe('history');
  });

  it('constructs the connected cut→right move→delete→left split→speed chain, including legitimate cut history', () => {
    for (const row of ROLE_CHAIN_ORACLE) {
      const main = material('audio', 0, 120);
      let root = seed([main], 120);
      root = run(root, [main], [{ kind: 'source', ownerId: owner(root, 'audio').id, sourceStart: r(0), sourceEnd: r(120), children: [sourceChild(material('left', 0, 30), 0, 30), sourceChild(null, 30, 60), sourceChild(material('right', 30, 90), 60, 120)] }]);
      root = mapOwnershipV2(root, { kind: 'cut', trackIds: ['a'], startFrame: 30, endFrame: 60, referenceParticipates: true });
      const rightOwner = owner(root, 'right').id;
      root = run(root, [material('left', 0, 30), material('right', 30, 90)], [{ kind: 'role', ownerId: rightOwner, speedAxis: 'fixed' }, { kind: 'grow', ownerId: rightOwner, endFrame: 120 }]);
      expect(credits(root, rightOwner).map(c => [c.speedAxis, c.endFrame])).toEqual([['fixed', 120]]);
      root = run(root, [material('left', 0, 30), material('right', 60, 120, 'fixed')], [{ kind: 'delete', ownerId: rightOwner }]);
      const leftOwner = owner(root, 'left').id;
      root = run(root, [material('left', 0, 30)], [{ kind: 'source', ownerId: leftOwner, sourceStart: r(0), sourceEnd: r(30), children: [sourceChild(material('left-a', 0, 10), 0, 10), sourceChild(material('left-b', 10, 30), 10, 30)] }]);
      root = mapOwnershipV2(root, { kind: 'main-delta', deltaFrames: row.rate[0] === 2 ? -45 : 90, trackIds: ['a'], referenceParticipates: true });
      expect(['left-a', 'left-b'].map(id => credits(root, owner(root, id).id).map(c => [c.speedAxis, c.endFrame])[0])).toEqual(row.left);
      expect(root.reference.endFrame).toBe(row.reference);
      expect(credits(root, rightOwner)[0]).toMatchObject({ speedAxis: 'fixed', endFrame: 120 });
      const otherHistory = root.owners.find(o => o.binding.kind === 'history' && o.id !== rightOwner)!;
      expect(credits(root, otherHistory.id).map(c => [c.speedAxis, c.endFrame])[0]).toEqual(row.previousCutHistory);
      expect(effectiveOwnershipEnd(root, []).endFrame).toBe(row.end);
      expect(root.tracks.flatMap(t => t.credits)).toHaveLength(4);
    }
  });
});

describe('O2 caption events and latent ownership', () => {
  it.each([3, 2, null])('uses rational source order and explicit parent-projected [2,2,3] boundaries for F=%s', floor => {
    const parent = part('p'); const base = one(floor, parent);
    const latent = part('latent', 2, 2), visible = part('visible', 2, 3);
    const children = [sourceChild(visible, 1, 2, 2, 3), sourceChild(latent, 0, 1, 2, 2)];
    const split = run(base.root, [parent], [{ kind: 'source', ownerId: base.ownerId, sourceStart: r(0), sourceEnd: r(2), children }]);
    const first = split.owners.find(o => o.binding.kind === 'caption-part' && o.binding.partId === 'latent')!;
    const second = split.owners.find(o => o.binding.kind === 'caption-part' && o.binding.partId === 'visible')!;
    expect(first.id).toBe(base.ownerId);
    expect(credits(split, first.id).map(c => c.endFrame)).toEqual(floor === 2 ? [2] : []);
    expect(credits(split, second.id).map(c => c.endFrame)).toEqual(floor === 3 ? [3] : []);
    const removed = run(split, [latent, visible], [{ kind: 'delete', ownerId: second.id }]);
    expect(removed.owners.some(o => o.id === first.id && o.binding.kind === 'caption-part')).toBe(true);
    expect(credits(removed, second.id).map(c => c.endFrame)).toEqual(floor === 3 ? [3] : []);
    const slow = mapOwnershipV2(removed, { kind: 'main-delta', deltaFrames: 1, trackIds: ['a'], referenceParticipates: true });
    expect(credits(slow, first.id).map(c => c.endFrame)).toEqual(floor === 2 ? [3] : []);
  });

  it('detaches provider-disappeared part to surviving timeline at the same F, registers back, and remaps fresh caption ID', () => {
    const parent = part('p', 0, 90); const base = one(90, parent);
    const detached = material('timeline', 0, 90, 'fixed');
    let root = run(base.root, [parent], [{ kind: 'source', ownerId: base.ownerId, sourceStart: r(0), sourceEnd: r(90), children: [sourceChild(detached, 0, 90)] }]);
    expect(owner(root, 'timeline').id).toBe(base.ownerId);
    expect(credits(root, base.ownerId)[0]).toMatchObject({ id: base.creditId, endFrame: 90, speedAxis: 'fixed' });
    root = mapOwnershipV2(root, { kind: 'main-delta', deltaFrames: -45, trackIds: ['a'], referenceParticipates: true });
    expect(credits(root, base.ownerId)[0]!.endFrame).toBe(90);
    const registered = { ...parent, binding: { kind: 'caption-part' as const, captionId: 'fresh-caption', partId: 'fresh-part' } };
    root = run(root, [detached], [{ kind: 'source', ownerId: base.ownerId, sourceStart: r(0), sourceEnd: r(90), children: [sourceChild(registered, 0, 90)] }]);
    root = parseCompletionV2Wire(serializeCompletionV2Fixture(root));
    expect(root.owners[0]!.binding).toEqual(registered.binding);
    expect(credits(root, base.ownerId)[0]).toMatchObject({ id: base.creditId, endFrame: 90, speedAxis: 'main-offset' });
    const remapped = run(root, [registered], [{ kind: 'remap', ownerId: base.ownerId, binding: { kind: 'caption-part', captionId: 'caption-again', partId: 'fresh-part' } }]);
    expect(remapped.owners[0]!.binding).toEqual({ kind: 'caption-part', captionId: 'caption-again', partId: 'fresh-part' });
  });

  it('transfers only the explicit provider part; other part and reference preserve axis', () => {
    const a = part('A', 0, 40), b = part('B', 40, 90), root = seed([a, b]);
    const next = run(root, [a, b], [{ kind: 'role', ownerId: root.owners[0]!.id, speedAxis: 'fixed' }]);
    expect(next.tracks[0]!.credits.map(c => c.speedAxis)).toEqual(['fixed', 'main-offset']);
    expect(next.reference.speedAxis).toBe('main-offset');
  });
});

describe('O2 opaque refusal and own/intertrack effects', () => {
  it('keeps old-C known80 coverage but permits new-N80 after actual wire roundtrip', () => {
    const old = parseCompletionV2Wire(serializeCompletionV2Fixture(OLD_C_COMPLETION_WIRE));
    const modern = parseCompletionV2Wire(serializeCompletionV2Fixture(NEW_N_COMPLETION_WIRE));
    const oldBytes = JSON.stringify(old);
    expect(() => run(old, [material('C', 0, 80, 'fixed')], [{ kind: 'role', ownerId: 'rco-C', speedAxis: 'main-offset' }])).toThrowError(expect.objectContaining({ code: 'COMPLETION_OWNERSHIP_UNKNOWN' }));
    expect(JSON.stringify(old)).toBe(oldBytes);
    const next = run(modern, [material('C', 0, 80, 'fixed'), material('N', 0, 80, 'fixed')], [{ kind: 'role', ownerId: 'rco-N', speedAxis: 'main-offset' }]);
    expect(credits(next, 'rco-N')[0]).toMatchObject({ id: 'rcc-N80', endFrame: 80, speedAxis: 'main-offset' });
    expect(owner(next, 'C').opaqueGroups).toEqual(['rcg-G']);
  });

  it('builds the migration→known80→wire reload C/N contrast through the actual O2 API', () => {
    const C = material('C', 0, 80, 'fixed');
    const legacy: CompletionV1Input = { version: 1, reference: { endFrame: 0, speedAxis: 'fixed' }, tracks: [{ trackId: 'a', endFrame: 90, speedAxis: 'fixed' }] };
    const migrated = migrateOwnershipV1(legacy, [C], ids());
    const Cid = owner(migrated, 'C').id;
    const old = parseCompletionV2Wire(serializeCompletionV2Fixture(run(migrated, [C], [{ kind: 'grow', ownerId: Cid, endFrame: 80 }])));
    expect(credits(old, Cid).map(c => c.endFrame)).toEqual([80]);
    expect(owner(old, 'C').opaqueGroups).toHaveLength(1);
    expect(() => run(old, [C], [{ kind: 'role', ownerId: Cid, speedAxis: 'main-offset' }])).toThrowError(expect.objectContaining({ code: 'COMPLETION_OWNERSHIP_UNKNOWN' }));
    const N = material('N', 0, 80, 'fixed');
    const modern = parseCompletionV2Wire(serializeCompletionV2Fixture(run(migrated, [C], [{ kind: 'add', material: N, explicitEndFrame: 80 }])));
    const Nid = owner(modern, 'N').id;
    expect(owner(modern, 'N').opaqueGroups).toEqual([]);
    expect(credits(run(modern, [C, N], [{ kind: 'role', ownerId: Nid, speedAxis: 'main-offset' }]), Nid)[0]).toMatchObject({ speedAxis: 'main-offset', endFrame: 80 });
  });

  it('preflights all expanded side effects against initial active groups, including live0/saved Kpositive', () => {
    const root = parseCompletionV2Wire(OLD_C_COMPLETION_WIRE);
    root.tracks[0]!.credits[0]!.endFrame = 0;
    const C = material('C', 0, 80, 'fixed'); const bytes = JSON.stringify(root);
    const effects: OwnershipEffect[] = [{ kind: 'delete', ownerId: 'rco-C' }, { kind: 'role', ownerId: 'rco-history-G', speedAxis: 'main-offset' }];
    expect(() => run(root, [C], effects)).toThrow(); // Invalid history role cannot impersonate live material.
    const withN = run(root, [C], [{ kind: 'add', material: material('audio2', 0, 10, 'fixed') }]);
    expect(() => run(withN, [C, material('audio2', 0, 10, 'fixed')], [{ kind: 'delete', ownerId: owner(withN, 'audio2').id }, { kind: 'role', ownerId: 'rco-C', speedAxis: 'main-offset' }])).toThrowError(expect.objectContaining({ code: 'COMPLETION_OWNERSHIP_UNKNOWN' }));
    expect(JSON.stringify(root)).toBe(bytes);
    root.tracks = root.tracks.map(t => ({ ...t, credits: t.credits.filter(c => c.owner.kind === 'known') }));
    const plan = { materials: [C], effects: [{ kind: 'role' as const, ownerId: 'rco-C', speedAxis: 'main-offset' as const }], ownEnds: [], savedOpaqueCredits: [{ groupId: 'rcg-G', floorFrames: 0 }] };
    expect(applyOwnershipV2(root, plan, ids(root)).changed).toBe(true);
    expect(() => applyOwnershipV2(root, { ...plan, savedOpaqueCredits: [{ groupId: 'rcg-G', floorFrames: 1 }] }, ids(root))).toThrowError(expect.objectContaining({ code: 'COMPLETION_OWNERSHIP_UNKNOWN' }));
  });

  it('retains opaque coverage through split/delete; allows numeric shifts and pure history conversion', () => {
    const root = parseCompletionV2Wire(OLD_C_COMPLETION_WIRE), C = material('C', 0, 90, 'fixed');
    let next = run(root, [C], [{ kind: 'source', ownerId: 'rco-C', sourceStart: r(0), sourceEnd: r(90), children: [sourceChild(material('L', 0, 30, 'fixed'), 0, 30), sourceChild(material('R', 30, 90, 'fixed'), 30, 90)] }]);
    const R = owner(next, 'R').id;
    next = run(next, [material('L', 0, 30, 'fixed'), material('R', 30, 90, 'fixed')], [{ kind: 'delete', ownerId: 'rco-C' }]);
    expect(next.owners.filter(o => o.id === R || o.id === 'rco-C').every(o => o.opaqueGroups[0] === 'rcg-G')).toBe(true);
    expect(() => run(next, [material('R', 30, 90, 'fixed')], [{ kind: 'own', ownerId: R, own: true }], [90])).toThrowError(expect.objectContaining({ code: 'COMPLETION_OWNERSHIP_UNKNOWN' }));
    expect(mapOwnershipV2(next, { kind: 'push', trackDeltas: [{ trackId: 'a', pointFrame: 0, deltaFrames: 1 }], referenceParticipates: false }).tracks[0]!.credits[0]!.endFrame).toBe(91);
  });

  it('normal→own preserves ordinary history; own exposure does not grow; unregister creates credit only with explicit end', () => {
    const base = one(), ownMaterial = { ...base.m, own: true };
    let root = run(base.root, [base.m], [{ kind: 'own', ownerId: base.ownerId, own: true }], [150]);
    expect(credits(root, base.ownerId)).toEqual([]);
    const history = root.owners.find(o => o.binding.kind === 'history')!;
    expect(credits(root, history.id)[0]).toMatchObject({ id: base.creditId, endFrame: 90, speedAxis: 'main-offset' });
    const oldHistory = structuredClone(credits(root, history.id));
    root = run(root, [ownMaterial], [{ kind: 'grow', ownerId: base.ownerId, endFrame: 200 }], [200]);
    expect(credits(root, base.ownerId)).toEqual([]);
    root = run(root, [ownMaterial], [{ kind: 'own', ownerId: base.ownerId, own: false }, { kind: 'role', ownerId: base.ownerId, speedAxis: 'fixed' }, { kind: 'grow', ownerId: base.ownerId, endFrame: 120 }]);
    expect(credits(root, history.id)).toEqual(oldHistory);
    expect(credits(root, base.ownerId)[0]).toMatchObject({ endFrame: 120, speedAxis: 'fixed' });
    expect(credits(root, base.ownerId)[0]!.id).not.toBe(base.creditId);
  });

  it('intertrack move keeps original history and makes fresh destination owner and explicit credit', () => {
    const base = one();
    const next = run(base.root, [base.m], [{ kind: 'intertrack', ownerId: base.ownerId, material: material('moved', 0, 120, 'fixed', 'destination'), explicitEndFrame: 120 }]);
    expect(next.owners.find(o => o.id === base.ownerId)!.binding.kind).toBe('history');
    expect(credits(next, base.ownerId)[0]).toMatchObject({ id: base.creditId, endFrame: 90, speedAxis: 'main-offset' });
    expect(owner(next, 'moved').id).not.toBe(base.ownerId);
    expect(next.tracks.find(t => t.trackId === 'destination')!.credits[0]).toMatchObject({ endFrame: 120, speedAxis: 'fixed' });
    const removed = run(next, [material('moved', 0, 120, 'fixed', 'destination')], [{ kind: 'remove-track', trackId: 'a' }]);
    expect(removed.tracks.some(t => t.trackId === 'a')).toBe(false);
  });

  it('only raises maximum credit with deterministic ID tie-break, never adds delta or clears coverage', () => {
    const root = parseCompletionV2Wire(OLD_C_COMPLETION_WIRE);
    root.tracks[0]!.credits.push({ id: 'aaa-tie', endFrame: 80, speedAxis: 'fixed', owner: { kind: 'known', ownerId: 'rco-C' } });
    const next = run(root, [material('C', 0, 80, 'fixed')], [{ kind: 'grow', ownerId: 'rco-C', endFrame: 120 }]);
    expect(credits(next, 'rco-C').map(c => [c.id, c.endFrame])).toEqual([['rcc-C80', 80], ['aaa-tie', 120]]);
    expect(owner(next, 'C').opaqueGroups).toEqual(['rcg-G']);
  });
});

describe('O2 signed/strict participation and validation', () => {
  it('applies supplied document delta only to participating main credits/history/reference and keeps protected payload', () => {
    const root = parseCompletionV2Wire(CUT_COMPLETION_WIRE), before = structuredClone(root);
    const next = mapOwnershipV2(freeze(root), { kind: 'main-delta', deltaFrames: -45, trackIds: ['a'], referenceParticipates: true });
    expect(next.tracks.find(t => t.trackId === 'a')!.credits.map(c => c.endFrame)).toEqual([-15, 45, -15]);
    expect(next.reference.endFrame).toBe(45);
    expect(next.tracks.find(t => t.trackId === 'v')).toEqual(before.tracks.find(t => t.trackId === 'v'));
    expect(next.owners).toEqual(before.owners);
    expect(next.tracks.find(t => t.trackId === 'bgm')).toEqual(before.tracks.find(t => t.trackId === 'bgm'));
    expect(root).toEqual(before);
  });

  it('push is strict F>P with per-track D, separate reference participation, independent of insertion I/canonical', () => {
    const root = parseCompletionV2Wire(CUT_COMPLETION_WIRE);
    const next = mapOwnershipV2(root, { kind: 'push', trackDeltas: [{ trackId: 'a', pointFrame: 30, deltaFrames: 10 }, { trackId: 'v', pointFrame: 30, deltaFrames: 20 }], referenceParticipates: false });
    expect(next.tracks.find(t => t.trackId === 'a')!.credits.map(c => c.endFrame)).toEqual([30, 100, 30]);
    expect(next.tracks.find(t => t.trackId === 'v')!.credits.map(c => c.endFrame)).toEqual([30, 110, 30]);
    expect(next.reference.endFrame).toBe(90);
    const precise = one(31);
    expect(mapOwnershipV2(precise.root, { kind: 'push', trackDeltas: [{ trackId: 'a', pointFrame: 30, deltaFrames: 10 }], referenceParticipates: false }).tracks[0]!.credits[0]!.endFrame).toBe(41);
    expect(mapOwnershipV2(precise.root, { kind: 'push', trackDeltas: [], referenceParticipates: true, referenceShift: { pointFrame: 30, deltaFrames: 7 } }).reference.endFrame).toBe(97);
    expect(() => mapOwnershipV2(precise.root, { kind: 'push', trackDeltas: [], referenceParticipates: true })).toThrow();
  });

  it('retains signed floor, rejects final negative E without own and contrasts zero after last own removal', () => {
    const negative = seed([], -4), zero = seed([], 0);
    expect(effectiveOwnershipEnd(negative, [10])).toEqual({ ordinaryFloor: -4, endFrame: 10 });
    expect(() => effectiveOwnershipEnd(negative, [])).toThrow();
    expect(effectiveOwnershipEnd(zero, []).endFrame).toBe(0);
    const base = one(-4); base.root.reference.endFrame = -4;
    expect(mapOwnershipV2(base.root, { kind: 'cut', trackIds: ['a'], startFrame: 0, endFrame: 1, referenceParticipates: true }).tracks[0]!.credits[0]!.endFrame).toBe(-4);
    const own = material('last-own', 0, 10, 'fixed', 'a', true);
    const ownNegative = seed([own], -4), ownZero = seed([own], 0);
    const bytes = JSON.stringify(ownNegative);
    expect(() => run(ownNegative, [own], [{ kind: 'delete', ownerId: owner(ownNegative, 'last-own').id }])).toThrow();
    expect(JSON.stringify(ownNegative)).toBe(bytes);
    expect(effectiveOwnershipEnd(run(ownZero, [own], [{ kind: 'delete', ownerId: owner(ownZero, 'last-own').id }]), []).endFrame).toBe(0);
  });

  it('reorder maps saved F once, keeps signed history, and a role→seed ordering contrast keeps the same information', () => {
    const base = one(75);
    const next = mapOwnershipV2(base.root, { kind: 'reorder', trackIds: ['a'], ranges: [{ startFrame: 60, endFrame: 90 }, { startFrame: 0, endFrame: 30 }], referenceParticipates: false });
    expect(credits(next, base.ownerId)[0]!.endFrame).toBe(60);
    const negative = one(-4);
    expect(credits(mapOwnershipV2(negative.root, { kind: 'reorder', trackIds: ['a'], ranges: [{ startFrame: 0, endFrame: 30 }], referenceParticipates: false }), negative.ownerId)[0]!.endFrame).toBe(-4);
    const main = material('same'), fixed = material('same', 0, 90, 'fixed');
    const firstSeed = seed([main]);
    const roleAfterSeed = run(firstSeed, [main], [{ kind: 'role', ownerId: owner(firstSeed, 'same').id, speedAxis: 'fixed' }]);
    expect(roleAfterSeed).toEqual(seed([fixed]));
  });

  it('whole/mixed role changes touch each explicit live owner and retain unrelated deleted history', () => {
    let root = parseCompletionV2Wire(CUT_COMPLETION_WIRE);
    const L = material('a1', 0, 30), R = material('clip-3', 30, 90);
    const context = [material('v1', 0, 30, 'main-offset', 'v'), material('clip-1', 30, 90, 'main-offset', 'v'), L, R, material('music', 0, 20, 'fixed', 'bgm')];
    root = run(root, context, [{ kind: 'role', ownerId: 'rco-aL', speedAxis: 'fixed' }, { kind: 'grow', ownerId: 'rco-aL', endFrame: 60 }, { kind: 'role', ownerId: 'rco-aR', speedAxis: 'fixed' }, { kind: 'grow', ownerId: 'rco-aR', endFrame: 120 }]);
    const fast = mapOwnershipV2(root, { kind: 'main-delta', deltaFrames: -45, trackIds: ['a', 'v'], referenceParticipates: true });
    expect(fast.tracks.find(t => t.trackId === 'a')!.credits.map(c => [c.speedAxis, c.endFrame])).toEqual([['fixed', 60], ['fixed', 120], ['main-offset', -15]]);
    expect(fast.reference.endFrame).toBe(45);
    expect(fast.tracks.find(t => t.trackId === 'bgm')).toEqual(root.tracks.find(t => t.trackId === 'bgm'));
  });

  it('retains internal changes hidden by fixed BGM and explicit reference roles without whole-track overwrites', () => {
    const base = one(30); base.root.reference.endFrame = 30;
    base.root.tracks.push({ trackId: 'bgm', credits: [{ id: 'fixed-history', endFrame: 500, speedAxis: 'fixed', owner: { kind: 'known', ownerId: 'history' } }] });
    base.root.owners.push({ id: 'history', binding: { kind: 'history' }, opaqueGroups: [] });
    const result = applyOwnershipV2(base.root, { materials: [base.m], ownEnds: [], effects: [], timeMaps: [{ kind: 'main-delta', deltaFrames: -10, trackIds: ['a'], referenceParticipates: true }] }, ids(base.root));
    expect(result.changed).toBe(true);
    expect(result.completion?.version === 2 && effectiveOwnershipEnd(result.completion, []).endFrame).toBe(500);
    const role = run(base.root, [base.m], [{ kind: 'reference-role', speedAxis: 'fixed' }]);
    expect(role.reference.speedAxis).toBe('fixed');
    expect(role.tracks[0]!.credits[0]!.speedAxis).toBe('main-offset');
  });

  it('rejects invalid partitions, unsafe integer results, duplicate effects and unresolved material bindings atomically', () => {
    const base = one(), original = structuredClone(base.root);
    expect(() => run(base.root, [base.m], [{ kind: 'source', ownerId: base.ownerId, sourceStart: r(0), sourceEnd: r(90), children: [sourceChild(material('L'), 0, 20), sourceChild(material('R'), 30, 90)] }])).toThrow();
    expect(() => mapOwnershipV2(base.root, { kind: 'main-delta', deltaFrames: Number.MAX_SAFE_INTEGER, trackIds: ['a'], referenceParticipates: true })).toThrow();
    expect(() => mapOwnershipV2(base.root, { kind: 'cut', startFrame: 10, endFrame: 1, trackIds: ['a'], referenceParticipates: true })).toThrow();
    expect(() => run(base.root, [base.m], [{ kind: 'role', binding: { kind: 'clip', clipId: 'missing' }, speedAxis: 'fixed' }])).toThrow();
    expect(base.root).toEqual(original);
  });
});
