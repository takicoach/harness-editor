import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import type { SequenceAsset, SequenceClip } from '../../core/sequence/model';
import { rational as r } from '../../core/sequence/time';
import { importSequenceAsset, registeredSequenceAssets } from './assets';
import { openSequenceReference, registerSequenceReference } from './references';
import { SequenceService } from './service';
import { SequenceStore } from './store';
import { buildEmptyDocument } from './createDocuments';
import { listTrash, moveToTrash, TRASH_DIR } from '../trashStore';
import { listAssetTrash, moveSequenceAssetToTrash, purgeProjectTrashFromLegacyRoute, purgeSequenceAssetTrash, restoreSequenceAssetFromTrash } from './assetTrash';
import { handleApi } from '../plugin';
import { listVersions, recordVersion, withSaveLockForPurge } from './versions';
import { duplicateVersionAsProject } from './versionsDuplicate';
import { sendApiError } from '../http';

// 参照台帳の鍵の取得を待つ間に別の要求が割り込む状況を作る。lockHooks に積んだ関数を、鍵を取った後・本体の前に 1 つずつ実行する（空なら何もしない）。
const lockHooks = vi.hoisted(() => [] as Array<() => void>);
vi.mock('./references', async original => {
  const actual = await original<typeof import('./references')>();
  return { ...actual, withSequenceReferenceLock: <T>(project: string, body: () => T) => actual.withSequenceReferenceLock(project, () => { lockHooks.shift()?.(); return body(); }) };
});

// ゴミ箱の移動・片付けに割り込む（巻き戻しが失敗する・先に別の要求がゴミ箱へ移した状況を作る）。積んだ関数を本体の前に 1 つずつ実行する。
const trashHooks = vi.hoisted(() => ({ move: [] as Array<() => void>, empty: [] as Array<() => void>, legacyMove: [] as Array<() => void> }));
vi.mock('../trashStore', async original => {
  const actual = await original<typeof import('../trashStore')>();
  return { ...actual,
    moveAssetBundleToTrash: (...args: Parameters<typeof actual.moveAssetBundleToTrash>) => { trashHooks.move.shift()?.(); return actual.moveAssetBundleToTrash(...args); },
    emptyTrash: (...args: Parameters<typeof actual.emptyTrash>) => { trashHooks.empty.shift()?.(); return actual.emptyTrash(...args); },
    moveToTrash: (...args: Parameters<typeof actual.moveToTrash>) => { trashHooks.legacyMove.shift()?.(); return actual.moveToTrash(...args); } };
});

// 版の控え（.harness/versions/<ハッシュ>.json.gz）の読み取りを数える・失敗させる。fail に code を入れると、その code の I/O エラーで読み取りが失敗する。
// indexFail に code を入れると、版の履歴の目録（.harness/versions/index.json）の読み取りがその code の I/O エラーで失敗する。
// assetsListFail は次の 1 回の .harness/assets の一覧の読み取りを EIO で失敗させる。
// manifestFail は、ゴミ箱の記録（.trash/trash-manifest.json）の読み取りを EIO で失敗させる。
// unreadable に当たる場所の情報の読み取り（lstatSync）を EIO で失敗させる。existsSync は本物と同じく false を返す。
const snapshotReads = vi.hoisted(() => ({ count: 0, fail: null as string | null, indexFail: null as string | null, assetsListFail: false, manifestFail: false,
  unreadable: null as RegExp | null }));
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>();
  const readFileSync = ((...args: Parameters<typeof actual.readFileSync>) => {
    if (typeof args[0] === 'string' && /[\\/]versions[\\/][a-f0-9]{64}\.json\.gz$/.test(args[0])) {
      snapshotReads.count += 1;
      if (snapshotReads.fail) throw Object.assign(new Error(`${snapshotReads.fail}: 読み取りに失敗しました`), { code: snapshotReads.fail });
    }
    if (snapshotReads.manifestFail && /[\\/]trash-manifest\.json$/.test(String(args[0])))
      throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' });
    if (snapshotReads.indexFail && typeof args[0] === 'string' && /[\\/]versions[\\/]index\.json$/.test(args[0]))
      throw Object.assign(new Error(`${snapshotReads.indexFail}: 読み取りに失敗しました`), { code: snapshotReads.indexFail });
    return actual.readFileSync(...args);
  }) as typeof actual.readFileSync;
  const readdirSync = ((...args: Parameters<typeof actual.readdirSync>) => {
    if (snapshotReads.assetsListFail && /[\\/]\.harness[\\/]assets$/.test(String(args[0]))) {
      snapshotReads.assetsListFail = false;
      throw Object.assign(new Error('EIO: i/o error, scandir'), { code: 'EIO' });
    }
    return actual.readdirSync(...args);
  }) as typeof actual.readdirSync;
  const eio = (path: unknown) => snapshotReads.unreadable?.test(String(path)) === true;
  const lstatSync = ((...args: Parameters<typeof actual.lstatSync>) => {
    if (eio(args[0])) throw Object.assign(new Error('EIO: i/o error, lstat'), { code: 'EIO' });
    return actual.lstatSync(...args);
  }) as typeof actual.lstatSync;
  const existsSync = ((path: Parameters<typeof actual.existsSync>[0]) => eio(path) ? false : actual.existsSync(path)) as typeof actual.existsSync;
  return { ...actual, readFileSync, readdirSync, lstatSync, existsSync, default: { ...actual, readFileSync, readdirSync, lstatSync, existsSync } };
});

/**
 * 新しい編集画面の素材のゴミ箱（設計 2026-10-15「素材のゴミ箱を新しい編集画面で従来通りに」）。
 * 素材は「案件から外す」（remove-asset）で文書から外した後にだけ、本体と台帳を組でゴミ箱へ移せる。
 * 戻すと台帳ごと元の場所へ戻り、返った素材 ID を `/register` で文書へ入れ直す。
 */

/** 0.2 秒の 8kHz モノラル WAV。seed で中身（＝指紋）を変える。 */
function wav(seed = 0): Buffer {
  const b = Buffer.alloc(44 + 3200);
  b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(3200, 40);
  for (let i = 44; i < b.length; i += 2) b.writeInt16LE(((i + seed * 7) % 200) - 100, i);
  return b;
}

let root = '', project = '', sessions: SequenceService;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'harness-asset-trash-')));
  project = join(root, 'case'); mkdirSync(project);
  new SequenceStore(project).save({ document: buildEmptyDocument('ゴミ箱', () => 'doc'), expectedSavedRevision: null, executionId: 'seed' });
  sessions = new SequenceService();
});
afterEach(() => { snapshotReads.count = 0; snapshotReads.fail = null; snapshotReads.indexFail = null; snapshotReads.assetsListFail = false; snapshotReads.manifestFail = false; snapshotReads.unreadable = null; lockHooks.length = 0; trashHooks.move.length = 0; trashHooks.empty.length = 0; trashHooks.legacyMove.length = 0; vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); });

function execute(command: Parameters<SequenceService['execute']>[1]['command']) {
  const state = sessions.open(project);
  return sessions.execute(project, { sessionId: state.sessionId, expectedRevision: state.document.revision, executionId: randomUUID(), command });
}
function save() {
  const state = sessions.open(project);
  return sessions.save(project, { sessionId: state.sessionId, executionId: randomUUID(), expectedRevision: state.document.revision, expectedSavedRevision: state.savedRevision });
}
const sessionId = () => sessions.open(project).sessionId;
/** 戻す要求（画面と同じく、いまの編集版と新しい実行 ID を付ける）。 */
const restoreInput = (entryId: string, revisionDelta = 0) => {
  const state = sessions.open(project);
  return { sessionId: state.sessionId, expectedRevision: state.document.revision + revisionDelta, executionId: randomUUID(), entryId };
};
/** 管理素材を取り込み、文書へ入れて保存する。 */
async function managed(name = '効果音.wav', seed = 0): Promise<SequenceAsset> {
  const source = join(root, `src-${randomUUID()}.wav`); writeFileSync(source, wav(seed));
  const asset = await importSequenceAsset(project, source, name);
  execute({ type: 'register-assets', assets: [asset] }); save();
  return asset;
}
function effectClip(asset: SequenceAsset): SequenceClip {
  return { id: `se-${randomUUID()}`, name: asset.name, trackId: 'a-main', startFrame: 0, durationFrames: 3, clock: { offset: r(0), rate: r(1), duration: r(3) },
    content: { kind: 'audio', assetId: asset.id, streamIndex: 0, sourceIn: r(0), rate: r(1), role: 'effect', loop: false, settings: { gainDb: 0, muted: false, fadeInFrames: 0, fadeOutFrames: 0 } } };
}
/** ディスクの .harness と .trash の中身（何も動かなかったことの確かめ用）。 */
function snapshot(): string[] {
  const walk = (dir: string, prefix: string): string[] => existsSync(dir)
    ? readdirSync(dir).sort().flatMap(name => lstatSync(join(dir, name)).isDirectory() ? walk(join(dir, name), `${prefix}${name}/`) : [`${prefix}${name}`]) : [];
  return [...walk(join(project, '.harness/assets'), '.harness/assets/'), ...walk(join(project, '.harness/references'), '.harness/references/'), ...walk(join(project, TRASH_DIR), `${TRASH_DIR}/`)];
}

