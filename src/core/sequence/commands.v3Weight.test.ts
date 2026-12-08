import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applySequenceCommand, type SequenceCommand } from './commands';
import { fixture } from './fixtures';
import type { SequenceDocument } from './model';
import { captionInputDigest } from './speedCaptionLedger';
import { rational as r } from './time';

/**
 * 版 3（rippleCompletion がある）の文書で、編集 1 回ごとの重さを呼び出しの回数と参照で見張る。
 * commands.ordinaryPath.test.ts（記録もロックも無い普段の経路）と同じやり方で、時間の閾値は置かない。
 */
vi.mock('./speedCaptionLedger', async importOriginal => {
  const actual = await importOriginal<typeof import('./speedCaptionLedger')>();
  return { ...actual, captionInputDigest: vi.fn(actual.captionInputDigest) };
});
const digestCalls = vi.mocked(captionInputDigest);

/** 素材の鍵（['clip', id]・['part', …]・['caption-part', …]）を文字列にした回数。 */
const BINDING_KEY_HEADS = new Set(['clip', 'part', 'caption-part']);
let bindingKeyCount = 0;
let documentCloneCount = 0;
const isDocument = (value: unknown): boolean => Boolean(value && typeof value === 'object' && Array.isArray((value as { clips?: unknown }).clips) && Array.isArray((value as { tracks?: unknown }).tracks));

beforeEach(() => {
  bindingKeyCount = 0;
  documentCloneCount = 0;
  digestCalls.mockClear();
  const stringify = JSON.stringify;
  vi.spyOn(JSON, 'stringify').mockImplementation(((value: unknown, ...rest: unknown[]) => {
    if (Array.isArray(value) && BINDING_KEY_HEADS.has(value[0] as string)) bindingKeyCount++;
    return (stringify as (...args: unknown[]) => string)(value, ...rest);
  }) as typeof JSON.stringify);
  const clone = globalThis.structuredClone;
  vi.spyOn(globalThis, 'structuredClone').mockImplementation(((value: unknown, options?: StructuredSerializeOptions) => {
    if (isDocument(value)) documentCloneCount++;
    return clone(value, options);
  }) as typeof structuredClone);
});
afterEach(() => { vi.restoreAllMocks(); });

/** 文書全体（clips と tracks を持つ値）をハッシュした回数。 */
const documentDigestCount = (): number => digestCalls.mock.calls.filter(([value]) => isDocument(value)).length;

/** 字幕の段を 10 本足し、各段に captionsPerTrack 個ずつ字幕を並べてから 1 コマ詰めた文書。
 * scoped なら音楽の段をロックして詰める（版 3 になる）。scoped でなければ同じ所を普段どおり詰める（版 2 のまま）。 */
function captionDocument(captionsPerTrack: number, scoped: boolean): SequenceDocument {
  const doc = fixture();
  for (let track = 0; track < 10; track++) {
    const trackId = `caption-${track}`;
    doc.tracks.push({ id: trackId, kind: 'visual', name: `字幕${track}`, enabled: true });
    for (let index = 0; index < captionsPerTrack; index++) {
      doc.clips.push({ id: `c-${track}-${index}`, name: '字幕', trackId, startFrame: index * 3, durationFrames: 3,
        clock: { offset: r(0), rate: r(1), duration: r(3) }, content: { kind: 'telop', data: { text: '字幕' } } });
    }
  }
  const cut = applySequenceCommand(doc, { type: 'ripple-delete', startFrame: 1, endFrame: 2, ...(scoped ? { preserveTrackIds: ['a2'] } : {}) });
  expect(cut.rippleCompletion?.version).toBe(scoped ? 2 : undefined);
  return cut;
}
const formatThreeDocument = (captionsPerTrack: number): SequenceDocument => captionDocument(captionsPerTrack, true);

interface Weight { bindingKeys: number; documentDigests: number; documentClones: number; keptClips: number; clips: number }

/** 命令を 1 回当て、回数と「触っていないクリップが同じ参照のまま」の数を返す。 */
function measure(before: SequenceDocument, command: SequenceCommand): { after: SequenceDocument; weight: Weight } {
  bindingKeyCount = 0;
  documentCloneCount = 0;
  digestCalls.mockClear();
  const after = applySequenceCommand(before, command);
  const previous = new Map(before.clips.map(clip => [clip.id, clip]));
  const keptClips = after.clips.filter(clip => previous.get(clip.id) === clip).length;
  return { after, weight: { bindingKeys: bindingKeyCount, documentDigests: documentDigestCount(), documentClones: documentCloneCount, keptClips, clips: before.clips.length } };
}

