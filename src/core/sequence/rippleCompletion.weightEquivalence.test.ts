import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applySequenceCommand, type SequenceCommand } from './commands';
import { clipEnd, type SequenceDocument } from './model';
import { F0, F2, F4, F5, F6, F7, scopedCut } from './rippleScope.fixture';
import { ownershipCut, ownershipMoved } from './rippleOwnershipV2.fixture';
import { rational } from './time';

/**
 * 版 3（rippleCompletion がある）の文書に乱数の命令列を当てた結果を、重さを直す前（3896bd2a）の実装の結果と比べる。
 * 直す前の結果は golden.json に写してある（各段の結果の全文を鍵で整列した JSON の sha256。失敗した段は誤りの code と文言）。
 * 作り直す時だけ `UPDATE_V3_WEIGHT_GOLDEN=1` を付けて流す。重さの直し（ブリーフ s3d-v3-weight）では作り直さない。
 */
const GOLDEN_PATH = new URL('./__fixtures__/v3-weight-equivalence/golden.json', import.meta.url);
const SEQUENCES_PER_BASE = 40;
const STEPS_PER_SEQUENCE = 8;

type BaseName = keyof typeof BASES;
const BASES = {
  plainCut: () => scopedCut(F0(), 30, 60, ['bgm']),
  emptyTrackCut: () => scopedCut(F2(), 70, 80, ['bgm']),
  speedCut: () => ownershipCut(),
  speedMoved: () => ownershipMoved('right'),
  insertOwnCut: () => scopedCut(F5(), 10, 20, ['bgm']),
  signedCut: () => scopedCut(F7(), 0, 1, ['v', 'a']),
  speedGlobal: () => scopedCut(F4(rational(1)), 100, 110, ['bgm']),
  transitionCut: () => scopedCut(F6(), 100, 110, ['bgm']),
  speedSplitCut: () => scopedCut(splitTwice(F4(rational(1))), 100, 110, ['bgm']),
  manyTelopsCut: () => scopedCut(withTelops(F0(), 30), 30, 40, ['bgm']),
};

/** 主映像を 2 か所で割った文書（素材と字幕の数を増やす）。 */
function splitTwice(document: SequenceDocument): SequenceDocument {
  const once = applySequenceCommand(document, { type: 'split', clipIds: ['v1'], frame: 40, linked: true });
  const right = once.clips.find(clip => clip.trackId === 'v' && clip.startFrame === 40)!;
  return applySequenceCommand(once, { type: 'split', clipIds: [right.id], frame: 80, linked: true });
}

/** 字幕の段を 1 本足し、短い字幕を count 個並べた文書。 */
function withTelops(document: SequenceDocument, count: number): SequenceDocument {
  document.tracks.push({ id: 'many', kind: 'visual', name: '字幕の段', enabled: true });
  for (let index = 0; index < count; index++) {
    document.clips.push({ id: `many-${index}`, name: '字幕', trackId: 'many', startFrame: index * 4, durationFrames: 3,
      clock: { offset: rational(0), rate: rational(1), duration: rational(3) }, content: { kind: 'telop', data: { text: `字幕${index}` } } });
  }
  return document;
}

