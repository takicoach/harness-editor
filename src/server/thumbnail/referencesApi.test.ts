import { createServer, type Server } from 'node:http';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleThumbnailReferences, type ThumbnailReferencesDeps } from './referencesApi';
import { referenceFolder } from './references';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
let root: string, server: Server, base: string, deps: ThumbnailReferencesDeps;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'refs-api-'));
  deps = { root: () => root, orientation: id => (id === 'tate' ? 'portrait' : 'landscape'), open: vi.fn() };
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    void handleThumbnailReferences(req, res, url, deps).then(handled => { if (!handled) { res.statusCode = 404; res.end(); } });
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address(); base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});
afterEach(async () => { await new Promise(done => server.close(done)); rmSync(root, { recursive: true, force: true }); });

describe('/api/ai/thumbnail-references', () => {
  it('GET はその案件の向きの置き場の数と容量', async () => {
    expect(await (await fetch(`${base}/api/ai/thumbnail-references?id=yoko`)).json()).toEqual({ orientation: 'landscape', folderName: '横型', count: 0, bytes: 0 });
    expect(await (await fetch(`${base}/api/ai/thumbnail-references?id=tate`)).json()).toMatchObject({ orientation: 'portrait', folderName: '縦型' });
  });
  it('POST は生の body を向きの置き場に入れ、名前と新しい数を返す', async () => {
    const res = await fetch(`${base}/api/ai/thumbnail-references?id=yoko&name=${encodeURIComponent('競合.png')}`, { method: 'POST', body: PNG });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: '競合.png', summary: { orientation: 'landscape', folderName: '横型', count: 1, bytes: PNG.length } });
    expect(readdirSync(referenceFolder(root, 'landscape'))).toEqual(['競合.png']);
  });
  it('画像でない・20MB を超える・id が無い時は日本語で断る', async () => {
    const bad = await fetch(`${base}/api/ai/thumbnail-references?id=yoko&name=a.png`, { method: 'POST', body: '<svg/>' });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: '画像（JPEG・PNG・WebP）だけ入れられます' });
    const big = await fetch(`${base}/api/ai/thumbnail-references?id=yoko&name=a.png`, { method: 'POST', body: Buffer.concat([PNG, Buffer.alloc(20 * 1024 * 1024)]) });
    expect(big.status).toBe(413);
    expect((await big.json()).error).toBe('1 枚 20MB までです');
    expect((await fetch(`${base}/api/ai/thumbnail-references`)).status).toBe(400);
  });
  it('open は向きの置き場を作ってから開く（パスはサーバが決める）', async () => {
    const res = await fetch(`${base}/api/ai/thumbnail-references/open?id=tate&dir=/etc`, { method: 'POST' });
    expect(await res.json()).toEqual({ ok: true });
    expect(deps.open).toHaveBeenCalledWith(referenceFolder(root, 'portrait'));
  });
  it('案件が見つからない時は 404', async () => {
    deps.orientation = () => { throw new Error('missing'); };
    expect((await fetch(`${base}/api/ai/thumbnail-references?id=nai`)).status).toBe(404);
  });
});
