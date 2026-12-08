import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { expect, it, vi } from 'vitest';

const { probeExportEntry, factory, part } = vi.hoisted(() => ({ probeExportEntry: vi.fn(), factory: vi.fn(), part: { installed: false } }));
const isExportPart = (file: string | undefined) => file !== undefined && win32.basename(file) === 'projectExchangeExport.paid.ts';
vi.mock('node:fs', async importOriginal => {
  const original = await importOriginal<typeof import('node:fs')>();
  return {
    ...original,
    statSync: new Proxy(original.statSync, {
      apply(target, receiver, args) {
        const [file] = args;
        if (typeof file !== 'string' || !isExportPart(file)) return Reflect.apply(target, receiver, args);
        probeExportEntry(file);
        if (!part.installed) throw Object.assign(new Error('missing export part'), { code: 'ENOENT' });
        return { isFile: () => true };
      },
    }),
  };
});
vi.mock('./optionalPart', async importOriginal => {
  const original = await importOriginal<typeof import('./optionalPart')>();
  return {
    ...original,
    importServerModule: async (file: string) => isExportPart(file)
      ? { createProjectExportApi: factory } : original.importServerModule(file),
  };
});

async function withExportServer(check: (origin: string, counts: number[]) => Promise<void>) {
  const { handleApi } = await import('./plugin');
  const { sendApiError } = await import('./http');
  const { heavyJobCounts } = await import('./systemLoad');
  const root = await mkdtemp(join(tmpdir(), 'harness-no-project-export-'));
  const server = createServer((req, res) => {
    void handleApi(req, res, new URL(req.url!, 'http://localhost'), root).catch(error => sendApiError(res, error));
  });
  try {
    await mkdir(join(root, 'case'));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await check(origin, heavyJobCounts().map(count => count()));
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}

it('keeps ordinary export and load counting available without the target editor export part', async () => {
  vi.resetModules();
  probeExportEntry.mockClear();
  part.installed = false;
  await withExportServer(async (origin, counts) => {
    const base = `${origin}/api/sequence/export`;
    expect(counts).toEqual(Array(13).fill(0));
    const ordinary = await fetch(`${base}/list?id=case`);
    expect(ordinary.status).toBe(200);
    expect(await ordinary.json()).toEqual({ jobs: [], total: 0, nextOffset: null });
    for (const method of ['GET', 'POST']) {
      const unknown = await fetch(`${base}/unknown/list?id=case`, { method });
      expect(unknown.status).toBe(404);
      expect(await unknown.json()).toEqual({ error: '書き出し操作が見つかりません' });
    }
    for (const [suffix, method] of [['', 'POST'], ['/list', 'GET'], ['/status', 'GET'], ['/cancel', 'POST'], ['/open', 'POST'],
      ['/input', 'GET'], ['/asset', 'GET'], ['/component', 'GET']]) {
      const response = await fetch(`${base}/interchange${suffix}?id=case`, { method });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: expect.stringContaining('書き出し操作が見つかりません') });
    }
    expect(probeExportEntry).toHaveBeenCalledTimes(1);
  });
});

it.each([
  ['throws during startup', () => { throw new Error('factory failure'); }],
  ['omits the job counter', () => ({ handle: vi.fn(), isHttpError: vi.fn(), isSequenceError: vi.fn() })],
  ['omits the handler', () => ({ activeCount: vi.fn(() => 3), isHttpError: vi.fn(), isSequenceError: vi.fn() })],
  ['omits the error classifier', () => ({ activeCount: vi.fn(() => 3), handle: vi.fn(), isSequenceError: vi.fn() })],
] as const)('keeps ordinary routes online and the target editor at 503 when its factory %s', async (_label, create) => {
  vi.resetModules();
  part.installed = true;
  factory.mockReset().mockImplementation(create);
  await withExportServer(async (origin, counts) => {
    expect(counts).toEqual(Array(13).fill(0));
    const base = `${origin}/api/sequence/export`;
    expect((await fetch(`${base}/list?id=case`)).status).toBe(200);
    const config = await fetch(`${origin}/api/config`);
    expect(config.status).toBe(200);
    expect((await config.json()).projectExport).toEqual({ xml: false, prproj: false });
    for (const path of ['/list', '/status']) {
      const response = await fetch(`${base}/interchange${path}?id=case`);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: '同梱の部品を読み込めませんでした。アプリを入れ直してください' });
    }
    expect(factory).toHaveBeenCalledTimes(1);
  });
});

it('reports both formats unavailable without a handler even when both writers are installed', async () => {
  vi.resetModules();
  part.installed = false;
  const nativeParts = await import('./optionalNativeParts');
  const xml = vi.spyOn(nativeParts, 'projectExportXmlAvailable').mockReturnValue(true);
  const prproj = vi.spyOn(nativeParts, 'projectExportPrprojAvailable').mockReturnValue(true);
  try {
    await withExportServer(async origin => {
      const response = await fetch(`${origin}/api/config`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ edition: 'paid', projectExport: { xml: false, prproj: false } });
    });
  } finally {
    xml.mockRestore();
    prproj.mockRestore();
  }
});

it('passes the host audio preparation and cache reader to the separately loaded export part', async () => {
  vi.resetModules();
  part.installed = true;
  factory.mockReset().mockReturnValue({ handle:vi.fn(), activeCount:vi.fn(), isHttpError:vi.fn(), isSequenceError:vi.fn() });
  const media = await import('./sequence/media');
  const { hasUnreturnedDigestWork } = await import('./sequence/sharedDigest');
  await import('./optionalProjectExports');
  expect(factory.mock.calls[0]![0]).toEqual(expect.objectContaining({ prepareAudio:media.prepareSequenceAudio, openAudio:media.openSavedAudio, hasUnreturnedDigestWork }));
});
