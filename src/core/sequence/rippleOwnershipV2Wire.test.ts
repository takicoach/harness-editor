import { describe, expect, it } from 'vitest';
import { CUT_COMPLETION_WIRE, OLD_C_COMPLETION_WIRE, NEW_N_COMPLETION_WIRE, EMPTY_SCOPE_WIRE, FIXED_EMPTY_SCOPE_WIRE, MAIN1_TAIL_CLOCK, MAIN1_GAP59_MAIN20_CLOCK, invalidCanonicalScopes } from './rippleOwnershipV2.fixture';
import { parseCompletionV2Wire, parseScopeV2Wire, serializeCompletionV2Fixture, serializeScopeV2Fixture, validateOwnershipV2References, type OwnershipGraphContext, type CompletionV2Wire } from './rippleOwnershipV2Wire';

const copy = <T>(v: T): T => structuredClone(v);
const scope = () => JSON.parse(JSON.stringify(EMPTY_SCOPE_WIRE));
const root = () => JSON.parse(JSON.stringify(NEW_N_COMPLETION_WIRE));
const emptyGraph: OwnershipGraphContext = { trackIds: [], clips: [], captionParts: [] };
const rootGraph: OwnershipGraphContext = { trackIds: ['a'], clips: [{ id: 'C', trackId: 'a' }, { id: 'N', trackId: 'a' }], captionParts: [] };
const savedGraph: OwnershipGraphContext = { trackIds: ['V1', 'V2'], clips: [{ id: 'saved-main', trackId: 'V1' }, { id: 'saved-own', trackId: 'V2' }], captionParts: [] };
const bundle = (r = root(), s = scope(), graph = savedGraph) => validateOwnershipV2References(r, { graph: rootGraph, scopes: [{ scope: s, durationFrames: 60, graph }] });

describe('O1 isolated closed wire support', () => {
  it.each([CUT_COMPLETION_WIRE, OLD_C_COMPLETION_WIRE, NEW_N_COMPLETION_WIRE])('roundtrips a frozen literal root without mutation', literal => {
    const before = copy(literal), parsed = parseCompletionV2Wire(literal);
    expect(parsed).toEqual(literal); expect(literal).toEqual(before);
    expect(parseCompletionV2Wire(serializeCompletionV2Fixture(parsed))).toEqual(literal);
    expect(parsed).not.toBe(literal);
  });
  it.each([EMPTY_SCOPE_WIRE, FIXED_EMPTY_SCOPE_WIRE])('roundtrips empty-credit own scope and nonparticipating fixed0', literal => {
    const before = copy(literal), parsed = parseScopeV2Wire(literal, 60);
    expect(parseScopeV2Wire(serializeScopeV2Fixture(parsed, 60), 60)).toEqual(literal);
    expect(literal).toEqual(before); expect(parsed.referenceParticipates).toBe(false); expect(parsed.completion).toEqual([]);
  });
  it('keeps absence distinct from signed safe root floors and zero', () => {
    const v = root(); v.reference.endFrame = -4; v.tracks[0].credits[0].endFrame = Number.MIN_SAFE_INTEGER;
    v.tracks[0].credits[1].endFrame = 0;
    expect(parseCompletionV2Wire(v)).toEqual(v);
    v.tracks[0].credits.pop(); expect(parseCompletionV2Wire(v).tracks[0]!.credits).toHaveLength(1);
    for (const n of [NaN, Infinity, 0.1, Number.MAX_SAFE_INTEGER + 1]) {
      const bad = root(); bad.reference.endFrame = n; expect(() => parseCompletionV2Wire(bad)).toThrow();
    }
  });
  it.each(invalidCanonicalScopes())('rejects O0 canonical negative $id in the new codec', ({ wire, duration }) => expect(() => parseScopeV2Wire(wire, duration)).toThrow());
  it('roundtrips partial and both fresh-clock remnants literally', () => {
    for (const [clockId, originFrame, duration] of [['rck-middle', 10, 30], ['rck-c', 0, 10], ['rck-right', 40, 20]] as const) {
      const v = scope(); v.clocks[0].id = clockId; v.canonicalProjection = { kind: 'main-clock', clockId, originFrame };
      expect(parseScopeV2Wire(serializeScopeV2Fixture(v, duration), duration)).toEqual(v);
    }
  });
  it('accepts saved q0 tiny main bases without asking for current-q materialization', () => {
    for (const clock of [MAIN1_TAIL_CLOCK, MAIN1_GAP59_MAIN20_CLOCK]) {
      const v = scope(); v.clocks = [copy(clock)]; v.canonicalProjection.clockId = clock.id;
      expect(parseScopeV2Wire(v, clock.extentFrames)).toEqual(v);
    }
  });
});

