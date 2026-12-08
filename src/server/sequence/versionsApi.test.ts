import { chmodSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleApi } from '../plugin';
import { sendApiError } from '../http';
import { createImportedProject, type ImportedProjectFixture } from '../learning/__fixtures__/importedProject';
import type { SequenceSessionState } from './service';
import { recordVersion, versionCheckTesting } from './versions';
import { listTrash, moveAssetBundleToTrash, moveToTrash } from '../trashStore';

// 同期の lstat（lstatSync）の呼ばれた場所を記録する（素材の観測が同期に戻っていないかを見る）。
const syncHooks = vi.hoisted(() => ({ lstatSync: null as ((path: string) => void) | null }));
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>();
  const lstatSync = ((...args: Parameters<typeof actual.lstatSync>) => { syncHooks.lstatSync?.(String(args[0])); return actual.lstatSync(...args); }) as typeof actual.lstatSync;
  return { ...actual, lstatSync, default: { ...actual, lstatSync } };
});
// hang に入れた場所の lstat は release を呼ぶまで戻らない（応答しないドライブ）。beforeStat・beforeLstat は stat・lstat の前に path ごとに呼ぶ。
const asyncHooks = vi.hoisted(() => ({ hang: null as string | null, release: [] as Array<() => void>, beforeStat: null as ((path: string) => void) | null,
  beforeLstat: null as ((path: string) => void) | null }));
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>();
  const lstat = (async (...args: Parameters<typeof actual.lstat>) => {
    asyncHooks.beforeLstat?.(String(args[0]));
    if (String(args[0]) === asyncHooks.hang) await new Promise<void>(resolve => asyncHooks.release.push(resolve));
    return actual.lstat(...args);
  }) as typeof actual.lstat;
  const stat = ((...args: Parameters<typeof actual.stat>) => { asyncHooks.beforeStat?.(String(args[0])); return actual.stat(...args); }) as typeof actual.stat;
  return { ...actual, lstat, stat, default: { ...actual, lstat, stat } };
});
const defaultLimitMs = versionCheckTesting.limitMs;

let fixture: ImportedProjectFixture, server: Server, origin: string;
beforeEach(async () => {
  fixture = await createImportedProject();
  server = createServer((req, res) => { void handleApi(req, res, new URL(req.url!, 'http://localhost'), fixture.root).catch(error => sendApiError(res, error)); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  syncHooks.lstatSync = null; asyncHooks.hang = null; asyncHooks.beforeStat = null; asyncHooks.beforeLstat = null; versionCheckTesting.limitMs = defaultLimitMs;
  for (const release of asyncHooks.release.splice(0)) release();
  server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); fixture.cleanup();
});

async function call<T>(route: string, body?: unknown, project = 'case-a'): Promise<{ status: number; json: T }> {
  const response = await fetch(`${origin}/api/sequence${route}?id=${encodeURIComponent(project)}`, body === undefined ? {}
    : { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body) });
  return { status: response.status, json: await response.json() as T };
}
type Entry = { id: string; kind: string; contentHash: string; counts: Record<string, number>; label?: string };