describe('素材をゴミ箱へ移す・戻す', () => {
  it('外した管理素材をゴミ箱へ移すと本体と台帳が 1 つの tombstone へ移り、戻すと台帳が読めて同じ素材が戻る', async () => {
    const asset = await managed();
    execute({ type: 'remove-asset', assetId: asset.id });
    const moved = await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    expect(moved).toMatchObject({ name: '効果音.wav', type: '音声', link: false });
    const [entry] = listTrash(project);
    expect(readdirSync(join(project, TRASH_DIR, entry!.id)).sort()).toEqual([asset.file.split('/').at(-1), `${asset.file.split('/').at(-1)}.json`]);
    expect(existsSync(join(project, asset.file))).toBe(false);
    expect(existsSync(join(project, asset.file) + '.json')).toBe(false);
    expect((await registeredSequenceAssets(project)).some(item => item.id === asset.id)).toBe(false);

    const revision = sessions.open(project).document.revision;
    const restored = await restoreSequenceAssetFromTrash(project, sessions, restoreInput(entry!.id));
    // ファイルを戻すのと文書へ入れるのは 1 回の要求。返る状態は /register と同じ形で、素材 ID が付く。
    expect(restored).toMatchObject({ assetId: asset.id, changed: true });
    expect(restored.document.revision).toBe(revision + 1);
    expect(restored.document.assets.filter(item => item.id === asset.id)).toEqual([asset]);
    expect(sessions.open(project).document.revision).toBe(revision + 1);
    expect(readFileSync(join(project, asset.file))).toEqual(wav());
    expect((await registeredSequenceAssets(project)).find(item => item.id === asset.id)).toEqual(asset);
    expect(listTrash(project)).toEqual([]);
  });

  it('リンク素材はリンクだけを移し、戻すと台帳が読めて開ける。リンク先の元ファイルは中身もパスも変わらない', async () => {
    const original = join(root, '元の効果音.wav'); writeFileSync(original, wav(3));
    const asset = await registerSequenceReference(project, original, '元の効果音.wav');
    execute({ type: 'register-assets', assets: [asset] }); save();
    execute({ type: 'remove-asset', assetId: asset.id });

    const moved = await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    expect(moved.link).toBe(true);
    const [entry] = listTrash(project);
    const trashedLink = join(project, TRASH_DIR, entry!.id, asset.file.split('/').at(-1)!);
    expect(lstatSync(trashedLink).isSymbolicLink()).toBe(true);
    expect(existsSync(join(project, asset.file))).toBe(false);
    expect(readFileSync(original)).toEqual(wav(3));

    await restoreSequenceAssetFromTrash(project, sessions, restoreInput(entry!.id));
    expect(sessions.open(project).document.assets.some(item => item.id === asset.id)).toBe(true);
    expect(lstatSync(join(project, asset.file)).isSymbolicLink()).toBe(true);
    expect((await registeredSequenceAssets(project)).find(item => item.id === asset.id)).toEqual(asset);
    const lease = await openSequenceReference(project, asset); await lease.verify(); await lease.close();
    expect(readFileSync(original)).toEqual(wav(3));
    expect(readdirSync(root).filter(name => name.endsWith('.wav')).sort()).toEqual(['元の効果音.wav']);
  });

  it('登録されていない素材は 409 で、何も動かない', async () => {
    await managed();
    const before = snapshot();
    await expect(moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: 'media-000000000000000000000000' }))
      .rejects.toMatchObject({ status: 409 });
    expect(snapshot()).toEqual(before);
  });

  it('編集中の文書にまだ入っている素材は 409 で、何も動かない', async () => {
    const asset = await managed();
    const before = snapshot();
    await expect(moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id }))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining('案件から外して') });
    expect(snapshot()).toEqual(before);
  });

  it('保存済みの文書が使っている素材は、編集中に外しても 409 で、何も動かない（保存してから移す）', async () => {
    const asset = await managed();
    const clip = effectClip(asset);
    execute({ type: 'insert', clips: [clip] }); save();
    execute({ type: 'delete', clipIds: [clip.id] });
    execute({ type: 'remove-asset', assetId: asset.id });
    const before = snapshot();
    await expect(moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id }))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining('保存') });
    expect(snapshot()).toEqual(before);
    // 保存すれば移せる。
    save();
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    expect(listTrash(project)).toHaveLength(1);
  });

  it('このエディターが速いドライブへコピー中のリンク素材は 409 で、何も動かない', async () => {
    const original = join(root, 'コピー中.wav'); writeFileSync(original, wav(4));
    const asset = await registerSequenceReference(project, original, 'コピー中.wav');
    execute({ type: 'register-assets', assets: [asset] }); save();
    execute({ type: 'remove-asset', assetId: asset.id });
    const before = snapshot();
    await expect(moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id }, { copying: () => new Set([asset.id]) }))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining('コピー中') });
    expect(snapshot()).toEqual(before);
    expect(readFileSync(original)).toEqual(wav(4));
  });

  it('捨てた後に同じ中身をもう一度取り込んでいたら、それを使ってゴミ箱の分を片付ける（連番で逃げない）', async () => {
    const asset = await managed();
    execute({ type: 'remove-asset', assetId: asset.id });
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    const [entry] = listTrash(project);
    const again = await managed('効果音.wav'); // 同じ中身を取り込み直した
    expect(again.id).toBe(asset.id);
    expect(await restoreSequenceAssetFromTrash(project, sessions, restoreInput(entry!.id))).toMatchObject({ assetId: asset.id });
    expect(readdirSync(join(project, '.harness/assets')).filter(name => !name.startsWith('.')).sort())
      .toEqual([asset.file.split('/').at(-1), `${asset.file.split('/').at(-1)}.json`]);
    expect(listTrash(project)).toEqual([]);
    expect(existsSync(join(project, TRASH_DIR, entry!.id))).toBe(false);
  });

  it('旧画面で捨てた効果音を戻すと public/ の元の場所へ戻り、効果音として取り込まれて文書に入れられる', async () => {
    mkdirSync(join(project, 'public/se'), { recursive: true });
    writeFileSync(join(project, 'public/se/beep.wav'), wav(5));
    const legacy = moveToTrash(project, 'public/se/beep.wav', 'se');
    expect(listAssetTrash(project)).toEqual([expect.objectContaining({ id: legacy.id, name: 'beep.wav', type: '効果音', link: false })]);

    const state = await restoreSequenceAssetFromTrash(project, sessions, restoreInput(legacy.id));
    expect(readFileSync(join(project, 'public/se/beep.wav'))).toEqual(wav(5));
    expect(state.document.assets.find(item => item.id === state.assetId)?.origin).toEqual({ kind: 'import', role: 'effect' });
    expect(listTrash(project)).toEqual([]);
  });

  it('旧画面で捨てた素材を戻せても文書へ入れられなければ、public/ へ戻したファイルをゴミ箱へ入れ直す', async () => {
    mkdirSync(join(project, 'public/se'), { recursive: true });
    writeFileSync(join(project, 'public/se/beep.wav'), wav(6));
    const legacy = moveToTrash(project, 'public/se/beep.wav', 'se');
    const before = sessions.open(project).document;
    await expect(restoreSequenceAssetFromTrash(project, sessions, restoreInput(legacy.id, -1))).rejects.toMatchObject({ status: 409 });
    expect(existsSync(join(project, 'public/se/beep.wav'))).toBe(false);
    expect(listTrash(project)).toEqual([expect.objectContaining({ kind: 'se', name: 'beep.wav', originalPath: 'public/se/beep.wav' })]);
    expect(sessions.open(project).document).toEqual(before);
  });

  it('取り消しで文書へ戻った素材は完全削除できず、ゴミ箱から戻しても文書に二重に入らない', async () => {
    const asset = await managed();
    execute({ type: 'remove-asset', assetId: asset.id });
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    const [entry] = listTrash(project);
    execute({ type: 'undo' } as never);
    expect(sessions.open(project).document.assets.map(item => item.id)).toContain(asset.id);

    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: entry!.id })).toThrow(expect.objectContaining({ status: 409 }));
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), all: true })).toThrow(expect.objectContaining({ status: 409 }));
    expect(existsSync(join(project, TRASH_DIR, entry!.id))).toBe(true);

    const revision = sessions.open(project).document.revision;
    const state = await restoreSequenceAssetFromTrash(project, sessions, restoreInput(entry!.id));
    expect(state.document.assets.filter(item => item.id === asset.id)).toHaveLength(1);
    expect(state.document.revision).toBe(revision);
    expect(listTrash(project)).toEqual([]);
  });

  it('ゴミ箱の記録が読めない（I/O の失敗）時の完全削除は、1 件指定でも全件でも「見つからない」ではなく 503 で何も消さない', async () => {
    const asset = await managed();
    execute({ type: 'remove-asset', assetId: asset.id });
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    const [entry] = listTrash(project);
    snapshotReads.manifestFail = true;
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: entry!.id })).toThrow(expect.objectContaining({ status: 503 }));
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), all: true })).toThrow(expect.objectContaining({ status: 503 }));
    expect(() => purgeProjectTrashFromLegacyRoute(project, undefined, entry!.id)).toThrow(expect.objectContaining({ status: 503 }));
    snapshotReads.manifestFail = false;
    expect(existsSync(join(project, TRASH_DIR, entry!.id))).toBe(true);
    expect(listTrash(project).map(item => item.id)).toEqual([entry!.id]);
  });

  // 保存ファイルの有無の確かめが I/O の失敗だと、保存済みの文書が無いとみなして、保存済みの文書だけが使う素材を消していた
  // （版の履歴がまだない案件など）。確かめは無い（ENOENT）だけを無いとし、ほかは 503 で何も消さない。
  it('保存ファイルの有無の確かめが I/O の失敗の時、完全削除は何も消さない（新旧の両経路）', async () => {
    const asset = await managed();
    execute({ type: 'remove-asset', assetId: asset.id });
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    const [entry] = listTrash(project);
    execute({ type: 'undo' } as never);
    const clip = effectClip(asset);
    execute({ type: 'insert', clips: [clip] }); save();
    execute({ type: 'delete', clipIds: [clip.id] });
    execute({ type: 'remove-asset', assetId: asset.id });
    // 旧画面で捨てた素材も、保存済みの文書だけが使う（編集中の文書は渡さない）。
    mkdirSync(join(project, 'public/se'), { recursive: true });
    writeFileSync(join(project, 'public/se/old.wav'), wav(31));
    execute({ type: 'register-assets', assets: [{ ...asset, id: 'legacy-old', name: 'old.wav', file: 'public/se/old.wav' }] }); save();
    const legacy = moveToTrash(project, 'public/se/old.wav', 'se');
    rmSync(join(project, '.harness/versions'), { recursive: true, force: true }); // 版の履歴がまだない案件
    const opened = sessionId();
    // 一時的な失敗が、保存済みの文書の確かめの読み取りにだけ当たった場面（編集中の文書の確かめは、その前に読めた）。
    const inspected = sessions.inspect(project, opened);
    vi.spyOn(sessions, 'inspect').mockReturnValue(inspected);
    snapshotReads.unreadable = /[\\/]\.harness[\\/]project\.v2\.json$/;
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: opened, entryId: entry!.id })).toThrow(expect.objectContaining({ status: 503 }));
    expect(() => purgeProjectTrashFromLegacyRoute(project, undefined, legacy.id)).toThrow(expect.objectContaining({ status: 503 }));
    expect(() => purgeProjectTrashFromLegacyRoute(project, undefined, undefined)).toThrow(expect.objectContaining({ status: 503 }));
    snapshotReads.unreadable = null;
    expect(existsSync(join(project, TRASH_DIR, entry!.id))).toBe(true);
    expect(existsSync(join(project, TRASH_DIR, legacy.id))).toBe(true);
    expect(listTrash(project).map(item => item.id).sort()).toEqual([entry!.id, legacy.id].sort());
  });

  it('.harness の有無の確かめが I/O の失敗の時、完全削除の鍵を取らずに進まず、止まる', () => {
    let ran = false;
    snapshotReads.unreadable = /[\\/]case[\\/]\.harness$/;
    expect(() => withSaveLockForPurge(project, () => { ran = true; })).toThrow(/EIO/);
    snapshotReads.unreadable = null;
    expect(ran).toBe(false);
  });

  it('完全削除は保存済みの文書が使っている素材を消さず、使っていなければ tombstone ごと消す', async () => {
    const asset = await managed();
    execute({ type: 'remove-asset', assetId: asset.id });
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    const [entry] = listTrash(project);
    // 取り消して置き、保存してから、また外す（保存済みの文書だけが使っている）。
    execute({ type: 'undo' } as never);
    const clip = effectClip(asset);
    execute({ type: 'insert', clips: [clip] }); save();
    execute({ type: 'delete', clipIds: [clip.id] });
    execute({ type: 'remove-asset', assetId: asset.id });
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: entry!.id })).toThrow(expect.objectContaining({ status: 409 }));
    expect(existsSync(join(project, TRASH_DIR, entry!.id))).toBe(true);

    save();
    expect(purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: entry!.id })).toEqual({ removed: 1 });
    expect(existsSync(join(project, TRASH_DIR, entry!.id))).toBe(false);
    expect(listTrash(project)).toEqual([]);
  });

  it('名前を付けて残した版が使う素材は、案件から外してゴミ箱へ移しても完全削除できない（版に戻す時に要る）', async () => {
    const asset = await managed();
    sessions.nameVersion(project, sessionId(), '初稿');
    execute({ type: 'remove-asset', assetId: asset.id }); save();
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    const [entry] = listTrash(project);
    const before = snapshot();
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: entry!.id }))
      .toThrow(expect.objectContaining({ status: 409, message: expect.stringContaining('「初稿」') }));
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), all: true })).toThrow(expect.objectContaining({ status: 409 }));
    expect(snapshot()).toEqual(before);
    expect(existsSync(join(project, TRASH_DIR, entry!.id))).toBe(true);
  });

  it('戻した台帳が読めなければゴミ箱へ戻し、素材の一覧を壊さない', async () => {
    const asset = await managed();
    execute({ type: 'remove-asset', assetId: asset.id });
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    const [entry] = listTrash(project);
    writeFileSync(join(project, TRASH_DIR, entry!.id, `${asset.file.split('/').at(-1)}.json`), '{"broken":true}');

    await expect(restoreSequenceAssetFromTrash(project, sessions, restoreInput(entry!.id))).rejects.toMatchObject({ status: 422 });
    expect(existsSync(join(project, asset.file) + '.json')).toBe(false);
    expect(await registeredSequenceAssets(project)).toEqual([]);
    expect(listTrash(project)).toEqual([expect.objectContaining({ kind: 'asset', assetId: asset.id })]);
  });
});

