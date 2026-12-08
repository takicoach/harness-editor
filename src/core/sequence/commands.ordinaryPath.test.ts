import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applySequenceCommand, applySequenceCommandDetailed, extractSequenceWindow, previewSilenceCuts } from './commands';
import { fixture } from './fixtures';
import type { SequenceDocument } from './model';
import { planRippleScope } from './rippleScope';
import { createOwnershipV2IdAllocator } from './rippleOwnershipV2Ids';
import { validateSequenceDocument } from './validate';
import { rational as r } from './time';

/**
 * 記録（rippleCompletion）もロックの計画（preserveTrackIds）も無い普段の経路は、
 * 第 3 段 d の前（2b080d07）と同じ処理だけを通す。追加された計算を呼び出しの回数で見張る。
 */
vi.mock('./validate', async importOriginal => {
  const actual = await importOriginal<typeof import('./validate')>();
  return { ...actual, validateSequenceDocument: vi.fn(actual.validateSequenceDocument) };
});
vi.mock('./rippleScope', async importOriginal => {
  const actual = await importOriginal<typeof import('./rippleScope')>();
  return { ...actual, planRippleScope: vi.fn(actual.planRippleScope) };
});
vi.mock('./rippleOwnershipV2Ids', async importOriginal => {
  const actual = await importOriginal<typeof import('./rippleOwnershipV2Ids')>();
  return { ...actual, createOwnershipV2IdAllocator: vi.fn(actual.createOwnershipV2IdAllocator) };
});

const validateCalls = vi.mocked(validateSequenceDocument);
const scopeCalls = vi.mocked(planRippleScope);
const ownershipAllocatorCalls = vi.mocked(createOwnershipV2IdAllocator);

/** v1 の右隣に別素材の独立クリップを置いた、押し出しと詰めるトリムが効く文書。 */
function pushable(): SequenceDocument {
  const doc = applySequenceCommand(fixture(), { type: 'unlink', clipIds: ['video'] });
  doc.assets.push({ id: 'other', kind: 'media', file: 'public/other.mp4', name: '別素材', fingerprint: 'other-source',
    streams: [{ index: 0, kind: 'video', codec: 'h264', duration: r(60), frameRate: r(30), width: 1920, height: 1080 }] });
  doc.clips.find(c => c.id === 'video')!.durationFrames = 150;
  doc.clips.push({ id: 'video2', name: '別素材', trackId: 'v1', startFrame: 150, durationFrames: 150,
    clock: { offset: r(0), rate: r(1), duration: r(150) },
    content: { kind: 'video', assetId: 'other', streamIndex: 0, sourceIn: r(0), rate: r(1) } });
  return doc;
}

beforeEach(() => {
  validateCalls.mockClear();
  scopeCalls.mockClear();
  ownershipAllocatorCalls.mockClear();
});