// Each mutation attacks one closed shape instead of relying on the v1 reader to reject all v2.
describe('closed tags, keys, numbers and basis', () => {
  it('rejects extra keys at every root discriminated object', () => {
    const paths = [[], ['reference'], ['opaqueGroups', 0], ['owners', 0], ['owners', 0, 'binding'], ['tracks', 0], ['tracks', 0, 'credits', 0], ['tracks', 0, 'credits', 0, 'owner']];
    for (const path of paths) { const v = root(); let target = v; for (const key of path) target = target[key]; target.extra = true; expect(() => parseCompletionV2Wire(v)).toThrow(); }
    const history = root(); history.owners[1].binding.extra = 1; expect(() => parseCompletionV2Wire(history)).toThrow();
    const caption = root(); caption.owners[0].binding = { kind: 'caption-part', captionId: 'c', partId: 'p', extra: true }; expect(() => parseCompletionV2Wire(caption)).toThrow();
  });
  it('rejects extra keys throughout saved clock shapes, including optionals', () => {
    const paths = [[], ['canonicalProjection'], ['reference'], ['reference', 'projection'], ['clocks', 0], ['clocks', 0, 'input'], ['clocks', 0, 'input', 'document'], ['clocks', 0, 'input', 'document', 'fpsBasis'], ['clocks', 0, 'input', 'document', 'sequenceEndBasis'], ['clocks', 0, 'input', 'providers', 0], ['clocks', 0, 'input', 'providers', 0, 'basis'], ['clocks', 0, 'input', 'providers', 0, 'basis', 'source'], ['clocks', 0, 'input', 'providers', 0, 'basis', 'clock']];
    for (const path of paths) { const v = scope(); let target = v; for (const key of path) target = target[key]; target.extra = 1; expect(() => parseScopeV2Wire(v, 60)).toThrow(); }
    for (const [key, value] of Object.entries({ runHead: { phase: { num: 0, den: 1 }, gapFrames: 0, extra: 1 }, structuralPlacement: { phase: { num: 0, den: 1 }, gapFrames: 0, anchorStart: { num: 0, den: 1 }, anchorEnd: { num: 1, den: 1 }, extra: 1 }, keyframeClock: { offset: { num: 0, den: 1 }, slope: { num: 1, den: 1 }, duration: { num: 30, den: 1 }, extra: 1 } })) {
      const v = scope(); v.clocks[0].input.providers[0].basis[key] = value; expect(() => parseScopeV2Wire(v, 60)).toThrow();
    }
  });
  it('rejects non-JSON properties that would disappear or execute during cloning', () => {
    const hidden = root(); Object.defineProperty(hidden, 'version', { value: 2, enumerable: false }); expect(() => parseCompletionV2Wire(hidden)).toThrow();
    const getter = root(); let reads = 0; Object.defineProperty(getter.reference, 'endFrame', { get: () => { reads++; return 0; }, enumerable: true });
    expect(() => parseCompletionV2Wire(getter)).toThrow(); expect(reads).toBe(0);
    const array = root(); Object.defineProperty(array.owners, '0', { get: () => { reads++; return NEW_N_COMPLETION_WIRE.owners[0]; }, enumerable: true });
    expect(() => parseCompletionV2Wire(array)).toThrow(); expect(reads).toBe(0);
  });
  it.each(['root', 'scope'] as const)('rejects hidden array keys/hooks and custom prototypes in %s parse and serialize', kind => {
    for (const attack of ['extra', 'toJSON-data', 'toJSON-getter', 'custom-prototype']) {
      const v = kind === 'root' ? root() : scope(); let calls = 0;
      const hook = () => { calls++; return []; };
      if (attack === 'extra') Object.defineProperty(v.owners, 'extra', { value: 1, enumerable: false });
      else if (attack === 'toJSON-data') Object.defineProperty(v.owners, 'toJSON', { value: hook, enumerable: false });
      else if (attack === 'toJSON-getter') Object.defineProperty(v.owners, 'toJSON', { get: () => { calls++; return hook; }, enumerable: false });
      else { const prototype = Object.create(Array.prototype); Object.defineProperty(prototype, 'toJSON', { value: hook }); Object.setPrototypeOf(v.owners, prototype); }
      const parse = () => kind === 'root' ? parseCompletionV2Wire(v) : parseScopeV2Wire(v, 60);
      const serialize = () => kind === 'root' ? serializeCompletionV2Fixture(v) : serializeScopeV2Fixture(v, 60);
      expect.soft(parse, `${kind}/${attack} parse`).toThrow();
      expect.soft(serialize, `${kind}/${attack} serialize`).toThrow();
      expect.soft(calls, `${kind}/${attack} hook calls`).toBe(0);
    }
  });
  it.each(['root', 'scope'] as const)('keeps ordinary and deeply frozen %s arrays roundtrippable', kind => {
    const freeze = (v: unknown): void => { if (v && typeof v === 'object') { Object.values(v).forEach(freeze); Object.freeze(v); } };
    for (const frozen of [false, true]) {
      const v = kind === 'root' ? root() : scope(), before = copy(v); if (frozen) freeze(v);
      const bytes = kind === 'root' ? serializeCompletionV2Fixture(v) : serializeScopeV2Fixture(v, 60);
      const parsed = kind === 'root' ? parseCompletionV2Wire(bytes) : parseScopeV2Wire(bytes, 60);
      expect(parsed).toEqual(before); expect(v).toEqual(before);
      expect(kind === 'root' ? parseCompletionV2Wire(v) : parseScopeV2Wire(v, 60)).toEqual(before);
    }
  });
  it('rejects unknown versions/tags, null, missing fields, empty rows and array anomalies', () => {
    for (const mutate of [(v: any) => v.version = 1, (v: any) => v.reference.speedAxis = 'main', (v: any) => v.owners[0].binding.kind = 'asset', (v: any) => v.tracks[0].credits[0].owner.kind = 'unknown', (v: any) => v.owners = null, (v: any) => delete v.reference.endFrame, (v: any) => v.tracks[0].credits = [], (v: any) => v.owners[0].opaqueGroups.push('rcg-G'), (v: any) => v.owners.push(v.owners[0]), (v: any) => v.tracks.push(v.tracks[0])]) { const v = root(); mutate(v); expect(() => parseCompletionV2Wire(v)).toThrow(); }
    const v = root(); v.owners.extra = 1; expect(() => parseCompletionV2Wire(v)).toThrow();
    const sparse = root(); delete sparse.owners[0]; expect(() => parseCompletionV2Wire(sparse)).toThrow();
  });
  it('rejects invalid rational/rate/span/source/clock and saved bounds', () => {
    for (const mutate of [(b: any) => b.span.den = 0, (b: any) => b.span.num = 0, (b: any) => b.span.num = 1.5, (b: any) => b.override = { num: 17, den: 1 }, (b: any) => b.clock.slope.num = 0, (b: any) => b.source.sourceEnd.num = 0, (b: any) => b.source.streamIndex = -1, (b: any) => b.overlapBefore = { num: 0, den: 1 }]) { const v = scope(); mutate(v.clocks[0].input.providers[0].basis); expect(() => parseScopeV2Wire(v, 60)).toThrow(); }
    for (const mutate of [(v: any) => v.reference.floorFrames = -1, (v: any) => v.reference.floorFrames = 61, (v: any) => v.canonicalProjection.originFrame = Number.MAX_SAFE_INTEGER, (v: any) => v.clocks[0].extentFrames = 0, (v: any) => v.clocks[0].input.document.globalRate = { num: 1, den: 11 }, (v: any) => v.clocks[0].input.document.version = 1, (v: any) => v.clocks[0].input.document.sequenceEndBasis.kind = 'empty-fixed']) { const v = scope(); mutate(v); expect(() => parseScopeV2Wire(v, 60)).toThrow(); }
    const negativeClock = scope(); negativeClock.clocks[0].input.providers[0].basis.clock.offset.num = -3; expect(() => parseScopeV2Wire(negativeClock, 60)).not.toThrow();
  });
  it('rejects saved credit bounds, nonparticipant reference projections, and canonical overflow', () => {
    const saved = () => { const v = scope(); v.completion = [{ trackId: 'V1', credits: [{ id: 'saved-credit', floorFrames: 30, speedAxis: 'fixed', owner: { kind: 'known', ownerId: 'rco-main' }, projection: { kind: 'fixed' } }] }]; return v; };
    for (const n of [-1, 61, 0.5, Number.MAX_SAFE_INTEGER + 1]) { const v = saved(); v.completion[0].credits[0].floorFrames = n; expect(() => parseScopeV2Wire(v, 60)).toThrow(); }
    for (const path of [['completion', 0], ['completion', 0, 'credits', 0], ['completion', 0, 'credits', 0, 'owner'], ['completion', 0, 'credits', 0, 'projection']]) { const v = saved(); let t = v; for (const k of path) t = t[k]; t.extra = 1; expect(() => parseScopeV2Wire(v, 60)).toThrow(); }
    const v = saved(); v.reference.projection = copy(v.canonicalProjection); expect(() => parseScopeV2Wire(v, 60)).toThrow();
    const overflow = scope(); overflow.clocks[0].extentFrames = Number.MAX_SAFE_INTEGER; overflow.canonicalProjection.originFrame = Number.MAX_SAFE_INTEGER; expect(() => parseScopeV2Wire(overflow, 1)).toThrow();
  });
  it('accepts exact shared projection-window basis and rejects all incomplete combinations', () => {
    const window = () => {
      const v = scope(), p = v.clocks[0].input.providers[0], b = p.basis;
      b.evaluationOwnerId = p.id; b.projectionExtent = { num: 30, den: 1 }; b.projectionOffset = { num: 0, den: 1 }; b.evaluationSourceStart = { num: 0, den: 1 };
      return v;
    };
    const v = window(); expect(() => parseScopeV2Wire(v, 60)).not.toThrow();
    v.clocks[0].input.document.projectionPolicy = 'split-rate-v1';
    v.clocks[0].input.providers[0].basis.structuralPlacement = { phase: { num: -2, den: 1 }, gapFrames: 0, anchorStart: { num: -1, den: 1 }, anchorEnd: { num: 30, den: 1 } };
    expect(() => parseScopeV2Wire(v, 60)).not.toThrow();
    for (const key of ['projectionOffset', 'projectionExtent', 'evaluationSourceStart', 'evaluationOwnerId']) { const bad = window(); delete bad.clocks[0].input.providers[0].basis[key]; expect(() => parseScopeV2Wire(bad, 60)).toThrow(); }
    const mismatch = window(); mismatch.clocks[0].input.providers[0].basis.evaluationSourceStart.num = 1; expect(() => parseScopeV2Wire(mismatch, 60)).toThrow();
  });
  it('rejects discontinuous evaluation families and interior run/overlap fields', () => {
    const family = () => {
      const v = scope(), p = v.clocks[0].input.providers[0], b = p.basis;
      b.evaluationOwnerId = p.id; b.span.num = 15; b.source.sourceEnd = { num: 1, den: 2 };
      const child = copy(p); child.id = 'child'; child.basis.order = 1; child.basis.source.sourceStart = { num: 1, den: 2 }; child.basis.source.sourceEnd = { num: 1, den: 1 };
      v.clocks[0].input.providers.push(child); return v;
    };
    expect(() => parseScopeV2Wire(family(), 60)).not.toThrow();
    for (const change of [(b: any) => b.runHead = { phase: { num: 15, den: 1 }, gapFrames: 0 }, (b: any) => b.overlapBefore = { num: 1, den: 1 }]) { const bad = family(); change(bad.clocks[0].input.providers[1].basis); expect(() => parseScopeV2Wire(bad, 60)).toThrow(); }
    const gap = family(); gap.clocks[0].input.providers[1].basis.source.sourceStart = { num: 2, den: 3 }; gap.clocks[0].input.providers[1].basis.source.sourceEnd = { num: 7, den: 6 }; expect(() => parseScopeV2Wire(gap, 60)).toThrow();
  });
  it('rejects overlap without a previous root, across a gap, and outside absolute mode', () => {
    const two = () => { const v = scope(), p = copy(v.clocks[0].input.providers[0]); p.id = 'next'; p.basis.order = 1; p.basis.source.sourceStart.num = 1; p.basis.source.sourceEnd.num = 2; p.basis.overlapBefore = { num: 4, den: 1 }; v.clocks[0].input.providers.push(p); return v; };
    expect(() => parseScopeV2Wire(two(), 60)).not.toThrow();
    const first = scope(); first.clocks[0].input.providers[0].basis.overlapBefore = { num: 1, den: 1 }; expect(() => parseScopeV2Wire(first, 60)).toThrow();
    const gap = two(); gap.clocks[0].input.providers[1].basis.runHead = { phase: { num: 30, den: 1 }, gapFrames: 1 }; expect(() => parseScopeV2Wire(gap, 60)).toThrow();
    const mode = two(); mode.clocks[0].input.providers[1].basis.override = { num: 2, den: 1 }; expect(() => parseScopeV2Wire(mode, 60)).toThrow();
  });
  it('preserves exact optional-field absence and rational literals when normalizing a v1 snapshot document', () => {
    const v = scope(); const document = v.clocks[0].input.document;
    // Snapshot normalization changes only version; no policy/structural field is guessed.
    const legacy = { ...document, version: 1 }; const normalized = { ...legacy, version: 2 };
    v.clocks[0].input.document = normalized;
    v.clocks[0].input.providers[0].basis.clock.slope = { num: 2, den: 2 };
    const parsed = parseScopeV2Wire(v, 60);
    expect(parsed.clocks[0]!.input.document).toEqual(document);
    expect(parsed.clocks[0]!.input.providers[0]!.basis.clock.slope).toEqual({ num: 2, den: 2 });
    expect(Object.hasOwn(parsed.clocks[0]!.input.document, 'projectionPolicy')).toBe(false);
    expect(Object.hasOwn(parsed.clocks[0]!.input.providers[0]!.basis, 'structuralPlacement')).toBe(false);
  });
});