describe('版の素材がゴミ箱にある時の別案として複製・この版に戻す', () => {
  /** 指摘どおりの手順: 素材を使う版に名前を付ける → その素材のクリップを消して保存 → 案件から外す（未保存） → ゴミ箱へ移す。 */
  async function trashedAfterNamedVersion() {
    const asset = await managed();
    const clip = effectClip(asset);
    execute({ type: 'insert', clips: [clip] }); save();
    const named = sessions.nameVersion(project, sessionId(), '素材あり');
    execute({ type: 'delete', clipIds: [clip.id] }); save();
    execute({ type: 'remove-asset', assetId: asset.id });
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    const hash = () => listVersions(project).find(entry => entry.id === named.id)!.contentHash;
    return { asset, named, hash };
  }
  it('保存済みの文書の素材一覧に残っていても、ゴミ箱にある素材を使う版は複製せず、新しい案件を作らない', async () => {
    const { asset, named, hash } = await trashedAfterNamedVersion();
    const before = readdirSync(root).sort();
    await expect(duplicateVersionAsProject(root, project, named.id, new AbortController().signal, hash(), sessions.editingDocument(project)))
      .rejects.toMatchObject({ code: 'REVISION_CONFLICT', message: expect.stringContaining(`「${asset.name}」`) });
    expect(readdirSync(root).sort()).toEqual(before);
  });
  it('取り消しで素材が素材一覧に戻っても、ゴミ箱にある素材を使う版には戻さず、今の中身も版の履歴も変えない', async () => {
    const { asset, named, hash } = await trashedAfterNamedVersion();
    execute({ type: 'undo' } as never); // 素材は文書の素材一覧に戻った（ファイルはゴミ箱）
    const state = sessions.open(project), versions = listVersions(project);
    expect(state.document.assets.some(item => item.id === asset.id)).toBe(true);
    expect(() => sessions.beginRestore(project, { sessionId: state.sessionId, expectedRevision: state.document.revision, versionId: named.id, expectedContentHash: hash() }))
      .toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT', message: expect.stringContaining(`「${asset.name}」`) }));
    expect(sessions.open(project)).toMatchObject({ sessionId: state.sessionId, document: state.document });
    expect(listVersions(project)).toEqual(versions);
  });
});

describe('版の素材が旧画面のゴミ箱にある時の別案として複製', () => {
  it('旧画面で捨てた素材（public/ の元ファイル）を今の文書と版が同じ ID・場所で使っていても、ファイルがゴミ箱にあれば複製せず、ゴミ箱から戻す案内で断る', async () => {
    const asset = await managed();
    mkdirSync(join(project, 'public/se'), { recursive: true });
    writeFileSync(join(project, 'public/se', 'ビープ.wav'.normalize('NFD')), wav(5));
    execute({ type: 'register-assets', assets: [{ ...asset, id: 'legacy-beep', name: 'ビープ.wav', file: 'public/se/ビープ.wav' }] }); save();
    const named = sessions.nameVersion(project, sessionId(), '旧素材あり');
    moveToTrash(project, `public/se/${'ビープ.wav'.normalize('NFD')}`, 'se'); // 旧画面の「削除」。素材 ID と場所は文書と版の両方に残る
    const hash = listVersions(project).find(entry => entry.id === named.id)!.contentHash;
    const before = readdirSync(root).sort();
    await expect(duplicateVersionAsProject(root, project, named.id, new AbortController().signal, hash, sessions.editingDocument(project)))
      .rejects.toMatchObject({ code: 'REVISION_CONFLICT', message: expect.stringMatching(/「ビープ\.wav」.*ゴミ箱から戻して/) });
    expect(readdirSync(root).sort()).toEqual(before);
  });
});

