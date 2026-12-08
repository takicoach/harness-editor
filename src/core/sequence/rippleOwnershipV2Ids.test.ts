import { describe, expect, it } from 'vitest';
import { createOwnershipV2IdAllocator } from './rippleOwnershipV2Ids';
import { parseCompletionV2Wire, parseScopeV2Wire } from './rippleOwnershipV2Wire';
import { CUT_COMPLETION_WIRE, EMPTY_SCOPE_WIRE } from './rippleOwnershipV2.fixture';

describe('O2 shared entity ID allocator', () => {
  it('O4-ID04 separates valid existing namespaces but rejects same-namespace duplicates across graphs', () => {
    const graph = { trackIds: ['same'], clips: [{ id: 'same', trackId: 'same' }], captionParts: [] };
    const ids = createOwnershipV2IdAllocator({ domainIds: ['same'], graphs: [graph] });
    expect(ids.has('same')).toBe(true);
    expect(() => ids.issueMaterial('same')).toThrow();
    expect(() => ids.claimFreshMaterial('same')).toThrow();
    expect(() => createOwnershipV2IdAllocator({ domainIds: [], graphs: [graph, graph] })).toThrow();
    const parts = { trackIds: ['same'], clips: [], captionParts: [{ captionId: 'caption', partId: 'part', trackId: 'same' }] };
    expect(() => createOwnershipV2IdAllocator({ domainIds: [], graphs: [parts, parts] })).toThrow();
    const root = parseCompletionV2Wire(CUT_COMPLETION_WIRE);
    root.owners[0]!.id = 'same';
    expect(() => createOwnershipV2IdAllocator({ domainIds: [], graphs: [graph], root })).toThrow();
  });
  it('O4-ID01 reserves an issued material immediately, then claims it exactly once', () => {
    const ids = createOwnershipV2IdAllocator({ domainIds: [] });
    ids.issueMaterial('clip-planned');
    expect(ids.has('clip-planned')).toBe(true);
    expect(() => ids.issueMaterial('clip-planned')).toThrow();
    expect(() => ids.reserve('clip-planned')).toThrow();
    expect(() => ids.claimFreshMaterial('clip-planned')).not.toThrow();
    expect(ids.has('clip-planned')).toBe(true);
    expect(() => ids.claimFreshMaterial('clip-planned')).toThrow();
    expect(() => ids.issueMaterial('clip-planned')).toThrow();
  });
  it('O4-ID02 never claims old, routinely reserved, or ownership entity declarations', () => {
    const ids = createOwnershipV2IdAllocator({ domainIds: ['asset-existing'] });
    ids.reserve('clip-consumed');
    const forbidden = ['asset-existing', 'clip-consumed', ids.fresh('owner'), ids.fresh('credit'), ids.fresh('clock'), ids.fresh('group')];
    for (const id of forbidden) {
      expect(() => ids.issueMaterial(id)).toThrow();
      expect(() => ids.claimFreshMaterial(id)).toThrow();
      expect(ids.has(id)).toBe(true);
    }
  });
  it('O4-ID03 keeps literal pure-call declarations compatible and prevents factory collisions with pending material', () => {
    const attempts = ['rco-material', 'rco-owner'];
    const ids = createOwnershipV2IdAllocator({ domainIds: [] }, () => attempts.shift()!);
    ids.issueMaterial('rco-material');
    expect(ids.fresh('owner')).toBe('rco-owner');
    ids.claimFreshMaterial('literal-new-clip');
    expect(ids.has('literal-new-clip')).toBe(true);
    expect(() => ids.claimFreshMaterial('literal-new-clip')).toThrow();
  });
  it('reserves explicit domain, live, history, opaque, all saved and remnant slots, and consumed IDs', () => {
    const root = parseCompletionV2Wire(CUT_COMPLETION_WIRE);
    root.opaqueGroups.push({ id: 'rcg-existing' });
    const scope = parseScopeV2Wire(EMPTY_SCOPE_WIRE, 60);
    const right = structuredClone(scope);
    right.owners.forEach(o => { o.id += '-right'; });
    right.clocks[0]!.id += '-right';
    if (right.canonicalProjection.kind === 'main-clock') right.canonicalProjection.clockId += '-right';
    const inventory = {
      domainIds: ['rco-domain', 'rcc-domain', 'rcg-domain', 'rck-domain', 'consumed'],
      root, scopes: [scope, right],
      graphs: [{ trackIds: ['v'], clips: [{ id: 'rco-clip', trackId: 'v' }], captionParts: [{ captionId: 'rco-caption', partId: 'rco-part', trackId: 'v' }] }],
    };
    const collisions = ['rco-domain', 'rco-v-cut', 'rcc-a-cut', 'rcg-existing', 'rco-main', 'rck-c-right', 'rco-clip', 'rco-caption', 'rco-part', 'consumed'];
    let index = 0;
    const ids = createOwnershipV2IdAllocator(inventory, () => collisions[index++] ?? 'rco-fresh-owner');
    expect(ids.fresh('owner')).toBe('rco-fresh-owner');
    expect(ids.has('rco-fresh-owner')).toBe(true);
    expect(() => ids.reserve('rco-fresh-owner')).toThrow();
    expect(inventory.domainIds).toEqual(['rco-domain', 'rcc-domain', 'rcg-domain', 'rck-domain', 'consumed']);
  });

  it('ignores clock-local provider/evaluation/source strings, reserves newly issued IDs, and bounds collision retries', () => {
    const scope = parseScopeV2Wire(EMPTY_SCOPE_WIRE, 60);
    const provider = scope.clocks[0]!.input.providers[0]!;
    provider.id = 'rco-historical-main';
    provider.basis.evaluationOwnerId = 'rco-historical-main';
    provider.basis.source.assetId = 'rcc-historical-source';
    let candidate = 'rco-historical-main';
    const ids = createOwnershipV2IdAllocator({ domainIds: [], scopes: [scope] }, () => candidate);
    expect(ids.fresh('owner')).toBe('rco-historical-main');
    expect(() => ids.fresh('credit')).toThrow(/採番/);
    candidate = 'rcc-historical-source';
    expect(ids.fresh('credit')).toBe('rcc-historical-source');
    let calls = 0;
    const hostile = createOwnershipV2IdAllocator({ domainIds: ['same'] }, () => { calls++; return 'same'; }, 3);
    expect(() => hostile.fresh('owner')).toThrow();
    expect(calls).toBe(3);
  });

  it('does not treat prefixes as proof and issues distinct deterministic entity kinds', () => {
    const ids = createOwnershipV2IdAllocator({ domainIds: ['rco-1', 'rcc-1'] });
    const values = [ids.fresh('owner'), ids.fresh('credit'), ids.fresh('group'), ids.fresh('clock')];
    expect(new Set(values).size).toBe(4);
    expect(values[0]).toMatch(/^rco-/);
    expect(values[1]).toMatch(/^rcc-/);
    expect(values[2]).toMatch(/^rcg-/);
    expect(values[3]).toMatch(/^rck-/);
    expect(values).not.toContain('rco-1');
    expect(() => createOwnershipV2IdAllocator({ domainIds: ['duplicate', 'duplicate'] })).toThrow();
  });

  it('checks globally reserved IDs even when saved credit/clock/group IDs look like new owners', () => {
    const root = parseCompletionV2Wire(CUT_COMPLETION_WIRE);
    root.tracks[0]!.credits[0]!.id = 'rco-credit-looking-like-owner';
    root.opaqueGroups.push({ id: 'rco-group-looking-like-owner' });
    const scope = parseScopeV2Wire(EMPTY_SCOPE_WIRE, 60);
    scope.clocks[0]!.id = 'rco-clock-looking-like-owner';
    if (scope.canonicalProjection.kind === 'main-clock') scope.canonicalProjection.clockId = scope.clocks[0]!.id;
    const attempts = ['rco-credit-looking-like-owner', 'rco-group-looking-like-owner', 'rco-clock-looking-like-owner', 'rco-valid'];
    let index = 0;
    const allocator = createOwnershipV2IdAllocator({ domainIds: [], root, scopes: [scope] }, () => attempts[index++]!);
    expect(allocator.fresh('owner')).toBe('rco-valid');
    expect(index).toBe(4);
  });
});

it('O4-F5 default monotone allocation searches finite occupancy without the custom retry cap',()=>{
  const occupied=Array.from({length:1000},(_,i)=>'rco-'+(i+1)),ids=createOwnershipV2IdAllocator({domainIds:occupied});
  expect(ids.fresh('owner')).toBe('rco-1001');expect(ids.fresh('owner')).toBe('rco-1002');expect(ids.fresh('credit')).toBe('rcc-1003');
  expect(occupied.every(id=>ids.has(id))).toBe(true);expect(()=>ids.reserve('rco-1001')).toThrow();
  let calls=0;const custom=createOwnershipV2IdAllocator({domainIds:['rco-collision']},()=>{calls++;return 'rco-collision';},3);
  expect(()=>custom.fresh('owner')).toThrow();expect(calls).toBe(3);
});
