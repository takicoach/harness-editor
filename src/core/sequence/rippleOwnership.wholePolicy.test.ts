import { describe, expect, it } from 'vitest';
import { applySequenceCommand as apply } from './commands';
import type { SequenceDocument } from './model';
import { MAIN1_GAP59_MAIN20_CLOCK, MAIN1_TAIL_CLOCK, MAIN30_CLOCK, ownershipCut } from './rippleOwnershipV2.fixture';
import { parseScopeV2Wire, type ScopeV2Wire } from './rippleOwnershipV2Wire';
import { readOwnershipV2Scope } from './rippleOwnershipV2Clock';
import { createOwnershipV2IdAllocator } from './rippleOwnershipV2Ids';
import { partitionOwnershipV2Scope, planOwnershipV2Restore, projectOwnershipV2Scope, validateOwnershipV2Materialization } from './rippleOwnershipV2Archive';
import { parseSequence, serializeSequence } from './validate';
import { F0, F5, sample, scopedCut } from './rippleScope.fixture';
import { rational } from './time';
import { previewCutRestoration } from './commands';
import { readFileSync } from 'node:fs';

// §8.6 literal acceptance for the whole restore policy (O6 addendum).
// Each describe block names one numbered group of the specification.
const reload = (d: SequenceDocument) => parseSequence(serializeSequence(d));
function completion(d: SequenceDocument) {
  const root = d.rippleCompletion;
  if (root?.version !== 2) throw new Error('ownership completion missing');
  return root;
}
function owner(d: SequenceDocument, clipId: string) {
  return completion(d).owners.find(o => o.binding.kind === 'clip' && o.binding.clipId === clipId)!;
}
/** Track-free document whose reference is fixed90/E90. Its earlier scope2 entry stays as unrelated history. */
function emptyOwnership() {
  let d = scopedCut(F0(), 30, 60, ['bgm']);
  d = apply(d, { type: 'delete', clipIds: d.clips.map(c => c.id), linked: false });
  for (const t of [...d.tracks]) d = apply(d, { type: 'remove-track', trackId: t.id });
  expect([d.tracks, d.sequenceEndFrame, completion(d).reference]).toEqual([[], 90, { endFrame: 90, speedAxis: 'fixed' }]);
  return reload(d);
}
function addLaterAudio(d: SequenceDocument, startFrame = 60) {
  d = apply(d, { type: 'add-track', track: { id: 'later', kind: 'audio', name: '後追加段', enabled: true } });
  const clip = structuredClone(F0().clips.find(c => c.id === 'music')!);
  clip.id = 'later-audio'; clip.trackId = 'later'; clip.startFrame = startFrame; clip.durationFrames = 10;
  return reload(apply(d, { type: 'insert', clips: [clip] }));
}
const newEntries = (before: SequenceDocument, after: SequenceDocument) =>
  (after.cutArchive?.entries ?? []).filter(e => !(before.cutArchive?.entries ?? []).some(old => old.id === e.id));
const hint = (d: SequenceDocument, id: string) => d.cutArchive!.entries.find(e => e.id === id)!.boundary.hintFrame;
const referenceOnlyShape = (floorFrames: number, speedAxis = 'fixed') => ({
  tracks: [], clips: [], trackBoundaries: [], boundary: { references: [] },
  rippleScope: { version: 2, restorePolicy: 'all-live', trackIds: [], referenceParticipates: true, reference: { floorFrames, speedAxis, projection: { kind: 'fixed' } }, canonicalProjection: { kind: 'fixed' }, owners: [], completion: [], clocks: [] },
});
function expectStableCodec(d: SequenceDocument) {
  const bytes = serializeSequence(d);
  expect(serializeSequence(reload(d))).toBe(bytes);
}

describe('§8.6-1 空段reference-onlyの全段帯', () => {
  it.each([false, true])('部分[2,8)でE86、残る左右2frを戻してE90、往復で空graphと方針を保つ（逆順=%s）', reverse => {
    const base = emptyOwnership();
    let d = reload(apply(base, { type: 'ripple-delete', startFrame: 40, endFrame: 50 }));
    const entry = d.cutArchive!.entries.at(-1)!;
    expect(d.sequenceEndFrame).toBe(80);
    expect(entry).toMatchObject({ ...referenceOnlyShape(10), boundary: { hintFrame: 40, references: [] } });
    d = reload(apply(d, { type: 'restore-cut', entryId: entry.id, range: { startFrame: 2, endFrame: 8 } }));
    expect(d.sequenceEndFrame).toBe(86);
    expectStableCodec(d);
    const remnants = d.cutArchive!.entries.filter(e => e.origin.cutId === entry.origin.cutId);
    expect(remnants.map(e => [e.origin.startFrame, e.durationFrames, e.boundary.hintFrame])).toEqual([[40, 2, 40], [48, 2, 46]]);
    for (const e of remnants) expect(e).toMatchObject(referenceOnlyShape(2));
    const order = reverse ? [...remnants].reverse() : remnants;
    const ends: number[] = [];
    for (const e of order) {
      d = reload(apply(d, { type: 'restore-cut', entryId: e.id }));
      ends.push(d.sequenceEndFrame);
      expectStableCodec(d);
      for (const left of d.cutArchive!.entries.filter(x => x.origin.cutId === entry.origin.cutId)) expect(left).toMatchObject(referenceOnlyShape(2));
    }
    expect(ends).toEqual([88, 90]);
    expect(completion(d)).toEqual(completion(base));
    expect(d.cutArchive!.entries.map(e => e.id)).toEqual(base.cutArchive!.entries.map(e => e.id));
  });
});