describe('完全削除と版の記録を本体の保存の鍵で直列にする', () => {
  // 版の記録が始まる前（履歴が空）の初回の保存は、保存前の中身も「記録の開始」としてその保存の中で履歴に足す。
  // 保存前の中身だけが使う素材を消すと、戻せない版が残る。
  it('初回の保存で素材を外したら、外す前の中身だけが使う素材は完全削除できない', async () => {
    const source = join(root, 'src-before.wav'); writeFileSync(source, wav(4));
    const asset = await importSequenceAsset(project, source, '外す前.wav');
    const store = new SequenceStore(project), stored = store.load()!;
    store.save({ expectedSavedRevision: stored.savedRevision, executionId: 'seed-before', expectedContentHash: stored.contentHash,
      document: { ...stored.document, revision: stored.document.revision + 1, assets: [...stored.document.assets, asset] } });
    expect(listVersions(project)).toEqual([]);
    execute({ type: 'remove-asset', assetId: asset.id });
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    save();
    expect(listVersions(project).map(entry => entry.kind)).toEqual(['manual', 'start']);
    const [entry] = listTrash(project);
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: entry!.id })).toThrow(expect.objectContaining({ status: 409 }));
    expect(existsSync(join(project, TRASH_DIR, entry!.id))).toBe(true);
  });
  // 確かめから削除までの間に別のサーバーが保存すると、その保存の節目を確かめていない。本体の保存の鍵を持って、その間の保存を止める。
  it('本体の保存の鍵を別の処理が持つ間は、1 件でも全件でも完全削除を 409 で断り、何も消さない', async () => {
    mkdirSync(join(project, 'public/se'), { recursive: true });
    writeFileSync(join(project, 'public/se/beep.wav'), wav(6));
    const legacy = moveToTrash(project, 'public/se/beep.wav', 'se');
    const saveLock = join(project, '.harness', 'sequence.save.lock');
    writeFileSync(saveLock, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), nonce: 'other-save' }));
    const before = snapshot();
    for (const input of [{ entryId: legacy.id }, { all: true }])
      expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), ...input })).toThrow(expect.objectContaining({ status: 409 }));
    expect(() => purgeProjectTrashFromLegacyRoute(project, undefined, undefined)).toThrow(expect.objectContaining({ status: 409 }));
    expect(snapshot()).toEqual(before);
    rmSync(saveLock);
    expect(purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: legacy.id })).toEqual({ removed: 1 });
  });
  it('完全削除は保存の鍵だけを取り、versions.lock を作らない。別のサーバーが保存の鍵を持つ間は 409 で何も消さない', async () => {
    mkdirSync(join(project, 'public/se'), { recursive: true });
    writeFileSync(join(project, 'public/se/beep.wav'), wav(5));
    writeFileSync(join(project, 'public/se/boop.wav'), wav(8));
    const first = moveToTrash(project, 'public/se/beep.wav', 'se'), second = moveToTrash(project, 'public/se/boop.wav', 'se');
    const saveLock = join(project, '.harness', 'sequence.save.lock');
    writeFileSync(saveLock, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), nonce: 'other-save' }));
    const before = snapshot();
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: first.id })).toThrow(expect.objectContaining({ status: 409 }));
    expect(snapshot()).toEqual(before);
    rmSync(saveLock);
    // 削除の直前（確かめの後）に .harness にある鍵は、本体の保存の鍵だけ。
    const held: string[][] = [];
    const locks = () => readdirSync(join(project, '.harness')).filter(name => name.endsWith('.lock')).sort();
    trashHooks.empty.push(() => { held.push(locks()); }, () => { held.push(locks()); });
    expect(purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: first.id })).toEqual({ removed: 1 });
    expect(purgeProjectTrashFromLegacyRoute(project, undefined, second.id)).toMatchObject({ removed: 1 });
    expect(held).toEqual([['sequence.save.lock'], ['sequence.save.lock']]);
  });
  // 鍵の中の確かめが 5 分を超えると、保存の鍵は回収されて別の処理の物になる。その後に消すと、間に保存された版の素材を消しうる。
  it('確かめの後に保存の鍵を失っていたら（回収された）、何も消さずに 409', async () => {
    mkdirSync(join(project, 'public/se'), { recursive: true });
    writeFileSync(join(project, 'public/se/beep.wav'), wav(6));
    const legacy = moveToTrash(project, 'public/se/beep.wav', 'se');
    const saveLock = join(project, '.harness', 'sequence.save.lock');
    const load = SequenceStore.prototype.loadForCheck;
    // 確かめ（保存済みの文書を確かめ用の読み方で読む）の間に、鍵が回収されて別の処理の鍵に替わる。
    const spy = vi.spyOn(SequenceStore.prototype, 'loadForCheck').mockImplementation(function (this: SequenceStore) {
      if (existsSync(saveLock)) writeFileSync(saveLock, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), nonce: 'reclaimed' }));
      return load.call(this);
    });
    const before = snapshot();
    const attempts = [() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: legacy.id }),
      () => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), all: true }),
      () => purgeProjectTrashFromLegacyRoute(project, undefined, legacy.id),
      () => purgeProjectTrashFromLegacyRoute(project, undefined, undefined)];
    for (const attempt of attempts) {
      expect(attempt).toThrow(expect.objectContaining({ status: 409 }));
      rmSync(saveLock, { force: true });
    }
    expect(snapshot()).toEqual(before);
    spy.mockRestore();
    expect(purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: legacy.id })).toEqual({ removed: 1 });
  });
  it('版の履歴の確かめの後・削除の前に、ゴミ箱の素材を使う版を記録しようとしても鍵で断られ、版が素材の欠けたまま残らない', async () => {
    const asset = await managed();
    execute({ type: 'remove-asset', assetId: asset.id }); save();
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    const [entry] = listTrash(project);
    const document = structuredClone(sessions.open(project).document);
    document.assets.push(asset);
    let interrupted: unknown = null;
    // 別のサーバーが同じ案件で、確かめの後・削除の前に版を記録する。
    trashHooks.empty.push(() => {
      try { recordVersion(project, { kind: 'named', label: '割り込んだ版', document }); interrupted = 'recorded'; }
      catch (error) { interrupted = error; }
    });
    expect(purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: entry!.id })).toEqual({ removed: 1 });
    expect(interrupted).toMatchObject({ code: 'REVISION_CONFLICT', message: expect.stringContaining('別の保存が進行中です') });
    expect(listVersions(project).some(version => version.label === '割り込んだ版')).toBe(false);
  });
});

// 全件の完全削除は、確かめた項目だけを消す。確かめの後・削除の前に別のサーバーがゴミ箱へ移した項目は、確かめていないので残す。
describe('確かめられない物が残る時の完全削除・ゴミ箱へ移す（型 E）', () => {
  // 不正な目録は控えごと versions/broken-*/ へ退ける（前の形は直下に index.broken-*.json を置き、控えは直下に残る）。
  // 退けた版は目録に無いが、控えは残る。その控えが使う素材は消さず、使っていない素材は消せる（退けた履歴があるだけで全部を止めない）。
  /** 使う素材・使わない素材（新旧の各経路）をゴミ箱へ入れ、版の履歴を退けた履歴だけにする。form は退けた形。 */
  async function setAsideHistory(form: 'folder' | 'legacy', snapshot: (document: ReturnType<SequenceService['open']>['document'], used: SequenceAsset) => Buffer) {
    const used = await managed('使う.wav', 1), free = await managed('使わない.wav', 2);
    for (const asset of [used, free]) execute({ type: 'remove-asset', assetId: asset.id });
    save();
    for (const asset of [used, free]) await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    mkdirSync(join(project, 'public/se'), { recursive: true });
    writeFileSync(join(project, 'public/se/old.wav'), wav(41)); writeFileSync(join(project, 'public/se/new.wav'), wav(42));
    const legacyUsed = moveToTrash(project, 'public/se/old.wav', 'se'), legacyFree = moveToTrash(project, 'public/se/new.wav', 'se');
    const versions = join(project, '.harness/versions');
    rmSync(versions, { recursive: true, force: true }); // 目録に残る版は無い（退けた履歴だけ）
    const where = form === 'folder' ? join(versions, 'broken-20261208-120000-abcdef') : versions;
    mkdirSync(where, { recursive: true });
    if (form === 'legacy') writeFileSync(join(versions, 'index.broken-20261201-000000.json'), '{壊れた');
    writeFileSync(join(where, `${'c'.repeat(64)}.json.gz`), snapshot(structuredClone(sessions.open(project).document), used));
    const bundleOf = (asset: SequenceAsset) => listTrash(project).find(item => 'assetId' in item && item.assetId === asset.id)!;
    return { used: bundleOf(used), free: bundleOf(free), legacyUsed, legacyFree };
  }
  it.each(['folder', 'legacy'] as const)('退けた履歴の控えが使う素材は完全削除できず、使っていない素材は消せる（新旧の両経路・退けた形 %s）', async form => {
    const { used, free, legacyUsed, legacyFree } = await setAsideHistory(form, (document, asset) => {
      document.assets.push(asset, { ...asset, id: 'legacy-old', name: 'old.wav', file: 'public/se/old.wav' });
      return gzipSync(JSON.stringify(document));
    });
    const blocked = expect.objectContaining({ status: 409, message: expect.stringContaining('読めなくなった履歴の版') });
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: used.id })).toThrow(blocked);
    expect(() => purgeProjectTrashFromLegacyRoute(project, undefined, legacyUsed.id)).toThrow(blocked);
    expect(purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: free.id })).toEqual({ removed: 1 });
    expect(purgeProjectTrashFromLegacyRoute(project, undefined, legacyFree.id)).toMatchObject({ removed: 1 });
    expect(listTrash(project).map(item => item.id).sort()).toEqual([used.id, legacyUsed.id].sort());
  });
  it.each(['folder', 'legacy'] as const)('退けた履歴の控えが壊れていたら、何も消さない（退けた形 %s）', async form => {
    await setAsideHistory(form, () => Buffer.from('gzip ではない'));
    const before = listTrash(project).map(item => item.id).sort();
    const blocked = expect.objectContaining({ status: 409, message: expect.stringContaining('読めなくなった版の履歴の控えを確かめられない') });
    for (const id of before) {
      expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: id })).toThrow(expect.objectContaining({ status: 409 }));
    }
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), all: true })).toThrow(blocked);
    expect(() => purgeProjectTrashFromLegacyRoute(project, undefined, undefined)).toThrow(blocked);
    expect(listTrash(project).map(item => item.id).sort()).toEqual(before);
    for (const id of before) expect(existsSync(join(project, TRASH_DIR, id))).toBe(true);
  });

  it('保存済みの文書の確かめが I/O の失敗の時、素材をゴミ箱へ移さずに 503', async () => {
    const asset = await managed();
    execute({ type: 'remove-asset', assetId: asset.id });
    const opened = sessionId();
    vi.spyOn(sessions, 'inspect').mockReturnValue(sessions.inspect(project, opened));
    snapshotReads.unreadable = /[\\/]\.harness[\\/]project\.v2\.json$/;
    await expect(moveSequenceAssetToTrash(project, sessions, { sessionId: opened, assetId: asset.id })).rejects.toMatchObject({ status: 503 });
    snapshotReads.unreadable = null;
    expect(listTrash(project)).toEqual([]);
    expect(existsSync(join(project, asset.file))).toBe(true);
  });

  it('.harness が無くて鍵なしで進んだ完全削除は、確かめの後に .harness が作られていたら鍵を失ったとみなす', () => {
    const bare = join(root, 'bare'); mkdirSync(bare);
    const held = withSaveLockForPurge(bare, stillHeld => {
      const first = stillHeld();
      mkdirSync(join(bare, '.harness')); // 別のサーバーが案件を作って保存を始めた
      return [first, stillHeld()];
    });
    expect(held).toEqual([true, false]);
  });
});

