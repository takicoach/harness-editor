import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, type Plugin } from 'esbuild';
import { afterAll, beforeAll, expect, it } from 'vitest';

// 配布版の Mac アプリは src/server を 1 本に束ねて（desktop/prebuild.mjs）tsx なしの素の Node で動かす。鍵の操作の別のスレッドの入口
// （saveLockWorker.mjs）は束の外のファイルなので、組み立てが同梱する src（desktop/runtime-support.mjs の stageEditorSources）に入り、
// 束ねた後の saveLockThread が import.meta.url の置き換え（sourceLocationPlugin）を通ってそれを見つけて起動できることを確かめる。
const repo = process.cwd();
let dir = '';
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'save-lock-bundle-')); });
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

it('組み立てと同じ同梱・束ね方で、素の Node から鍵の操作の別のスレッドが起動し、鍵を取って外せる', async () => {
  // 1. 組み立てと同じ同梱の処理を、入口と本体だけを持つ偽のリポジトリで流す（試験やフィクスチャを外す絞り込みに掛からないこと）。
  const fakeRepo = join(dir, 'repo'), runtime = join(dir, 'runtime');
  await mkdir(join(fakeRepo, 'src', 'server'), { recursive: true });
  for (const file of ['saveLockWorker.mjs', 'saveLockCore.mjs']) await copyFile(join(repo, 'src/server', file), join(fakeRepo, 'src/server', file));
  for (const folder of ['public', 'project-template']) await mkdir(join(fakeRepo, folder));
  for (const file of ['index.html', 'native-render.html', 'tsconfig.json', 'LICENSE', 'THIRD_PARTY_NOTICES.md']) await writeFile(join(fakeRepo, file), '');
  const support = await import(/* @vite-ignore */ pathToFileURL(join(repo, 'desktop/runtime-support.mjs')).href) as { stageEditorSources: (repo: string, runtime: string) => Promise<void> };
  await support.stageEditorSources(fakeRepo, runtime);
  for (const file of ['saveLockWorker.mjs', 'saveLockCore.mjs'])
    expect(await readFile(join(runtime, 'src/server', file), 'utf8')).toBe(await readFile(join(repo, 'src/server', file), 'utf8'));

  // 2. 配布版のサーバーと同じ置き換え（import.meta.url → runtime の中の元のファイル）で saveLockThread を束ねる。
  const prebuild = await import(/* @vite-ignore */ pathToFileURL(join(repo, 'desktop/prebuild.mjs')).href) as { sourceLocationPlugin: (root: string) => Plugin };
  const bundle = join(dir, 'bundle', 'lock.mjs');
  await build({ absWorkingDir: repo, entryPoints: ['src/server/saveLockThread.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm',
    target: 'node22', packages: 'external', logLevel: 'silent', plugins: [prebuild.sourceLocationPlugin(repo)] });
  expect(await readFile(bundle, 'utf8')).toContain('__harnessSourceUrl("src/server/saveLockThread.ts")');

  // 3. 素の Node（vitest・tsx なし）で、配布版のサーバーの入口（desktop/server-prebuilt.mjs）と同じ __harnessSourceUrl を置いて動かす。
  const lock = join(dir, 'project.lock');
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { existsSync, readFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { pathToFileURL } from 'node:url';
    globalThis.__harnessSourceUrl = rel => pathToFileURL(join(${JSON.stringify(runtime)}, rel)).href;
    const { saveLockThread } = await import(${JSON.stringify(pathToFileURL(bundle).href)});
    const lock = ${JSON.stringify(lock)};
    const acquired = await saveLockThread.run({ op: 'acquire', file: lock, maxAgeMs: 60000 });
    const held = JSON.parse(readFileSync(lock, 'utf8'));
    const busy = await saveLockThread.run({ op: 'acquire', file: lock, maxAgeMs: 60000 });
    const released = await saveLockThread.run({ op: 'release', file: lock, nonce: acquired.nonce });
    console.log(JSON.stringify({ acquired, held, self: process.pid, busy, released, left: existsSync(lock) }));
  `], { cwd: dir, timeout: 30_000, encoding: 'utf8' });
  const result = JSON.parse(output.trim().split('\n').at(-1)!) as { acquired: { ok: boolean; nonce: string }; held: { pid: number; nonce: string }; self: number; busy: unknown; released: unknown; left: boolean };
  expect(result.acquired).toMatchObject({ ok: true, nonce: expect.any(String) });
  // 鍵の持ち主はサーバーのプロセス（別のスレッドでも pid は同じ）。nonce で持ち主を確かめる。
  expect(result.held).toMatchObject({ pid: result.self, nonce: result.acquired.nonce });
  expect(result.busy).toMatchObject({ ok: false, busy: true });
  expect(result.released).toEqual({ ok: true });
  expect(result.left).toBe(false);
}, 60_000);
