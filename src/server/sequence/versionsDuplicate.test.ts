import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SequenceAsset } from '../../core/sequence/model';
import { createImportedProject, type ImportedProjectFixture } from '../learning/__fixtures__/importedProject';
import { SequenceStore } from './store';
import { listVersions, recordVersion, versionCheckTesting } from './versions';
import { duplicateVersionAsProject } from './versionsDuplicate';
import { sequenceContentHash } from './store';

// 版の目録の読み取りの n 回目だけ、別の中身を返す（目録を確かめた後に、別のプロセスが同じ版 ID の中身を更新した状況を作る）。
// path に目録のパスを、at に何回目か、text に返す中身を入れる。
const indexSwap = vi.hoisted(() => ({ path: '', reads: 0, at: 0, text: null as string | null }));
// 同期の lstat（lstatSync）の直後に割り込む。afterLstatSync に入れた関数を、読みの後に path ごとに呼ぶ（素材の観測が同期に戻っていないかを見る）。
const lstatSyncHooks = vi.hoisted(() => ({ afterLstatSync: null as ((path: string) => void) | null }));
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>();
  const readFileSync = ((...args: Parameters<typeof actual.readFileSync>) => {
    if (indexSwap.text !== null && args[0] === indexSwap.path && ++indexSwap.reads === indexSwap.at) return indexSwap.text;
    return actual.readFileSync(...args);
  }) as typeof actual.readFileSync;
  const lstatSync = ((...args: Parameters<typeof actual.lstatSync>) => {
    try { return actual.lstatSync(...args); } finally { lstatSyncHooks.afterLstatSync?.(String(args[0])); }
  }) as typeof actual.lstatSync;
  return { ...actual, readFileSync, lstatSync, default: { ...actual, readFileSync, lstatSync } };
});
// 素材の観測と別案の作成中の素材の読み（node:fs/promises の lstat）に割り込む。beforeLstat に入れた関数を、読みの前に path ごとに呼ぶ。
// afterLstat は読みの戻りの直後に path ごとに呼ぶ。hang に入れた場所の読みは release を呼ぶまで戻らない（応答しないドライブ）。
const lstatHooks = vi.hoisted(() => ({ beforeLstat: null as ((path: string) => void) | null, afterLstat: null as ((path: string) => void) | null,
  hang: null as string | null, release: [] as Array<() => void> }));
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>();
  const lstat = (async (...args: Parameters<typeof actual.lstat>) => {
    const path = String(args[0]);
    lstatHooks.beforeLstat?.(path);
    if (path === lstatHooks.hang) await new Promise<void>(resolve => lstatHooks.release.push(resolve));
    try { return await actual.lstat(...args); } finally { lstatHooks.afterLstat?.(path); }
  }) as typeof actual.lstat;
  return { ...actual, lstat, default: { ...actual, lstat } };
});
// 参照素材の参照先を確かめる（外付けの回転待ちで待つことがある）間に割り込む。duringReferenceCheck を、待つ間に 1 回だけ呼ぶ。
const referenceHooks = vi.hoisted(() => ({ duringReferenceCheck: null as (() => void) | null }));
vi.mock('./versions', async original => {
  const actual = await original<typeof import('./versions')>();
  return { ...actual, assertVersionReferenceTargetsPresent: async (...args: Parameters<typeof actual.assertVersionReferenceTargetsPresent>) => {
    const hook = referenceHooks.duringReferenceCheck; referenceHooks.duringReferenceCheck = null; hook?.();
    return actual.assertVersionReferenceTargetsPresent(...args);
  } };
});
/** 次の目録の読み取りから数えて n 回目だけ、versionId の中身ハッシュを contentHash に替えた目録を返す。 */
function swapIndexAt(project: string, n: number, versionId: string, contentHash: string): void {
  const path = join(project, '.harness/versions/index.json');
  const index = JSON.parse(readFileSync(path, 'utf8')) as { entries: Array<{ id: string; contentHash: string }> };
  for (const entry of index.entries) if (entry.id === versionId) entry.contentHash = contentHash;
  Object.assign(indexSwap, { path, reads: 0, at: n, text: JSON.stringify(index) });
}