describe('全件の完全削除は確かめた項目だけを消す', () => {
  /** 確かめの後・削除の前に、別のサーバーが旧画面の素材をゴミ箱へ移す。 */
  const trashLaterFile = (name: string) => {
    mkdirSync(join(project, 'public/se'), { recursive: true });
    writeFileSync(join(project, 'public/se', name), wav(9));
    const later: { id?: string } = {};
    trashHooks.empty.push(() => { later.id = moveToTrash(project, `public/se/${name}`, 'se').id; });
    return later;
  };
  it('素材のゴミ箱の全件の完全削除は、確かめの後に別のサーバーがゴミ箱へ移した項目を消さない', async () => {
    const asset = await managed();
    execute({ type: 'remove-asset', assetId: asset.id }); save();
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    const later = trashLaterFile('後から.wav');
    expect(purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), all: true })).toEqual({ removed: 1 });
    expect(later.id).toBeDefined();
    expect(listTrash(project).map(entry => entry.id)).toEqual([later.id]);
    expect(existsSync(join(project, TRASH_DIR, later.id!))).toBe(true);
  });
  it('旧経路の全件の完全削除も、確かめの後に別のサーバーがゴミ箱へ移した項目を消さない', () => {
    mkdirSync(join(project, 'public/se'), { recursive: true });
    writeFileSync(join(project, 'public/se/先.wav'), wav(8));
    moveToTrash(project, 'public/se/先.wav', 'se');
    const later = trashLaterFile('後から.wav');
    expect(purgeProjectTrashFromLegacyRoute(project, undefined, undefined)).toMatchObject({ removed: 1 });
    expect(later.id).toBeDefined();
    expect(listTrash(project).map(entry => entry.id)).toEqual([later.id]);
    expect(existsSync(join(project, TRASH_DIR, later.id!))).toBe(true);
  });
});

describe('完全削除の前の版の履歴の確かめ', () => {
  it('ゴミ箱の素材が複数でも、版の控えは 1 つにつき 1 回だけ読む。読んだ控えは覚えておき、次の完全削除では読み直さない', async () => {
    const a = await managed('一.wav', 1), b = await managed('二.wav', 2);
    sessions.nameVersion(project, sessionId(), '初稿');
    execute({ type: 'remove-asset', assetId: a.id }); execute({ type: 'remove-asset', assetId: b.id }); save();
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: a.id });
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: b.id });
    const snapshots = new Set(listVersions(project).map(entry => entry.contentHash)).size;
    expect(snapshots).toBeGreaterThan(1);
    snapshotReads.count = 0;
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), all: true }))
      .toThrow(expect.objectContaining({ status: 409, message: expect.stringContaining('「初稿」') }));
    expect(snapshotReads.count).toBe(snapshots);

    // 控えは中身ハッシュの名前で変わらないので、2 回目の完全削除（旧画面で捨てた素材の場所で当てる）は 1 つも読まない。
    mkdirSync(join(project, 'public/se'), { recursive: true });
    writeFileSync(join(project, 'public/se/beep.wav'), wav(5));
    const legacy = moveToTrash(project, 'public/se/beep.wav', 'se');
    snapshotReads.count = 0;
    expect(purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: legacy.id })).toEqual({ removed: 1 });
    expect(snapshotReads.count).toBe(0);
    // 新しく記録された版の控えだけを読む。
    recordVersion(project, { kind: 'named', label: '追加', document: { ...structuredClone(sessions.open(project).document), background: '#010203' } });
    writeFileSync(join(project, 'public/se/beep.wav'), wav(6));
    const again = moveToTrash(project, 'public/se/beep.wav', 'se');
    snapshotReads.count = 0;
    expect(purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: again.id })).toEqual({ removed: 1 });
    expect(snapshotReads.count).toBe(1);
  });

  /** 旧画面で捨てた素材（public/ の元ファイル）。document を渡すと、その元の場所を素材として使う名前付きの版を先に残す。 */
  async function trashedLegacy(useInVersion: boolean) {
    const asset = await managed();
    mkdirSync(join(project, 'public/se'), { recursive: true });
    writeFileSync(join(project, 'public/se/beep.wav'), wav(5));
    if (useInVersion) {
      const document = structuredClone(sessions.open(project).document);
      document.assets.push({ ...asset, id: 'legacy-beep', name: 'beep.wav', file: 'public/se/beep.wav' });
      recordVersion(project, { kind: 'named', label: '旧素材の版', document });
    }
    return { asset, legacy: moveToTrash(project, 'public/se/beep.wav', 'se') };
  }
  it('旧画面で捨てた素材の元の場所を版が使っていれば、1 件でも全件でも完全削除を断り（409）、何も消さない', async () => {
    const { legacy } = await trashedLegacy(true);
    const before = snapshot();
    for (const input of [{ entryId: legacy.id }, { all: true }])
      expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), ...input }))
        .toThrow(expect.objectContaining({ status: 409, message: expect.stringMatching(/「beep\.wav」.*「旧素材の版」/) }));
    expect(snapshot()).toEqual(before);
  });
  it('旧画面で捨てた素材の元の場所は、区切り（\\）と文字の正規化（NFD）の違いをそろえて文書・版の場所と比べる', async () => {
    const name = 'ビープ.wav', asset = await managed();
    mkdirSync(join(project, 'public/se'), { recursive: true });
    writeFileSync(join(project, 'public/se', name.normalize('NFD')), wav(5));
    writeFileSync(join(project, 'public/se', 'ブザー.wav'.normalize('NFD')), wav(6));
    const document = structuredClone(sessions.open(project).document);
    document.assets.push({ ...asset, id: 'legacy-beep', name, file: `public/se/${name}` });
    recordVersion(project, { kind: 'named', label: '旧素材の版', document });
    // macOS のファイル名は NFD で返ることがある。Windows の materialRelPath は path.join で \\ 区切り。
    const nfd = moveToTrash(project, `public/se/${name.normalize('NFD')}`, 'se');
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: nfd.id }))
      .toThrow(expect.objectContaining({ status: 409, message: expect.stringContaining('「旧素材の版」') }));
    execute({ type: 'register-assets', assets: [{ ...asset, id: 'legacy-buzz', name: 'ブザー.wav', file: 'public/se/ブザー.wav' }] });
    const windows = moveToTrash(project, `public/se/${'ブザー.wav'.normalize('NFD')}`, 'se');
    const manifest = join(project, TRASH_DIR, 'trash-manifest.json');
    const stored = JSON.parse(readFileSync(manifest, 'utf8')) as { entries: Array<{ id: string; originalPath: string }> };
    stored.entries.find(entry => entry.id === windows.id)!.originalPath = `public\\se\\${'ブザー.wav'.normalize('NFD')}`;
    writeFileSync(manifest, JSON.stringify(stored));
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: windows.id }))
      .toThrow(expect.objectContaining({ status: 409, message: expect.stringContaining('は編集中の内容または保存済みの内容で使われている') }));
    expect(listTrash(project).map(entry => entry.id).sort()).toEqual([nfd.id, windows.id].sort());
  });
  // 大文字・小文字を区別しないドライブ（macOS・Windows の既定）では、版の Logo.png と旧ゴミ箱の logo.png が同じファイルを指しうる。消さない側に倒す。
  it('旧画面で捨てた素材の元の場所は、大文字・小文字の違いを区別せずに版の場所と比べる', async () => {
    const asset = await managed();
    mkdirSync(join(project, 'public/images'), { recursive: true });
    writeFileSync(join(project, 'public/images/logo.png'), wav(8));
    const document = structuredClone(sessions.open(project).document);
    document.assets.push({ ...asset, id: 'legacy-logo', name: 'Logo.png', file: 'public/images/Logo.png' });
    recordVersion(project, { kind: 'named', label: '大文字の版', document });
    const legacy = moveToTrash(project, 'public/images/logo.png', 'image');
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: legacy.id }))
      .toThrow(expect.objectContaining({ status: 409, message: expect.stringContaining('「大文字の版」') }));
    expect(existsSync(join(project, TRASH_DIR, legacy.id))).toBe(true);
  });
  it('旧画面で捨てた素材の元の場所を編集中の文書が素材として使っていれば、完全削除を断る（409）', async () => {
    const { asset, legacy } = await trashedLegacy(false);
    execute({ type: 'register-assets', assets: [{ ...asset, id: 'legacy-beep', name: 'beep.wav', file: 'public/se/beep.wav' }] });
    const before = snapshot();
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: legacy.id }))
      .toThrow(expect.objectContaining({ status: 409, message: expect.stringContaining('「beep.wav」は編集中の内容または保存済みの内容で使われている') }));
    expect(snapshot()).toEqual(before);
  });

  /** 名前を付けた版だけが使う素材を、外して保存し、ゴミ箱へ移す。その版の控えのパスを返す。 */
  async function trashedNamedOnly() {
    const asset = await managed();
    const named = sessions.nameVersion(project, sessionId(), '初稿');
    execute({ type: 'remove-asset', assetId: asset.id }); save();
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    const [entry] = listTrash(project);
    const contentHash = listVersions(project).find(item => item.id === named.id)!.contentHash;
    return { entry: entry!, snapshotFile: join(project, '.harness/versions', `${contentHash}.json.gz`) };
  }
  it('控えのファイルが無い版（戻せない）は素材を使っているとみなさず、完全削除できる', async () => {
    const { entry, snapshotFile } = await trashedNamedOnly();
    rmSync(snapshotFile);
    expect(purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: entry.id })).toEqual({ removed: 1 });
    expect(existsSync(join(project, TRASH_DIR, entry.id))).toBe(false);
  });
  it.each([
    ['gzip でない', () => Buffer.from('gzip ではない')],
    ['JSON でない', () => gzipSync('JSON ではない')],
  ])('控えが壊れている版（%s）は素材を使っているとみなさず、完全削除できる', async (_label, bytes) => {
    const { entry, snapshotFile } = await trashedNamedOnly();
    writeFileSync(snapshotFile, bytes());
    expect(purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: entry.id })).toEqual({ removed: 1 });
    expect(existsSync(join(project, TRASH_DIR, entry.id))).toBe(false);
  });
  // 新しい版のアプリ（Dev）が書いた控えを古い版（Preview）が読めなくても、アプリを更新すれば戻せる。素材を消すと戻した時に無い。
  it('このアプリより新しい形式の控えは、素材の ID が書かれていなくても使っているとみなし、完全削除を断る（409）', async () => {
    const { entry, snapshotFile } = await trashedNamedOnly();
    writeFileSync(snapshotFile, gzipSync(JSON.stringify({ schemaVersion: 4, id: 'sequence', media: [] })));
    const before = snapshot();
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: entry.id }))
      .toThrow(expect.objectContaining({ status: 409, message: expect.stringContaining('「初稿」') }));
    expect(snapshot()).toEqual(before);
  });
  it('文書として読めない控えでも、素材の ID が書かれていれば使っているとみなし、完全削除を断る（409）', async () => {
    const { entry, snapshotFile } = await trashedNamedOnly();
    writeFileSync(snapshotFile, gzipSync(JSON.stringify({ schemaVersion: 3, clips: 'x', futureAssets: [{ id: (entry as { assetId: string }).assetId }] })));
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: entry.id }))
      .toThrow(expect.objectContaining({ status: 409, message: expect.stringContaining('「初稿」') }));
  });
  it('文書として読めず素材の ID も書かれていない控えは、使っていないとみなし、完全削除できる', async () => {
    const { entry, snapshotFile } = await trashedNamedOnly();
    writeFileSync(snapshotFile, gzipSync(JSON.stringify({ schemaVersion: 2, clips: 'x' })));
    expect(purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: entry.id })).toEqual({ removed: 1 });
    expect(existsSync(join(project, TRASH_DIR, entry.id))).toBe(false);
  });
  it('控えが一時的な I/O エラーで読めない時は完全削除を断り（409）、何も消さない', async () => {
    const { entry } = await trashedNamedOnly();
    const before = snapshot();
    snapshotReads.fail = 'EIO';
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: entry.id }))
      .toThrow(expect.objectContaining({ status: 409, message: expect.stringContaining('版の履歴の控えを読み取れませんでした') }));
    expect(snapshot()).toEqual(before);
    snapshotReads.fail = null;
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: entry.id })).toThrow(expect.objectContaining({ status: 409, message: expect.stringContaining('「初稿」') }));
  });
  // 目録の読み取りに失敗した時に記録用の読み方（壊れた目録を脇へ退けて空とみなす）を使うと、版が無いとみなして素材を消してしまう。
  it('版の履歴の目録が一時的な I/O エラーで読めない時は完全削除を断り（409）、目録を脇へ退けず、何も消さない', async () => {
    const { entry } = await trashedNamedOnly();
    const versionsDir = join(project, '.harness/versions'), files = readdirSync(versionsDir).sort(), before = snapshot();
    snapshotReads.indexFail = 'EIO';
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: entry.id }))
      .toThrow(expect.objectContaining({ status: 409, message: '版の履歴の目録を読み取れませんでした。ドライブの状態を確かめてから、もう一度やり直してください' }));
    expect(snapshot()).toEqual(before);
    expect(readdirSync(versionsDir).sort()).toEqual(files);
    snapshotReads.indexFail = null;
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: entry.id })).toThrow(expect.objectContaining({ status: 409, message: expect.stringContaining('「初稿」') }));
  });
  it('版の履歴の目録が読めても中身が不正な時は完全削除を断り（409）、目録を書き換えない', async () => {
    const { entry } = await trashedNamedOnly();
    const index = join(project, '.harness/versions/index.json');
    writeFileSync(index, '{ 壊れた目録');
    const files = readdirSync(join(project, '.harness/versions')).sort(), before = snapshot();
    expect(() => purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: entry.id }))
      .toThrow(expect.objectContaining({ status: 409, message: expect.stringContaining('版の履歴の目録を読み取れませんでした') }));
    expect(snapshot()).toEqual(before);
    expect(readdirSync(join(project, '.harness/versions')).sort()).toEqual(files);
    expect(readFileSync(index, 'utf8')).toBe('{ 壊れた目録');
  });
  it('版の履歴の目録が無い（履歴が無い）時は完全削除できる', async () => {
    const { entry } = await trashedNamedOnly();
    rmSync(join(project, '.harness/versions/index.json'));
    expect(purgeSequenceAssetTrash(project, sessions, { sessionId: sessionId(), entryId: entry.id })).toEqual({ removed: 1 });
  });
});

