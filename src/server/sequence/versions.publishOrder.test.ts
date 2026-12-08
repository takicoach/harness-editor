import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SequenceDocument } from '../../core/sequence/model';
import { sequenceContentBytes } from '../../core/sequence/validate';
import { createImportedProject, type ImportedProjectFixture } from '../learning/__fixtures__/importedProject';

// 目録の公開（index.json への rename）だけを失敗させるための差し替え。
const fsState = vi.hoisted(() => ({ failIndexRename: false }));
vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, renameSync: (from: string, to: string) => {
    if (fsState.failIndexRename && String(to).endsWith('index.json')) throw new Error('index publish failed');
    return actual.renameSync(from, to);
  } };
});
const { listVersions, readVersionDocument, recordVersion } = await import('./versions');

let fixture: ImportedProjectFixture;
beforeEach(async () => { fixture = await createImportedProject(); fsState.failIndexRename = false; });
afterEach(() => { fsState.failIndexRename = false; fixture.cleanup(); });

const editCaption = (document: SequenceDocument, text: string): SequenceDocument => {
  const next = structuredClone(document);
  const clip = next.clips.find(item => item.content.kind === 'telop')!;
  if (clip.content.kind !== 'telop') throw new Error('unreachable');
  clip.content = { ...clip.content, data: { ...clip.content.data, text } };
  next.revision += 1;
  return next;
};

describe('版の目録の公開と控えの片付けの順番', () => {
  it('まとめた版の目録が公開できなかった時、まだ目録が指している前の控えを消さない', () => {
    const now = new Date('2026-12-01T10:00:00Z');
    recordVersion(fixture.dir, { kind: 'manual', document: fixture.document, now });
    const first = editCaption(fixture.document, '一回目');
    const chunk = recordVersion(fixture.dir, { kind: 'manual', document: first, now: new Date(now.getTime() + 1000) })!;
    const second = editCaption(first, '二回目');
    fsState.failIndexRename = true;
    expect(() => recordVersion(fixture.dir, { kind: 'manual', document: second, now: new Date(now.getTime() + 2000) })).toThrow('index publish failed');
    fsState.failIndexRename = false;
    // 目録は前のまま（まとめる前の版を指している）。その控えが読めること。
    expect(listVersions(fixture.dir)[0]!.id).toBe(chunk.id);
    expect(sequenceContentBytes(readVersionDocument(fixture.dir, chunk.id))).toBe(sequenceContentBytes(first));
  });
});
