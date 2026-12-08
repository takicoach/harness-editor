import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { startCliTestServer } from './cli/testServer';
import { createPaidPluginDesktopBridge } from './paidPlugin/desktopBridge';
import { handlePaidPluginRoute, PaidPluginRoutes } from './paidPluginRoutes';
import type { PaidPluginDesktopCatalog, PaidPluginDesktopRequest } from '../shared/paidPluginProtocol';

const archiveSha256 = 'a'.repeat(64);
const candidate = { id: 'harness.pro' as const, name: '機能のプラグイン', version: '1.2.0',
  snapshotId: 'private-1', archiveSha256, archivePath: '/some/private/path' };
const installed = { id: 'harness.telop' as const, name: 'テロップ', version: '1.0.0', state: 'active' as const, archivePath: '/some/private/path' };

function fakeDesktop() {
  let catalog: PaidPluginDesktopCatalog = { installed: [installed], candidates: [candidate, { ...candidate, snapshotId: 'duplicate' }] };
  const emitter = new EventEmitter();
  const send = vi.fn((request: PaidPluginDesktopRequest, callback: (error: Error | null) => void) => {
    callback(null);
    emitter.emit('message', { type: 'paid-plugin-reply', id: request.id, ok: true,
      result: request.op === 'catalog' ? catalog : { requested: true } });
  });
  const process = Object.assign(emitter, { connected: true, send });
  const bridge = createPaidPluginDesktopBridge(process);
  const service = new PaidPluginRoutes(bridge);
  return { process, service, send, close: () => bridge.close(), ready: () => emitter.emit('message', { type: 'paid-plugin-ready' }),
    replace: (value: PaidPluginDesktopCatalog) => { catalog = value; } };
}

async function withRoutes(service: PaidPluginRoutes, run: (base: string) => Promise<void>) {
  const server = createServer((req, res) => {
    void handlePaidPluginRoute(req, res, new URL(req.url!, 'http://localhost'), service)
      .then(handled => { if (!handled) res.writeHead(404).end(); })
      .catch(() => { res.writeHead(500).end(); });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try { await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); }
  finally { await new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }); }
}
const list = async (base: string) => (await fetch(base + '/api/paid-plugins')).json();
const post = (base: string, action: string, body: unknown, extra: Record<string, string> = {}) =>
  fetch(base + '/api/paid-plugins/' + action, {
    method: 'POST', headers: { 'content-type': 'application/json', ...extra }, body: JSON.stringify(body),
  });