let fixture: ImportedProjectFixture;
beforeEach(async () => { fixture = await createImportedProject(); });
afterEach(() => {
  indexSwap.text = null; lstatSyncHooks.afterLstatSync = null; lstatHooks.beforeLstat = null; lstatHooks.afterLstat = null; lstatHooks.hang = null;
  for (const release of lstatHooks.release.splice(0)) release();
  referenceHooks.duringReferenceCheck = null; fixture.cleanup();
});

const MANAGED = `.harness/assets/${'a'.repeat(64)}.mp4`;
const REFERENCE = `.harness/references/${'b'.repeat(64)}.mov`;
function withMedia() {
  // 取り込んだ素材（案件の中の管理領域）と、参照で使う素材（案件の外のファイルへのリンク＋記録）を持つ版を作る。
  mkdirSync(join(fixture.dir, '.harness/assets'), { recursive: true });
  writeFileSync(join(fixture.dir, MANAGED), 'managed-bytes');
  writeFileSync(join(fixture.dir, `${MANAGED}.json`), '{"format":"harness-asset"}\n');
  const outside = join(fixture.root, 'camera-b.mov');
  writeFileSync(outside, 'external-bytes');
  mkdirSync(join(fixture.dir, '.harness/references'), { recursive: true });
  symlinkSync(outside, join(fixture.dir, REFERENCE));
  writeFileSync(join(fixture.dir, `${REFERENCE}.json`), JSON.stringify({ format: 'harness-reference', target: outside }) + '\n');
  const document = structuredClone(fixture.document);
  const base = document.assets.find(asset => asset.kind === 'media')!;
  document.assets.push({ ...base, id: 'managed', file: MANAGED, fingerprint: 'a'.repeat(64) } as SequenceAsset,
    { ...base, id: 'reference', file: REFERENCE, fingerprint: 'b'.repeat(64) } as SequenceAsset);
  return { document, outside, entry: recordVersion(fixture.dir, { kind: 'named', label: '初稿', document })! };
}