describe('記録もロックも無い時は、第 3 段 d で足した計算を通さない', () => {
  it('(a) 入力文書の全体検査をしない（分割・削除・Detailed）', () => {
    const doc = fixture();
    applySequenceCommand(doc, { type: 'split', clipIds: ['music'], frame: 100 });
    applySequenceCommand(doc, { type: 'delete', clipIds: ['music'] });
    applySequenceCommandDetailed(doc, { type: 'split', clipIds: ['music'], frame: 100 });
    expect(validateCalls).not.toHaveBeenCalled();
  });
  it('(b) 詰める削除・詰めるトリム（押し出し・詰め）で、ロックの計画を計算しない', () => {
    const doc = pushable();
    applySequenceCommand(doc, { type: 'ripple-delete', startFrame: 100, endFrame: 110 });
    applySequenceCommand(doc, { type: 'trim', clipId: 'video', edge: 'end', frame: 200, ripple: true });
    applySequenceCommand(doc, { type: 'trim', clipId: 'video', edge: 'end', frame: 100, ripple: true });
    expect(scopeCalls).not.toHaveBeenCalled();
  });
  it('(c) 所有IDの台帳を作らない（命令・切り出し・無音カットの下見）', async () => {
    const doc = pushable();
    applySequenceCommand(doc, { type: 'split', clipIds: ['music'], frame: 100 });
    applySequenceCommand(doc, { type: 'ripple-delete', startFrame: 100, endFrame: 110 });
    applySequenceCommand(doc, { type: 'trim', clipId: 'video', edge: 'end', frame: 200, ripple: true });
    extractSequenceWindow(doc, 10, 60);
    await previewSilenceCuts(doc, [{ startFrame: 10, endFrame: 20 }, { startFrame: 40, endFrame: 50 }], async () => {});
    expect(ownershipAllocatorCalls).not.toHaveBeenCalled();
  });
  it('対照: ロックの計画がある命令と、記録を持つ文書では、同じ見張りが呼び出しを数える', () => {
    const scoped = applySequenceCommand(pushable(), { type: 'ripple-delete', startFrame: 100, endFrame: 110, preserveTrackIds: ['a2'] });
    expect(scopeCalls).toHaveBeenCalled();
    expect(ownershipAllocatorCalls).toHaveBeenCalled();
    expect(scoped.rippleCompletion).toBeDefined();
    ownershipAllocatorCalls.mockClear();
    validateCalls.mockClear();
    applySequenceCommand(scoped, { type: 'split', clipIds: ['music'], frame: 50 });
    expect(ownershipAllocatorCalls).toHaveBeenCalled();
    expect(validateCalls).toHaveBeenCalled();
  });
});

/** 1,000 個の字幕（10 段 × 100）を足した普段の文書。 */
function thousandCaptions(): SequenceDocument {
  const doc = fixture();
  for (let track = 0; track < 10; track++) {
    const trackId = `caption-${track}`;
    doc.tracks.push({ id: trackId, kind: 'visual', name: `字幕${track}`, enabled: true });
    for (let index = 0; index < 100; index++) {
      doc.clips.push({ id: `c-${track}-${index}`, name: '字幕', trackId, startFrame: index * 3, durationFrames: 3,
        clock: { offset: r(0), rate: r(1), duration: r(3) }, content: { kind: 'telop', data: { text: '字幕' } } });
    }
  }
  return doc;
}

describe('重さの見張り（記録もロックも無い文書）', () => {
  it('(i) 1,000 クリップ: 分割・削除の後も触っていないクリップは同じ参照のまま。メモの切り替えも足した計算を通さない', () => {
    const doc = thousandCaptions();
    expect(doc.clips.length).toBeGreaterThanOrEqual(1000);
    const keptFrom = (before: SequenceDocument, after: SequenceDocument) => {
      const previous = new Map(before.clips.map(clip => [clip.id, clip]));
      return after.clips.filter(clip => previous.get(clip.id) === clip).length;
    };
    const split = applySequenceCommand(doc, { type: 'split', clipIds: ['c-0-10'], frame: 31 });
    expect(keptFrom(doc, split)).toBe(doc.clips.length - 1);
    const deleted = applySequenceCommand(split, { type: 'delete', clipIds: ['c-1-20'] });
    expect(keptFrom(split, deleted)).toBe(split.clips.length - 1);
    expect(validateCalls).not.toHaveBeenCalled();
    // メモの命令は第 3 段 d の前から文書を丸ごと写す（editNotes.ts の structuredClone）。ここでは足した計算が無いことだけを見る。
    const noted = applySequenceCommand(deleted, { type: 'add-edit-note', at: '2026-10-25T00:00:00.000Z', frame: 5, text: '指示' });
    const note = noted.editNotes![0]!;
    const toggled = applySequenceCommand(noted, { type: 'set-edit-note-status', noteId: note.id, status: 'requested', requestId: 'request-1', version: note.version });
    expect(toggled.editNotes![0]!.status).toBe('requested');
    expect(scopeCalls).not.toHaveBeenCalled();
    expect(ownershipAllocatorCalls).not.toHaveBeenCalled();
    // 全体検査はメモの命令 2 回 × 入力と結果の 2 回だけ（第 3 段 d の前と同じ）。
    expect(validateCalls).toHaveBeenCalledTimes(4);
  });
});