describe('プラグインの一覧と確認依頼', () => {
  it('重複を除いた一覧を返し、安定した公開IDから検査済みの写しだけを Electron に渡す', async () => {
    const desktop = fakeDesktop();
    desktop.ready();
    try {
      await withRoutes(desktop.service, async base => {
        const first = await list(base);
        expect(first.available).toBe(true);
        expect(first.installed).toEqual([{ id: installed.id, name: installed.name, version: installed.version, state: 'active' }]);
        expect(first.candidates).toEqual([{ id: candidate.id, name: candidate.name, version: candidate.version, candidateId: expect.any(String) }]);
        expect(await list(base)).toEqual(first);
        const response = await post(base, 'confirm', { candidateId: first.candidates[0].candidateId });
        expect(response.status).toBe(202);
        expect(await response.json()).toEqual({ requested: true });
        expect(desktop.send.mock.lastCall?.[0]).toEqual({
          type: 'paid-plugin', id: expect.any(String), op: 'confirm', snapshotId: 'private-1', archiveSha256,
        });
      });
    } finally { desktop.close(); }
  });

  it('「あとで」は同じ版の新しい写しにも効き、新しい版は一覧に出る', async () => {
    const desktop = fakeDesktop();
    desktop.ready();
    try {
      const first = await desktop.service.list();
      const id = first.candidates[0]!.candidateId;
      desktop.service.later(id);
      desktop.replace({ installed: [], candidates: [
        { ...candidate, snapshotId: 'private-2', archiveSha256: 'b'.repeat(64) },
        { ...candidate, version: '1.3.0', snapshotId: 'private-3' },
      ] });
      expect((await desktop.service.list()).candidates.map(c => c.version)).toEqual(['1.3.0']);
      await expect(desktop.service.confirm(id)).rejects.toMatchObject({ status: 404 });
    } finally { desktop.close(); }
  });

  it('親の処理中とダウンロード確認失敗を HTTP の設定一覧に伝える', async () => {
    const desktop = fakeDesktop();
    desktop.ready();
    try {
      await withRoutes(desktop.service, async base => {
        desktop.replace({ management: true, discoveryFailed: true, operationPending: true, candidates: [], installed: [installed] });
        expect(await list(base)).toEqual({ available: true, management: true, discoveryFailed: true, operationPending: true, candidates: [],
          installed: [{ id: installed.id, name: installed.name, version: installed.version, state: 'active' }] });
        desktop.replace({ management: true, restartRequired: true, candidates: [], installed: [installed] });
        const ready = await list(base);
        expect(ready.restartRequired).toBe(true);
        expect(ready).not.toHaveProperty('operationPending');
        expect(ready).not.toHaveProperty('discoveryFailed');
      });
    } finally { desktop.close(); }
  });

  it('対応する親へ設定の確認だけを渡し、旧い親とパス指定と古い版を断る', async () => {
    const desktop = fakeDesktop();
    desktop.ready();
    try {
      await withRoutes(desktop.service, async base => {
        await list(base);
        expect((await post(base, 'manage', { action: 'choose' })).status).toBe(503);
        desktop.replace({ management: true, restartRequired: true, candidates: [], installed: [
          { id: installed.id, name: installed.name, version: installed.version, state: installed.state, previousVersion: '0.9.0' },
        ] });
        const catalog = await list(base);
        expect(catalog).toMatchObject({ management: true, restartRequired: true, installed: [{ previousVersion: '0.9.0' }] });
        expect((await post(base, 'manage', { action: 'choose', path: '/some/private/path' })).status).toBe(400);
        expect((await post(base, 'manage', { action: 'remove', pluginId: installed.id, version: '0.9.0' })).status).toBe(404);
        for (const action of [
          { action: 'choose' }, { action: 'remove', pluginId: installed.id, version: installed.version },
          { action: 'rollback', pluginId: installed.id, version: installed.version, previousVersion: '0.9.0' },
          { action: 'restart' },
        ]) {
          const response = await post(base, 'manage', action);
          expect(response.status).toBe(202);
          expect(await response.json()).toEqual({ requested: true });
          expect(desktop.send.mock.lastCall?.[0]).toEqual({ type: 'paid-plugin', id: expect.any(String), op: 'manage', ...action });
        }
      });
    } finally { desktop.close(); }
  });

  it('刷新後の別の写しを前の公開IDで確認できない', async () => {
    const desktop = fakeDesktop();
    desktop.ready();
    try {
      const id = (await desktop.service.list()).candidates[0]!.candidateId;
      desktop.replace({ installed: [], candidates: [{ ...candidate, snapshotId: 'new-snapshot' }] });
      const current = (await desktop.service.list()).candidates[0]!;
      expect(current.candidateId).not.toBe(id);
      await expect(desktop.service.confirm(id)).rejects.toMatchObject({ status: 404 });
      expect(desktop.send.mock.calls.map(([request]) => request.op)).toEqual(['catalog', 'catalog']);
    } finally { desktop.close(); }
  });

  it('ローカルのHTTPでも直接の確定、任意パス・ハッシュ、未検査IDを受け付けない', async () => {
    const desktop = fakeDesktop();
    desktop.ready();
    try {
      await withRoutes(desktop.service, async base => {
        const id = (await list(base)).candidates[0].candidateId;
        expect((await post(base, 'install', { candidateId: id })).status).toBe(404);
        expect((await post(base, 'remove', { candidateId: id })).status).toBe(404);
        expect((await post(base, 'confirm', { candidateId: id, archiveSha256, path: '/local/a' })).status).toBe(400);
        expect((await post(base, 'confirm', { candidateId: '00000000-0000-4000-8000-000000000000' })).status).toBe(404);
        expect((await post(base, 'confirm', { candidateId: id }, { origin: 'https://outside.example' })).status).toBe(403);
        expect(desktop.send.mock.calls.map(([request]) => request.op)).toEqual(['catalog']);
      });
    } finally { desktop.close(); }
  });

  it('デスクトップの準備がない間は表示用の空の一覧を返し、確認は理由つきで断る', async () => {
    const desktop = fakeDesktop();
    try {
      await withRoutes(desktop.service, async base => {
        expect(await list(base)).toEqual({ available: false, installed: [], candidates: [] });
        const response = await post(base, 'confirm', { candidateId: '00000000-0000-4000-8000-000000000000' });
        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({ reason: 'PAID_PLUGINS_UNAVAILABLE' });
        expect(desktop.send).not.toHaveBeenCalled();
      });
    } finally { desktop.close(); }
  });

  it('許可リストのCLIは一覧と確認だけを受け、合言葉と候補IDを検査する', async () => {
    const desktop = fakeDesktop();
    desktop.ready();
    const cli = await startCliTestServer({ paidPlugins: desktop.service });
    try {
      expect((await cli.call('plugins/list', {}, null)).status).toBe(401);
      const { json } = await cli.call('plugins/list');
      const id = json.candidates[0].candidateId;
      expect(JSON.stringify(json)).not.toContain('private-1');
      expect((await cli.call('plugins/confirm', { args: { candidate: id } })).json).toEqual({ requested: true });
      expect((await cli.call('plugins/confirm', { args: { candidate: id, path: '/tmp/a' } })).status).toBe(400);
      for (const action of ['install', 'remove', 'apply', 'later'])
        expect((await cli.call(`plugins/${action}`, { args: { candidate: id } })).status).toBe(404);
      const allowed = (await cli.call('agent-context')).json.commands.filter((c: { name: string }) => c.name.startsWith('plugins '));
      expect(allowed.map((item: { name: string }) => item.name)).toEqual(['plugins list', 'plugins confirm']);
    } finally { await cli.close(); desktop.close(); }
  });

  it('親からの返信をIDで照合し、応答しない場合の待ちを打ち切る', async () => {
    const emitter = new EventEmitter(), send = vi.fn((request: PaidPluginDesktopRequest) => {
      emitter.emit('message', { type: 'paid-plugin-reply', id: request.id + '-other', ok: true, result: { installed: [], candidates: [] } });
    });
    const bridge = createPaidPluginDesktopBridge(Object.assign(emitter, { connected: true, send }), 10);
    emitter.emit('message', { type: 'paid-plugin-ready' });
    try { await expect(bridge.catalog()).rejects.toMatchObject({ status: 503 }); }
    finally { bridge.close(); }
    expect(emitter.listenerCount('message')).toBe(0);
  });

  it('同じ候補の同時確認を一つにまとめ、別の候補は待ちを増やさない', async () => {
    const desktop = fakeDesktop();
    desktop.ready();
    desktop.replace({ installed: [], candidates: [candidate, { ...candidate, version: '1.3.0', snapshotId: 'private-2' }] });
    try {
      const { candidates: [first, second] } = await desktop.service.list();
      let reply!: () => void;
      desktop.send.mockImplementationOnce(request => {
        reply = () => desktop.process.emit('message', { type: 'paid-plugin-reply', id: request.id, ok: true, result: { requested: true } });
      });
      const firstCall = desktop.service.confirm(first!.candidateId);
      const duplicate = desktop.service.confirm(first!.candidateId);
      const other = desktop.service.confirm(second!.candidateId);
      const outcomes = Promise.allSettled([firstCall, duplicate, other]);
      reply();
      expect(await outcomes).toEqual([
        { status: 'fulfilled', value: { requested: true } },
        { status: 'fulfilled', value: { requested: true } },
        { status: 'rejected', reason: expect.objectContaining({ status: 409 }) },
      ]);
      expect(desktop.send.mock.calls.map(([request]) => request.op)).toEqual(['catalog', 'confirm']);
    } finally { desktop.close(); }
  });

  it('応答しない素材置き場を親が知らせた時は、経路を含まない503にする', async () => {
    const desktop = fakeDesktop();
    desktop.ready();
    desktop.send.mockImplementationOnce(request => {
      desktop.process.emit('message', { type: 'paid-plugin-reply', id: request.id, ok: false,
        reason: 'storage-unresponsive', path: '/Volumes/private' });
    });
    try {
      await withRoutes(desktop.service, async base => {
        const response = await fetch(base + '/api/paid-plugins');
        expect(response.status).toBe(503);
        const json = await response.json();
        expect(json).toMatchObject({ reason: 'PAID_PLUGINS_STORAGE_UNRESPONSIVE' });
        expect(JSON.stringify(json)).not.toContain('/Volumes/private');
      });
    } finally { desktop.close(); }
  });

  it('実際のサーバー配線でも一覧を返し、既定のデスクトップ未接続を扱う', async () => {
    const root = await mkdtemp(join(tmpdir(), 'paid-plugin-route-'));
    vi.stubEnv('HARNESS_PROJECT_ROOT', root);
    vi.stubEnv('HARNESS_DESKTOP_SECRETS', '0');
    try {
      const { createServer: createVite } = await import('vite');
      const { smeServer } = await import('./plugin');
      const vite = await createVite({ configFile: false, root, logLevel: 'silent', plugins: [smeServer()],
        server: { host: '127.0.0.1', port: 0, watch: null, hmr: false } });
      try {
        await vite.listen();
        const base = `http://127.0.0.1:${(vite.httpServer!.address() as AddressInfo).port}`;
        expect(await list(base)).toEqual({ available: false, installed: [], candidates: [] });
        expect((await post(base, 'confirm', { candidateId: '00000000-0000-4000-8000-000000000000' })).status).toBe(503);
        expect((await post(base, 'update', {})).status).toBe(404);
      } finally { await vite.close(); }
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });
});