describe('別案として複製（版の中身で新しい案件を作る）', () => {
  it('編集データを写し、素材は複製せず同じ物を指す（取り込み済みはハードリンク、参照は同じ参照先）', async () => {
    const { document, outside, entry } = withMedia();
    const { id } = await duplicateVersionAsProject(fixture.root, fixture.dir, entry.id, new AbortController().signal, entry.contentHash);
    expect(id).toBe('case-a-別案');
    const copy = join(fixture.root, id);
    const saved = new SequenceStore(copy).load()!.document;
    expect(saved).toMatchObject({ name: id, revision: 0 });
    expect(saved.id).not.toBe(document.id);
    expect(saved.clips).toEqual(document.clips);
    expect(saved.assets.map(asset => asset.file)).toEqual(expect.arrayContaining(document.assets.map(asset => asset.file)));
    // 取り込み済みの素材は同じ中身（ディスク上の同じ実体）で、台帳の記録も持つ。
    expect(statSync(join(copy, MANAGED)).ino).toBe(statSync(join(fixture.dir, MANAGED)).ino);
    expect(readFileSync(join(copy, `${MANAGED}.json`), 'utf8')).toBe('{"format":"harness-asset"}\n');
    // 参照の素材は同じ参照先へのリンクと同じ記録。
    expect(lstatSync(join(copy, REFERENCE)).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(copy, REFERENCE))).toBe(outside);
    expect(readFileSync(join(copy, `${REFERENCE}.json`), 'utf8')).toBe(readFileSync(join(fixture.dir, `${REFERENCE}.json`), 'utf8'));
    // 案件の中に置いた旧形式の素材（public/）も同じ実体。
    expect(statSync(join(copy, 'public/main.mp4')).ino).toBe(statSync(join(fixture.dir, 'public/main.mp4')).ino);
    // 新しい案件の履歴は「どこから複製したか」の 1 版から始まる。元の案件の履歴は変えない。
    expect(listVersions(copy)).toEqual([expect.objectContaining({ kind: 'start', label: '「case-a」の「初稿」から複製' })]);
    expect(listVersions(fixture.dir)).toHaveLength(1);
  });
  it('複製する中身は、確かめた中身ハッシュの控えから読む（確かめた後に同じ版 ID の中身が替わっても、確かめた中身で作る）', async () => {
    const first = recordVersion(fixture.dir, { kind: 'named', label: '初稿', document: fixture.document })!;
    const edited = structuredClone(fixture.document);
    edited.clips[0]!.name = '二稿で変えた'; edited.revision += 1;
    const second = recordVersion(fixture.dir, { kind: 'named', label: '二稿', document: edited })!;
    swapIndexAt(fixture.dir, 2, first.id, second.contentHash);
    const { id } = await duplicateVersionAsProject(fixture.root, fixture.dir, first.id, new AbortController().signal, first.contentHash);
    expect(new SequenceStore(join(fixture.root, id)).load()!.document.clips).toEqual(fixture.document.clips);
    expect(sequenceContentHash(edited)).not.toBe(first.contentHash);
  });
  it('素材が案件に無い（ゴミ箱にある）版は複製せず、新しい案件のフォルダを作らない', async () => {
    const { entry } = withMedia();
    renameSync(join(fixture.dir, MANAGED), join(fixture.root, 'trashed.mp4'));
    const before = readdirSync(fixture.root).sort();
    await expect(duplicateVersionAsProject(fixture.root, fixture.dir, entry.id, new AbortController().signal, entry.contentHash))
      .rejects.toMatchObject({ code: 'REVISION_CONFLICT', message: expect.stringContaining('ゴミ箱') });
    expect(readdirSync(fixture.root).sort()).toEqual(before);
    expect(existsSync(join(fixture.root, 'case-a-別案'))).toBe(false);
  });
  // 確かめの後・別案を作っている間に素材がゴミ箱へ移されると、見つからないまま成功し、別案では再生できなかった。
  // 確かめの時に既に無かった素材（前から無い。見逃す）と分け、後から無くなった素材なら作るのをやめ、作りかけの案件を残さない。
  it('別案を作っている間に素材が無くなったら 409 で断り、作りかけの案件を残さない', async () => {
    const { entry } = withMedia();
    let reads = 0; // 1 回目は確かめの観測、2 回目が複製の時の読み
    lstatHooks.beforeLstat = path => {
      if (path === join(fixture.dir, MANAGED) && ++reads === 2) { lstatHooks.beforeLstat = null; renameSync(path, join(fixture.root, 'trashed.mp4')); }
    };
    await expect(duplicateVersionAsProject(fixture.root, fixture.dir, entry.id, new AbortController().signal, entry.contentHash))
      .rejects.toMatchObject({ status: 409 });
    expect(existsSync(join(fixture.root, 'case-a-別案'))).toBe(false);
  });
  // 欠けていても許す素材（前から無い）は、参照先を待つ前の確かめの時に決める。待つ間にゴミ箱へ移された素材を「前から無い」としない。
  it('参照先を待つ間に別の素材が無くなったら、前から無い素材とみなさず 409 で断る', async () => {
    const { entry } = withMedia();
    referenceHooks.duringReferenceCheck = () => renameSync(join(fixture.dir, MANAGED), join(fixture.root, 'trashed.mp4'));
    await expect(duplicateVersionAsProject(fixture.root, fixture.dir, entry.id, new AbortController().signal, entry.contentHash))
      .rejects.toMatchObject({ status: 409 });
    expect(existsSync(join(fixture.root, 'case-a-別案'))).toBe(false);
  });
  // 素材の有無は 1 回だけ観測し、欠けの確かめと「前から無い（許す）」の両方をその表で決める。観測を 2 回に分けると、間に無くなった
  // 素材を「前から無い」に入れ、見つからないまま複製が成功する。
  it('確かめの観測の後・許す素材を決める前に素材が無くなっても、前から無い素材に入れず、複製の途中で 409 になる', async () => {
    const { entry } = withMedia();
    let observed = 0;
    lstatHooks.afterLstat = path => {
      if (path !== join(fixture.dir, MANAGED) || ++observed > 1) return;
      renameSync(path, join(fixture.root, 'trashed.mp4')); // 最初の観測の直後に、ゴミ箱へ移される
    };
    await expect(duplicateVersionAsProject(fixture.root, fixture.dir, entry.id, new AbortController().signal, entry.contentHash))
      .rejects.toMatchObject({ status: 409 });
    expect(observed).toBeGreaterThan(0);
    expect(existsSync(join(fixture.root, 'case-a-別案'))).toBe(false);
  });
  // 素材は外付けの案件に置かれることが多い。観測を同期の lstat で行うと、応答しないドライブでサーバー全体が止まる。
  it('複製前の素材の観測が応答しない時は、締め切りで 503 になり、サーバーのイベントループを止めない（同期の lstat を呼ばない）', async () => {
    const { entry } = withMedia();
    const watched = [MANAGED, `${MANAGED}.json`, REFERENCE, `${REFERENCE}.json`].map(file => join(fixture.dir, file));
    const syncCalls: string[] = [];
    lstatSyncHooks.afterLstatSync = path => { if (watched.includes(path)) syncCalls.push(path); };
    // 応答する時: 素材・台帳を同期では一度も調べない
    const { id } = await duplicateVersionAsProject(fixture.root, fixture.dir, entry.id, new AbortController().signal, entry.contentHash);
    expect(syncCalls).toEqual([]);
    rmSync(join(fixture.root, id), { recursive: true });
    // 応答しない時: 締め切りで 503、新しい案件を作らない
    const limitMs = versionCheckTesting.limitMs;
    versionCheckTesting.limitMs = 50;
    try {
      lstatHooks.hang = join(fixture.dir, MANAGED);
      const before = readdirSync(fixture.root).sort();
      await expect(duplicateVersionAsProject(fixture.root, fixture.dir, entry.id, new AbortController().signal, entry.contentHash))
        .rejects.toMatchObject({ status: 503, message: expect.stringContaining('ドライブが応答しません') });
      expect(lstatHooks.release.length).toBe(1); // 応答しない読みに実際に当たった
      expect(syncCalls).toEqual([]);
      expect(readdirSync(fixture.root).sort()).toEqual(before);
    } finally { versionCheckTesting.limitMs = limitMs; }
  });
  // 検証を通らない行は一覧から落ちる。その行が捨てた素材のものなら、素材を「前から無い」と取り違えて欠けたまま複製していた。
  it('ゴミ箱の記録に検証を通らない行がある時、今の文書にも載る素材のファイルが無ければ、戻す・複製は 409 で止まる', async () => {
    const { document, entry } = withMedia();
    renameSync(join(fixture.dir, MANAGED), join(fixture.root, 'trashed.mp4'));
    mkdirSync(join(fixture.dir, '.trash'), { recursive: true });
    writeFileSync(join(fixture.dir, '.trash/trash-manifest.json'), JSON.stringify({ version: 1, entries: [
      { id: '00000000-0000-4000-8000-000000000001', kind: 'asset', name: 'x.mp4', originalPath: MANAGED, deletedAt: 'next-format' }] }));
    const before = readdirSync(fixture.root).sort();
    await expect(duplicateVersionAsProject(fixture.root, fixture.dir, entry.id, new AbortController().signal, entry.contentHash, document))
      .rejects.toMatchObject({ code: 'REVISION_CONFLICT', message: expect.stringContaining('素材のゴミ箱の一覧を読み取れませんでした') });
    expect(readdirSync(fixture.root).sort()).toEqual(before);
  });
  // 確かめが実際の使い方より緩いと、成功と出て再生できない版・案件ができる（読み込みは通常のファイルしか受け付けない）。
  it('参照先が同じ名前のフォルダに置き換わっていたら、参照先の欠けとして複製しない', async () => {
    const { entry, outside } = withMedia();
    rmSync(outside); mkdirSync(outside);
    await expect(duplicateVersionAsProject(fixture.root, fixture.dir, entry.id, new AbortController().signal, entry.contentHash))
      .rejects.toMatchObject({ code: 'REVISION_CONFLICT', message: expect.stringContaining('参照先が見つかりません') });
    expect(existsSync(join(fixture.root, 'case-a-別案'))).toBe(false);
  });
  it('取り込んだ素材の場所が同じ名前のフォルダに置き換わっていたら、素材が無いとして 409 で断る（戻す・複製の確かめ）', async () => {
    const { entry } = withMedia();
    rmSync(join(fixture.dir, MANAGED)); mkdirSync(join(fixture.dir, MANAGED));
    await expect(duplicateVersionAsProject(fixture.root, fixture.dir, entry.id, new AbortController().signal, entry.contentHash))
      .rejects.toMatchObject({ code: 'REVISION_CONFLICT', message: expect.stringContaining('案件にありません') });
    expect(existsSync(join(fixture.root, 'case-a-別案'))).toBe(false);
  });
  it('観測の時にあった素材の台帳が複製の時に無くなっていたら、409 で断り、作りかけの案件を残さない', async () => {
    const { entry } = withMedia();
    let reads = 0; // 1 回目は確かめの観測、2 回目が複製の時の読み
    lstatHooks.beforeLstat = path => {
      if (path === join(fixture.dir, `${MANAGED}.json`) && ++reads === 2) { lstatHooks.beforeLstat = null; renameSync(path, join(fixture.root, 'trashed.json')); }
    };
    await expect(duplicateVersionAsProject(fixture.root, fixture.dir, entry.id, new AbortController().signal, entry.contentHash))
      .rejects.toMatchObject({ status: 409 });
    expect(lstatHooks.beforeLstat).toBeNull(); // 台帳の読みに実際に割り込んだ
    expect(existsSync(join(fixture.root, 'case-a-別案'))).toBe(false);
  });
  it('素材のゴミ箱の一覧が読めない時は、今の文書にも載る欠けた素材をゴミ箱に無いと決めつけず、複製しない', async () => {
    const { document, entry } = withMedia();
    renameSync(join(fixture.dir, MANAGED), join(fixture.root, 'trashed.mp4'));
    mkdirSync(join(fixture.dir, '.trash'), { recursive: true });
    writeFileSync(join(fixture.dir, '.trash/trash-manifest.json'), '{壊れた');
    const before = readdirSync(fixture.root).sort();
    await expect(duplicateVersionAsProject(fixture.root, fixture.dir, entry.id, new AbortController().signal, entry.contentHash, document))
      .rejects.toMatchObject({ code: 'REVISION_CONFLICT', message: expect.stringContaining('素材のゴミ箱の一覧を読み取れませんでした') });
    expect(readdirSync(fixture.root).sort()).toEqual(before);
  });
  it('参照素材のリンクはあっても参照先が無い版は、素材がそろっていないとして複製しない', async () => {
    const { entry, outside } = withMedia();
    renameSync(outside, join(fixture.root, 'unplugged.mov'));
    expect(lstatSync(join(fixture.dir, REFERENCE)).isSymbolicLink()).toBe(true);
    const before = readdirSync(fixture.root).sort();
    await expect(duplicateVersionAsProject(fixture.root, fixture.dir, entry.id, new AbortController().signal, entry.contentHash))
      .rejects.toMatchObject({ code: 'REVISION_CONFLICT', message: expect.stringContaining('参照先が見つかりません') });
    expect(readdirSync(fixture.root).sort()).toEqual(before);
  });
  it('目録の版の中身ハッシュが画面の見ている物と違えば、新しい案件を作らない', async () => {
    const { entry } = withMedia();
    const before = readdirSync(fixture.root).sort();
    await expect(duplicateVersionAsProject(fixture.root, fixture.dir, entry.id, new AbortController().signal, 'f'.repeat(64)))
      .rejects.toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT', message: 'この版の中身が更新されました。一覧を読み直してください' }));
    expect(readdirSync(fixture.root).sort()).toEqual(before);
  });
  it('同じ名前があれば番号を付ける', async () => {
    const { entry } = withMedia();
    await duplicateVersionAsProject(fixture.root, fixture.dir, entry.id, new AbortController().signal, entry.contentHash);
    const second = await duplicateVersionAsProject(fixture.root, fixture.dir, entry.id, new AbortController().signal, entry.contentHash);
    expect(second.id).toBe('case-a-別案2');
  });
  it('素材の場所が通常のファイルでなければ（フォルダ）、素材が無いとして 409 で断り、作りかけの案件を残さない', async () => {
    const document = structuredClone(fixture.document);
    document.assets[0] = { ...document.assets[0]!, file: 'public/sub' };
    const entry = recordVersion(fixture.dir, { kind: 'manual', document })!;
    await expect(duplicateVersionAsProject(fixture.root, fixture.dir, entry.id, new AbortController().signal, entry.contentHash))
      .rejects.toMatchObject({ code: 'REVISION_CONFLICT', message: expect.stringContaining('案件にありません') });
    expect(existsSync(join(fixture.root, 'case-a-別案'))).toBe(false);
  });
});

