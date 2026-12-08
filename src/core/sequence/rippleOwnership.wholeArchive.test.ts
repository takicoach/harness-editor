import { describe, expect, it } from 'vitest';
import { applySequenceCommand as apply } from './commands';
import type { SequenceDocument } from './model';
import { ownershipCut, ownershipInput } from './rippleOwnershipV2.fixture';
import { parseSequence as frozenReader } from './__fixtures__/stage3d-old-reader/reader.mjs';
import { parseSequence, serializeSequence, validateSequenceDocument } from './validate';
import { rational } from './time';
import { F0, F5, scopedCut } from './rippleScope.fixture';
import { previewCutRestoration } from './commands';
import { readFileSync } from 'node:fs';

const reload = (d: SequenceDocument) => parseSequence(serializeSequence(d));
function oldReader(bytes: string) {
  const d = frozenReader(bytes);
  validateSequenceDocument(d);
  return d;
}
function completion(d: SequenceDocument) {
  const root = d.rippleCompletion;
  if (root?.version !== 2) throw new Error('ownership completion missing');
  return root;
}
function owner(d: SequenceDocument, clipId: string) {
  return completion(d).owners.find(o => o.binding.kind === 'clip' && o.binding.clipId === clipId)!;
}
function credits(d: SequenceDocument, clipId: string) {
  const id = owner(d, clipId).id;
  return completion(d).tracks.flatMap(t => t.credits)
    .filter(c => c.owner.kind === 'known' && c.owner.ownerId === id)
    .map(c => [c.speedAxis, c.endFrame]);
}
function legacySeed(input = ownershipInput(), startFrame = 30, endFrame = 60) {
  const old = oldReader(serializeSequence(apply(input, { type: 'ripple-delete', startFrame, endFrame })));
  return reload(apply(old, { type: 'ripple-delete', startFrame: 40, endFrame: 50, preserveTrackIds: ['bgm'] }));
}
function entityIds(d: SequenceDocument) {
  const root = completion(d);
  return [...root.opaqueGroups.map(g => g.id), ...root.owners.map(o => o.id), ...root.tracks.flatMap(t => t.credits.map(c => c.id)),
    ...(d.cutArchive?.entries ?? []).flatMap(e => e.rippleScope?.version === 2 ? [
      ...e.rippleScope.owners.map(o => o.id), ...e.rippleScope.completion.flatMap(t => t.credits.map(c => c.id)), ...e.rippleScope.clocks.map(c => c.id),
    ] : [])];
}
function emptyOwnership() {
  let d = scopedCut(F0(), 30, 60, ['bgm']);
  d = apply(d, { type: 'delete', clipIds: d.clips.map(c => c.id), linked: false });
  for (const t of [...d.tracks]) d = apply(d, { type: 'remove-track', trackId: t.id });
  expect([d.tracks, d.sequenceEndFrame, completion(d).reference]).toEqual([[], 90, { endFrame: 90, speedAxis: 'fixed' }]);
  return reload(d);
}
function addLaterAudio(d: SequenceDocument) {
  d = apply(d, { type: 'add-track', track: { id: 'later', kind: 'audio', name: '後追加段', enabled: true } });
  const clip = structuredClone(F0().clips.find(c => c.id === 'music')!);
  clip.id = 'later-audio'; clip.trackId = 'later'; clip.startFrame = 60; clip.durationFrames = 10;
  return reload(apply(d, { type: 'insert', clips: [clip] }));
}