describe('§8.6-2 reference-only hintの参加・非参加と隣接帯', () => {
  it('続く[10,20) cutで古いhintは40→30、後者を先に戻すと30→40、その後の復元でE90', () => {
    let d = reload(apply(emptyOwnership(), { type: 'ripple-delete', startFrame: 40, endFrame: 50 }));
    const first = d.cutArchive!.entries.at(-1)!.id;
    const before = d;
    d = reload(apply(d, { type: 'ripple-delete', startFrame: 10, endFrame: 20 }));
    const second = newEntries(before, d)[0]!.id;
    expect([hint(d, first), hint(d, second), d.sequenceEndFrame]).toEqual([30, 10, 70]);
    expect(d.cutArchive!.groups ?? []).toEqual([]);
    d = reload(apply(d, { type: 'restore-cut', entryId: second }));
    expect([hint(d, first), d.sequenceEndFrame]).toEqual([40, 80]);
    d = reload(apply(d, { type: 'restore-cut', entryId: first }));
    expect(d.sequenceEndFrame).toBe(90);
  });

  it('reference参加のP10/D10復元はhint40→50へ押す', () => {
    let d = reload(apply(emptyOwnership(), { type: 'ripple-delete', startFrame: 40, endFrame: 50 }));
    const first = d.cutArchive!.entries.at(-1)!.id;
    const before = d;
    d = reload(apply(d, { type: 'ripple-delete', startFrame: 70, endFrame: 80 }));
    const tail = newEntries(before, d)[0]!.id;
    expect([hint(d, first), d.sequenceEndFrame]).toEqual([40, 70]);
    d = reload(apply(d, { type: 'restore-cut', entryId: tail, atFrame: 10 }));
    expect([hint(d, first), d.sequenceEndFrame]).toEqual([50, 80]);
  });

  it('reference非参加の復元（P10/D10）はhint40を維持する', () => {
    // A scoped band that leaves the reference track untouched is saved before the
    // document loses every track. Restoring it later is a reference-nonparticipating edit.
    const start = ownershipCut();
    let d = scopedCut(start, 10, 20, ['v', 'a', 't']);
    const scoped = newEntries(start, d)[0]!;
    expect(scoped.rippleScope).toMatchObject({ version: 2, trackIds: ['bgm'], referenceParticipates: false });
    expect(scoped.rippleScope).not.toHaveProperty('restorePolicy');
    d = apply(d, { type: 'delete', clipIds: d.clips.map(c => c.id), linked: false });
    for (const t of [...d.tracks]) d = apply(d, { type: 'remove-track', trackId: t.id });
    d = reload(d);
    expect([d.tracks, d.sequenceEndFrame]).toEqual([[], 90]);
    d = reload(apply(d, { type: 'ripple-delete', startFrame: 40, endFrame: 50 }));
    const first = d.cutArchive!.entries.at(-1)!.id;
    expect([hint(d, first), d.sequenceEndFrame]).toEqual([40, 80]);
    d = reload(apply(d, { type: 'restore-cut', entryId: scoped.id, atFrame: 10 }));
    expect(d.clips.filter(c => c.trackId === 'bgm').map(c => [c.startFrame, c.durationFrames])).toEqual([[10, 10]]);
    expect([hint(d, first), d.sequenceEndFrame]).toEqual([40, 80]);
  });

  it.each([false, true])('隣接[40,50)→[35,45)は5/10/5帯と順序を保ち、どの順でもE90へ戻す（逆順=%s）', reverse => {
    let d = reload(apply(emptyOwnership(), { type: 'ripple-delete', startFrame: 40, endFrame: 50 }));
    const middle = d.cutArchive!.entries.at(-1)!;
    d = reload(apply(d, { type: 'ripple-delete', startFrame: 35, endFrame: 45 }));
    expect(d.sequenceEndFrame).toBe(70);
    const group = d.cutArchive!.groups!;
    expect(group).toHaveLength(1);
    const members = group[0]!.entryIds.map(id => d.cutArchive!.entries.find(e => e.id === id)!);
    expect(members.map(e => [e.origin.startFrame, e.durationFrames])).toEqual([[35, 5], [40, 10], [40, 5]]);
    expect(members[1]!.id).toBe(middle.id);
    for (const e of members) expect(e).toMatchObject({ ...referenceOnlyShape(e.durationFrames), boundary: { hintFrame: 35, references: [] } });
    const order = reverse ? [...members].reverse() : members;
    const ends: number[] = [];
    for (const e of order) { d = reload(apply(d, { type: 'restore-cut', entryId: e.id })); ends.push(d.sequenceEndFrame); }
    expect(ends).toEqual(reverse ? [75, 85, 90] : [75, 85, 90]);
  });
});

