import { afterEach, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 案件の場所を解決した直後に、その案件が消される（利用者がゴミ箱へ移す・試験の後片付け）競合を作る。
const hook = vi.hoisted(() => ({ afterRealpath: undefined as undefined | ((path: string) => void) }));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, realpath: (async (...args: Parameters<typeof actual.realpath>) => {
    const resolved = await actual.realpath(...args);
    hook.afterRealpath?.(String(resolved));
    return resolved;
  }) as typeof actual.realpath };
});
const { cacheDirectory } = await import('./media');

const roots: string[] = [];
afterEach(() => { hook.afterRealpath = undefined; for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'harness-cache-dir-')); roots.push(root);
  const directory = join(root, 'project'); mkdirSync(directory); return directory;
}

it('creates .harness/cache/<kind> inside an existing project', async () => {
  const directory = project();
  const cache = await cacheDirectory(directory, 'audio');
  expect(cache.endsWith(join('.harness', 'cache', 'audio'))).toBe(true);
  expect(existsSync(cache)).toBe(true);
  // 2 回目は既存の場所をそのまま返す。
  expect(await cacheDirectory(directory, 'audio')).toBe(cache);
});

it('does not recreate a project folder that was deleted after its path was resolved', async () => {
  const directory = project();
  hook.afterRealpath = path => { if (path.endsWith(join('', 'project'))) rmSync(path, { recursive: true, force: true }); };
  await expect(cacheDirectory(directory, 'audio')).rejects.toMatchObject({ code: 'ENOENT' });
  // 消えた案件の場所に .harness/cache/audio の骨だけが戻らない（2026-10-15 の e2e で実際に残った）。
  expect(existsSync(directory)).toBe(false);
});

it('does not recreate a deleted .harness folder inside a still existing project either', async () => {
  const directory = project();
  mkdirSync(join(directory, '.harness'));
  hook.afterRealpath = path => { if (path.endsWith(join('', 'project'))) rmSync(join(path, '.harness'), { recursive: true, force: true }); };
  // 案件フォルダが残っていれば、.harness を作り直すのは正しい（新しい案件の最初の準備と同じ）。
  const cache = await cacheDirectory(directory, 'audio');
  expect(existsSync(cache)).toBe(true);
});