describe('O6 全段カットの所有情報', () => {
  it('追加RED 空段reference90の全段cutは所有scope2のままE80を保存しE90へ戻す', () => {
    const base = emptyOwnership(), bytes = serializeSequence(base);
    const cut = reload(apply(base, { type: 'ripple-delete', startFrame: 40, endFrame: 50 }));
    expect(cut.sequenceEndFrame).toBe(80);
    const entry = cut.cutArchive!.entries.at(-1)!;
    expect(entry).toMatchObject({ tracks: [], clips: [], trackBoundaries: [], boundary: { hintFrame: 40, references: [] }, rippleScope: { version: 2, restorePolicy: 'all-live', trackIds: [], referenceParticipates: true, reference: { floorFrames: 10 }, owners: [], completion: [], clocks: [] } });
    const restored = reload(apply(cut, { type: 'restore-cut', entryId: entry.id }));
    expect(restored.sequenceEndFrame).toBe(90);
    expect(completion(restored)).toEqual(completion(base));
    expect(serializeSequence(base)).toBe(bytes);
  });

  it.each([false, true])('追加RED 新規全段は後追加段も押し、既存省略scope2は保持する（whole=%s）', whole => {
    let cut = apply(ownershipCut(), { type: 'ripple-delete', startFrame: 40, endFrame: 50, ...(whole ? {} : { preserveTrackIds: ['bgm'] }) });
    const entry = cut.cutArchive!.entries.at(-1)!;
    cut = addLaterAudio(cut);
    const priorOwner = structuredClone(owner(cut, 'later-audio'));
    const priorCredit = completion(cut).tracks.find(t => t.trackId === 'later')!.credits[0]!;
    const restored = reload(apply(cut, { type: 'restore-cut', entryId: entry.id }));
    const clip = restored.clips.find(c => c.id === 'later-audio')!;
    expect([clip.startFrame, clip.startFrame + clip.durationFrames]).toEqual(whole ? [70, 80] : [60, 70]);
    expect(owner(restored, clip.id)).toEqual(priorOwner);
    expect(completion(restored).tracks.find(t => t.trackId === 'later')!.credits).toEqual([{ ...priorCredit, endFrame: whole ? 80 : 70 }]);
    expect(entry.rippleScope).toMatchObject(whole ? { restorePolicy: 'all-live' } : { version: 2 });
    if (!whole) expect(entry.rippleScope).not.toHaveProperty('restorePolicy');
  });

  it('追加RED 同じ保存段でも既存省略scope2と新全段を同じbandへ統合しない', () => {
    let d = apply(ownershipCut(), { type: 'ripple-delete', startFrame: 40, endFrame: 50 });
    const old = d.cutArchive!.entries.at(-1)!;
    // Emulate an existing unmarked scope2 without altering the frozen reader.
    Reflect.deleteProperty(old.rippleScope!, 'restorePolicy');
    d = reload(apply(reload(d), { type: 'ripple-delete', startFrame: 35, endFrame: 45 }));
    expect(d.cutArchive!.groups ?? []).toEqual([]);
    const latest = d.cutArchive!.entries.at(-1)!;
    expect(latest.rippleScope).toMatchObject({ restorePolicy: 'all-live' });
    d.cutArchive!.groups = [{ id: 'mixed-policy', entryIds: [old.id, latest.id] }];
    expect(() => parseSequence(JSON.stringify(d))).toThrow();
  });
  it.each([false, true])('I-1 全段と保護指定の両方で復元音声の末尾を独立化後も保持する（保護=%s）', scoped => {
    const base = ownershipCut(), before = serializeSequence(base);
    const cut = apply(base, { type: 'ripple-delete', startFrame: 40, endFrame: 50, ...(scoped ? { preserveTrackIds: ['bgm'] } : {}) });
    const entry = cut.cutArchive!.entries.at(-1)!;
    const restored = apply(reload(cut), { type: 'restore-cut', entryId: entry.id });
    const audio = restored.clips.find(c => c.trackId === 'a' && c.startFrame === 40)!;
    const trimmed = apply(restored, { type: 'trim', clipId: audio.id, edge: 'start', frame: 41, linked: false });
    const deleted = apply(trimmed, { type: 'delete', clipIds: trimmed.clips.filter(c => c.trackId === 'a' && c.id !== audio.id).map(c => c.id), linked: false });
    const result = reload(apply(deleted, { type: 'set-native-global-speed', rate: rational(2) }));
    const final = result.clips.find(c => c.id === audio.id)!;
    expect(serializeSequence(base)).toBe(before);
    validateSequenceDocument(result);
    expect([final.startFrame, final.startFrame + final.durationFrames, final.speed?.kind]).toEqual([41, 50, 'independent-audio']);
    expect.soft(entry.rippleScope?.version).toBe(2);
    expect.soft(credits(restored, audio.id)).toEqual([['main-offset', 50]]);
    expect.soft(credits(result, audio.id)).toEqual([['fixed', 50]]);
    expect.soft(result.sequenceEndFrame).toBe(50);
  });

  it('I-2 凍結schema2 readerが受理する旧全段の正寄与は不明所有として復元し役割変更を拒否する', () => {
    const legacy = oldReader(serializeSequence(apply(ownershipInput(), { type: 'ripple-delete', startFrame: 30, endFrame: 60 })));
    expect(legacy.schemaVersion).toBe(2);
    const entry = legacy.cutArchive!.entries[0]!;
    expect([entry.rippleScope, entry.completionFloorFrames]).toEqual([undefined, 30]);
    const seeded = reload(apply(legacy, { type: 'ripple-delete', startFrame: 40, endFrame: 50, preserveTrackIds: ['bgm'] }));
    const before = serializeSequence(seeded);
    const restored = reload(apply(seeded, { type: 'restore-cut', entryId: entry.id }));
    const added = restored.clips.filter(c => !seeded.clips.some(old => old.id === c.id));
    const root = completion(restored);
    expect.soft(root.opaqueGroups).toHaveLength(2);
    for (const trackId of ['v', 'a']) {
      const opaque = root.tracks.find(t => t.trackId === trackId)!.credits.find(c => c.owner.kind === 'opaque');
      const groupId = opaque?.owner.kind === 'opaque' ? opaque.owner.groupId : undefined;
      const group = root.opaqueGroups.find(g => g.id === groupId);
      expect.soft(group).toBeDefined();
      if (!group) continue;
      expect(root.tracks.find(t => t.trackId === trackId)!.credits).toContainEqual(expect.objectContaining({ owner: { kind: 'opaque', groupId: group.id }, endFrame: 60, speedAxis: 'main-offset' }));
      expect(root.owners).toContainEqual(expect.objectContaining({ binding: { kind: 'history' }, opaqueGroups: [group.id] }));
      for (const clip of added.filter(c => c.trackId === trackId)) expect(owner(restored, clip.id).opaqueGroups).toEqual([group.id]);
      for (const clip of seeded.clips.filter(c => restored.clips.some(c2 => c2.id === c.id))) expect(owner(restored, clip.id).opaqueGroups).not.toContain(group.id);
    }
    const audio = added.find(c => c.trackId === 'a')!;
    const restoredBytes = serializeSequence(restored);
    expect.soft(() => apply(restored, { type: 'trim', clipId: audio.id, edge: 'start', frame: audio.startFrame + 1, linked: false })).toThrow(expect.objectContaining({ code: 'COMPLETION_OWNERSHIP_UNKNOWN' }));
    expect(serializeSequence(restored)).toBe(restoredBytes);
    expect(serializeSequence(seeded)).toBe(before);
  });

  it('保護指定なしと空配列は同じscope2を保存し、全段と基準時計・境界を含める', () => {
    const base = ownershipCut();
    const command = { type: 'ripple-delete' as const, startFrame: 40, endFrame: 50 };
    const absent = apply(base, command), empty = apply(base, { ...command, preserveTrackIds: [] });
    expect(serializeSequence(absent)).toBe(serializeSequence(empty));
    const entry = absent.cutArchive!.entries.at(-1)!, scope = entry.rippleScope!;
    expect(scope.trackIds).toEqual(base.tracks.map(t => t.id));
    expect(entry.trackBoundaries!.map(t => t.trackId)).toEqual(scope.trackIds);
    expect(scope.referenceParticipates).toBe(true);
    if (scope.version !== 2) throw new Error('scope2 missing');
    expect(scope.canonicalProjection.kind).toBe('main-clock');
    expect(scope.clocks).toHaveLength(1);
    const ids = entityIds(absent);
    expect(new Set(ids).size).toBe(ids.length);
    expect(scope.owners.every(o => !completion(base).owners.some(old => old.id === o.id))).toBe(true);
    reload(absent);
  });

  it.each(['silence', 'trim-close'] as const)('%s の実際の全段保存も既知ownerと時計を保持する', producer => {
    // Closing trims intentionally reject registered-speed clips; use the real
    // unregistered whole-cut caller for that contract, not a fabricated command.
    const base = producer === 'silence' ? ownershipCut() : scopedCut(F0(), 30, 60, ['bgm']);
    const clip = base.clips.find(c => c.trackId === 'v' && c.startFrame === 30)!;
    const next = apply(base, producer === 'silence'
      ? { type: 'apply-silence-cut', ranges: [{ startFrame: 40, endFrame: 50 }, { startFrame: 60, endFrame: 70 }] }
      : { type: 'trim', clipId: clip.id, edge: 'end', frame: 80, linked: true, ripple: true });
    const newEntries = next.cutArchive!.entries.filter(e => !base.cutArchive!.entries.some(old => old.id === e.id));
    expect(newEntries).toHaveLength(producer === 'silence' ? 2 : 1);
    for (const e of newEntries) {
      expect(e.rippleScope?.version).toBe(2);
      expect(e.rippleScope?.trackIds).toEqual(base.tracks.map(t => t.id));
      expect(e.rippleScope?.referenceParticipates).toBe(true);
    }
    let restored = reload(next);
    for (const e of newEntries) restored = reload(apply(restored, { type: 'restore-cut', entryId: e.id }));
    expect(restored.sequenceEndFrame).toBe(producer === 'silence' ? 90 : 120);
    expect(completion(restored).opaqueGroups).toEqual([]);
  });

  it.each([false, true])('新規全段の隣接帯と中間復元は所有IDを再利用せず残片を戻せる（逆順=%s）', reverse => {
    let d = apply(ownershipCut(), { type: 'ripple-delete', startFrame: 40, endFrame: 50 });
    d = apply(d, { type: 'ripple-delete', startFrame: 35, endFrame: 45 });
    expect(d.cutArchive!.groups).toHaveLength(1);
    expect(d.cutArchive!.groups![0]!.entryIds).toHaveLength(3);
    const target = d.cutArchive!.entries.find(e => e.origin.startFrame === 40 && e.durationFrames === 10)!;
    const beforeIds = new Set(entityIds(d));
    d = reload(apply(d, { type: 'restore-cut', entryId: target.id, range: { startFrame: 2, endFrame: 8 } }));
    const all = entityIds(d);
    expect(new Set(all).size).toBe(all.length);
    for (const c of d.clips.filter(c => c.startFrame === 35 && c.durationFrames === 6)) expect(beforeIds.has(owner(d, c.id).id)).toBe(false);
    const remaining = d.cutArchive!.entries.filter(e => e.rippleScope?.trackIds.length === d.tracks.length).map(e => e.id);
    if (reverse) remaining.reverse();
    for (const entryId of remaining) d = reload(apply(d, { type: 'restore-cut', entryId }));
    expect(d.sequenceEndFrame).toBe(90);
    expect(completion(d).opaqueGroups).toEqual([]);
  });

  it.each([[1, 1, 30, 10], [2, 1, 15, 5], [1, 2, 60, 20]] as const)('旧全段の保存Kは速度%i/%iで全体%i・部分%iへ投影し残片ごとにfreshな不明所有を作る', (num, den, full, partial) => {
    const seeded = legacySeed();
    const fast = reload(apply(seeded, { type: 'set-native-global-speed', rate: rational(num, den) }));
    const entry = fast.cutArchive!.entries.find(e => !e.rippleScope)!;
    expect(previewCutRestoration(fast, entry.id).durationFrames).toBe(full);
    expect(previewCutRestoration(fast, entry.id, { startFrame: 10, endFrame: 20 }).durationFrames).toBe(partial);
    for (const range of [undefined, { startFrame: 10, endFrame: 20 }]) {
      let restored = reload(apply(fast, { type: 'restore-cut', entryId: entry.id, ...(range ? { range } : {}) }));
      const groups = completion(restored).opaqueGroups.map(g => g.id);
      expect(groups).toHaveLength(2);
      for (const trackId of ['v', 'a']) {
        const opaque = completion(restored).tracks.find(t => t.trackId === trackId)!.credits.filter(c => c.owner.kind === 'opaque');
        expect(opaque.map(c => [c.speedAxis, c.endFrame])).toEqual([['main-offset', full + (range ? partial : full)]]);
      }
      if (range) {
        const remnants = restored.cutArchive!.entries.filter(e => !e.rippleScope).reverse();
        expect(remnants.map(e => e.completionFloorFrames)).toEqual([10, 10]);
        for (const remnant of remnants) restored = reload(apply(restored, { type: 'restore-cut', entryId: remnant.id }));
        expect(completion(restored).opaqueGroups).toHaveLength(6);
        expect(groups.every(g => completion(restored).opaqueGroups.some(row => row.id === g))).toBe(true);
      }
      const ids = entityIds(restored);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it('旧全段の固定・own・空段を区別し、基準寄与を全段へ複製しない', () => {
    const seeded = legacySeed(F5());
    const entry = seeded.cutArchive!.entries.find(e => !e.rippleScope)!;
    const restored = reload(apply(seeded, { type: 'restore-cut', entryId: entry.id }));
    const root = completion(restored);
    expect(root.opaqueGroups).toHaveLength(4);
    expect(root.tracks.find(t => t.trackId === 'own')?.credits ?? []).toEqual([]);
    const own = restored.clips.filter(c => c.trackId === 'own' && !seeded.clips.some(old => old.id === c.id));
    expect(own.length).toBeGreaterThan(0);
    for (const c of own) expect(owner(restored, c.id).opaqueGroups).toEqual([]);
    expect(root.tracks.find(t => t.trackId === 'bgm')!.credits.filter(c => c.owner.kind === 'opaque').map(c => [c.speedAxis, c.endFrame])).toEqual([['fixed', 60]]);
  });

  it('旧全段K0のownだけを戻してもgroup・credit・通常基準を作らない', () => {
    const seeded = legacySeed(F5(), 120, 140);
    const entry = seeded.cutArchive!.entries.find(e => !e.rippleScope)!;
    expect(entry.completionFloorFrames).toBe(0);
    const before = completion(seeded);
    const restored = reload(apply(seeded, { type: 'restore-cut', entryId: entry.id, atFrame: 120 }));
    expect(completion(restored).opaqueGroups).toEqual([]);
    expect(completion(restored).tracks).toEqual(before.tracks);
    expect(completion(restored).reference).toEqual(before.reference);
    expect(restored.clips.some(c => c.insertOwnSpeed && !seeded.clips.some(old => old.id === c.id))).toBe(true);
  });

  it('scope1は保存済みの段別Kを使い、全段の推定規則で上書きしない', () => {
    const input = parseSequence(readFileSync(new URL('./__fixtures__/ownership-v1-documents/cut.json', import.meta.url), 'utf8'));
    const entry = input.cutArchive!.entries[0]!;
    if (entry.rippleScope?.version !== 1) throw new Error('scope1 missing');
    entry.rippleScope.completion.find(t => t.trackId === 'a')!.floorFrames = 5;
    const restored = reload(apply(reload(input), { type: 'restore-cut', entryId: entry.id }));
    const opaque = completion(restored).tracks.find(t => t.trackId === 'a')!.credits.filter(c => c.owner.kind === 'opaque');
    expect(opaque.some(c => c.endFrame === 35)).toBe(true);
    expect(opaque.some(c => c.endFrame === 60)).toBe(false);
  });

  it('旧保存段から復元先段へ対応を移し、残片も同じ段の素材だけを不明所有にする', () => {
    let d = apply(ownershipInput(), { type: 'ripple-delete', startFrame: 30, endFrame: 60 });
    const saved = d.cutArchive!.entries[0]!;
    saved.tracks.find(t => t.id === 'a')!.id = 'saved-a';
    for (const c of saved.clips.filter(c => c.trackId === 'a')) c.trackId = 'saved-a';
    const binding = saved.trackBoundaries!.find(t => t.trackId === 'a')!;
    binding.trackId = 'saved-a'; binding.destinationTrackId = 'a';
    d = oldReader(serializeSequence(d));
    d = reload(apply(d, { type: 'ripple-delete', startFrame: 40, endFrame: 50, preserveTrackIds: ['bgm'] }));
    const oldAudio = d.clips.filter(c => c.trackId === 'a').map(c => c.id);
    d = reload(apply(d, { type: 'restore-cut', entryId: saved.id, range: { startFrame: 10, endFrame: 20 } }));
    expect(completion(d).tracks.some(t => t.trackId === 'saved-a')).toBe(false);
    const opaque = completion(d).tracks.find(t => t.trackId === 'a')!.credits.find(c => c.owner.kind === 'opaque')!;
    expect(opaque.endFrame).toBe(40);
    if (opaque.owner.kind !== 'opaque') throw new Error('opaque credit missing');
    const group = opaque.owner.groupId;
    for (const c of d.clips.filter(c => c.trackId === 'a')) expect(owner(d, c.id).opaqueGroups).toEqual(oldAudio.includes(c.id) ? [] : [group]);
    const remnants = d.cutArchive!.entries.filter(e => !e.rippleScope);
    expect(remnants).toHaveLength(2);
    for (const e of remnants) {
      expect(e.trackBoundaries).toContainEqual(expect.objectContaining({ trackId: 'saved-a', destinationTrackId: 'a' }));
      d = reload(apply(d, { type: 'restore-cut', entryId: e.id }));
    }
    expect(completion(d).tracks.some(t => t.trackId === 'saved-a')).toBe(false);
  });

  it('旧段の正Kより後だけを戻すKp0は、基準Kpが正でも空段へgroupを作らない', () => {
    let input = ownershipInput();
    const fixed = structuredClone(input.clips.find(c => c.id === 'music')!);
    fixed.id = 'short-fixed'; fixed.trackId = 'short'; fixed.startFrame = 30; fixed.durationFrames = 5;
    input = apply(input, { type: 'add-track', track: { id: 'short', kind: 'audio', name: '短い固定音', enabled: true } });
    input = apply(input, { type: 'insert', clips: [fixed] });
    const seeded = legacySeed(input), entry = seeded.cutArchive!.entries.find(e => !e.rippleScope)!;
    const restored = reload(apply(seeded, { type: 'restore-cut', entryId: entry.id, range: { startFrame: 10, endFrame: 20 } }));
    expect(completion(restored).opaqueGroups).toHaveLength(2);
    expect(completion(restored).tracks.find(t => t.trackId === 'short')?.credits.some(c => c.owner.kind === 'opaque') ?? false).toBe(false);
    expect(completion(restored).reference.endFrame).toBe(90);
  });

  it('旧全段復元は保存後に追加された段の既存creditも押し出すが不明候補を付けない', () => {
    let d = legacySeed();
    d = apply(d, { type: 'add-track', track: { id: 'later', kind: 'audio', name: '後で追加', enabled: true } });
    const clip = structuredClone(d.clips.find(c => c.id === 'music')!);
    clip.id = 'later-audio'; clip.trackId = 'later'; clip.startFrame = 60; clip.durationFrames = 10;
    d = apply(d, { type: 'insert', clips: [clip] });
    expect(credits(d, clip.id)).toEqual([['fixed', 70]]);
    const entry = d.cutArchive!.entries.find(e => !e.rippleScope)!;
    const restored = reload(apply(d, { type: 'restore-cut', entryId: entry.id }));
    expect(restored.clips.find(c => c.id === clip.id)!.startFrame).toBe(90);
    expect(credits(restored, clip.id)).toEqual([['fixed', 100]]);
    expect(owner(restored, clip.id).opaqueGroups).toEqual([]);
  });

  it.each([[2, 1, 5, 45], [1, 2, 20, 180]] as const)('新規全段scope2は現在速度%i/%iで保存時計から%iフレームを戻す', (num, den, duration, end) => {
    const cut = apply(ownershipCut(), { type: 'ripple-delete', startFrame: 40, endFrame: 50 });
    const fast = reload(apply(cut, { type: 'set-native-global-speed', rate: rational(num, den) }));
    const entry = fast.cutArchive!.entries.at(-1)!;
    expect(previewCutRestoration(fast, entry.id).durationFrames).toBe(duration);
    const restored = reload(apply(fast, { type: 'restore-cut', entryId: entry.id }));
    expect(restored.sequenceEndFrame).toBe(end);
    expect(completion(restored).opaqueGroups).toEqual([]);
    const added = restored.clips.filter(c => c.trackId === 'a' && !fast.clips.some(old => old.id === c.id));
    expect(added).toHaveLength(1);
    expect(credits(restored, added[0]!.id)).toEqual([['main-offset', 5 * duration]]);
  });

  it('schema2全段は旧reader互換を保ち、no-op・失敗・保存読込ではmetadataを追加しない', () => {
    const input = ownershipInput(), bytes = serializeSequence(input);
    expect(serializeSequence(reload(input))).toBe(bytes);
    expect(serializeSequence(apply(input, { type: 'apply-silence-cut', ranges: [] }))).toBe(bytes);
    expect(() => apply(input, { type: 'ripple-delete', startFrame: 50, endFrame: 40 })).toThrow();
    expect(serializeSequence(input)).toBe(bytes);
    const whole = oldReader(serializeSequence(apply(input, { type: 'ripple-delete', startFrame: 30, endFrame: 60 })));
    expect([whole.schemaVersion, whole.rippleCompletion, whole.cutArchive!.entries[0]!.rippleScope]).toEqual([2, undefined, undefined]);
    expect(apply(whole, { type: 'restore-cut', entryId: whole.cutArchive!.entries[0]!.id }).schemaVersion).toBe(2);
  });
});
