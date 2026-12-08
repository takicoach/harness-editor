import { lstat, mkdtemp, mkdir, open, readdir, realpath, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { UnresponsiveFileError } from '../sequence/fsWatch';
import { PluginInstaller } from './installer';

vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, open: vi.fn(fs.open), readdir: vi.fn(fs.readdir) };
});

let root: string, source: string, downloads: string, plugins: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'paid-plugin-fs-')));
  downloads = join(root, 'Downloads');
  await mkdir(downloads);
  source = join(downloads, 'test.harnessplugin');
  await writeFile(source, 'bytes');
  plugins = join(root, 'plugins');
});
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });
const installer = () => new PluginInstaller({
  appVersion: '1.0.0', pluginApi: 1, pluginsRoot: plugins, trustedKeys: new Map(), inventory: () => ({}), fileWaitMs: 50,
});
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
};

it('開く処理で待ちを打ち切り、後から開いたハンドルは閉じる', async () => {
  const late = deferred<FileHandle>(), closed = vi.fn(async () => undefined);
  vi.mocked(open).mockImplementationOnce(() => late.promise);
  const controller = new AbortController();
  const cancel = setTimeout(() => { controller.abort(); late.resolve({ close: closed } as unknown as FileHandle); }, 250);
  try {
    await expect(installer().prepare(source, controller.signal)).rejects.toBeInstanceOf(UnresponsiveFileError);
    await expect(lstat(join(plugins, '.staging'))).rejects.toMatchObject({ code: 'ENOENT' });
    late.resolve({ close: closed } as unknown as FileHandle);
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
  } finally { clearTimeout(cancel); }
});

it('同じ媒体に止まった読みが残っている間は新しい読みを増やさず、close を待たずに返す', async () => {
  const late = deferred<{ bytesRead: number }>(), closed = vi.fn(() => late.promise);
  vi.mocked(open).mockImplementationOnce(async () => ({
    stat: () => lstat(source), read: () => late.promise, close: closed,
  }) as unknown as FileHandle);
  const service = installer(), fallback = setTimeout(() => late.resolve({ bytesRead: 0 }), 300);
  try {
    await expect(service.prepare(source)).rejects.toMatchObject({ operation: 'read', code: 'ETIMEDOUT' });
    expect(closed).toHaveBeenCalledOnce();
    const before = vi.mocked(open).mock.calls.length;
    await expect(service.discover(downloads)).rejects.toBeInstanceOf(UnresponsiveFileError);
    expect(vi.mocked(open).mock.calls).toHaveLength(before);
    await expect(lstat(join(plugins, '.staging'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { clearTimeout(fallback); late.resolve({ bytesRead: 0 }); }
});

it('最後まで読めても閉じる処理の期限で発見を終え、閉じるまでは次の読みを増やさない', async () => {
  const late = deferred<void>();
  const handle = await open(source, 'r');
  const close = vi.fn(() => late.promise);
  vi.mocked(open).mockResolvedValueOnce({ stat: handle.stat.bind(handle), read: handle.read.bind(handle), close } as unknown as FileHandle);
  const service = installer(), fallback = setTimeout(() => late.resolve(), 350);
  try {
    await expect(service.discover(downloads)).rejects.toMatchObject({ operation: 'close', code: 'ETIMEDOUT' });
    expect(close).toHaveBeenCalledOnce();
    const before = vi.mocked(open).mock.calls.length;
    await expect(service.discover(downloads)).rejects.toBeInstanceOf(UnresponsiveFileError);
    expect(vi.mocked(open).mock.calls).toHaveLength(before);
    late.resolve();
    await late.promise;
    expect(await service.discover(downloads)).toEqual([]);
  } finally { clearTimeout(fallback); late.resolve(); await handle.close(); }
});

it('Downloads の一覧が応答しない時は見限り、同じ媒体の一覧を積み増さない', async () => {
  const late = deferred<never[]>();
  vi.mocked(readdir).mockImplementationOnce(() => late.promise);
  const service = installer(), fallback = setTimeout(() => late.resolve([]), 400);
  try {
    await expect(service.discover(downloads)).rejects.toMatchObject({ operation: 'readdir', code: 'ETIMEDOUT' });
    const before = vi.mocked(readdir).mock.calls.length;
    await expect(service.discover(downloads)).rejects.toBeInstanceOf(UnresponsiveFileError);
    expect(vi.mocked(readdir).mock.calls).toHaveLength(before);
  } finally { clearTimeout(fallback); late.resolve([]); }
});