describe('explicit complete graph/registry/identity validation', () => {
  it('O4-W01 keeps existing track/clip namespaces separate while rejecting new entity collisions', () => {
    const graph: OwnershipGraphContext = { trackIds: ['same'], clips: [{ id: 'same', trackId: 'same' }], captionParts: [] };
    const value: CompletionV2Wire = { version: 2, reference: { trackId: 'same', endFrame: 0, speedAxis: 'fixed' }, opaqueGroups: [], owners: [{ id: 'rco-new', binding: { kind: 'clip', clipId: 'same' }, opaqueGroups: [] }], tracks: [] };
    expect(() => validateOwnershipV2References(value, { graph, reservedIds: ['same'] })).not.toThrow();
    const colliding = structuredClone(value); colliding.owners[0]!.id = 'same';
    expect(() => validateOwnershipV2References(colliding, { graph })).toThrow();
    expect(() => validateOwnershipV2References(value, { graph: { ...graph, clips: [...graph.clips, ...graph.clips] } })).toThrow();
  });
  it('separates structural parse from missing external graph/group resolution', () => {
    expect(() => parseCompletionV2Wire(root())).not.toThrow(); expect(() => bundle()).not.toThrow();
    expect(() => validateOwnershipV2References(root(), { graph: emptyGraph })).toThrow();
    const v = scope(); v.owners[0].opaqueGroups = ['undeclared']; expect(() => parseScopeV2Wire(v, 60)).not.toThrow(); expect(() => bundle(root(), v)).toThrow();
  });
  it('requires credit-free own and latent part owners, and excludes registered render clips', () => {
    const v = root(); v.owners.push({ id: 'o-part', binding: { kind: 'caption-part', captionId: 'caption', partId: 'latent' }, opaqueGroups: [] });
    const graph: OwnershipGraphContext = { ...rootGraph, clips: [...rootGraph.clips, { id: 'render', trackId: 'a', registeredCaptionRender: true }], captionParts: [{ captionId: 'caption', partId: 'latent', trackId: 'a' }] };
    expect(() => validateOwnershipV2References(v, { graph })).not.toThrow();
    v.owners.pop(); expect(() => validateOwnershipV2References(v, { graph })).toThrow();
    const s = scope(); s.owners.pop(); expect(() => bundle(root(), s)).toThrow();
    const duplicate = root(); duplicate.owners.push({ id: 'o-dup', binding: { kind: 'clip', clipId: 'C' }, opaqueGroups: [] }); expect(() => parseCompletionV2Wire(duplicate)).toThrow();
  });
  it('rejects wrong credit track, dangling known/group refs, unused history, and duplicate credit IDs', () => {
    for (const mutate of [(v: any) => v.tracks[0].credits[1].owner.ownerId = 'missing', (v: any) => v.tracks[0].credits[0].owner.groupId = 'missing', (v: any) => v.owners.push({ id: 'unused', binding: { kind: 'history' }, opaqueGroups: [] }), (v: any) => v.tracks[0].credits[1].id = v.tracks[0].credits[0].id]) { const v = root(); mutate(v); expect(() => parseCompletionV2Wire(v)).toThrow(); }
    const v = root(); v.tracks[0].trackId = 'b'; expect(() => validateOwnershipV2References(v, { graph: { ...rootGraph, trackIds: ['a', 'b'] } })).toThrow();
  });
  it('retains coverage-only history even when root opaque credit is gone and saved group remains', () => {
    const v = root(); v.tracks[0].credits.shift();
    const s = scope(); s.completion = [{ trackId: 'V1', credits: [{ id: 'saved-opaque', floorFrames: 1, speedAxis: 'fixed', owner: { kind: 'opaque', groupId: 'rcg-G' }, projection: { kind: 'fixed' } }] }];
    expect(() => bundle(v, s)).not.toThrow(); v.opaqueGroups = []; expect(() => bundle(v, s)).toThrow();
  });
  it('rejects identity collisions across root/saved/remnants and every reserved entity slot', () => {
    for (const slot of ['clip', 'track', 'asset', 'caption', 'part', 'entry', 'owner', 'credit', 'group', 'clock']) {
      const occupied = `${slot}-occupied`, v = root(); v.owners[1].id = occupied; v.tracks[0].credits[1].owner.ownerId = occupied;
      expect(() => validateOwnershipV2References(v, { graph: rootGraph, reservedIds: [occupied] })).toThrow();
    }
    for (const occupied of ['C', 'a']) { const v = root(); v.owners[1].id = occupied; v.tracks[0].credits[1].owner.ownerId = occupied; expect(() => validateOwnershipV2References(v, { graph: rootGraph })).toThrow(); }
    const s = scope(); s.owners[0].id = 'rco-N'; expect(() => bundle(root(), s)).toThrow();
    const left = scope(), right = scope(); expect(() => validateOwnershipV2References(root(), { graph: rootGraph, scopes: [{ scope: left, durationFrames: 30, graph: savedGraph }, { scope: right, durationFrames: 30, graph: savedGraph }] })).toThrow();
    const v = root(); v.owners[0].id = v.opaqueGroups[0].id; expect(() => parseCompletionV2Wire(v)).toThrow();
  });
  it('requires saved graph track declarations to match participants exactly', () => {
    expect(() => bundle(root(), scope(), { ...savedGraph, trackIds: ['V1', 'V2', 'extra'] })).toThrow();
    expect(() => bundle(root(), scope(), { ...savedGraph, trackIds: ['V1'] })).toThrow();
  });
  it('uses clock-local provider/evaluation owner namespace and historical assets', () => {
    const v = scope(), b = v.clocks[0].input.providers[0]; b.id = 'C'; b.basis.evaluationOwnerId = 'C';
    expect(() => bundle(root(), v)).not.toThrow(); b.basis.evaluationOwnerId = 'missing'; expect(() => parseScopeV2Wire(v, 60)).toThrow();
    const duplicate = scope(); duplicate.clocks[0].input.providers.push(copy(duplicate.clocks[0].input.providers[0])); expect(() => parseScopeV2Wire(duplicate, 60)).toThrow();
  });
});