describe('§8.6-3 保存後に足した段のlive押出', () => {
  // Each row is wrapped so an empty array is the argument itself, not an empty argument list.
  it.each([{ label: '省略', preserve: undefined }, { label: '[]', preserve: [] as string[] }])('空からの新規全段（preserve=$label）は後追加clip [60,70)/fixed70 を [70,80)/fixed80 へ押す', ({ preserve }) => {
    let d = reload(apply(emptyOwnership(), { type: 'ripple-delete', startFrame: 40, endFrame: 50, ...(preserve ? { preserveTrackIds: [...preserve] } : {}) }));
    const entry = d.cutArchive!.entries.at(-1)!;
    expect(entry).toMatchObject(referenceOnlyShape(10));
    d = addLaterAudio(d);
    const priorOwner = structuredClone(owner(d, 'later-audio'));
    const priorCredits = structuredClone(completion(d).tracks.find(t => t.trackId === 'later')!.credits);
    expect(priorCredits.map(c => [c.speedAxis, c.endFrame])).toEqual([['fixed', 70]]);
    d = reload(apply(d, { type: 'restore-cut', entryId: entry.id }));
    const clip = d.clips.find(c => c.id === 'later-audio')!;
    expect([clip.startFrame, clip.startFrame + clip.durationFrames, d.sequenceEndFrame]).toEqual([70, 80, 90]);
    expect(owner(d, clip.id)).toEqual(priorOwner);
    expect(priorOwner.opaqueGroups).toEqual([]);
    expect(completion(d).tracks.find(t => t.trackId === 'later')!.credits).toEqual([{ ...priorCredits[0]!, endFrame: 80 }]);
    expect(completion(d).opaqueGroups).toEqual([]);
  });

  it('空の保存集合の限定参加は後追加clipを[60,70)/fixed70のまま、payloadとIDも恒等に保つ', () => {
    // No producer writes an unmarked empty scope (a scoped cut with no editable
    // track is a no-op). The reader accepts it, so emulate that saved form.
    let d = reload(apply(emptyOwnership(), { type: 'ripple-delete', startFrame: 40, endFrame: 50 }));
    const entry = d.cutArchive!.entries.at(-1)!;
    Reflect.deleteProperty(entry.rippleScope!, 'restorePolicy');
    d = reload(d);
    expect(d.cutArchive!.entries.at(-1)!.rippleScope).toMatchObject({ version: 2, trackIds: [], referenceParticipates: true });
    expect(d.cutArchive!.entries.at(-1)!.rippleScope).not.toHaveProperty('restorePolicy');
    d = addLaterAudio(d);
    const clipBefore = structuredClone(d.clips.find(c => c.id === 'later-audio')!);
    const trackBefore = structuredClone(completion(d).tracks.find(t => t.trackId === 'later')!);
    const ownerBefore = structuredClone(owner(d, 'later-audio'));
    d = reload(apply(d, { type: 'restore-cut', entryId: entry.id }));
    expect(d.clips.find(c => c.id === 'later-audio')).toEqual(clipBefore);
    expect(completion(d).tracks.find(t => t.trackId === 'later')).toEqual(trackBefore);
    expect(owner(d, 'later-audio')).toEqual(ownerBefore);
    expect(d.sequenceEndFrame).toBe(90);
  });

  it.each([false, true])('後追加段がある間の部分復元でも残片の段境界は保存集合だけから作る（空=%s）', empty => {
    let d = empty ? emptyOwnership() : ownershipCut();
    const savedTracks = d.tracks.map(t => t.id);
    d = reload(apply(d, { type: 'ripple-delete', startFrame: 40, endFrame: 50 }));
    const entry = d.cutArchive!.entries.at(-1)!;
    d = addLaterAudio(d);
    d = reload(apply(d, { type: 'restore-cut', entryId: entry.id, range: { startFrame: 2, endFrame: 8 } }));
    const clip = () => d.clips.find(c => c.id === 'later-audio')!;
    expect([clip().startFrame, completion(d).tracks.find(t => t.trackId === 'later')!.credits.map(c => c.endFrame)]).toEqual([66, [76]]);
    const remnants = d.cutArchive!.entries.filter(e => e.origin.cutId === entry.origin.cutId);
    expect(remnants).toHaveLength(2);
    for (const e of remnants) {
      expect(e.rippleScope).toMatchObject({ restorePolicy: 'all-live', trackIds: savedTracks });
      expect((e.trackBoundaries ?? []).map(t => t.trackId).sort()).toEqual([...savedTracks].sort());
      if (empty) expect(e.boundary.references).toEqual([]);
    }
    for (const e of remnants) d = reload(apply(d, { type: 'restore-cut', entryId: e.id }));
    expect([clip().startFrame, completion(d).tracks.find(t => t.trackId === 'later')!.credits.map(c => c.endFrame)]).toEqual([70, [80]]);
    expect(owner(d, 'later-audio').opaqueGroups).toEqual([]);
  });
});

const scopeOf = (e: { rippleScope?: unknown }) => e.rippleScope as Record<string, unknown> | undefined;
function wholeCutJson() {
  const d = apply(ownershipCut(), { type: 'ripple-delete', startFrame: 40, endFrame: 50 });
  return JSON.parse(serializeSequence(d)) as { cutArchive: { entries: Record<string, unknown>[]; groups?: unknown[] }; rippleCompletion: Record<string, unknown> };
}
function emptyCutJson() {
  const d = apply(emptyOwnership(), { type: 'ripple-delete', startFrame: 40, endFrame: 50 });
  return JSON.parse(serializeSequence(d)) as { cutArchive: { entries: Record<string, unknown>[] }; rippleCompletion: Record<string, unknown> };
}