describe('/api/sequence/versions（画面の版の履歴が使う経路）', () => {
  // 版の記録は保存の中で済む（記録を待つ節目が無い）ので、一覧は版だけを返す。
  it('一覧は版だけを返し、記録を待つ件数（pending）を添えない', async () => {
    recordVersion(fixture.dir, { kind: 'manual', document: fixture.document });
    const listed = (await call<{ entries: Entry[] }>('/versions')).json;
    expect(Object.keys(listed)).toEqual(['entries']);
    expect(listed.entries).toHaveLength(1);
  });
  it('旧版の改名で親が落ちた版を戻す・複製する時に親を復元し、平坦な版では復活させない', async () => {
    const flat = {...fixture.document,materialFolders:[{id:'parent',name:'撮影'},{id:'child',name:'素材'}]};
    const nested = {...flat,materialFolders:[flat.materialFolders[0]!,{id:'child',name:'新版の名前',parentId:'parent'}]};
    const flatVersion=recordVersion(fixture.dir,{kind:'named',label:'平坦',document:flat})!;
    const newVersion=recordVersion(fixture.dir,{kind:'named',label:'新版で保存',document:nested})!;
    const path=(hash:string)=>join(fixture.dir,'.harness','versions',hash+'.json.gz');
    const legacy = {...flat,materialFolders:[flat.materialFolders[0]!,{id:'child',name:'旧版の改名'}]};
    const oldVersion=recordVersion(fixture.dir,{kind:'named',label:'旧版で保存',document:legacy})!;
    // 旧版の改名はフォルダ行だけを作り直し、文書レベルの控えは残す。
    writeFileSync(path(oldVersion.contentHash),gzipSync(JSON.stringify({...legacy,materialFolderParents:{child:'parent'}})));

    let state = (await call<SequenceSessionState>('/session', {})).json;
    for(const [version,folders] of [
      [oldVersion,[flat.materialFolders[0]!,{id:'child',name:'旧版の改名',parentId:'parent'}]],
      [newVersion,nested.materialFolders],
      [flatVersion,flat.materialFolders],
    ] as const){
      const restored=await call<SequenceSessionState>('/versions/restore',{
        sessionId:state.sessionId,expectedRevision:state.document.revision,versionId:version.id,expectedContentHash:version.contentHash,
      });
      expect(restored.status).toBe(200);
      state=restored.json;
      expect(state.document.materialFolders).toEqual(folders);
      expect(state.document).not.toHaveProperty('materialFolderParents');
      const copied=await call<{id:string}>('/versions/duplicate',{versionId:version.id,expectedContentHash:version.contentHash});
      expect(copied.status).toBe(200);
      const opened=await call<SequenceSessionState>('/session',{},copied.json.id);
      expect(opened.json.document.materialFolders).toEqual(folders);
      expect(opened.json.document.clips).toEqual(flat.clips);
      expect(opened.json.document).not.toHaveProperty('materialFolderParents');
    }
    const raw=(hash:string)=>JSON.parse(gunzipSync(readFileSync(path(hash))).toString('utf8'));
    expect(raw(newVersion.contentHash).materialFolderParents).toEqual({child:'parent'});
    expect(raw(flatVersion.contentHash)).not.toHaveProperty('materialFolderParents');
  });
  it('保存すると版が並び、名前付け・比べる・戻す・別案の複製が通る', async () => {
    expect((await call<{ entries: Entry[] }>('/versions')).json.entries).toEqual([]);
    let state = (await call<SequenceSessionState>('/session', {})).json;
    const caption = state.document.clips.find(clip => clip.content.kind === 'telop')!;
    state = (await call<SequenceSessionState>('/command', { sessionId: state.sessionId, expectedRevision: state.document.revision, executionId: 'rename-1',
      command: { type: 'update-clip', clipId: caption.id, patch: { name: '直した字幕' } } })).json;
    state = (await call<SequenceSessionState>('/save', { sessionId: state.sessionId, expectedRevision: state.document.revision,
      expectedSavedRevision: state.savedRevision, executionId: 'save-1' })).json;
    const listed = (await call<{ entries: Entry[] }>('/versions')).json.entries;
    expect(listed.map(entry => entry.kind)).toEqual(['manual', 'start']);
    expect(listed[0]!.counts).toEqual({ clips: 0, captions: 1, audio: 0, other: 0 });

    const named = await call<{ entry: Entry; entries: Entry[] }>('/versions/name', { sessionId: state.sessionId, label: '初稿' });
    expect(named.json.entry).toMatchObject({ kind: 'named', label: '初稿' });

    const compared = await call<{ counts: Record<string, number>; lines: string[]; contentHash: string }>('/versions/compare', { sessionId: state.sessionId, versionId: listed[1]!.id });
    expect(compared.json.counts.captions).toBe(1);
    // 比べた版の中身ハッシュを返す（画面は開いた行の中身と違えば捨てる）
    expect(compared.json.contentHash).toBe(listed[1]!.contentHash);
    expect(compared.json.lines[0]).toMatch(/^字幕: 1 件変更/);

    const restored = await call<SequenceSessionState>('/versions/restore', { sessionId: state.sessionId, expectedRevision: state.document.revision, versionId: listed[1]!.id, expectedContentHash: listed[1]!.contentHash });
    expect(restored.status).toBe(200);
    expect(restored.json.dirty).toBe(false);
    expect(restored.json.document.clips.find(clip => clip.id === caption.id)!.name).toBe(caption.name);
    // 戻す前の今は直前の「初稿」と同じ中身なので、控えはそれを使う（同じ中身の版を重ねない）。
    expect((await call<{ entries: Entry[] }>('/versions')).json.entries.slice(0, 2).map(entry => entry.kind)).toEqual(['restore', 'named']);

    const duplicated = await call<{ id: string }>('/versions/duplicate', { versionId: listed[0]!.id, expectedContentHash: listed[0]!.contentHash });
    expect(duplicated.json.id).toBe('case-a-別案');
    const opened = await call<SequenceSessionState>('/session', {}, duplicated.json.id);
    expect(opened.json.document.clips.find(clip => clip.id === caption.id)!.name).toBe('直した字幕');
  });
  it('戻した結果の保存に失敗したら、編集中の中身を戻す前に帰す（後の自動保存が戻した中身を保存しない）', async () => {
    let state = (await call<SequenceSessionState>('/session', {})).json;
    const caption = state.document.clips.find(clip => clip.content.kind === 'telop')!;
    const rename = async (name: string, executionId: string) => (await call<SequenceSessionState>('/command', { sessionId: state.sessionId,
      expectedRevision: state.document.revision, executionId, command: { type: 'update-clip', clipId: caption.id, patch: { name } } })).json;
    state = await rename('保存した字幕', 'rename-1');
    state = (await call<SequenceSessionState>('/save', { sessionId: state.sessionId, expectedRevision: state.document.revision,
      expectedSavedRevision: state.savedRevision, executionId: 'save-1' })).json;
    const target = (await call<{ entries: Entry[] }>('/versions')).json.entries.at(-1)!;
    state = await rename('未保存の字幕', 'rename-2');
    const harness = join(fixture.dir, '.harness');
    chmodSync(harness, 0o555);
    let failed: { status: number };
    try {
      failed = await call('/versions/restore', { sessionId: state.sessionId, expectedRevision: state.document.revision, versionId: target.id, expectedContentHash: target.contentHash });
    } finally { chmodSync(harness, 0o755); }
    expect(failed.status).toBeGreaterThanOrEqual(400);
    const after = (await call<SequenceSessionState>('/session', {})).json;
    expect(after.document.clips.find(clip => clip.id === caption.id)!.name).toBe('未保存の字幕');
    expect(after.history?.entries.at(-1)).not.toBe('restore-version');
    // 次の保存（自動保存）は戻す前の今を保存する。
    const saved = (await call<SequenceSessionState>('/save', { sessionId: after.sessionId, expectedRevision: after.document.revision,
      expectedSavedRevision: after.savedRevision, executionId: 'save-2' })).json;
    expect(saved.document.clips.find(clip => clip.id === caption.id)!.name).toBe('未保存の字幕');
  });
  it('古い編集版からの戻すは 409、無い版は 404、知らない操作は 404', async () => {
    const state = (await call<SequenceSessionState>('/session', {})).json;
    expect((await call('/versions/restore', { sessionId: state.sessionId, expectedRevision: state.document.revision + 1, versionId: 'x1', expectedContentHash: 'a'.repeat(64) })).status).toBe(409);
    expect((await call('/versions/compare', { sessionId: state.sessionId, versionId: 'missing' })).status).toBe(404);
    expect((await call('/versions/unknown', {})).status).toBe(404);
  });
  it('目録の版と中身ハッシュが違う戻す・複製は 409 で、今の中身も案件の一覧も変えない。ハッシュが無い・形が違えば 400', async () => {
    let state = (await call<SequenceSessionState>('/session', {})).json;
    const caption = state.document.clips.find(clip => clip.content.kind === 'telop')!;
    const save = async (name: string, n: number) => {
      state = (await call<SequenceSessionState>('/command', { sessionId: state.sessionId, expectedRevision: state.document.revision, executionId: `rename-${n}`,
        command: { type: 'update-clip', clipId: caption.id, patch: { name } } })).json;
      state = (await call<SequenceSessionState>('/save', { sessionId: state.sessionId, expectedRevision: state.document.revision,
        expectedSavedRevision: state.savedRevision, executionId: `save-${n}` })).json;
    };
    await save('一回目', 1);
    const shown = (await call<{ entries: Entry[] }>('/versions')).json.entries.find(entry => entry.kind === 'start')!;
    await save('二回目', 2);
    // 画面が見ている版（start）の ID は同じでも、中身ハッシュとして別の値を送る（手での自動保存が同じ ID の中身を更新した状況）
    const stale = shown.contentHash.replace(/^./, c => c === 'f' ? '0' : 'f');
    const projectsBefore = readdirSync(fixture.root).sort();
    const restored = await call<{ error?: string; message?: string }>('/versions/restore', { sessionId: state.sessionId, expectedRevision: state.document.revision, versionId: shown.id, expectedContentHash: stale });
    expect(restored.status).toBe(409);
    expect(JSON.stringify(restored.json)).toContain('この版の中身が更新されました。一覧を読み直してください');
    const after = (await call<SequenceSessionState>('/session', {})).json;
    expect(after.document.clips.find(clip => clip.id === caption.id)!.name).toBe('二回目');
    expect((await call<{ entries: Entry[] }>('/versions')).json.entries.map(entry => entry.kind)).not.toContain('backup');
    const duplicated = await call('/versions/duplicate', { versionId: shown.id, expectedContentHash: stale });
    expect(duplicated.status).toBe(409);
    expect(readdirSync(fixture.root).sort()).toEqual(projectsBefore);
    for (const expectedContentHash of [undefined, 'abc', 'G'.repeat(64)]) {
      expect((await call('/versions/restore', { sessionId: state.sessionId, expectedRevision: state.document.revision, versionId: shown.id, expectedContentHash })).status).toBe(400);
      expect((await call('/versions/duplicate', { versionId: shown.id, expectedContentHash })).status).toBe(400);
    }
  });
  it('参照素材のリンクはあっても参照先が無い版には戻さず 409 で、今の中身も版の履歴も変えない', async () => {
    const REFERENCE = `.harness/references/${'b'.repeat(64)}.mov`, outside = join(fixture.root, 'camera-b.mov');
    writeFileSync(outside, 'external-bytes');
    mkdirSync(join(fixture.dir, '.harness/references'), { recursive: true });
    symlinkSync(outside, join(fixture.dir, REFERENCE));
    const base = fixture.document.assets.find(asset => asset.kind === 'media')!;
    const document = { ...fixture.document, assets: [...fixture.document.assets, { ...base, id: 'reference', name: 'カメラB', file: REFERENCE, fingerprint: 'b'.repeat(64) }] };
    const version = recordVersion(fixture.dir, { kind: 'named', label: '参照あり', document })!;
    rmSync(outside);
    const state = (await call<SequenceSessionState>('/session', {})).json;
    const before = (await call<{ entries: Entry[] }>('/versions')).json.entries;
    const restored = await call<unknown>('/versions/restore', { sessionId: state.sessionId, expectedRevision: state.document.revision, versionId: version.id, expectedContentHash: version.contentHash });
    expect(restored.status).toBe(409);
    expect(JSON.stringify(restored.json)).toContain('「カメラB」の参照先が見つかりません');
    expect((await call<SequenceSessionState>('/session', {})).json.document).toEqual(state.document);
    expect((await call<{ entries: Entry[] }>('/versions')).json.entries).toEqual(before);
  });
  // 参照素材をゴミ箱へ移すとリンクそのものが案件から無くなる。参照先の確かめが先だと「ドライブの接続を確かめて」と誤って案内する。
  it('参照素材のリンクごとゴミ箱にある版に戻す時は、参照先ではなくゴミ箱から戻す案内の 409 を返す', async () => {
    const REFERENCE = `.harness/references/${'b'.repeat(64)}.mov`, outside = join(fixture.root, 'camera-b.mov');
    writeFileSync(outside, 'external-bytes');
    mkdirSync(join(fixture.dir, '.harness/references'), { recursive: true });
    symlinkSync(outside, join(fixture.dir, REFERENCE));
    const base = fixture.document.assets.find(asset => asset.kind === 'media')!;
    const document = { ...fixture.document, assets: [...fixture.document.assets, { ...base, id: 'reference', name: 'カメラB', file: REFERENCE, fingerprint: 'b'.repeat(64) }] };
    const version = recordVersion(fixture.dir, { kind: 'named', label: '参照あり', document })!;
    renameSync(join(fixture.dir, REFERENCE), join(fixture.root, 'trashed-link.mov')); // リンクごとゴミ箱へ
    const state = (await call<SequenceSessionState>('/session', {})).json;
    const restored = await call<unknown>('/versions/restore', { sessionId: state.sessionId, expectedRevision: state.document.revision, versionId: version.id, expectedContentHash: version.contentHash });
    expect(restored.status).toBe(409);
    expect(JSON.stringify(restored.json)).toContain('この版で使う「カメラB」が案件にありません。素材のゴミ箱にある時は');
    expect((await call<SequenceSessionState>('/session', {})).json.document).toEqual(state.document);
  });
  // 版にだけある取り込み済みの素材と参照素材を持つ版を残す（今の文書には無い）。
  function versionWithMedia() {
    const MANAGED = `.harness/assets/${'a'.repeat(64)}.mp4`, REFERENCE = `.harness/references/${'b'.repeat(64)}.mov`, outside = join(fixture.root, 'camera-b.mov');
    mkdirSync(join(fixture.dir, '.harness/assets'), { recursive: true });
    writeFileSync(join(fixture.dir, MANAGED), 'managed-bytes');
    writeFileSync(outside, 'external-bytes');
    mkdirSync(join(fixture.dir, '.harness/references'), { recursive: true });
    symlinkSync(outside, join(fixture.dir, REFERENCE));
    const base = fixture.document.assets.find(asset => asset.kind === 'media')!;
    const document = { ...fixture.document, assets: [...fixture.document.assets, { ...base, id: 'managed', name: 'カメラA', file: MANAGED, fingerprint: 'a'.repeat(64) },
      { ...base, id: 'reference', name: 'カメラB', file: REFERENCE, fingerprint: 'b'.repeat(64) }] };
    return { MANAGED, REFERENCE, version: recordVersion(fixture.dir, { kind: 'named', label: '素材あり', document })! };
  }
  const restore = (state: SequenceSessionState, version: Entry) => call<SequenceSessionState>('/versions/restore',
    { sessionId: state.sessionId, expectedRevision: state.document.revision, versionId: version.id, expectedContentHash: version.contentHash });
  // 素材は外付けの案件に置かれることが多い。戻す前の確かめ（beginRestore の中を含む）を同期の lstat で行うと、応答しないドライブでサーバー全体が止まる。
  it('戻す前の素材の観測が応答しない時は 503 で、同期の lstat を素材に対して呼ばず、編集中の中身も変えない', async () => {
    const { MANAGED, REFERENCE, version } = versionWithMedia();
    const watched = [MANAGED, REFERENCE].map(file => join(fixture.dir, file));
    const syncCalls: string[] = [];
    syncHooks.lstatSync = path => { if (watched.includes(path)) syncCalls.push(path); };
    const state = (await call<SequenceSessionState>('/session', {})).json;
    versionCheckTesting.limitMs = 50;
    asyncHooks.hang = join(fixture.dir, MANAGED);
    const stalled = await restore(state, version);
    expect(stalled.status).toBe(503);
    expect(JSON.stringify(stalled.json)).toContain('ドライブが応答しません');
    expect(asyncHooks.release).toHaveLength(1); // 応答しない観測に実際に当たった
    expect((await call<SequenceSessionState>('/session', {})).json.document).toEqual(state.document);
    // 応答する時は戻せて、素材を同期では一度も調べない
    asyncHooks.hang = null; for (const release of asyncHooks.release.splice(0)) release();
    versionCheckTesting.limitMs = defaultLimitMs;
    const restored = await restore(state, version);
    expect(restored.status).toBe(200);
    expect(restored.json.document.assets.map(asset => asset.id)).toContain('managed');
    expect(syncCalls).toEqual([]);
  });
  // 観測を参照先の確かめ（最大 15 秒×件数）の前に済ませると、待つ間に無くなった素材を「ある」として戻す。
  it('参照先の確かめを待つ間に素材が無くなったら、戻さずに 409', async () => {
    const { MANAGED, REFERENCE, version } = versionWithMedia();
    asyncHooks.beforeStat = path => {
      if (path !== join(fixture.dir, REFERENCE)) return;
      asyncHooks.beforeStat = null; renameSync(join(fixture.dir, MANAGED), join(fixture.root, 'trashed.mp4'));
    };
    const state = (await call<SequenceSessionState>('/session', {})).json;
    const restored = await restore(state, version);
    expect(asyncHooks.beforeStat).toBeNull(); // 参照先の確かめに実際に割り込んだ
    expect(restored.status).toBe(409);
    expect(JSON.stringify(restored.json)).toContain('この版で使う「カメラA」が案件にありません');
    expect((await call<SequenceSessionState>('/session', {})).json.document).toEqual(state.document);
  });
  // 観測の表は素材ごとに 1 回ずつ待つ。先に「ある」と見た素材が、後の素材の観測を待つ間にゴミ箱へ移されたら、表を信じて戻さない。
  it('素材 A の観測の後・素材 B の観測の間に A をゴミ箱へ移すと、戻すは 409 で、編集中の中身は変わらない', async () => {
    const { MANAGED, REFERENCE, version } = versionWithMedia();
    const ledger = `${MANAGED.split('/').at(-1)!}.json`;
    writeFileSync(join(fixture.dir, `${MANAGED}.json`), '{}');
    asyncHooks.beforeLstat = path => {
      if (path !== join(fixture.dir, REFERENCE)) return;
      asyncHooks.beforeLstat = null;
      moveAssetBundleToTrash(fixture.dir, MANAGED, { companions: [ledger], assetId: 'managed', displayName: 'カメラA', mediaType: 'video' }, { link: false });
    };
    const state = (await call<SequenceSessionState>('/session', {})).json;
    const restored = await restore(state, version);
    expect(asyncHooks.beforeLstat).toBeNull(); // B の観測に実際に割り込んだ
    expect(listTrash(fixture.dir).map(entry => entry.assetId)).toEqual(['managed']);
    expect(restored.status).toBe(409);
    expect(JSON.stringify(restored.json)).toContain('この版で使う「カメラA」が案件にありません');
    expect((await call<SequenceSessionState>('/session', {})).json.document).toEqual(state.document);
  });
  // 有無を問うのは、今の文書に無い素材と、今の文書にも載るがゴミ箱にある素材だけ。関係の無い素材の場所が応答しないだけで断らない。
  it('今の文書と同じ素材の場所が応答しなくても、ほかの素材がそろっていれば戻せる', async () => {
    const { version } = versionWithMedia();
    versionCheckTesting.limitMs = 50;
    asyncHooks.hang = join(fixture.dir, 'public/main.mp4'); // 今の文書と版の両方にある素材
    const state = (await call<SequenceSessionState>('/session', {})).json;
    const restored = await restore(state, version);
    expect(restored.status).toBe(200);
    expect(restored.json.document.assets.map(asset => asset.id)).toContain('managed');
    expect(asyncHooks.release).toHaveLength(0); // 今と同じ素材は調べていない
  });
  it('今と同じ中身の版に戻す時は、今の文書にもあってゴミ箱にある素材があっても断らず、何も変えずに 200 を返す', async () => {
    const asset = fixture.document.assets.find(item => item.id === 'se-beep.mp3')!;
    const version = recordVersion(fixture.dir, { kind: 'named', label: '今と同じ', document: fixture.document })!;
    moveToTrash(fixture.dir, asset.file, 'se'); // 旧画面で捨てた: 素材は今の文書と版の両方に残り、ファイルはゴミ箱
    const state = (await call<SequenceSessionState>('/session', {})).json;
    expect(state.document.assets.some(item => item.id === asset.id)).toBe(true);
    const versions = (await call<{ entries: Entry[] }>('/versions')).json.entries;
    const restored = await call<SequenceSessionState>('/versions/restore', { sessionId: state.sessionId, expectedRevision: state.document.revision, versionId: version.id, expectedContentHash: version.contentHash });
    expect(restored.status).toBe(200);
    expect(restored.json.document).toEqual(state.document);
    expect((await call<{ entries: Entry[] }>('/versions')).json.entries).toEqual(versions);
    expect(listTrash(fixture.dir)).toHaveLength(1);
  });
  it('別案の複製は、素材の欠けの見逃しを保存済みではなく編集中の文書で決める（編集中に外した素材は見逃さない）', async () => {
    // 保存済みの文書には素材がある。その中身の版を残し、編集中（未保存）に素材を外してから、ファイルを案件の外へ移す。
    const asset = fixture.document.assets.find(item => item.id === 'se-beep.mp3')!;
    const version = recordVersion(fixture.dir, { kind: 'named', label: '素材あり', document: fixture.document })!;
    let state = (await call<SequenceSessionState>('/session', {})).json;
    const run = async (executionId: string, command: unknown) => {
      state = (await call<SequenceSessionState>('/command', { sessionId: state.sessionId, expectedRevision: state.document.revision, executionId, command })).json;
    };
    await run('delete-1', { type: 'delete', clipIds: state.document.clips.filter(clip => 'assetId' in clip.content && clip.content.assetId === asset.id).map(clip => clip.id) });
    await run('remove-1', { type: 'remove-asset', assetId: asset.id });
    expect(state.dirty).toBe(true);
    expect(state.document.assets.some(item => item.id === asset.id)).toBe(false);
    renameSync(join(fixture.dir, asset.file), join(fixture.root, 'moved-away.mp3'));
    const projects = readdirSync(fixture.root).sort();
    // 保存済みの文書で決めると「前から無い素材」として見逃して複製してしまう。編集中の文書では外した素材なので断る。
    const copied = await call<unknown>('/versions/duplicate', { versionId: version.id, expectedContentHash: version.contentHash });
    expect(copied.status).toBe(409);
    expect(JSON.stringify(copied.json)).toContain(`「${asset.name}」`);
    expect(readdirSync(fixture.root).sort()).toEqual(projects);
  });
});
