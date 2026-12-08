import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applySequenceCommand } from './commands';
import { clipEnd, type SequenceDocument } from './model';
import { rational as r } from './time';
import { parseSequence, serializeSequence, validateSequenceDocument } from './validate';
import { F0, sample, scopedCut } from './rippleScope.fixture';
import { parseSequence as v1Parse, serializeSequence as v1Serialize } from './__fixtures__/ownership-v1-reader/reader.mjs';
import { parseSequence as schema2Parse } from './__fixtures__/stage3d-old-reader/reader.mjs';
import {completionTracks} from './rippleOwnership.testView';
import {
  ownershipInput, ownershipCut, ownershipMoved, signedOwnershipInput, historicalZeroMainInput,
  CLOCK_ORACLE, CANONICAL_EMPTY_ORACLE, ZERO_MAIN_ORACLE,
  CLOCK_CONTRAST_ORACLE, CUT_COMPLETION_WIRE,
} from './rippleOwnershipV2.fixture';

const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const music = (d: SequenceDocument) => d.clips.find(c => c.id === 'music');
const on = (d: SequenceDocument, track: string) => d.clips.filter(c => c.trackId === track);
function roundtrip(d: SequenceDocument) {
  validateSequenceDocument(d);
  const bytes = serializeSequence(d);
  expect(serializeSequence(parseSequence(bytes))).toBe(bytes);
  if(d.rippleCompletion?.version===2)expect(()=>v1Parse(bytes)).toThrow();
  else expect(v1Serialize(v1Parse(bytes))).toBe(bytes);
  return bytes;
}

const historical=(name:string)=>parseSequence(readFileSync(new URL(`./__fixtures__/ownership-v1-documents/${name}.json`,import.meta.url),'utf8'));