describe('§8.6-4 判別子の保持と拒否', () => {
  it('同じ保存段・同じreference参加でも、限定参加のbandと新全段は同じgroupへ統合しない', () => {
    // A real saved-tracks scope over v/a/t, then the protected track disappears,
    // so a later ordinary whole cut saves exactly the same track set.
    let d = scopedCut(ownershipCut(), 40, 50, ['bgm']);
    const scoped = d.cutArchive!.entries.at(-1)!;
    expect(scoped.rippleScope).toMatchObject({ trackIds: ['v', 'a', 't'], referenceParticipates: true });
    expect(scoped.rippleScope).not.toHaveProperty('restorePolicy');
    d = apply(d, { type: 'delete', clipIds: d.clips.filter(c => c.trackId === 'bgm').map(c => c.id), linked: false });
    d = reload(apply(d, { type: 'remove-track', trackId: 'bgm' }));
    d = reload(apply(d, { type: 'ripple-delete', startFrame: 35, endFrame: 45 }));
    const whole = d.cutArchive!.entries.at(-1)!;
    expect(whole.rippleScope).toMatchObject({ trackIds: ['v', 'a', 't'], referenceParticipates: true, restorePolicy: 'all-live' });
    expect(d.cutArchive!.groups ?? []).toEqual([]);
    expect(whole.durationFrames).toBe(10);
  });

  it.each([false, true])('部分復元の左右残片・保存往復・Undo/Redoは判別子の有無を保つ（全段=%s）', whole => {
    let d = reload(apply(ownershipCut(), { type: 'ripple-delete', startFrame: 40, endFrame: 50, ...(whole ? {} : { preserveTrackIds: ['bgm'] }) }));
    const entry = d.cutArchive!.entries.at(-1)!;
    d = reload(apply(d, { type: 'restore-cut', entryId: entry.id, range: { startFrame: 2, endFrame: 8 } }));
    const remnants = d.cutArchive!.entries.filter(e => e.origin.cutId === entry.origin.cutId);
    expect(remnants).toHaveLength(2);
    for (const e of remnants) {
      if (whole) expect(scopeOf(e)).toMatchObject({ restorePolicy: 'all-live' });
      else expect(scopeOf(e)).not.toHaveProperty('restorePolicy');
    }
    const first = remnants[0]!;
    const restored = reload(apply(d, { type: 'restore-cut', entryId: first.id }));
    const left = restored.cutArchive!.entries.find(e => e.id === remnants[1]!.id)!;
    expect(Object.hasOwn(left.rippleScope!, 'restorePolicy')).toBe(whole);
  });

  it.each(['saved-tracks', null, false, true, 'ALL-LIVE', 'all_live', '', 1, {}, []].map(value => [value]))('公開readerは判別子の不正値 %j を拒否する', value => {
    const json = wholeCutJson();
    const entry = json.cutArchive.entries.at(-1)!;
    expect(parseSequence(JSON.stringify(json)).cutArchive!.entries.at(-1)!.rippleScope).toMatchObject({ restorePolicy: 'all-live' });
    (entry.rippleScope as Record<string, unknown>).restorePolicy = value;
    expect(() => parseSequence(JSON.stringify(json))).toThrow(/restore policy/);
  });

  it('公開readerはscope1への判別子の混入と、方針の違うgroupを拒否する', () => {
    const scope1 = JSON.parse(readFileSync(new URL('./__fixtures__/ownership-v1-documents/cut.json', import.meta.url), 'utf8'));
    expect(scope1.cutArchive.entries[0].rippleScope.version).toBe(1);
    expect(() => parseSequence(JSON.stringify(scope1))).not.toThrow();
    scope1.cutArchive.entries[0].rippleScope.restorePolicy = 'all-live';
    expect(() => parseSequence(JSON.stringify(scope1))).toThrow();
    const mixed = wholeCutJson();
    const [older, latest] = [mixed.cutArchive.entries[0]!, mixed.cutArchive.entries.at(-1)!];
    expect(scopeOf(older)).not.toHaveProperty('restorePolicy');
    expect(scopeOf(latest)).toMatchObject({ restorePolicy: 'all-live' });
    (scopeOf(older)!).trackIds = scopeOf(latest)!.trackIds;
    mixed.cutArchive.groups = [{ id: 'mixed-policy-group', entryIds: [older.id, latest.id] }];
    expect(() => parseSequence(JSON.stringify(mixed))).toThrow();
  });

  it('既存の省略scope2は読込・無編集保存で判別子を足さず同じbytesに戻る', () => {
    const d = ownershipCut(), bytes = serializeSequence(d);
    expect(scopeOf(d.cutArchive!.entries[0]!)).not.toHaveProperty('restorePolicy');
    expect(serializeSequence(reload(d))).toBe(bytes);
    expect(serializeSequence(apply(d, { type: 'apply-silence-cut', ranges: [] }))).toBe(bytes);
  });
});

describe('§8.6-4 空保存graphの公開reader陰性', () => {
  const onlyReference = /reference-only scope/, participants = /カット帯の参加段が不正です/;
  const mutations: [string, RegExp, (entry: Record<string, unknown>, json: ReturnType<typeof emptyCutJson>) => void][] = [
    ['reference非参加', onlyReference, e => { Object.assign(e.rippleScope as object, { referenceParticipates: false, reference: { floorFrames: 0, speedAxis: 'fixed', projection: { kind: 'fixed' } } }); }],
    ['ownerあり', onlyReference, e => { (e.rippleScope as { owners: unknown[] }).owners.push({ id: 'rco-extra-history', binding: { kind: 'history' }, opaqueGroups: [] }); }],
    ['completion行あり', onlyReference, e => { (e.rippleScope as { completion: unknown[] }).completion.push({ trackId: 'ghost', credits: [{ id: 'rcc-ghost', floorFrames: 1, speedAxis: 'fixed', owner: { kind: 'opaque', groupId: 'rcg-ghost' }, projection: { kind: 'fixed' } }] }); }],
    ['保存graphの段あり', participants, e => { (e.tracks as unknown[]).push({ id: 'ghost', kind: 'audio', name: '幽霊', enabled: true }); }],
    ['段境界あり', participants, e => { (e.trackBoundaries as unknown[]).push({ trackId: 'ghost', boundary: { hintFrame: 40, ambiguous: false, references: [] } }); }],
    ['未知key', /scope/, e => { (e.rippleScope as Record<string, unknown>).extra = true; }],
    ['未知version', /カット帯の参加段または通常完成部分が不正です/, e => { (e.rippleScope as Record<string, unknown>).version = 3; }],
    ['完成尺v1', participants, (_e, json) => { json.rippleCompletion = { version: 1, reference: { endFrame: 80, speedAxis: 'fixed' }, tracks: [] }; }],
  ];
  it('元の空graph帯は公開readerで受理される', () => {
    const json = emptyCutJson();
    expect(parseSequence(JSON.stringify(json)).cutArchive!.entries.at(-1)).toMatchObject(referenceOnlyShape(10));
  });
  it.each(mutations)('%sを拒否する', (_label, reason, mutate) => {
    const json = emptyCutJson();
    mutate(json.cutArchive.entries.at(-1)!, json);
    expect(() => parseSequence(JSON.stringify(json))).toThrow(reason);
  });
});

