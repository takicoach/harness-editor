import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sequenceContentBytes } from '../../core/sequence/validate';
import { createImportedProject, type ImportedProjectFixture } from '../learning/__fixtures__/importedProject';
import { SequenceService } from './service';
import { SequenceStore, sequenceContentHash } from './store';
import { listVersions, missingVersionAssets, readVersionDocument } from './versions';

// 版の目録の読み取りの n 回目だけ、別の中身を返す（目録を確かめた後に、別のプロセスが同じ版 ID の中身を更新した状況を作る）。
// path に目録のパスを、at に何回目か、text に返す中身を入れる。
const indexSwap = vi.hoisted(() => ({ path: '', reads: 0, at: 0, text: null as string | null }));
// lstatSync に渡したパスを控える（素材ごとにファイルを調べているかの確かめ用）。
const lstatPaths = vi.hoisted(() => [] as string[]);
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>();
  const readFileSync = ((...args: Parameters<typeof actual.readFileSync>) => {
    if (indexSwap.text !== null && args[0] === indexSwap.path && ++indexSwap.reads === indexSwap.at) return indexSwap.text;
    return actual.readFileSync(...args);
  }) as typeof actual.readFileSync;
  const lstatSync = ((...args: Parameters<typeof actual.lstatSync>) => { lstatPaths.push(String(args[0])); return actual.lstatSync(...args); }) as typeof actual.lstatSync;
  return { ...actual, readFileSync, lstatSync, default: { ...actual, readFileSync, lstatSync } };
});
/** 次の目録の読み取りから数えて n 回目だけ、versionId の中身ハッシュを contentHash に替えた目録を返す。 */
function swapIndexAt(project: string, n: number, versionId: string, contentHash: string): void {
  const path = join(project, '.harness/versions/index.json');
  const index = JSON.parse(readFileSync(path, 'utf8')) as { entries: Array<{ id: string; contentHash: string }> };
  for (const entry of index.entries) if (entry.id === versionId) entry.contentHash = contentHash;
  Object.assign(indexSwap, { path, reads: 0, at: n, text: JSON.stringify(index) });
}

