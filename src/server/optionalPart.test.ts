import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { importServerModule, optionalPartAt } from './optionalPart';

let dir = '';
beforeAll(async () => { dir = await mkdtemp(join(await realpath(tmpdir()), 'optional-part-')); });
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

describe('optionalPartAt', () => {
  it('ファイルがあれば available は true、load は 1 回だけ読み込む。無ければ missing を投げる', async () => {
    const file = join(dir, 'part.mjs');
    await writeFile(file, 'globalThis.__optionalPartLoads = (globalThis.__optionalPartLoads ?? 0) + 1;\nexport const value = 7;\n');
    const part = optionalPartAt<{ value: number }>(file, () => new Error('missing'));
    expect(await part.available()).toBe(true);
    const [a, b] = await Promise.all([part.load(), part.load()]);
    expect(a.value).toBe(7);
    expect(b).toBe(a);
    expect((globalThis as { __optionalPartLoads?: number }).__optionalPartLoads).toBe(1);
    const absent = optionalPartAt(join(dir, 'nothing.mjs'), () => new RangeError('この部品は無い'));
    expect(await absent.available()).toBe(false);
    await expect(absent.load()).rejects.toThrow(new RangeError('この部品は無い'));
  });
  it('確かめが上限までに戻らなければ「無い」と答え、答えを覚えない', async () => {
    let returnLate!: () => void;
    const stat = vi.fn<(path: string) => Promise<unknown>>().mockImplementationOnce(() => new Promise(resolve => { returnLate = () => resolve({}); })).mockResolvedValue({});
    const part = optionalPartAt(join(dir, 'hung.mjs'), () => new Error('missing'), { stat, limitMs: 20 });
    expect(await part.available()).toBe(false);
    returnLate(); await new Promise(resolve => setTimeout(resolve, 0));
    expect(await part.available()).toBe(true);
    expect(stat).toHaveBeenCalledTimes(2);
  });
  it('権限などで確かめられない時は「無い」と取り違えず unreadable で断り、答えを覚えない。無い（ENOENT）は missing で、覚える', async () => {
    const denied = Object.assign(new Error('denied'), { code: 'EACCES' });
    const stat = vi.fn<(path: string) => Promise<unknown>>().mockRejectedValue(denied);
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const part = optionalPartAt(join(dir, 'locked.mjs'), () => new Error('missing'), { stat, unreadable: () => new Error('unreadable') });
    expect(await part.available()).toBe(false);
    await expect(part.load()).rejects.toThrow('unreadable');
    expect(stat).toHaveBeenCalledTimes(2);   // 覚えていない（load の中で確かめ直した）
    quiet.mockRestore();
  });
  it('ENOENT は missing で断り、答えを覚える', async () => {
    const gone = Object.assign(new Error('gone'), { code: 'ENOENT' });
    const stat = vi.fn<(path: string) => Promise<unknown>>().mockRejectedValue(gone);
    const part = optionalPartAt(join(dir, 'gone.mjs'), () => new Error('missing'), { stat, unreadable: () => new Error('unreadable') });
    await expect(part.load()).rejects.toThrow('missing');
    await part.available();
    expect(stat).toHaveBeenCalledTimes(1);
  });
});

describe('importServerModule と配布版の束', () => {
  describe.skipIf(!(process.features as { typescript?: unknown }).typescript)('素の Node での読み込み', () => {
    let loader: string;
    beforeAll(async () => {
      loader = join(dir, 'optional-loader.mjs');
      await symlink(join(process.cwd(), 'node_modules'), join(dir, 'node_modules'), 'junction');
      // Vite の設定読み込みと同じくローダーを変換し、部品は Node 本来の import で読み込む。
      await build({ entryPoints: ['src/server/optionalPart.ts'], outfile: loader, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
    }, 60_000);
    const run = (script: string) => execFileSync(process.execPath, ['--input-type=module', '-e',
      `import { importServerModule } from ${JSON.stringify(pathToFileURL(loader).href)};\n${script}`,
    ], { timeout: 30_000, encoding: 'utf8' });

    it('引数に readonly を持つ .ts の部品を tsx 経由で読める', async () => {
      const file = join(dir, 'parameter-property.ts');
      await writeFile(file, 'class Part { constructor(readonly value: number) {} }\nexport const value = new Part(7).value;\n');
      expect(run(`console.log((await importServerModule(${JSON.stringify(file)})).value);`).trim()).toBe('7');
    });

    it('束の登録対象の全部品を開発起動でも読める', () => {
      const prebuild = pathToFileURL(join(process.cwd(), 'desktop/prebuild.mjs')).href;
      run(`import { findServerParts } from ${JSON.stringify(prebuild)};
        import { resolve } from 'node:path';
        const parts = findServerParts(process.cwd());
        if (!parts.length) throw new Error('束の登録対象が空です');
        for (const part of parts) {
          try { await importServerModule(resolve(part)); }
          catch (cause) { throw new Error(part, { cause }); }
        }`);
    }, 60_000);
  });

  it('束に登録された部品は、runtime からの相対パスで束の中の実体を返す。登録に無い物は従来どおりファイルから読む', async () => {
    const globals = globalThis as { __harnessRuntimeRoot?: string; __harnessServerParts?: Record<string, () => Promise<unknown>> };
    const bundled = { fromBundle: true };
    const outside = join(dir, 'outside.mjs');
    await writeFile(outside, 'export const fromFile = true;\n');
    globals.__harnessRuntimeRoot = dir;
    globals.__harnessServerParts = { 'src/server/part.ts': async () => bundled };
    try {
      expect(await importServerModule(join(dir, 'src', 'server', 'part.ts'))).toBe(bundled);
      expect(await importServerModule(outside)).toMatchObject({ fromFile: true });
      // 束に無い src の部品は tsx に回さず誤りにし、記録に残す
      await expect(importServerModule(join(dir, 'src', 'server', 'unlisted.ts'))).rejects.toThrow(/束に登録されていない部品です: src\/server\/unlisted\.ts/);
      expect((globalThis as { __harnessUnregisteredParts?: string[] }).__harnessUnregisteredParts).toContain('src/server/unlisted.ts');
      // 継承したプロパティ（toString など）を部品と取り違えない
      await expect(importServerModule(join(dir, 'toString'))).rejects.toThrow();
    } finally {
      delete globals.__harnessRuntimeRoot;
      delete globals.__harnessServerParts;
      delete (globalThis as { __harnessUnregisteredParts?: string[] }).__harnessUnregisteredParts;
    }
  });
});