describe('O4 production activation and frozen legitimate v1 compatibility', () => {
  it('pins the actual schema3 reader, script, and all input hash records', async () => {
    const folder = new URL('./__fixtures__/ownership-v1-reader/', import.meta.url);
    const manifest = JSON.parse(await readFile(new URL('manifest.json', folder), 'utf8'));
    expect(manifest.baselineSHA).toBe('6a0fd5133537faf5f8940908a648499625e1fbe0');
    expect(manifest.options.entryPoint).toBe('src/core/sequence/validate.ts');
    expect(Object.keys(manifest.inputs)).toContain('src/core/sequence/rippleCompletion.ts');
    expect(Object.keys(manifest.inputs)).toContain('src/core/sequence/cutArchive.ts');
    expect(Object.keys(manifest.inputs)).toContain('src/core/sequence/validate.ts');
    for (const digest of Object.values(manifest.inputs)) expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(hash(await readFile(new URL(manifest.output.file, folder)))).toBe(manifest.output.sha256);
    expect(hash(await readFile(new URL(manifest.regenerationScript.file, folder)))).toBe(manifest.regenerationScript.sha256);
    const older = new URL('./__fixtures__/stage3d-old-reader/', import.meta.url);
    const oldManifest = JSON.parse(await readFile(new URL('manifest.json', older), 'utf8'));
    expect(oldManifest.baselineSHA).toBe('2b080d07375c3ecbd4c802995ddba276b3e0e43f');
    expect(hash(await readFile(new URL(oldManifest.output.file, older)))).toBe(oldManifest.output.sha256);
    expect(hash(await readFile(new URL(oldManifest.regenerationScript.file, older)))).toBe(oldManifest.regenerationScript.sha256);
  });
  it('accepts schema2 and legal completion1/scope1 through the real frozen parser', () => {
    const old = ownershipInput(), oldBytes = roundtrip(old);
    expect(old.schemaVersion).toBe(2);
    expect(serializeSequence(schema2Parse(oldBytes) as SequenceDocument)).toBe(oldBytes);
    const d = historical('cut');
    expect(d.schemaVersion).toBe(3);
    expect(d.rippleCompletion?.version).toBe(1);
    expect(d.cutArchive!.entries[0]!.rippleScope?.version).toBe(1);
    roundtrip(d);
    expect(() => schema2Parse(serializeSequence(d))).toThrow();
    const noArchive = structuredClone(d); delete noArchive.cutArchive;
    roundtrip(noArchive);
    expect(() => schema2Parse(serializeSequence(noArchive))).toThrow();
  });
  it('rejects completion2 and scope2 in the actual completion1 reader', () => {
    const d = historical('cut');
    const root = JSON.parse(serializeSequence(d));
    root.rippleCompletion = CUT_COMPLETION_WIRE;
    expect(() => v1Parse(JSON.stringify(root))).toThrow();
    // Only version changes here, isolating the scope1 reader boundary from root2.
    const scope = JSON.parse(serializeSequence(d));
    scope.cutArchive.entries[0].rippleScope.version = 2;
    expect(() => v1Parse(JSON.stringify(scope))).toThrow();
    expect(() => parseSequence(JSON.stringify(root))).not.toThrow();
    expect(() => parseSequence(JSON.stringify(scope))).toThrow();
    roundtrip(d);
  });
  it('real scoped cut uses original source/effect times and keeps inputs/BGM unmutated', () => {
    const before = ownershipInput(), bytes = roundtrip(before), after = scopedCut(before, 30, 60, ['bgm']);
    expect(serializeSequence(before)).toBe(bytes);
    expect(music(after)).toEqual(music(before));
    expect({version:after.rippleCompletion!.version,reference:after.rippleCompletion!.reference,tracks:completionTracks(after)}).toEqual({ version: 2, reference: { trackId: 'v', endFrame: 90, speedAxis: 'main-offset' }, tracks: [
      { trackId: 'v', endFrame: 90, speedAxis: 'main-offset' },
      { trackId: 'a', endFrame: 90, speedAxis: 'main-offset' },
      { trackId: 'bgm', endFrame: 20, speedAxis: 'fixed' },
    ] });
    expect(after.sequenceEndFrame).toBe(90);
    for (const track of ['v', 'a']) for (let f = 0; f < 90; f++) {
      expect(sample(after, track, f)).toEqual(sample(before, track, f < 30 ? f : f + 30));
    }
    roundtrip(after);
  });
  it.each(['whole', 'right'] as const)('%s move obtains independent audio from the real command, never numeric role replacement', which => {
    const before = ownershipCut(), bytes = roundtrip(before), moved = ownershipMoved(which, before);
    expect(serializeSequence(before)).toBe(bytes);
    expect(music(moved)).toEqual(music(before));
    // linked:false deliberately releases the AV links; media/effect/source stay intact.
    const withoutLink = (d: SequenceDocument) => on(d, 'v').map(c => { const copy = structuredClone(c); delete copy.linkGroupId; return copy; });
    expect(withoutLink(moved)).toEqual(withoutLink(before));
    const independent = on(moved, 'a').filter(c => c.speed?.kind === 'independent-audio');
    expect(independent).toHaveLength(which === 'whole' ? 2 : 1);
    expect(on(moved, 'a').filter(c => c.speed?.kind === 'main-audio')).toHaveLength(which === 'whole' ? 0 : 1);
    for (let f = which === 'whole' ? 0 : 30; f < 90; f++) {
      expect(sample(moved, 'a', f + 30)).toEqual(sample(before, 'a', f));
    }
    expect(Math.max(...on(moved, 'a').map(clipEnd))).toBe(120);
    expect(moved.sequenceEndFrame).toBe(120);
    roundtrip(moved);
  });
  it.each(['whole', 'right'] as const)('records the unfixed v1 %s counterexample separately from v2 support', which => {
    const before = historical(`moved-${which}`), bytes = roundtrip(before);
    const fast = applySequenceCommand(before, { type: 'set-native-global-speed', rate: r(2) });
    const slow = applySequenceCommand(before, { type: 'set-native-global-speed', rate: r(1, 2) });
    expect(completionTracks(fast).find(t => t.trackId === 'a')).toEqual({ trackId: 'a', endFrame: 75, speedAxis: 'main-offset' });
    expect(fast.rippleCompletion?.reference.endFrame).toBe(45);
    expect(fast.sequenceEndFrame).toBe(75); // Actual BUG: should be 120.
    expect(completionTracks(slow).find(t => t.trackId === 'a')).toEqual({ trackId: 'a', endFrame: 210, speedAxis: 'main-offset' });
    expect(slow.rippleCompletion?.reference.endFrame).toBe(180);
    expect(slow.sequenceEndFrame).toBe(210); // Actual BUG: should be 180.
    for (const after of [fast, slow]) {
      expect(music(after)).toEqual(music(before));
      for (const c of on(before, 'a').filter(c => c.speed?.kind === 'independent-audio')) {
        expect(after.clips.find(x => x.id === c.id)).toEqual(c);
        for (let f = c.startFrame; f < clipEnd(c); f++) {
          expect(sample(after, 'a', f)).toEqual(sample(before, 'a', f));
        }
      }
      roundtrip(after);
    }
    expect(serializeSequence(before)).toBe(bytes);
  });
  it.each([90, 94] as const)('signed/own contrast is generated by legal commands (%i)', initialEnd => {
    const before = signedOwnershipInput(initialEnd), bytes = roundtrip(before);
    expect(before.sequenceEndFrame).toBe(10);
    expect(before.insertOwnSpeed?.endFloor).toBe(initialEnd - 94);
    if (initialEnd === 90) expect(() => applySequenceCommand(before, { type: 'delete', clipIds: ['iv'], linked: true })).toThrow(/完成尺が負/);
    else expect(applySequenceCommand(before, { type: 'delete', clipIds: ['iv'], linked: true }).sequenceEndFrame).toBe(0);
    expect(serializeSequence(before)).toBe(bytes);
  });
  it.each([false, true])('legal historical tiny-main input has a positive actual main before cut (gap=%s)', gap => {
    const before = historicalZeroMainInput(gap), bytes = roundtrip(before);
    expect(before.clips.find(c => c.id === 'v1')!.durationFrames).toBe(1);
    expect(before.clips.find(c => c.id === 'v1')!.speed?.kind).toBe('main');
    // Fixed protected20 supports signed ordinary floors after the global mainEnd delta.
    const cut = scopedCut(before, 0, gap ? 80 : 60, ['protected-support']);
    roundtrip(cut);
    const entry = cut.cutArchive!.entries[0]!;
    expect(entry.clips.some(c => c.speed?.kind === 'main' && c.durationFrames === 1)).toBe(true);
    // Only the sufficiently long outside main remains live: global4 itself is legal.
    const changed = applySequenceCommand(cut, { type: 'set-native-global-speed', rate: r(4) });
    expect(changed.clips.find(c => c.id === 'support')).toEqual(before.clips.find(c => c.id === 'support'));
    expect(changed.clips.filter(c => c.speed?.kind === 'main').every(c => c.durationFrames > 0)).toBe(true);
    roundtrip(changed);
    expect(serializeSequence(before)).toBe(bytes);
    // Historical point evaluation and restore publication are O3/O4, not claimed here.
  });
  it('retains schema2 all-track cut/restore behavior without ownership metadata', () => {
    const before = F0(), bytes = roundtrip(before);
    const cut = applySequenceCommand(before, { type: 'ripple-delete', startFrame: 30, endFrame: 60 });
    const restored = applySequenceCommand(cut, { type: 'restore-cut', entryId: cut.cutArchive!.entries[0]!.id });
    expect(restored.schemaVersion).toBe(2);
    expect(restored.rippleCompletion).toBeUndefined();
    for (const track of before.tracks) for (let f = 0; f < 120; f++) expect(sample(restored, track.id, f)).toEqual(sample(before, track.id, f));
    expect(serializeSequence(before)).toBe(bytes); roundtrip(restored);
  });
});