describe('戻す途中で文書へ入れられない時（ファイルだけ戻った途中の状態を作らない）', () => {
  it('古い版で戻そうとすると 409 で、ファイルも記録もゴミ箱に残り、文書は変わらない', async () => {
    const asset = await managed();
    execute({ type: 'remove-asset', assetId: asset.id });
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    const [entry] = listTrash(project), leaf = asset.file.split('/').at(-1)!;
    const before = sessions.open(project).document;

    await expect(restoreSequenceAssetFromTrash(project, sessions, restoreInput(entry!.id, -1)))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining('ゴミ箱に戻しました') });
    expect(existsSync(join(project, asset.file))).toBe(false);
    expect(existsSync(join(project, asset.file) + '.json')).toBe(false);
    const [kept] = listTrash(project);
    expect(listTrash(project)).toHaveLength(1);
    expect(kept).toMatchObject({ kind: 'asset', assetId: asset.id, originalPath: asset.file });
    expect(readdirSync(join(project, TRASH_DIR, kept!.id)).sort()).toEqual([leaf, `${leaf}.json`]);
    expect(sessions.open(project).document).toEqual(before);
    // もう一度、いまの版で戻せば文書に入る。
    expect((await restoreSequenceAssetFromTrash(project, sessions, restoreInput(kept!.id))).document.assets.some(item => item.id === asset.id)).toBe(true);
  });

  it('戻す確認の間に別の操作で素材が文書へ戻っていたら、文書へ入れられなくてもファイルはゴミ箱へ戻さず元の場所に残す', async () => {
    const asset = await managed();
    execute({ type: 'remove-asset', assetId: asset.id });
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    const [entry] = listTrash(project);
    // 別の画面や AI の取り消しで、素材が文書へ戻った（この要求の版は古くなる）。
    execute({ type: 'undo' } as never);
    const before = sessions.open(project).document;
    expect(before.assets.map(item => item.id)).toContain(asset.id);

    await expect(restoreSequenceAssetFromTrash(project, sessions, restoreInput(entry!.id, -1)))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining('そのまま残しました') });
    // 文書が使っている素材のファイルは元の場所にあり、台帳も読める。ゴミ箱には残らない。
    expect(existsSync(join(project, asset.file))).toBe(true);
    expect((await registeredSequenceAssets(project)).some(item => item.id === asset.id)).toBe(true);
    expect(listTrash(project)).toEqual([]);
    expect(sessions.open(project).document).toEqual(before);
  });

  it('リンク素材を戻す途中で失敗し、ゴミ箱へ戻す鍵を待つ間に別の操作で素材が文書へ戻ったら、リンクと台帳は元の場所に残す', async () => {
    const original = join(root, '元の効果音.wav'); writeFileSync(original, wav(5));
    const asset = await registerSequenceReference(project, original, '元の効果音.wav');
    execute({ type: 'register-assets', assets: [asset] }); save();
    execute({ type: 'remove-asset', assetId: asset.id });
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    const [entry] = listTrash(project), input = restoreInput(entry!.id, -1);
    // 1 回目の鍵＝ファイルを戻す時は何もしない。2 回目の鍵＝ゴミ箱へ戻す時に、取り消しで素材が文書へ戻る（鍵を待つ間に届いた別の要求）。
    lockHooks.push(() => undefined, () => { execute({ type: 'undo' } as never); });

    await expect(restoreSequenceAssetFromTrash(project, sessions, input)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('そのまま残しました') });
    expect(lockHooks).toEqual([]);
    expect(sessions.open(project).document.assets.some(item => item.id === asset.id)).toBe(true);
    expect(lstatSync(join(project, asset.file)).isSymbolicLink()).toBe(true);
    expect((await registeredSequenceAssets(project)).some(item => item.id === asset.id)).toBe(true);
    expect(listTrash(project)).toEqual([]);
    expect(readFileSync(original)).toEqual(wav(5));
  });

  it('同じ中身が戻し先に既にある時に文書へ入れられなければ、ゴミ箱の項目を消さずに残す', async () => {
    const asset = await managed();
    execute({ type: 'remove-asset', assetId: asset.id });
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    const [entry] = listTrash(project);
    const source = join(root, 'again.wav'); writeFileSync(source, wav()); await importSequenceAsset(project, source, '効果音.wav'); // 同じ中身を取り込み直した（文書には入れていない）
    const before = sessions.open(project).document;

    await expect(restoreSequenceAssetFromTrash(project, sessions, restoreInput(entry!.id, -1))).rejects.toMatchObject({ status: 409 });
    expect(listTrash(project).map(item => item.id)).toEqual([entry!.id]);
    expect(existsSync(join(project, TRASH_DIR, entry!.id, asset.file.split('/').at(-1)!))).toBe(true);
    // 取り込み直した分は戻し先にそのまま残る。
    expect(readFileSync(join(project, asset.file))).toEqual(wav());
    expect(sessions.open(project).document).toEqual(before);
  });
});