type Clock = typeof MAIN30_CLOCK | typeof MAIN1_TAIL_CLOCK | typeof MAIN1_GAP59_MAIN20_CLOCK;
/** Empty saved graph that legally keeps one historical clock for its canonical length. */
function emptyClockScope(clock: Clock, duration: number = clock.extentFrames): ScopeV2Wire {
  return parseScopeV2Wire({
    version: 2, trackIds: [], referenceParticipates: true, restorePolicy: 'all-live',
    canonicalProjection: { kind: 'main-clock', clockId: clock.id, originFrame: 0 },
    reference: { floorFrames: duration, speedAxis: 'fixed', projection: { kind: 'fixed' } },
    owners: [], completion: [], clocks: [structuredClone(clock)],
  }, duration);
}
const emptyPlans = { beforeMaterials: [], restored: [], left: [], right: [] };
const allocator = (scope: ScopeV2Wire) => createOwnershipV2IdAllocator({ domainIds: [], scopes: [scope] });
const canonical = (scope: ScopeV2Wire, duration: number, q: { num: number; den: number }) => projectOwnershipV2Scope(scope, duration, q).canonicalLength;

describe('§8.6-5 空graphの歴史時計', () => {
  it.each([[{ num: 2, den: 1 }, 45, 20, 5, 20], [{ num: 1, den: 2 }, 90, 50, 20, 20]] as const)('main[0,30)+tail[30,60) K60/q0=1 は q=%j で全帯%i・部分[10,40)%i・左右%i/%i', (q, whole, middle, left, right) => {
    const scope = emptyClockScope(MAIN30_CLOCK), ids = allocator(scope);
    expect(canonical(scope, 60, q)).toBe(whole);
    const parts = partitionOwnershipV2Scope(scope, 60, 10, 40, ids, emptyPlans);
    expect([canonical(parts.restored.scope, 30, q), canonical(parts.left!.scope, 10, q), canonical(parts.right!.scope, 20, q)]).toEqual([middle, left, right]);
    expect(parts.left!.scope.clocks[0]!.id).toBe(MAIN30_CLOCK.id);
    expect(new Set([MAIN30_CLOCK.id, parts.restored.scope.clocks[0]!.id, parts.right!.scope.clocks[0]!.id]).size).toBe(3);
    for (const [part, origin, duration] of [[parts.restored, 10, 30], [parts.left!, 0, 10], [parts.right!, 40, 20]] as const) {
      expect(part.scope).toMatchObject({ trackIds: [], owners: [], completion: [], restorePolicy: 'all-live', canonicalProjection: { kind: 'main-clock', originFrame: origin } });
      expect(part.scope.clocks[0]!.input).toEqual(MAIN30_CLOCK.input);
      expect(parseScopeV2Wire(JSON.parse(JSON.stringify(part.scope)), duration)).toEqual(part.scope);
    }
    expect(middle + left + right).toBe(whole);
  });

  it.each([
    ['tail-only [1,60)', MAIN1_TAIL_CLOCK, 1, 60, 59],
    ['歴史mainを含む[0,30)', MAIN1_TAIL_CLOCK, 0, 30, 29],
    ['gap-only [1,60)', MAIN1_GAP59_MAIN20_CLOCK, 1, 60, 59],
    ['A+gap [0,60)', MAIN1_GAP59_MAIN20_CLOCK, 0, 60, 59],
  ] as const)('歴史mainが現在0長でも選択%sは正長のcanonical%iで実片なしに成功する', (_label, clock, u, v, expected) => {
    const scope = emptyClockScope(clock), q = { num: 4, den: 1 };
    const part = partitionOwnershipV2Scope(scope, clock.extentFrames, u, v, allocator(scope), emptyPlans).restored;
    const plan = projectOwnershipV2Scope(part.scope, v - u, q);
    expect(plan.canonicalLength).toBe(expected);
    expect(validateOwnershipV2Materialization(plan, [])).toEqual([]);
  });

  it('歴史mainだけの[0,1)はcanonical0で拒否する', () => {
    const scope = emptyClockScope(MAIN1_TAIL_CLOCK);
    const part = partitionOwnershipV2Scope(scope, 60, 0, 1, allocator(scope), emptyPlans).restored;
    const plan = projectOwnershipV2Scope(part.scope, 1, { num: 4, den: 1 });
    expect(plan.canonicalLength).toBe(0);
    expect(() => validateOwnershipV2Materialization(plan, [])).toThrow();
  });

  const badClockScopes: [string, (scope: Record<string, any>) => void][] = [
    ['clock2個', s => { s.clocks.push({ ...structuredClone(s.clocks[0]), id: 'rck-second' }); }],
    ['clock欠落', s => { s.clocks = []; }],
    ['fixed canonicalと未使用clock', s => { s.canonicalProjection = { kind: 'fixed' }; }],
    ['存在しないclock', s => { s.canonicalProjection.clockId = 'rck-unknown'; }],
    ['origin+durationがextent超過', s => { s.canonicalProjection.originFrame = 51; }],
    ['referenceだけ別origin', s => { s.reference.projection = { kind: 'main-clock', clockId: s.clocks[0].id, originFrame: 1 }; }],
    ['from(q0)の実構築失敗', s => {
      // A one-frame saved main cannot be a positive main at its own saved q0=4.
      const tiny = structuredClone(MAIN1_TAIL_CLOCK) as Record<string, any>;
      tiny.input.document.globalRate = { num: 4, den: 1 };
      s.clocks = [tiny]; s.canonicalProjection.clockId = tiny.id;
    }],
  ];
  it('元の空graph＋時計1個は公開readerで受理され、q0の復元でE90へ戻る', () => {
    const json = emptyCutJson();
    const entry = json.cutArchive.entries.at(-1)!;
    Object.assign(entry.rippleScope as object, { canonicalProjection: { kind: 'main-clock', clockId: MAIN30_CLOCK.id, originFrame: 0 }, clocks: [structuredClone(MAIN30_CLOCK)] });
    const d = parseSequence(JSON.stringify(json));
    expect(d.cutArchive!.entries.at(-1)!.rippleScope).toMatchObject({ trackIds: [], clocks: [{ id: MAIN30_CLOCK.id }] });
    const restored = reload(apply(d, { type: 'restore-cut', entryId: String(entry.id) }));
    expect(restored.sequenceEndFrame).toBe(90);
    // Control for the construction-failure row: the same one-frame clock at q0=1 is legal.
    Object.assign(entry.rippleScope as object, { canonicalProjection: { kind: 'main-clock', clockId: MAIN1_TAIL_CLOCK.id, originFrame: 0 }, clocks: [structuredClone(MAIN1_TAIL_CLOCK)] });
    expect(reload(apply(parseSequence(JSON.stringify(json)), { type: 'restore-cut', entryId: String(entry.id) })).sequenceEndFrame).toBe(90);
  });
  it.each(badClockScopes)('空graphでも%sを純readerと公開readerで拒否する', (_label, mutate) => {
    const pure = JSON.parse(JSON.stringify(emptyClockScope(MAIN30_CLOCK, 10)));
    mutate(pure);
    expect(() => readOwnershipV2Scope(pure, 10)).toThrow();
    const json = emptyCutJson();
    const entry = json.cutArchive.entries.at(-1)!;
    Object.assign(entry.rippleScope as object, { canonicalProjection: { kind: 'main-clock', clockId: MAIN30_CLOCK.id, originFrame: 0 }, clocks: [structuredClone(MAIN30_CLOCK)] });
    mutate(entry.rippleScope as Record<string, any>);
    expect(() => parseSequence(JSON.stringify(json))).toThrow();
  });
});