/** 分割・削除・メモの追加と切り替え・配置を順に当てる。 */
function editSeries(document: SequenceDocument): Record<string, Weight> {
  const split = measure(document, { type: 'split', clipIds: ['c-0-10'], frame: 31 });
  const deleted = measure(split.after, { type: 'delete', clipIds: ['c-1-20'] });
  const noted = measure(deleted.after, { type: 'add-edit-note', at: '2026-11-16T00:00:00.000Z', frame: 5, text: '指示' });
  const note = noted.after.editNotes![0]!;
  const toggled = measure(noted.after, { type: 'set-edit-note-status', noteId: note.id, status: 'requested', requestId: 'request-1', version: note.version });
  expect(toggled.after.editNotes![0]!.status).toBe('requested');
  const placed = measure(toggled.after, { type: 'insert', clips: [{ id: 'placed', name: '配置', trackId: 'caption-0', startFrame: 4000, durationFrames: 30,
    clock: { offset: r(0), rate: r(1), duration: r(30) }, content: { kind: 'telop', data: { text: '配置' } } }] });
  return { split: split.weight, delete: deleted.weight, addNote: noted.weight, toggleNote: toggled.weight, place: placed.weight };
}

const COMMANDS = ['split', 'delete', 'addNote', 'toggleNote', 'place'] as const;

/** 見張りの数は試験の中（beforeEach で見張りを付けた後）で 1 回だけ測る。 */
interface Weights { large: Record<string, Weight>; half: Record<string, Weight>; ordinary: Record<string, Weight> }
let measured: Weights | undefined;
function weights(): Weights {
  measured ??= { large: editSeries(formatThreeDocument(100)), half: editSeries(formatThreeDocument(50)), ordinary: editSeries(captionDocument(100, false)) };
  return measured;
}

describe('重さの見張り（版 3 の文書）', () => {
  it('(ii) 素材の鍵の文字列化は素材数に比例する（2 乗でない）', () => {
    const { large, half } = weights();
    for (const command of COMMANDS) {
      expect(large[command]!.clips).toBeGreaterThanOrEqual(1000);
      // 直す前は 1,000 素材で約 107 万回（素材ごとに全所有者と照合）。比例なら素材 1 個あたり数十回に収まる。
      expect(large[command]!.bindingKeys, command).toBeLessThanOrEqual(40 * large[command]!.clips);
      // 素材を倍にした時の回数の比は 2 前後（2 乗なら 4 前後）。
      expect(large[command]!.bindingKeys / half[command]!.bindingKeys, command).toBeLessThan(2.5);
    }
  });
  it('(iii) 文書全体のハッシュは 0〜1 回', () => {
    const { large } = weights();
    // 直す前は「文書のどこかが変わったか」を前後の文書全体の sha256 で比べていた（毎回 2 回）。
    for (const command of COMMANDS) expect(large[command]!.documentDigests, command).toBeLessThanOrEqual(1);
  });
  it('(i) 分割・削除の後も触っていないクリップは同じ参照のまま。どの命令でも版 3 の仕上げは文書を写さない', () => {
    const { large } = weights();
    // 分割は 1 個を 2 個に、削除は 1 個を消す。残りの 1,000 個余りは入力と同じオブジェクト。
    expect(large.split!.keptClips).toBe(large.split!.clips - 1);
    expect(large.delete!.keptClips).toBe(large.delete!.clips - 1);
    // メモの命令と配置は第 3 段 d の前から命令の中で文書を丸ごと写す（普段の経路と同じ 1 回）。版 3 の仕上げはそれ以上写さない。
    for (const command of COMMANDS) expect(large[command]!.documentClones, command).toBeLessThanOrEqual(1);
  });
  it('版 3 の参照の保ち方と写す回数は、同じ形の版 2 の文書（普段の経路）と同じ', () => {
    const { large, ordinary } = weights();
    for (const command of COMMANDS) {
      // 版 2 の文書は詰めた時に音楽も割れるので 1 個多い。比べるのは「写し直したクリップの数」（全部写す命令は 'all'）。
      const rewritten = (weight: Weight): number | 'all' => weight.keptClips === 0 ? 'all' : weight.clips - weight.keptClips;
      expect(rewritten(large[command]!), command).toBe(rewritten(ordinary[command]!));
      expect(large[command]!.documentClones, command).toBe(ordinary[command]!.documentClones);
    }
  });
  it('対照: 見張りは命令の中の呼び出しを数えられる（0 回が「数え損ね」でない）', () => {
    const { large } = weights();
    // 写す回数の見張りは、メモの命令が中で文書を丸ごと写す 1 回を数えている。
    expect(large.addNote!.documentClones).toBe(1);
    // 鍵の見張りは、版 3 の命令の中の文字列化を数えている。
    for (const command of COMMANDS) expect(large[command]!.bindingKeys, command).toBeGreaterThan(large[command]!.clips);
    // ハッシュの見張りは、ほかのモジュール（ロックの計画）から呼んだ captionInputDigest も数える。
    digestCalls.mockClear();
    applySequenceCommand(formatThreeDocument(10), { type: 'ripple-delete', startFrame: 3, endFrame: 4, preserveTrackIds: ['a2'] });
    expect(digestCalls).toHaveBeenCalled();
    // 文書を渡した呼び出しは、文書全体のハッシュとして数える。
    const small = formatThreeDocument(1);
    digestCalls.mockClear();
    captionInputDigest(small);
    expect(documentDigestCount()).toBe(1);
  });
});