describe('巻き戻しが失敗した時・ファイルを元の場所に残した時（見えない状態を作らない）', () => {
  const diskFull = () => { throw new Error('ディスクに書けません'); };
  async function trashed(): Promise<{ asset: SequenceAsset; entryId: string }> {
    const asset = await managed();
    execute({ type: 'remove-asset', assetId: asset.id });
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    return { asset, entryId: listTrash(project)[0]!.id };
  }

  it('ゴミ箱へ戻す処理が失敗したら、元の理由と「ファイルは元の場所にある」ことを返し、応答に素材を載せる（外した素材の枠からやり直せる）', async () => {
    const { asset, entryId } = await trashed();
    const before = sessions.open(project).document;
    trashHooks.move.push(diskFull);
    const failure = await restoreSequenceAssetFromTrash(project, sessions, restoreInput(entryId, -1)).catch(error => error);
    expect(failure).toMatchObject({ status: 409, asset });
    expect(failure.message).toContain('ディスクに書けません');
    expect(failure.message).toContain('編集内容が更新されています');
    expect(failure.message).toContain('ファイルは元の場所にあります');
    expect(existsSync(join(project, asset.file))).toBe(true);
    expect((await registeredSequenceAssets(project)).some(item => item.id === asset.id)).toBe(true);
    expect(sessions.open(project).document).toEqual(before);
  });

  it('リンク素材で、ゴミ箱へ戻す鍵が取れなかった時も同じく元の場所に残して素材を載せる', async () => {
    const original = join(root, '鍵.wav'); writeFileSync(original, wav(7));
    const asset = await registerSequenceReference(project, original, '鍵.wav');
    execute({ type: 'register-assets', assets: [asset] }); save();
    execute({ type: 'remove-asset', assetId: asset.id });
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    const input = restoreInput(listTrash(project)[0]!.id, -1);
    lockHooks.push(() => undefined, () => { throw new Error('参照素材の接続を変更しています'); });
    const failure = await restoreSequenceAssetFromTrash(project, sessions, input).catch(error => error);
    expect(failure).toMatchObject({ status: 409, asset });
    expect(failure.message).toContain('ファイルは元の場所にあります');
    expect(lstatSync(join(project, asset.file)).isSymbolicLink()).toBe(true);
    expect(readFileSync(original)).toEqual(wav(7));
  });

  it('先に別の要求がゴミ箱へ移していて戻せなかった時は、元の場所に無いので素材を載せず、一覧の読み直しを促す', async () => {
    const { asset, entryId } = await trashed();
    const actual = await vi.importActual<typeof import('../trashStore')>('../trashStore');
    trashHooks.move.push(() => { actual.moveAssetBundleToTrash(project, asset.file, { companions: [`${asset.file.split('/').at(-1)}.json`], assetId: asset.id, displayName: asset.name, mediaType: 'effect' }, { link: false }); });
    const failure = await restoreSequenceAssetFromTrash(project, sessions, restoreInput(entryId, -1)).catch(error => error);
    expect(failure.status).toBe(409);
    expect(failure.asset).toBeUndefined();
    expect(failure.message).toContain('ゴミ箱の一覧を読み直してください');
    expect(listTrash(project)).toEqual([expect.objectContaining({ assetId: asset.id })]);
  });

  it('保存済みの内容だけが使っている素材は、元の場所に残した理由をそのとおりに言い、素材を載せる', async () => {
    const { asset, entryId } = await trashed();
    // 取り消して置き、保存してから、また外す（編集中の文書には無く、保存済みの文書だけが使っている）。
    execute({ type: 'undo' } as never);
    const clip = effectClip(asset);
    execute({ type: 'insert', clips: [clip] }); save();
    execute({ type: 'delete', clipIds: [clip.id] });
    execute({ type: 'remove-asset', assetId: asset.id });
    const failure = await restoreSequenceAssetFromTrash(project, sessions, restoreInput(entryId, -1)).catch(error => error);
    expect(failure).toMatchObject({ status: 409, asset });
    expect(failure.message).toContain('保存済みの内容が使っているため、ファイルは元の場所に残しました');
    expect(existsSync(join(project, asset.file))).toBe(true);
  });

  it('使われているか確かめられない時は、確かめられないと言い、ファイルを残して素材を載せる', async () => {
    const { asset, entryId } = await trashed();
    const inspect = sessions.inspect.bind(sessions);
    vi.spyOn(sessions, 'inspect').mockImplementation((directory, id, follow) => { if (follow) throw new Error('編集セッションを読めません'); return inspect(directory, id, follow); });
    const failure = await restoreSequenceAssetFromTrash(project, sessions, restoreInput(entryId, -1)).catch(error => error);
    expect(failure).toMatchObject({ status: 409, asset });
    expect(failure.message).toContain('案件で使われているか確かめられないため、ファイルは元の場所に残しました');
    expect(existsSync(join(project, asset.file))).toBe(true);
  });

  it('文書へ入れた後のゴミ箱の片付け（同じ中身が既にあった分）が失敗しても、復元は成功として返す', async () => {
    const { asset, entryId } = await trashed();
    const source = join(root, 'again2.wav'); writeFileSync(source, wav()); await importSequenceAsset(project, source, '効果音.wav');
    trashHooks.empty.push(() => { throw new Error('片付けに失敗'); });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const state = await restoreSequenceAssetFromTrash(project, sessions, restoreInput(entryId));
    expect(state.document.assets.some(item => item.id === asset.id)).toBe(true);
    expect(warn).toHaveBeenCalled();
  });

  it('旧画面の素材が取り込めなければ、public/ に戻したファイルをゴミ箱へ入れ直して 422 を返す', async () => {
    mkdirSync(join(project, 'public/se'), { recursive: true });
    writeFileSync(join(project, 'public/se/broken.wav'), 'これは音声ではない');
    moveToTrash(project, 'public/se/broken.wav', 'se');
    const legacy = listTrash(project)[0]!;
    await expect(restoreSequenceAssetFromTrash(project, sessions, restoreInput(legacy.id))).rejects.toMatchObject({ status: 422, message: expect.stringContaining('ゴミ箱に戻しました') });
    expect(existsSync(join(project, 'public/se/broken.wav'))).toBe(false);
    expect(listTrash(project)).toEqual([expect.objectContaining({ kind: 'se', name: 'broken.wav', originalPath: 'public/se/broken.wav' })]);
  });

  it('旧画面の動画の戻し先が本編動画のリンクなら、リンクにも記録にも触れずに 409 で断る', async () => {
    mkdirSync(join(project, 'public'), { recursive: true });
    writeFileSync(join(project, 'public/main.mp4'), 'OLD-COPY');
    const legacy = moveToTrash(project, 'public/main.mp4', 'video');
    const outside = join(root, '外付けの本編.mp4'); writeFileSync(outside, 'EXTERNAL');
    symlinkSync(outside, join(project, 'public/main.mp4'));
    mkdirSync(join(project, '.sme'), { recursive: true }); writeFileSync(join(project, '.sme/videoLink.json'), '{"link":true}');
    await expect(restoreSequenceAssetFromTrash(project, sessions, restoreInput(legacy.id))).rejects.toMatchObject({ status: 409 });
    expect(lstatSync(join(project, 'public/main.mp4')).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(project, '.sme/videoLink.json'), 'utf8')).toBe('{"link":true}');
    expect(listTrash(project).map(item => item.id)).toEqual([legacy.id]);
  });
});