describe('§8.6-6 referenceの独立strict写像', () => {
  const plan = (F: number, K: number, destination = { pointFrame: 40, deltaFrames: 10, insertFrame: 40 }) => {
    const scope = parseScopeV2Wire({ version: 2, trackIds: [], referenceParticipates: true, restorePolicy: 'all-live', canonicalProjection: { kind: 'fixed' },
      reference: { floorFrames: K, speedAxis: 'fixed', projection: { kind: 'fixed' } }, owners: [], completion: [], clocks: [] }, 10);
    const before = { version: 2 as const, reference: { endFrame: F, speedAxis: 'fixed' as const }, opaqueGroups: [], owners: [], tracks: [] };
    // ownEnds supports a legal final E while a signed reference stays negative.
    return planOwnershipV2Restore({ before, liveMaterials: [], ownEnds: [60], scope, durationFrames: 10, fragments: [], pieces: [], destinations: [], referenceDestination: destination },
      createOwnershipV2IdAllocator({ domainIds: [], root: before, scopes: [scope] })).completion.reference.endFrame;
  };
  it.each([[40, 0, 40], [41, 0, 51], [40, 10, 50], [39, 0, 39], [-4, 0, -4], [-4, 10, 50]] as const)('P40/D10/I40 で F%i・Kp%i は %i', (F, K, expected) => {
    expect(plan(F, K)).toBe(expected);
  });
  it('IがPと違えば寄与はI+Kp、押出はPとDだけで決まる', () => {
    const destination = { pointFrame: 40, deltaFrames: 10, insertFrame: 60 };
    expect([plan(40, 0, destination), plan(41, 0, destination), plan(40, 10, destination), plan(41, 10, destination)]).toEqual([40, 51, 70, 70]);
  });
});

const v1CutDocument = () => parseSequence(readFileSync(new URL('./__fixtures__/ownership-v1-documents/cut.json', import.meta.url), 'utf8'));
const norm = (v: unknown) => JSON.parse(JSON.stringify(v));
function sameSamples(a: SequenceDocument, b: SequenceDocument, tracks: string[], frames: number) {
  for (const track of tracks) for (let f = 0; f < frames; f++) expect(norm(sample(b, track, f)), `${track}@${f}`).toEqual(norm(sample(a, track, f)));
}
const geometry = (d: SequenceDocument, track: string) => d.clips.filter(c => c.trackId === track).sort((a, b) => a.startFrame - b.startFrame).map(c => [c.startFrame, c.durationFrames]);

