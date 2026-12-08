import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadResearchSources } from './researchSource';

let dirs: string[] = [];
afterEach(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); dirs = []; vi.restoreAllMocks(); });
const source = (id: string) => `export default { id: '${id}', label: 'A', imageHost: 'i.ytimg.com', find: async () => ({ ok: true, videos: [], ownChannelId: null }) };\n`;
/** 提供元の置き場に見立てた一時フォルダ。vite-node は作業フォルダの外の .ts を読めないので、作業フォルダの中に作る（後で消す）。 */
function serverDir(files: Record<string, string>) {
  const dir = mkdtempSync(join(process.cwd(), '.research-sources-test-')); dirs.push(dir);
  for (const [path, text] of Object.entries(files)) { mkdirSync(join(dir, path, '..'), { recursive: true }); writeFileSync(join(dir, path), text); }
  return dir;
}

describe('調べ物の提供元の読み込み', () => {
  it.skipIf(!(process.features as { typescript?: unknown }).typescript || typeof nodeModule.registerHooks !== 'function')('tsx が無い場合は提供元の元の読み込みエラーを保つ', () => {
    // 公開の一覧は失敗の詳細を出さないので、試験用の写しだけからローダーを直接呼ぶ。
    const moduleText = readFileSync(new URL('./researchSource.ts', import.meta.url), 'utf8');
    const dir = serverDir({
      'loader.ts': moduleText + '\nexport { importSource };\n',
      'provider.ts': 'export class Provider { constructor(readonly id: string) {} }\n',
    });
    const script = `import { registerHooks } from 'node:module';
      registerHooks({ resolve(specifier, context, next) {
        if (specifier === 'tsx/esm/api') throw Object.assign(new Error('tsx unavailable'), {code: 'ERR_MODULE_NOT_FOUND'});
        return next(specifier, context);
      } });
      const { importSource } = await import(${JSON.stringify(pathToFileURL(join(dir, 'loader.ts')).href)});
      try { await importSource(${JSON.stringify(join(dir, 'provider.ts'))}); }
      catch (error) { console.log(error.code); }`;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 30_000 });
    expect(out.trim()).toBe('ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX');
  });

  it('<フォルダ>/researchSource.ts の default export だけを集め、読めない物で止まらない（失敗は名前だけを console.error に出す）', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const dir = serverDir({ 'a/researchSource.ts': source('a'), 'b/other.ts': source('b'), 'c/researchSource.ts': 'export default {{{ ←構文エラー\n' });
    const found = await loadResearchSources(dir);
    expect(found.map(item => item.id)).toEqual(['a']);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![0])).toContain('c');
    expect(String(error.mock.calls[0]![0])).not.toContain('構文エラー');
    expect(error.mock.calls[0]).toHaveLength(1);
  });
  it('形が違う物（id が不正・find が無い・default が無い）は飛ばし、フォルダの名前順に返す', async () => {
    const dir = serverDir({
      'z/researchSource.ts': source('zed'), 'm/researchSource.ts': source('Bad Id'), 'n/researchSource.ts': 'export default { id: "n", label: "N", imageHost: "h" };\n',
      'o/researchSource.ts': 'export const x = 1;\n', 'b/researchSource.ts': source('bee'),
    });
    expect((await loadResearchSources(dir)).map(item => item.id)).toEqual(['bee', 'zed']);
  });
  it('提供元のフォルダが無い配布物では 0 個になる', async () => {
    expect(await loadResearchSources(serverDir({ 'x/other.ts': 'export {};\n' }))).toEqual([]);
  });
  // vitest は拡張子なしの相対 import も解決するので、素の Node（npm run edit の vite 設定読み込みと同じ）で別プロセスを立てて確かめる。
  // 実装の確認: これが無いと e2e の提供元が 0 個（ERR_MODULE_NOT_FOUND）になり、設定の節も競合調べも黙って飛ばされた。
  it.skipIf(!(process.features as { typescript?: unknown }).typescript)('素の Node でも、拡張子なしの import や readonly 引数を持つ提供元を tsx 経由で読める', () => {
    const dir = serverDir({ 'a/researchSource.ts': `import { id } from './helper';\n${source('x').replace("id: 'x'", 'id')}`, 'a/helper.ts': "export const id = 'plain-node';\n",
      'b/researchSource.ts': `class Provider { constructor(readonly id: string) {} }\n${source('x').replace("id: 'x'", "id: new Provider('tsx').id")}`,
    });
    const script = `const { loadResearchSources } = await import(${JSON.stringify(pathToFileURL(join(process.cwd(), 'src/server/thumbnail/researchSource.ts')).href)});\n`
      + `console.log(JSON.stringify((await loadResearchSources(${JSON.stringify(dir)})).map(item => item.id)));`;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 });
    expect(JSON.parse(out.trim().split('\n').pop()!)).toEqual(['plain-node', 'tsx']);
  });
});