/** 再現できる乱数（mulberry32）。 */
function randomFrom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** 鍵を整列した JSON。値は丸めない（有理数の約分もしない）ので、deepEqual より細かく違いを拾う。 */
function sortedJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(item => item === undefined ? 'null' : sortedJson(item)).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).filter(key => record[key] !== undefined).sort();
    return `{${keys.map(key => `${JSON.stringify(key)}:${sortedJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function digest(document: SequenceDocument): string {
  return createHash('sha256').update(sortedJson(document)).digest('hex').slice(0, 24);
}

function pick<T>(random: () => number, items: readonly T[]): T {
  return items[Math.floor(random() * items.length)]!;
}

function between(random: () => number, low: number, high: number): number {
  return low + Math.floor(random() * Math.max(1, high - low));
}

/** 文書の今の形から、命令を 1 つ選ぶ。失敗する命令も混ぜる（失敗の文言も直す前と比べる）。 */
function nextCommand(random: () => number, document: SequenceDocument, step: number): SequenceCommand {
  const clips = document.clips;
  const clip = clips.length ? pick(random, clips) : undefined;
  const end = Math.max(2, document.sequenceEndFrame);
  const trackIds = document.tracks.map(track => track.id);
  const maybePreserve = (): string[] | undefined => random() < 0.5 ? [pick(random, trackIds)] : undefined;
  const choice = pick(random, ['split', 'delete', 'ripple-delete', 'trim', 'move', 'insert', 'note', 'update', 'restore', 'silence', 'speed'] as const);
  if (!clip && choice !== 'note' && choice !== 'ripple-delete' && choice !== 'silence') return { type: 'ripple-delete', startFrame: 0, endFrame: 1 };
  switch (choice) {
    case 'split':
      return { type: 'split', clipIds: [clip!.id], frame: between(random, clip!.startFrame + 1, clipEnd(clip!)), linked: random() < 0.5 };
    case 'delete':
      return { type: 'delete', clipIds: [clip!.id], linked: random() < 0.5 };
    case 'ripple-delete': {
      const startFrame = between(random, 0, end - 1);
      const endFrame = between(random, startFrame + 1, Math.min(end, startFrame + 30));
      const preserveTrackIds = maybePreserve();
      return { type: 'ripple-delete', startFrame, endFrame, ...(preserveTrackIds ? { preserveTrackIds } : {}) };
    }
    case 'trim': {
      const edge = random() < 0.5 ? 'start' : 'end';
      const anchor = edge === 'start' ? clip!.startFrame : clipEnd(clip!);
      const frame = Math.max(0, anchor + between(random, -20, 21));
      const preserveTrackIds = maybePreserve();
      return { type: 'trim', clipId: clip!.id, edge, frame, ripple: random() < 0.6, linked: random() < 0.5, ...(preserveTrackIds ? { preserveTrackIds } : {}) };
    }
    case 'move': {
      const sameKind = document.tracks.filter(track => track.kind === document.tracks.find(t => t.id === clip!.trackId)?.kind);
      const trackId = random() < 0.3 ? pick(random, sameKind).id : undefined;
      return { type: 'move', clipIds: [clip!.id], deltaFrames: between(random, -15, 16), linked: random() < 0.5, ...(trackId ? { trackId } : {}) };
    }
    case 'insert': {
      const placed = structuredClone(clip!);
      placed.id = `placed-${step}-${Math.floor(random() * 1e6)}`;
      const trackEnd = Math.max(0, ...clips.filter(other => other.trackId === clip!.trackId).map(clipEnd));
      placed.startFrame = random() < 0.7 ? trackEnd + between(random, 0, 10) : between(random, 0, end);
      delete placed.linkGroupId;
      delete placed.continuationGroupId;
      delete placed.speed;
      delete placed.insertOwnSpeed;
      if (placed.anchor) placed.anchor = { kind: 'timeline' };
      return { type: 'insert', clips: [placed] };
    }
    case 'note': {
      const notes = document.editNotes ?? [];
      if (!notes.length || random() < 0.4) return { type: 'add-edit-note', at: '2026-11-16T00:00:00.000Z', frame: between(random, 0, end), text: `指示${step}` };
      const note = pick(random, notes);
      return { type: 'set-edit-note-status', noteId: note.id, status: pick(random, ['requested', 'open', 'ai-done', 'confirmed'] as const), requestId: `request-${step}`, version: note.version };
    }
    case 'update':
      return { type: 'update-clip', clipId: clip!.id, patch: { name: `名前${step}` } };
    case 'restore': {
      const entries = document.cutArchive?.entries ?? [];
      if (!entries.length) return { type: 'ripple-delete', startFrame: 0, endFrame: 1, preserveTrackIds: [pick(random, trackIds)] };
      const entry = pick(random, entries);
      return { type: 'restore-cut', entryId: entry.id, ...(random() < 0.3 ? { atFrame: between(random, 0, end) } : {}) };
    }
    case 'silence': {
      const first = between(random, 0, Math.max(1, end - 20));
      const ranges = [{ startFrame: first, endFrame: first + between(random, 1, 6) }];
      if (random() < 0.5 && first + 12 < end) ranges.push({ startFrame: first + 10, endFrame: Math.min(end, first + 10 + between(random, 1, 6)) });
      return { type: 'apply-silence-cut', ranges };
    }
    case 'speed':
      return { type: 'set-native-global-speed', rate: pick(random, [rational(1), rational(2), rational(1, 2), rational(3, 2)]) };
  }
}

interface SequenceRecord { base: BaseName; seed: number; steps: string[] }

function errorText(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error) {
    const coded = error as { code: unknown; message: unknown; targets?: unknown };
    return `e:${String(coded.code)}:${String(coded.message)}:${JSON.stringify(coded.targets ?? null)}`;
  }
  return `e:${error instanceof Error ? `${error.name}:${error.message}` : String(error)}`;
}

/** 1 本の命令列を当て、各段の結果を記録する。入力の文書と以前の段の結果が書き換わらない事もここで確かめる。 */
function runSequence(base: BaseName, seed: number): SequenceRecord {
  const random = randomFrom(seed);
  let document = BASES[base]();
  expect(document.rippleCompletion).toBeDefined();
  const history: Array<{ document: SequenceDocument; digest: string }> = [{ document, digest: digest(document) }];
  const steps: string[] = [];
  for (let step = 0; step < STEPS_PER_SEQUENCE; step++) {
    const command = nextCommand(random, document, step);
    const input = history.at(-1)!;
    let record: string;
    try {
      const result = applySequenceCommand(document, command);
      record = result === document ? `=:${command.type}` : `d:${command.type}:${digest(result)}`;
      if (result !== document) {
        document = result;
        history.push({ document, digest: digest(document) });
      }
    } catch (error) {
      record = `${command.type}:${errorText(error)}`;
    }
    // 命令は入力の文書を書き換えない（共有した部分を後から書き換えると、元に戻す履歴と差分検査の前提が壊れる）。
    expect(digest(input.document)).toBe(input.digest);
    steps.push(record);
  }
  for (const kept of history) expect(digest(kept.document)).toBe(kept.digest);
  return { base, seed, steps };
}

function allSequences(): SequenceRecord[] {
  const records: SequenceRecord[] = [];
  for (const base of Object.keys(BASES) as BaseName[]) {
    for (let index = 0; index < SEQUENCES_PER_BASE; index++) records.push(runSequence(base, 1000 * (index + 1) + base.length));
  }
  return records;
}

describe('版 3 の命令の結果は、重さを直す前と 1 バイトも変わらない', () => {
  it(`乱数の命令列 ${Object.keys(BASES).length * SEQUENCES_PER_BASE} 本（各 ${STEPS_PER_SEQUENCE} 段）の各段の結果が、直す前の写しと一致する`, () => {
    const records = allSequences();
    if (process.env.UPDATE_V3_WEIGHT_GOLDEN === '1') {
      writeFileSync(GOLDEN_PATH, `${JSON.stringify({ baseline: '3896bd2a', sequences: records }, null, 1)}\n`);
      return;
    }
    const golden = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) as { sequences: SequenceRecord[] };
    expect(records.length).toBeGreaterThanOrEqual(200);
    expect(records).toEqual(golden.sequences);
  }, 120_000);
});