describe('O4 actual known ownership role and speed acceptance', () => {
  // Observed RED as normal it: E=75 vs120 and E=210 vs180, both whole/mixed.
  it.each([
    ['whole', 2, 1, 120], ['whole', 1, 2, 180],
    ['right', 2, 1, 120], ['right', 1, 2, 180],
  ] as const)('I-2 %s global %i/%i must keep correct owned completion E=%i', (which, num, den, end) => {
    const before = ownershipMoved(which), bytes = serializeSequence(before);
    const after = applySequenceCommand(before, { type: 'set-native-global-speed', rate: r(num, den) });
    validateSequenceDocument(after);
    expect(serializeSequence(before)).toBe(bytes);
    expect(after.sequenceEndFrame).toBe(end);
    // Future activation must satisfy actual owned state, not only an E hidden by reference.
    // This is an observation of persisted fields, not a v2 update implementation.
    const wire = JSON.parse(serializeSequence(after)).rippleCompletion;
    expect(wire.version).toBe(2);
    const audio = wire.tracks.find((row: { trackId: string }) => row.trackId === 'a');
    const rows = audio.credits.map((credit: { id: string; endFrame: number; speedAxis: string; owner: { kind: string; ownerId: string } }) => {
      expect(credit.owner.kind).toBe('known');
      const owner = wire.owners.find((row: { id: string }) => row.id === credit.owner.ownerId);
      expect(owner.opaqueGroups).toEqual([]);
      return { binding: owner.binding, axis: credit.speedAxis, floor: credit.endFrame };
    });
    const right=before.clips.find(c=>c.trackId==='a'&&c.speed?.source.sourceStart.num===2&&c.speed.source.sourceStart.den===1)!;
    expect(right).toBeDefined();
    expect(rows).toEqual(expect.arrayContaining([
      { binding: { kind: 'clip', clipId: 'a1' }, axis: which === 'whole' ? 'fixed' : 'main-offset', floor: which === 'whole' ? 60 : den === 1 ? -15 : 120 },
      { binding: { kind: 'clip', clipId: right.id }, axis: 'fixed', floor: 120 },
      { binding: { kind: 'history' }, axis: 'main-offset', floor: den === 1 ? -15 : 120 },
    ]));
    expect(rows).toHaveLength(3); // no duplicated old aggregate main credit/history
    expect(wire.reference.endFrame).toBe(den === 1 ? 45 : 180);
    expect(wire.opaqueGroups).toEqual([]);
  });
});