describe('旧画面の素材の取り込みの複製・案内文・状態コード', () => {
  const managedFiles = () => existsSync(join(project, '.harness/assets')) ? readdirSync(join(project, '.harness/assets')).filter(name => !name.startsWith('.')).sort() : [];
  function legacyEffect(bytes: Buffer): string {
    mkdirSync(join(project, 'public/se'), { recursive: true });
    writeFileSync(join(project, 'public/se/beep.wav'), bytes);
    return moveToTrash(project, 'public/se/beep.wav', 'se').id;
  }

  it('旧画面の素材を戻して取り込んだ後に文書へ入れられなければ、その時に作った複製（本体と台帳）を片付け、元ファイルはゴミ箱へ入れ直す', async () => {
    const entryId = legacyEffect(wav(21));
    expect(managedFiles()).toEqual([]);
    await expect(restoreSequenceAssetFromTrash(project, sessions, restoreInput(entryId, -1))).rejects.toMatchObject({ status: 409 });
    expect(managedFiles()).toEqual([]);
    expect(existsSync(join(project, 'public/se/beep.wav'))).toBe(false);
    expect(listTrash(project)).toEqual([expect.objectContaining({ kind: 'se', originalPath: 'public/se/beep.wav' })]);
  });

  it('取り込む前から同じ中身の素材があった時は、文書へ入れられなくても複製を消さない', async () => {
    const source = join(root, 'same.wav'); writeFileSync(source, wav(22));
    const existing = await importSequenceAsset(project, source, 'same.wav');
    const before = managedFiles();
    expect(before).toEqual([existing.file.split('/').at(-1), `${existing.file.split('/').at(-1)}.json`]);
    const entryId = legacyEffect(wav(22));
    await expect(restoreSequenceAssetFromTrash(project, sessions, restoreInput(entryId, -1))).rejects.toMatchObject({ status: 409 });
    expect(managedFiles()).toEqual(before);
  });

  it('取り込む前の素材の顔ぶれが読めない時は、戻す前に断り、取り込む前からあった素材を巻き戻しで消さない', async () => {
    const source = join(root, 'same.wav'); writeFileSync(source, wav(24));
    const existing = await importSequenceAsset(project, source, 'same.wav');
    const before = managedFiles();
    const entryId = legacyEffect(wav(24));
    snapshotReads.assetsListFail = true;
    await expect(restoreSequenceAssetFromTrash(project, sessions, restoreInput(entryId, -1))).rejects.toThrow();
    expect(snapshotReads.assetsListFail).toBe(false); // 読み取りの失敗が実際に起きた
    expect(managedFiles()).toEqual(before);
    expect(existsSync(join(project, existing.file))).toBe(true);
    expect(listTrash(project)).toEqual([expect.objectContaining({ id: entryId, originalPath: 'public/se/beep.wav' })]);
  });

  it('旧画面の素材で巻き戻しにも失敗した時は、旧画面の元ファイルと取り込んだ複製がどこにあるかを書き、複製を枠へ載せる', async () => {
    const entryId = legacyEffect(wav(23));
    trashHooks.legacyMove.push(() => { throw new Error('ゴミ箱に書けません'); });
    const failure = await restoreSequenceAssetFromTrash(project, sessions, restoreInput(entryId, -1)).catch(error => error);
    expect(failure.status).toBe(409);
    expect(failure.message).toContain('旧画面の元ファイルは public/se/beep.wav にあります');
    expect(failure.message).toMatch(/取り込んだ複製は \.harness\/assets\/[a-f0-9]{64}\.wav にあります/);
    expect(failure.asset?.file).toMatch(/^\.harness\/assets\//);
    expect(existsSync(join(project, 'public/se/beep.wav'))).toBe(true);
  });

  it('素材を応答に載せない時（文書に入っている）は、「外した素材」から移せるとは案内しない', async () => {
    const original = join(root, '文書に戻る.wav'); writeFileSync(original, wav(24));
    const asset = await registerSequenceReference(project, original, '文書に戻る.wav');
    execute({ type: 'register-assets', assets: [asset] }); save();
    execute({ type: 'remove-asset', assetId: asset.id });
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    execute({ type: 'undo' } as never); // 素材は文書に戻った（ファイルはゴミ箱）
    const input = restoreInput(listTrash(project)[0]!.id, -1);
    lockHooks.push(() => undefined, () => { throw new Error('参照素材の接続を変更しています'); });
    const failure = await restoreSequenceAssetFromTrash(project, sessions, input).catch(error => error);
    expect(failure.status).toBe(409);
    expect(failure.asset).toBeUndefined();
    expect(failure.message).toContain('ファイルは元の場所にあります');
    expect(failure.message).not.toContain('外した素材');
  });

  it('文書へ入れられなかった理由の編集エラーは、共通の状態コード（版の食い違いは 409）と code・targets を残す', async () => {
    const asset = await managed();
    execute({ type: 'remove-asset', assetId: asset.id });
    await moveSequenceAssetToTrash(project, sessions, { sessionId: sessionId(), assetId: asset.id });
    const failure = await restoreSequenceAssetFromTrash(project, sessions, restoreInput(listTrash(project)[0]!.id, -1)).catch(error => error);
    expect(failure).toMatchObject({ status: 409, code: 'REVISION_CONFLICT', targets: [] });
  });
});

describe('素材のゴミ箱の経路（/api/sequence/asset-trash）', () => {
  let server: Server, origin = '';
  beforeEach(async () => {
    server = createServer((req, res) => { void handleApi(req, res, new URL(req.url!, 'http://localhost'), root).catch(error => { sendApiError(res, error); }); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });
  const post = (route: string, body: unknown) => fetch(`${origin}/api${route}?id=case`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  async function json<T>(response: Response, status = 200): Promise<T> {
    const body = await response.json(); expect(response.status, JSON.stringify(body)).toBe(status); return body as T;
  }

  it('復元が失敗してファイルを元の場所に残した時は、応答（409）に素材を載せる', async () => {
    const uploaded = await json<{ asset: SequenceAsset }>(await fetch(`${origin}/api/sequence/upload?id=case&name=${encodeURIComponent('残る.wav')}&role=effect`, { method: 'POST', body: new Uint8Array(wav(11)) }));
    let state = await json<{ sessionId: string; document: { revision: number } }>(await post('/sequence/session', {}));
    state = await json(await post('/sequence/register', { sessionId: state.sessionId, expectedRevision: state.document.revision, executionId: randomUUID(), assetIds: [uploaded.asset.id] }));
    state = await json(await post('/sequence/command', { sessionId: state.sessionId, expectedRevision: state.document.revision, executionId: randomUUID(), command: { type: 'remove-asset', assetId: uploaded.asset.id } }));
    await json(await post('/sequence/asset-trash', { sessionId: state.sessionId, assetId: uploaded.asset.id }));
    const entryId = listTrash(project)[0]!.id;
    trashHooks.move.push(() => { throw new Error('ディスクに書けません'); });
    const body = await json<{ error: string; asset: SequenceAsset }>(await post('/sequence/asset-trash/restore',
      { sessionId: state.sessionId, expectedRevision: state.document.revision - 1, executionId: randomUUID(), entryId }), 409);
    expect(body.asset).toEqual(uploaded.asset);
    expect(body.error).toContain('ファイルは元の場所にあります');
    expect(body).toMatchObject({ code: 'REVISION_CONFLICT' });
  });

  it('取り込んだ効果音を外してゴミ箱へ移し、一覧に名前・種類が出て、戻すと文書へ入れ直せ、完全削除で消える', async () => {
    const uploaded = await json<{ asset: SequenceAsset }>(await fetch(`${origin}/api/sequence/upload?id=case&name=${encodeURIComponent('ぽん.wav')}&role=effect`, { method: 'POST', body: new Uint8Array(wav(9)) }));
    let state = await json<{ sessionId: string; document: { revision: number; assets: SequenceAsset[] } }>(await post('/sequence/session', {}));
    state = await json(await post('/sequence/register', { sessionId: state.sessionId, expectedRevision: state.document.revision, executionId: randomUUID(), assetIds: [uploaded.asset.id] }));
    // 文書に入ったままでは移せない。
    expect((await json<{ error: string }>(await post('/sequence/asset-trash', { sessionId: state.sessionId, assetId: uploaded.asset.id }), 409)).error).toContain('案件から外して');
    state = await json(await post('/sequence/command', { sessionId: state.sessionId, expectedRevision: state.document.revision, executionId: randomUUID(), command: { type: 'remove-asset', assetId: uploaded.asset.id } }));
    await json(await post('/sequence/asset-trash', { sessionId: state.sessionId, assetId: uploaded.asset.id }));

    const listed = await json<{ entries: Array<{ id: string; name: string; type: string; deletedAt: string; link: boolean }> }>(await fetch(`${origin}/api/sequence/asset-trash?id=case`));
    expect(listed.entries).toEqual([{ id: expect.any(String), name: 'ぽん.wav', type: '効果音', deletedAt: expect.any(String), link: false }]);
    const entryId = listed.entries[0]!.id;
    // 従来の復元経路は素材の組を断る（本体だけ戻して台帳を失わない）。
    expect((await post('/trash/restore', { id: 'case', entryId })).status).toBe(409);

    // 版を付けない古い形の要求は断る（ファイルを戻すのと文書へ入れるのを 1 回で行うため）。
    expect((await post('/sequence/asset-trash/restore', { sessionId: state.sessionId, entryId })).status).toBe(400);
    const restored = await json<{ assetId: string; sessionId: string; document: { revision: number; assets: SequenceAsset[] } }>(await post('/sequence/asset-trash/restore',
      { sessionId: state.sessionId, expectedRevision: state.document.revision, executionId: randomUUID(), entryId }));
    expect(restored.assetId).toBe(uploaded.asset.id);
    expect(restored.document.revision).toBe(state.document.revision + 1);
    state = restored;
    expect(state.document.assets.find(asset => asset.id === uploaded.asset.id)?.origin).toEqual({ kind: 'import', role: 'effect' });

    state = await json(await post('/sequence/command', { sessionId: state.sessionId, expectedRevision: state.document.revision, executionId: randomUUID(), command: { type: 'remove-asset', assetId: uploaded.asset.id } }));
    await json(await post('/sequence/asset-trash', { sessionId: state.sessionId, assetId: uploaded.asset.id }));
    // 何を消すかはワイヤ上で明示する（省略で全消しにしない）。
    expect((await post('/sequence/asset-trash/purge', { sessionId: state.sessionId })).status).toBe(400);
    expect(await json(await post('/sequence/asset-trash/purge', { sessionId: state.sessionId, all: true }))).toEqual({ removed: 1 });
    expect(listTrash(project)).toEqual([]);
    expect(readdirSync(join(project, TRASH_DIR)).filter(name => name !== 'trash-manifest.json')).toEqual([]);
  });
});