let fixture: ImportedProjectFixture;
let service: SequenceService;
beforeEach(async () => { fixture = await createImportedProject(); service = new SequenceService(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-01T10:00:00Z')); });
afterEach(() => { indexSwap.text = null; vi.useRealTimers(); fixture.cleanup(); });
/** 手での保存のまとまり（5 分）を越える。 */
const later = () => vi.setSystemTime(Date.now() + 6 * 60_000);

const caption = () => service.open(fixture.dir).document.clips.find(clip => clip.content.kind === 'telop')!;
function rename(name: string) {
  const state = service.open(fixture.dir);
  return service.execute(fixture.dir, { sessionId: state.sessionId, expectedRevision: state.document.revision, executionId: randomUUID(),
    command: { type: 'update-clip', clipId: caption().id, patch: { name } } });
}
function save(origin?: { kind: 'ai' }, executionId = randomUUID()) {
  const state = service.open(fixture.dir);
  return service.save(fixture.dir, { sessionId: state.sessionId, expectedRevision: state.document.revision, expectedSavedRevision: state.savedRevision, executionId, ...(origin ? { origin } : {}) });
}

const hashOf = (id: string) => listVersions(fixture.dir).find(entry => entry.id === id)!.contentHash;
describe('保存の節目で版を残す', () => {
  it('手での保存 1 回で 1 版。最初は保存前の中身を「記録の開始」として残し、行った操作の種類を添える', () => {
    rename('一つ目'); rename('二つ目');
    const saved = save();
    const [latest, start] = listVersions(fixture.dir);
    expect(start).toMatchObject({ kind: 'start', contentHash: sequenceContentHash(fixture.document) });
    expect(latest).toMatchObject({ kind: 'manual', operations: ['update-clip'], revision: saved.savedRevision, contentHash: saved.savedContentHash,
      counts: { clips: 0, captions: 1, audio: 0, other: 0 } });
    later(); rename('三つ目'); save();
    expect(listVersions(fixture.dir).map(entry => entry.kind)).toEqual(['manual', 'manual', 'start']);
  });
  it('自動保存のように続く手での保存は、5 分の間 1 つの版にまとめる', () => {
    rename('一つ目'); save();
    vi.setSystemTime(Date.now() + 4000); rename('二つ目'); save();
    vi.setSystemTime(Date.now() + 4000); rename('三つ目'); save();
    expect(listVersions(fixture.dir).map(entry => entry.kind)).toEqual(['manual', 'start']);
    expect(listVersions(fixture.dir)[0]!.counts.captions).toBe(1);
  });
  it('AI の依頼の保存は「AI」の版', () => {
    rename('AI が直した'); save({ kind: 'ai' });
    expect(listVersions(fixture.dir)[0]).toMatchObject({ kind: 'ai', operations: ['update-clip'] });
  });
  it('同じ保存 ID の再送は版を増やさない', () => {
    rename('再送');
    const state = service.open(fixture.dir);
    const request = { sessionId: state.sessionId, expectedRevision: state.document.revision, expectedSavedRevision: state.savedRevision, executionId: randomUUID() };
    service.save(fixture.dir, request);
    expect(service.save(fixture.dir, request).replayed).toBe(true);
    expect(listVersions(fixture.dir)).toHaveLength(2);
  });
  it('取り消しで打ち消した操作は「何をしたか」に残さない', () => {
    rename('残す');
    const state = service.open(fixture.dir);
    service.execute(fixture.dir, { sessionId: state.sessionId, expectedRevision: state.document.revision, executionId: randomUUID(),
      command: { type: 'set-ducking', patch: { enabled: !state.document.ducking.enabled } } });
    const after = service.open(fixture.dir);
    service.execute(fixture.dir, { sessionId: after.sessionId, expectedRevision: after.document.revision, executionId: randomUUID(), command: { type: 'undo' } });
    save();
    expect(listVersions(fixture.dir)[0]!.operations).toEqual(['update-clip']);
  });
  it('版の記録に失敗しても保存は成功させる', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    writeFileSync(join(fixture.dir, '.harness', 'versions'), 'not a folder');
    rename('記録できない'); const saved = save();
    expect(new SequenceStore(fixture.dir).load()!.savedRevision).toBe(saved.savedRevision);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore(); rmSync(join(fixture.dir, '.harness', 'versions'));
  });
  it('名前を付けて残す: 未保存の今の中身を名前付きで残す（保存はしない）', () => {
    rename('未保存');
    const state = service.open(fixture.dir);
    const entry = service.nameVersion(fixture.dir, state.sessionId, '  初稿  ');
    expect(entry).toMatchObject({ kind: 'named', label: '初稿', contentHash: sequenceContentHash(state.document) });
    expect(service.open(fixture.dir).dirty).toBe(true);
    expect(() => service.nameVersion(fixture.dir, state.sessionId, '   ')).toThrow('名前');
  });
});

describe('この版に戻す', () => {
  it('戻す前に今（未保存の編集を含む）を控え、普通の保存の経路で戻し、取り消しで戻す前に帰れる', () => {
    rename('最初の保存'); save();
    const target = listVersions(fixture.dir)[0]!;
    const targetDocument = readVersionDocument(fixture.dir, target.id);
    later(); rename('保存後の編集'); save();
    rename('未保存の編集');
    const beforeRestore = service.open(fixture.dir);
    const request = service.beginRestore(fixture.dir, { sessionId: beforeRestore.sessionId, expectedRevision: beforeRestore.document.revision, versionId: target.id, expectedContentHash: hashOf(target.id) })!;
    const backup = listVersions(fixture.dir)[0]!;
    expect(backup).toMatchObject({ kind: 'backup', contentHash: sequenceContentHash(beforeRestore.document) });
    const restored = service.save(fixture.dir, request);
    expect(sequenceContentBytes(restored.document)).toBe(sequenceContentBytes(targetDocument));
    expect(restored.dirty).toBe(false);
    expect(sequenceContentBytes(new SequenceStore(fixture.dir).load()!.document)).toBe(sequenceContentBytes(targetDocument));
    expect(listVersions(fixture.dir)[0]).toMatchObject({ kind: 'restore', operations: ['restore-version'] });
    expect(restored.history?.entries.at(-1)).toBe('restore-version');
    const undone = service.execute(fixture.dir, { sessionId: restored.sessionId, expectedRevision: restored.document.revision, executionId: randomUUID(), command: { type: 'undo' } });
    expect(sequenceContentBytes(undone.document)).toBe(sequenceContentBytes(beforeRestore.document));
  });
  it('素材がゴミ箱にある（案件に無い）版には戻さず、今の中身も版の履歴も変えない。素材が戻れば戻せる', () => {
    const state = service.open(fixture.dir), asset = state.document.assets.find(item => item.id === 'se-beep.mp3')!;
    const named = service.nameVersion(fixture.dir, state.sessionId, '素材あり');
    // 素材を案件から外して保存し、本体をゴミ箱へ移した後と同じ（元の場所に無い）。
    const run = (command: Parameters<SequenceService['execute']>[1]['command']) => {
      const open = service.open(fixture.dir);
      return service.execute(fixture.dir, { sessionId: open.sessionId, expectedRevision: open.document.revision, executionId: randomUUID(), command });
    };
    run({ type: 'delete', clipIds: state.document.clips.filter(clip => 'assetId' in clip.content && clip.content.assetId === asset.id).map(clip => clip.id) });
    run({ type: 'remove-asset', assetId: asset.id });
    save(); later();
    const file = join(fixture.dir, asset.file);
    renameSync(file, `${file}.trashed`);
    const now = service.open(fixture.dir), versions = listVersions(fixture.dir);
    expect(() => service.beginRestore(fixture.dir, { sessionId: now.sessionId, expectedRevision: now.document.revision, versionId: named.id, expectedContentHash: hashOf(named.id) }))
      .toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT', message: expect.stringContaining(`「${asset.name}」`) }));
    expect(service.open(fixture.dir)).toMatchObject({ sessionId: now.sessionId, document: now.document, dirty: now.dirty });
    expect(listVersions(fixture.dir)).toEqual(versions);
    renameSync(`${file}.trashed`, file);
    expect(service.beginRestore(fixture.dir, { sessionId: now.sessionId, expectedRevision: now.document.revision, versionId: named.id, expectedContentHash: hashOf(named.id) })).not.toBeNull();
  });
  it('今の文書にも同じ場所である素材は、ゴミ箱の一覧で決め、素材ごとにファイルを調べない（今に無い素材だけ調べる）', () => {
    const current = service.open(fixture.dir).document, extra = { ...current.assets[0]!, id: 'only-in-version', file: 'public/se/only-in-version.mp3' };
    const version = { ...current, assets: [...current.assets, extra] };
    lstatPaths.length = 0;
    expect(missingVersionAssets(fixture.dir, version, current).map(asset => asset.id)).toEqual(['only-in-version']);
    const checked = lstatPaths.filter(path => version.assets.some(asset => path === join(fixture.dir, asset.file)));
    expect(checked).toEqual([join(fixture.dir, extra.file)]);
  });
  it('素材のゴミ箱の一覧が読めない時は、今の文書にも載る欠けた素材がゴミ箱に無いと決めつけず、戻さない', () => {
    const state = service.open(fixture.dir), asset = state.document.assets.find(item => item.id === 'se-beep.mp3')!;
    const named = service.nameVersion(fixture.dir, state.sessionId, '素材あり');
    rename('a'); save(); later();
    // 今の文書にも載る素材のファイルが無い（ゴミ箱にあるかもしれない）。ゴミ箱の一覧は壊れていて読めない。
    const file = join(fixture.dir, asset.file);
    renameSync(file, `${file}.moved`);
    mkdirSync(join(fixture.dir, '.trash'), { recursive: true });
    writeFileSync(join(fixture.dir, '.trash/trash-manifest.json'), '{壊れた');
    const now = service.open(fixture.dir), versions = listVersions(fixture.dir);
    expect(() => service.beginRestore(fixture.dir, { sessionId: now.sessionId, expectedRevision: now.document.revision, versionId: named.id, expectedContentHash: hashOf(named.id) }))
      .toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT', message: expect.stringContaining('素材のゴミ箱の一覧を読み取れませんでした') }));
    expect(listVersions(fixture.dir)).toEqual(versions);
    // 一覧が読めれば（ゴミ箱に無ければ）、前から欠けている素材として戻せる。
    rmSync(join(fixture.dir, '.trash/trash-manifest.json'));
    expect(service.beginRestore(fixture.dir, { sessionId: now.sessionId, expectedRevision: now.document.revision, versionId: named.id, expectedContentHash: hashOf(named.id) })).not.toBeNull();
  });
  it('目録の版の中身ハッシュが画面の見ている物と違えば断り、今の中身も控えも変えない', () => {
    rename('a'); save();
    const state = service.open(fixture.dir), versions = listVersions(fixture.dir), versionId = versions[1]!.id;
    expect(() => service.beginRestore(fixture.dir, { sessionId: state.sessionId, expectedRevision: state.document.revision, versionId, expectedContentHash: 'f'.repeat(64) }))
      .toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT', message: 'この版の中身が更新されました。一覧を読み直してください' }));
    expect(service.open(fixture.dir)).toMatchObject({ sessionId: state.sessionId, document: state.document, dirty: state.dirty });
    expect(listVersions(fixture.dir)).toEqual(versions);
  });
  // 確かめた中身ハッシュの控えを読む。版 ID で読み直すと、間に別のプロセスが同じ版 ID の中身を更新した時、確かめていない中身に戻す。
  it('戻す先は、確かめた中身ハッシュの控えから読む（確かめた後に同じ版 ID の中身が替わっても、確かめた中身に戻す）', () => {
    rename('a'); save();
    const versions = listVersions(fixture.dir), start = versions[1]!, newer = versions[0]!.contentHash;
    const request = () => { const state = service.open(fixture.dir); return { sessionId: state.sessionId, expectedRevision: state.document.revision, versionId: start.id, expectedContentHash: start.contentHash }; };
    swapIndexAt(fixture.dir, 2, start.id, newer);
    expect(sequenceContentHash(service.restoreTarget(fixture.dir, request()).target)).toBe(start.contentHash);
    swapIndexAt(fixture.dir, 2, start.id, newer);
    expect(service.beginRestore(fixture.dir, request())).not.toBeNull();
    expect(sequenceContentHash(service.open(fixture.dir).document)).toBe(start.contentHash);
  });
  it('確かめた中身ハッシュの控えが無ければ戻さず、今の中身を変えない', () => {
    rename('a'); save();
    const start = listVersions(fixture.dir)[1]!, state = service.open(fixture.dir);
    rmSync(join(fixture.dir, '.harness/versions', `${start.contentHash}.json.gz`));
    expect(() => service.beginRestore(fixture.dir, { sessionId: state.sessionId, expectedRevision: state.document.revision, versionId: start.id, expectedContentHash: start.contentHash }))
      .toThrow(expect.objectContaining({ code: 'MISSING_TARGET' }));
    expect(service.open(fixture.dir).document).toEqual(state.document);
  });
  it('今と同じ中身の版に戻す時は何もしない（null）', () => {
    rename('同じ'); save();
    const state = service.open(fixture.dir);
    expect(service.beginRestore(fixture.dir, { sessionId: state.sessionId, expectedRevision: state.document.revision, versionId: listVersions(fixture.dir)[0]!.id, expectedContentHash: hashOf(listVersions(fixture.dir)[0]!.id) })).toBeNull();
    expect(service.open(fixture.dir).document.revision).toBe(state.document.revision);
  });
  it('編集版が変わっていたら断り、控えも作らない', () => {
    rename('a'); save();
    const state = service.open(fixture.dir), count = listVersions(fixture.dir).length;
    expect(() => service.beginRestore(fixture.dir, { sessionId: state.sessionId, expectedRevision: state.document.revision - 1, versionId: listVersions(fixture.dir)[1]!.id, expectedContentHash: hashOf(listVersions(fixture.dir)[1]!.id) }))
      .toThrow('編集版');
    expect(listVersions(fixture.dir)).toHaveLength(count);
  });
  it('保存済みの内容が外で変わっていたら断る', () => {
    rename('a'); save();
    const state = service.open(fixture.dir), versionId = listVersions(fixture.dir)[1]!.id;
    const outside = structuredClone(state.document); outside.revision += 1; outside.background = '#010203';
    new SequenceStore(fixture.dir).save({ expectedSavedRevision: state.savedRevision, executionId: 'outside', document: outside });
    expect(() => service.beginRestore(fixture.dir, { sessionId: state.sessionId, expectedRevision: state.document.revision, versionId, expectedContentHash: hashOf(versionId) })).toThrow('外部');
  });
});

// 版の履歴を変える処理（保存の節目・名前付き・戻す前の控え）は、本体の保存の鍵（.harness/sequence.save.lock）の中だけで行う。
// 別の鍵を持たないので、保存の中の記録は競合せず、後回し（保留）が要らない。保存の鍵の外の処理は、自分で保存の鍵を取る。
describe('版の履歴は本体の保存の鍵の中だけで変える', () => {
  /** 生きている別のプロセス（親）が file の鍵を持つ。 */
  const holdBy = (file: string) => writeFileSync(file, JSON.stringify({ pid: process.ppid, startedAt: new Date().toISOString(), nonce: 'other' }));
  const saveLock = () => join(fixture.dir, '.harness', 'sequence.save.lock');
  it('生きている別の処理が versions.lock を置いていても、保存の節目はその保存の中で履歴に入り、versions-pending を作らない', () => {
    holdBy(join(fixture.dir, '.harness', 'versions.lock'));
    rename('AI が直した');
    const saved = save({ kind: 'ai' });
    expect(listVersions(fixture.dir)[0]).toMatchObject({ kind: 'ai', contentHash: saved.savedContentHash, operations: ['update-clip'] });
    expect(existsSync(join(fixture.dir, '.harness', 'versions-pending'))).toBe(false);
  });
  it('別のサーバーが保存の鍵を持つ間、名前付きの版・戻す前の控えは 409 で、目録を変えない', () => {
    rename('a'); save(); later(); rename('b');
    const state = service.open(fixture.dir), versions = listVersions(fixture.dir), target = versions[1]!;
    holdBy(saveLock());
    expect(() => service.nameVersion(fixture.dir, state.sessionId, '名前付き')).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
    expect(() => service.beginRestore(fixture.dir, { sessionId: state.sessionId, expectedRevision: state.document.revision, versionId: target.id, expectedContentHash: target.contentHash }))
      .toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
    expect(listVersions(fixture.dir)).toEqual(versions);
    expect(service.open(fixture.dir)).toMatchObject({ sessionId: state.sessionId, document: state.document, dirty: true });
    rmSync(saveLock());
    expect(service.nameVersion(fixture.dir, state.sessionId, '名前付き')).toMatchObject({ kind: 'named', label: '名前付き' });
  });
});