describe('§8.6-7 不明所有・root・他entryの保全と既存回帰', () => {
  it('完成尺v1の不明所有は新全段でも既知へ変えず、復元後の役割変更を拒否する', () => {
    const input = v1CutDocument();
    expect(input.rippleCompletion?.version).toBe(1);
    const cut = reload(apply(input, { type: 'ripple-delete', startFrame: 40, endFrame: 50 }));
    const entry = cut.cutArchive!.entries.at(-1)!;
    const scope = entry.rippleScope!;
    if (scope.version !== 2) throw new Error('scope2 missing');
    expect(scope.restorePolicy).toBe('all-live');
    const credits = scope.completion.flatMap(t => t.credits);
    expect(credits.length).toBeGreaterThan(0);
    expect(credits.every(c => c.owner.kind === 'opaque')).toBe(true);
    const groupsBefore = completion(cut).opaqueGroups.map(g => g.id);
    const restored = reload(apply(cut, { type: 'restore-cut', entryId: entry.id }));
    expect(restored.sequenceEndFrame).toBe(90);
    expect(groupsBefore.every(id => completion(restored).opaqueGroups.some(g => g.id === id))).toBe(true);
    const audio = restored.clips.find(c => c.trackId === 'a' && !cut.clips.some(old => old.id === c.id))!;
    expect(owner(restored, audio.id).opaqueGroups.length).toBeGreaterThan(0);
    const bytes = serializeSequence(restored);
    expect(() => apply(restored, { type: 'trim', clipId: audio.id, edge: 'start', frame: audio.startFrame + 1, linked: false })).toThrow(expect.objectContaining({ code: 'COMPLETION_OWNERSHIP_UNKNOWN' }));
    expect(serializeSequence(restored)).toBe(bytes);
  });

  it.each([false, true])('空graphの切り出しと復元はrootのowner/history/groupと他entryを変えない（不明所有あり=%s）', opaque => {
    let base: SequenceDocument;
    if (opaque) {
      let d = reload(apply(v1CutDocument(), { type: 'ripple-delete', startFrame: 40, endFrame: 50 }));
      d = apply(d, { type: 'delete', clipIds: d.clips.map(c => c.id), linked: false });
      for (const t of [...d.tracks]) d = apply(d, { type: 'remove-track', trackId: t.id });
      base = reload(d);
      expect(completion(base).opaqueGroups.length).toBeGreaterThan(0);
    } else base = emptyOwnership();
    const others = structuredClone(base.cutArchive!.entries.map(e => e.rippleScope));
    expect(others.length).toBeGreaterThan(0);
    const { reference: _ref, ...rootBefore } = structuredClone(completion(base));
    const cut = reload(apply(base, { type: 'ripple-delete', startFrame: 20, endFrame: 30 }));
    const entry = cut.cutArchive!.entries.at(-1)!;
    // The saved reference keeps its class; with no saved main clock its projection stays fixed.
    expect(entry).toMatchObject(referenceOnlyShape(10, completion(base).reference.speedAxis));
    const { reference: _cutRef, ...rootCut } = completion(cut);
    expect(rootCut).toEqual(rootBefore);
    expect(cut.cutArchive!.entries.slice(0, -1).map(e => e.rippleScope)).toEqual(others);
    const restored = reload(apply(cut, { type: 'restore-cut', entryId: entry.id }));
    expect(completion(restored)).toEqual(completion(base));
    expect(restored.cutArchive!.entries.map(e => e.rippleScope)).toEqual(others);
  });

  it('新全段の隠れた末尾は従来の全段と同じ位置へ切り出し・復元する（全ID Setで代用しない）', () => {
    const a = F0();
    for (const c of a.clips.filter(c => c.trackId === 'v' || c.trackId === 'a')) c.durationFrames = 150;
    let legacy = apply(a, { type: 'ripple-delete', startFrame: 40, endFrame: 50 });
    expect(legacy.rippleCompletion).toBeUndefined();
    const scoped = scopedCut(a, 30, 60, ['bgm']);
    let owned = reload(apply(scoped, { type: 'restore-cut', entryId: scoped.cutArchive!.entries[0]!.id }));
    expect([owned.schemaVersion, owned.sequenceEndFrame]).toEqual([3, 120]);
    owned = reload(apply(owned, { type: 'ripple-delete', startFrame: 40, endFrame: 50 }));
    expect(owned.cutArchive!.entries.at(-1)!.rippleScope).toMatchObject({ restorePolicy: 'all-live' });
    sameSamples(legacy, owned, ['v', 'a', 't', 'bgm'], 160);
    legacy = apply(legacy, { type: 'restore-cut', entryId: legacy.cutArchive!.entries[0]!.id });
    owned = reload(apply(owned, { type: 'restore-cut', entryId: owned.cutArchive!.entries.at(-1)!.id }));
    expect(owned.sequenceEndFrame).toBe(legacy.sequenceEndFrame);
    sameSamples(legacy, owned, ['v', 'a', 't', 'bgm'], 160);
    sameSamples(a, owned, ['v', 'a', 't', 'bgm'], 160);
  });

  it('固定段のDがcanonicalより長い時も、主映像の隠れた末尾は新しいEの後ろに置いたまま見せない', () => {
    // Per-track Set mapping would shift the hidden main suffix by its own canonical 5
    // and reveal it inside the new E. The whole branch keeps it after the planned end.
    const d0 = F0(); d0.clips = d0.clips.filter(c => c.trackId !== 't');
    const music = d0.clips.find(c => c.id === 'music')!; music.durationFrames = 20; music.clock.duration = rational(20);
    for (const c of d0.clips.filter(c => c.trackId === 'v' || c.trackId === 'a')) { c.durationFrames = 150; c.clock.duration = rational(150); }
    d0.tracks.push({ id: 'fx', kind: 'audio', name: '効果音', enabled: true });
    const fx = structuredClone(music); fx.id = 'fx1'; fx.trackId = 'fx'; fx.startFrame = 35; fx.durationFrames = 35; fx.clock.duration = rational(35);
    d0.clips.push(fx);
    let d = apply(d0, { type: 'register-native-speed', groupId: 'g', mainClipIds: ['v1'], mainAudioBindings: [{ audioClipId: 'a1', providerId: 'v1' }] });
    d = apply(apply(d, { type: 'upgrade-native-speed' }), { type: 'upgrade-native-speed-operations' });
    const seed = scopedCut(d, 100, 110, ['bgm']);
    d = reload(apply(seed, { type: 'restore-cut', entryId: seed.cutArchive!.entries.at(-1)!.id }));
    d = reload(apply(d, { type: 'ripple-delete', startFrame: 40, endFrame: 50 }));
    d = reload(apply(d, { type: 'set-native-global-speed', rate: rational(2) }));
    expect([d.sequenceEndFrame, geometry(d, 'v'), geometry(d, 'fx')]).toEqual([60, [[0, 20], [20, 25], [45, 5], [50, 20]], [[35, 5], [40, 20]]]);
    const hiddenStart = norm(sample(d, 'v', 60));
    const r = reload(apply(d, { type: 'restore-cut', entryId: d.cutArchive!.entries.at(-1)!.id }));
    expect(r.sequenceEndFrame).toBe(70);
    expect(geometry(r, 'fx')).toEqual([[35, 5], [40, 10], [50, 20]]);
    expect(geometry(r, 'v')).toEqual([[0, 20], [20, 5], [25, 25], [50, 5], [55, 10], [70, 10]]);
    expect(geometry(r, 'a')).toEqual(geometry(r, 'v'));
    expect(norm(sample(r, 'v', 70))).toEqual(hiddenStart);
    for (let f = 65; f < 70; f++) expect(sample(r, 'v', f)).toEqual([]);
  });

  it('速度変更後の固定段は P≠I・D≠canonical のまま、新全段と限定参加で同じ配置になる', () => {
    let d = apply(ownershipCut(), { type: 'add-track', track: { id: 'fx', kind: 'audio', name: '効果音', enabled: true } });
    const fx = structuredClone(F0().clips.find(c => c.id === 'music')!);
    fx.id = 'fx1'; fx.trackId = 'fx'; fx.startFrame = 35; fx.durationFrames = 20;
    d = reload(apply(d, { type: 'insert', clips: [fx] }));
    const results = [true, false].map(whole => {
      let c = reload(apply(d, { type: 'ripple-delete', startFrame: 40, endFrame: 50, ...(whole ? {} : { preserveTrackIds: ['bgm'] }) }));
      c = reload(apply(c, { type: 'set-native-global-speed', rate: rational(2) }));
      const entry = c.cutArchive!.entries.at(-1)!;
      expect(entry.boundary.hintFrame).toBe(20);
      expect(entry.trackBoundaries!.find(t => t.trackId === 'fx')!.boundary.hintFrame).toBe(40);
      expect(previewCutRestoration(c, entry.id).durationFrames).toBe(5);
      const r = reload(apply(c, { type: 'restore-cut', entryId: entry.id }));
      return { E: r.sequenceEndFrame, v: geometry(r, 'v'), a: geometry(r, 'a'), fx: geometry(r, 'fx'), bgm: geometry(r, 'bgm'), reference: completion(r).reference.endFrame };
    });
    // Main seam P=20 takes the canonical 5; the fixed seam P=I=40 takes its own D=10.
    expect(results[0]).toEqual({ E: 55, v: [[0, 15], [15, 5], [20, 5], [25, 20]], a: [[0, 15], [15, 5], [20, 5], [25, 20]], fx: [[35, 5], [40, 10], [50, 5]], bgm: [[0, 20]], reference: 45 });
    expect(results[1]).toEqual(results[0]);
  });

  it('新全段のK0帯はownを戻してもcredit・group・基準を作らない', () => {
    const owned = reload(scopedCut(F5(), 10, 20, ['bgm']));
    expect([owned.sequenceEndFrame, completion(owned).reference.endFrame]).toEqual([140, 110]);
    const cut = reload(apply(owned, { type: 'ripple-delete', startFrame: 120, endFrame: 140 }));
    const entry = cut.cutArchive!.entries.at(-1)!;
    const scope = entry.rippleScope!;
    if (scope.version !== 2) throw new Error('scope2 missing');
    expect([scope.restorePolicy, scope.reference.floorFrames, scope.completion]).toEqual(['all-live', 0, []]);
    expect(scope.owners.length).toBeGreaterThan(0);
    const restored = reload(apply(cut, { type: 'restore-cut', entryId: entry.id }));
    expect(restored.sequenceEndFrame).toBe(140);
    expect(completion(restored).tracks).toEqual(completion(cut).tracks);
    expect(completion(restored).reference).toEqual(completion(cut).reference);
    expect(completion(restored).opaqueGroups).toEqual([]);
    expect(restored.clips.some(c => c.insertOwnSpeed && !cut.clips.some(old => old.id === c.id))).toBe(true);
  });

  it('保存段から別の復元先段への対応は、後追加段のlive押出と別に保存集合のまま残す', () => {
    const json = JSON.parse(serializeSequence(apply(ownershipCut(), { type: 'ripple-delete', startFrame: 40, endFrame: 50 })));
    const entry = json.cutArchive.entries.at(-1);
    entry.tracks.find((t: { id: string }) => t.id === 'a').id = 'saved-a';
    for (const c of entry.clips.filter((c: { trackId: string }) => c.trackId === 'a')) c.trackId = 'saved-a';
    entry.rippleScope.trackIds = entry.rippleScope.trackIds.map((t: string) => t === 'a' ? 'saved-a' : t);
    for (const t of entry.rippleScope.completion) if (t.trackId === 'a') t.trackId = 'saved-a';
    Object.assign(entry.trackBoundaries.find((t: { trackId: string }) => t.trackId === 'a'), { trackId: 'saved-a', destinationTrackId: 'a' });
    let d = addLaterAudio(parseSequence(JSON.stringify(json)));
    const savedSet = entry.rippleScope.trackIds as string[];
    const partial = reload(apply(d, { type: 'restore-cut', entryId: entry.id, range: { startFrame: 2, endFrame: 8 } }));
    for (const e of partial.cutArchive!.entries.filter(x => x.origin.cutId === entry.origin.cutId)) {
      expect(e.rippleScope?.trackIds).toEqual(savedSet);
      expect(e.trackBoundaries!.map(t => [t.trackId, t.destinationTrackId ?? null])).toEqual(savedSet.map(t => [t, t === 'saved-a' ? 'a' : null]));
    }
    d = reload(apply(d, { type: 'restore-cut', entryId: entry.id }));
    expect(completion(d).tracks.some(t => t.trackId === 'saved-a')).toBe(false);
    const restoredAudio = d.clips.filter(c => c.trackId === 'a' && c.startFrame === 40);
    expect(restoredAudio).toHaveLength(1);
    expect(completion(d).tracks.find(t => t.trackId === 'a')!.credits.some(c => c.owner.kind === 'known' && c.owner.ownerId === owner(d, restoredAudio[0]!.id).id)).toBe(true);
    expect([d.clips.find(c => c.id === 'later-audio')!.startFrame, completion(d).tracks.find(t => t.trackId === 'later')!.credits.map(c => c.endFrame)]).toEqual([70, [80]]);
  });
});