// 案件を開いておらず、保存ファイル（project.v2.json）の JSON が壊れていると、今の文書の読み込みが投げ、版と素材が正常でも複製できなかった。
// 版から別案を作るのは壊れた保存ファイルからの復旧の手段なので、今の文書が読めない時は「前から無い素材」の見逃しをせずに（全部そろっている時だけ）続ける。
describe('保存ファイルが壊れている案件の版から複製する', () => {
  const corrupt = () => writeFileSync(join(fixture.dir, '.harness/project.v2.json'), '{壊れた');
  it('版の素材が全部そろっていれば、別案を作れる（今の保存ファイルは書き換えない）', async () => {
    const { document, entry } = withMedia();
    // 試験の文書には、ファイルの無い素材（前から無い扱いで見逃されていた物）がある。全部そろえる。
    for (const asset of document.assets) {
      const path = join(fixture.dir, asset.file);
      if (!existsSync(path)) { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, `bytes-${asset.id}`); }
    }
    corrupt();
    const { id } = await duplicateVersionAsProject(fixture.root, fixture.dir, entry.id, new AbortController().signal, entry.contentHash);
    expect(new SequenceStore(join(fixture.root, id)).load()!.document.clips).toEqual(document.clips);
    expect(readFileSync(join(fixture.dir, '.harness/project.v2.json'), 'utf8')).toBe('{壊れた');
  });
  it('今の文書が読めない時は、欠けた素材を「前から無い」と見逃さず、409 で断って何も作らない', async () => {
    const { entry } = withMedia();
    corrupt();
    renameSync(join(fixture.dir, MANAGED), join(fixture.root, 'gone.mp4'));
    await expect(duplicateVersionAsProject(fixture.root, fixture.dir, entry.id, new AbortController().signal, entry.contentHash))
      .rejects.toMatchObject({ code: 'REVISION_CONFLICT', message: expect.stringContaining('案件にありません') });
    expect(existsSync(join(fixture.root, 'case-a-別案'))).toBe(false);
  });
});
