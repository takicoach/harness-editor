import { describe, expect, it, vi } from 'vitest';
import { fetchRemoteImage, mapLimit, RemoteImageError } from './remoteImage';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0x01, 0x68, 0x01, 0xe0, 3, 1, 0x22, 0]), Buffer.alloc(500)]);
const opts = (fetch: typeof globalThis.fetch, patch = {}) => ({ host: 'i.ytimg.com', maxBytes: 2 * 1024 * 1024, maxSide: 4000, timeoutMs: 10_000, retries: 1, fetch, ...patch });
const ok = (body: Buffer, headers: Record<string, string> = {}) => new Response(new Uint8Array(body), { status: 200, headers });

describe('fetchRemoteImage', () => {
  it('決めたホストの https だけを取り、転送は追わない（redirect: manual）', async () => {
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => { expect(init?.redirect).toBe('manual'); return ok(JPEG); });
    expect(await fetchRemoteImage('https://i.ytimg.com/vi/x/hqdefault.jpg', opts(fetch as never))).toEqual(JPEG);
    await expect(fetchRemoteImage('http://i.ytimg.com/vi/x/hqdefault.jpg', opts(fetch as never))).rejects.toMatchObject({ code: 'HOST' });
    await expect(fetchRemoteImage('https://evil.example/vi/x.jpg', opts(fetch as never))).rejects.toMatchObject({ code: 'HOST' });
    await expect(fetchRemoteImage('https://i.ytimg.com.evil.example/x.jpg', opts(fetch as never))).rejects.toMatchObject({ code: 'HOST' });
    const moved = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }));
    await expect(fetchRemoteImage('https://i.ytimg.com/vi/x/hqdefault.jpg', opts(moved as never, { retries: 0 }))).rejects.toMatchObject({ code: 'REDIRECT' });
  });
  it('2MB を超える・画像でない・長辺 4000 を超える物を断る', async () => {
    const big = vi.fn(async () => ok(Buffer.concat([JPEG, Buffer.alloc(2 * 1024 * 1024)])));
    await expect(fetchRemoteImage('https://i.ytimg.com/a.jpg', opts(big as never, { retries: 0 }))).rejects.toMatchObject({ code: 'TOO_LARGE' });
    const declared = vi.fn(async () => ok(JPEG, { 'content-length': String(3 * 1024 * 1024) }));
    await expect(fetchRemoteImage('https://i.ytimg.com/a.jpg', opts(declared as never, { retries: 0 }))).rejects.toMatchObject({ code: 'TOO_LARGE' });
    const html = vi.fn(async () => ok(Buffer.from('<html>')));
    await expect(fetchRemoteImage('https://i.ytimg.com/a.jpg', opts(html as never, { retries: 0 }))).rejects.toMatchObject({ code: 'NOT_IMAGE' });
    const huge = Buffer.from(JPEG); huge.writeUInt16BE(4001, 15);
    await expect(fetchRemoteImage('https://i.ytimg.com/a.jpg', opts(vi.fn(async () => ok(huge)) as never, { retries: 0 }))).rejects.toMatchObject({ code: 'TOO_BIG_SIDE' });
  });
  it('時間切れは TIMEOUT。失敗したら 1 回だけ取り直す。エラー文に URL を入れない', async () => {
    const slow = vi.fn((_url: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))));
    const error = (await fetchRemoteImage('https://i.ytimg.com/vi/secret-id/a.jpg', opts(slow as never, { timeoutMs: 20, retries: 1 })).catch(e => e)) as RemoteImageError;
    expect(error).toMatchObject({ code: 'TIMEOUT' });
    expect(slow).toHaveBeenCalledTimes(2);
    expect(String(error.message)).not.toContain('secret-id');
    let calls = 0;
    const flaky = vi.fn(async () => { calls += 1; if (calls === 1) throw new TypeError('fetch failed'); return ok(JPEG); });
    expect(await fetchRemoteImage('https://i.ytimg.com/a.jpg', opts(flaky as never))).toEqual(JPEG);
  });
});
describe('mapLimit', () => {
  it('同時に limit 個までしか動かさない', async () => {
    let running = 0, peak = 0;
    const results = await mapLimit([1, 2, 3, 4, 5, 6, 7], 4, async n => { running += 1; peak = Math.max(peak, running); await new Promise(done => setTimeout(done, 5)); running -= 1; return n * 2; });
    expect(peak).toBe(4);
    expect(results.map(item => (item.status === 'fulfilled' ? item.value : null))).toEqual([2, 4, 6, 8, 10, 12, 14]);
  });
});