it('composes closed ownership and historical clocks through actual public readers', async () => {
  const { ownershipCut } = await import('./rippleOwnershipV2.fixture');
  const { parseSequence, serializeSequence, sequenceContentBytes, validateSequenceDocument } = await import('./validate');
  const document = ownershipCut();
  expect(document.rippleCompletion?.version).toBe(2);
  expect(document.cutArchive!.entries[0]!.rippleScope?.version).toBe(2);
  expect(serializeSequence(parseSequence(serializeSequence(document)))).toBe(serializeSequence(document));
  const invalid = structuredClone(document);
  if (invalid.rippleCompletion?.version !== 2) throw new Error('missing root');
  invalid.rippleCompletion.owners[0]!.binding = { kind: 'clip', clipId: 'missing-material' };
  expect(() => validateSequenceDocument(invalid, document)).toThrow();
  expect(() => sequenceContentBytes(invalid)).toThrow();
  expect(() => parseSequence(JSON.stringify(invalid))).toThrow();
});

describe('O6 restorePolicy and reference-only scope wire (§8.6)', () => {
  const referenceOnly = (): Record<string, unknown> => ({ version: 2, trackIds: [], referenceParticipates: true, restorePolicy: 'all-live', canonicalProjection: { kind: 'fixed' },
    reference: { floorFrames: 10, speedAxis: 'fixed', projection: { kind: 'fixed' } }, owners: [], completion: [], clocks: [] });
  it('roundtrips all-live and keeps an omitted policy omitted', () => {
    const marked = referenceOnly();
    expect(parseScopeV2Wire(serializeScopeV2Fixture(marked, 10), 10)).toEqual(marked);
    const omitted = referenceOnly(); delete omitted.restorePolicy;
    const parsed = parseScopeV2Wire(omitted, 10);
    expect(Object.hasOwn(parsed, 'restorePolicy')).toBe(false);
    expect(serializeScopeV2Fixture(parsed, 10)).not.toContain('restorePolicy');
    const full = scope(); full.restorePolicy = 'all-live';
    expect(parseScopeV2Wire(full, 60).restorePolicy).toBe('all-live');
    expect(Object.hasOwn(parseScopeV2Wire(scope(), 60), 'restorePolicy')).toBe(false);
  });
  it.each(['saved-tracks', null, false, true, '', 'ALL-LIVE', 1, {}, []].map(value => [value]))('rejects restorePolicy %j', value => {
    const v = referenceOnly(); v.restorePolicy = value;
    expect(() => parseScopeV2Wire(v, 10)).toThrow(/restore policy/);
    const full = scope(); full.restorePolicy = value;
    expect(() => parseScopeV2Wire(full, 60)).toThrow(/restore policy/);
  });
  it('accepts empty trackIds only with reference participation, no owners and no completion rows', () => {
    expect(() => parseScopeV2Wire(referenceOnly(), 10)).not.toThrow();
    const nonparticipant = referenceOnly(); Object.assign(nonparticipant, { referenceParticipates: false, reference: { floorFrames: 0, speedAxis: 'fixed', projection: { kind: 'fixed' } } });
    const owned = referenceOnly(); (owned.owners as unknown[]).push({ id: 'rco-history', binding: { kind: 'history' }, opaqueGroups: [] });
    const credited = referenceOnly(); (credited.completion as unknown[]).push({ trackId: 'ghost', credits: [{ id: 'rcc-ghost', floorFrames: 1, speedAxis: 'fixed', owner: { kind: 'known', ownerId: 'rco-history' }, projection: { kind: 'fixed' } }] });
    for (const bad of [nonparticipant, owned, credited]) expect(() => parseScopeV2Wire(bad, 10)).toThrow(/reference-only scope/);
  });
  it('keeps the historical clock contract for an empty saved graph', () => {
    const clocked = referenceOnly(); Object.assign(clocked, { canonicalProjection: { kind: 'main-clock', clockId: 'rck-c', originFrame: 0 }, clocks: [copy(EMPTY_SCOPE_WIRE.clocks[0])] });
    expect(parseScopeV2Wire(clocked, 10)).toEqual(clocked);
    const unusedClock = copy(clocked); unusedClock.canonicalProjection = { kind: 'fixed' };
    const missingClock = copy(clocked); missingClock.clocks = [];
    const extent = copy(clocked); (extent.canonicalProjection as { originFrame: number }).originFrame = 51;
    for (const bad of [unusedClock, missingClock, extent]) expect(() => parseScopeV2Wire(bad, 10)).toThrow();
  });
  it('resolves an empty saved graph only against an empty graph context', () => {
    expect(() => validateOwnershipV2References(root(), { graph: rootGraph, scopes: [{ scope: referenceOnly(), durationFrames: 10, graph: emptyGraph }] })).not.toThrow();
    expect(() => validateOwnershipV2References(root(), { graph: rootGraph, scopes: [{ scope: referenceOnly(), durationFrames: 10, graph: savedGraph }] })).toThrow(/scope track resolution/);
  });
});