describe('O0 independent literal oracle integrity only — v2 codec/update/archive remain pending', () => {
  it('checks the fixed clock endpoint arithmetic without invoking a future evaluator', () => {
    for (const row of CLOCK_ORACLE) {
      expect(row.q2[1] - row.q2[0]).toBe(row.q2[2]);
      expect(row.half[1] - row.half[0]).toBe(row.half[2]);
    }
    expect(CANONICAL_EMPTY_ORACLE[1].q2 + CANONICAL_EMPTY_ORACLE[2].q2 + CANONICAL_EMPTY_ORACLE[3].q2).toBe(45);
    expect(CANONICAL_EMPTY_ORACLE[1].half + CANONICAL_EMPTY_ORACLE[2].half + CANONICAL_EMPTY_ORACLE[3].half).toBe(90);
    expect(CANONICAL_EMPTY_ORACLE[1].fixed + CANONICAL_EMPTY_ORACLE[2].fixed + CANONICAL_EMPTY_ORACLE[3].fixed).toBe(60);
    for (const row of ZERO_MAIN_ORACLE) expect(row.points[1] - row.points[0]).toBe(row.canonical);
    for (const row of CLOCK_CONTRAST_ORACLE) expect(row.points[1] - row.points[0]).toBe(row.Kp);
  });
});
