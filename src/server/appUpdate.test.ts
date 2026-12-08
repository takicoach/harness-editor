import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppUpdateChecker, RELEASE_FEED, RELEASE_PAGE_PREFIX, isNewer, parseVersion, readRelease } from './appUpdate';

const release = (tag: string, extra: Record<string, unknown> = {}) => ({ tag_name: tag, html_url: `${RELEASE_PAGE_PREFIX}tag/${tag}`, draft: false, prerelease: false, ...extra });
const fetchOf = (body: unknown, status = 200) => vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
const now = () => new Date('2026-11-28T00:00:00Z');
/** Mac アプリとして動いている時の環境（desktop/main.cjs が渡す）。 */
const APP = { HARNESS_APP_VERSION: '0.8.5' };

afterEach(() => { vi.useRealTimers(); });

describe('版の比較', () => {
  it('v つき・なしを読み、数で比べる', () => {
    expect(parseVersion('v0.8.5')).toEqual([0, 8, 5]);
    expect(parseVersion('0.10.0')).toEqual([0, 10, 0]);
    expect(parseVersion('0.8.5-beta')).toBeNull();
    expect(isNewer('0.10.0', '0.9.9')).toBe(true);
    expect(isNewer('0.8.5', '0.8.5')).toBe(false);
    expect(isNewer('0.8.4', '0.8.5')).toBe(false);
    expect(isNewer('oops', '0.8.5')).toBe(false);
  });

  it('下書き・試作の版と、配布ページの外の URL は使わない', () => {
    expect(readRelease(release('v0.8.6', { draft: true }))).toBeNull();
    expect(readRelease(release('v0.8.6', { prerelease: true }))).toBeNull();
    expect(readRelease(release('v0.8.6', { html_url: 'https://example.com/evil' }))).toEqual({ version: '0.8.6', url: `${RELEASE_PAGE_PREFIX}latest` });
    expect(readRelease({})).toBeNull();
    expect(readRelease(null)).toBeNull();
  });
});

describe('AppUpdateChecker', () => {
  it('新しい版があれば available と配布ページを返す。読む先は配布リポの最新', async () => {
    const fetch = fetchOf(release('v0.8.6'));
    const checker = new AppUpdateChecker({ current: '0.8.5', env: APP, fetch, now });
    expect(await checker.check()).toEqual({ state: 'available', current: '0.8.5', latest: '0.8.6', url: `${RELEASE_PAGE_PREFIX}tag/v0.8.6`, checkedAt: '2026-11-28T00:00:00.000Z' });
    expect(fetch.mock.calls[0]?.[0]).toBe(RELEASE_FEED);
  });

  it('同じか古ければ none', async () => {
    const checker = new AppUpdateChecker({ current: '0.8.5', env: APP, fetch: fetchOf(release('v0.8.5')), now });
    expect((await checker.check()).state).toBe('none');
  });

  it('内部の版（0.1.0）は確かめない。HARNESS_UPDATE_CHECK=1 なら確かめる', async () => {
    const fetch = fetchOf(release('v0.8.6'));
    const internal = new AppUpdateChecker({ current: '0.1.0', env: { HARNESS_APP_VERSION: '0.1.0' }, fetch, now });
    expect(await internal.check()).toEqual({ state: 'internal', current: '0.1.0' });
    expect(fetch).not.toHaveBeenCalled();
    const forced = new AppUpdateChecker({ current: '0.1.0', env: { HARNESS_APP_VERSION: '0.1.0', HARNESS_UPDATE_CHECK: '1' }, fetch, now });
    expect((await forced.check()).state).toBe('available');
  });

  it('ソースから動かしている時（Mac アプリでない＝HARNESS_APP_VERSION が無い）は確かめない', async () => {
    const fetch = fetchOf(release('v0.8.6'));
    const checker = new AppUpdateChecker({ current: '0.8.5', env: {}, fetch, now });
    expect(await checker.check()).toEqual({ state: 'source', current: '0.8.5' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('有料版でない（OSS 版の Mac アプリ）時は確かめない', async () => {
    const fetch = fetchOf(release('v0.8.6'));
    const checker = new AppUpdateChecker({ current: '0.8.5', env: APP, fetch, now, isPaidEdition: () => false });
    expect(await checker.check()).toEqual({ state: 'free', current: '0.8.5' });
    expect(fetch).not.toHaveBeenCalled();
    const paid = new AppUpdateChecker({ current: '0.8.5', env: APP, fetch, now, isPaidEdition: () => true });
    expect((await paid.check()).state).toBe('available');
  });

  it('HARNESS_UPDATE_CHECK=0 で止める', async () => {
    const fetch = fetchOf(release('v0.8.6'));
    const checker = new AppUpdateChecker({ current: '0.8.5', env: { ...APP, HARNESS_UPDATE_CHECK: '0' }, fetch, now });
    expect(await checker.check()).toEqual({ state: 'disabled', current: '0.8.5' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('通信できない時は前の結果を残し、答えの形が違えば unknown', async () => {
    let fail = false;
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => { if (fail) throw new Error('offline'); return new Response(JSON.stringify(release('v0.8.6'))); });
    const checker = new AppUpdateChecker({ current: '0.8.5', env: APP, fetch, now });
    await checker.check();
    fail = true;
    expect((await checker.check()).state).toBe('available');
    const odd = new AppUpdateChecker({ current: '0.8.5', env: APP, fetch: fetchOf({ message: 'Not Found' }, 404), now });
    expect((await odd.check()).state).toBe('unknown');
  });

  it('差し替えた読む先を使う', async () => {
    const fetch = fetchOf(release('v0.9.0'));
    const checker = new AppUpdateChecker({ current: '0.8.5', env: { ...APP, HARNESS_UPDATE_FEED: 'http://127.0.0.1:9/feed' }, fetch, now });
    await checker.check();
    expect(fetch.mock.calls[0]?.[0]).toBe('http://127.0.0.1:9/feed');
  });

  it('同時の確かめは 1 回の通信にまとめる', async () => {
    const fetch = fetchOf(release('v0.8.6'));
    const checker = new AppUpdateChecker({ current: '0.8.5', env: APP, fetch, now });
    await Promise.all([checker.check(), checker.check()]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('起動の少し後と一定の間隔で確かめ、持ち手が全部手放したら止まる', async () => {
    vi.useFakeTimers();
    const fetch = fetchOf(release('v0.8.6'));
    const checker = new AppUpdateChecker({ current: '0.8.5', env: APP, fetch, now });
    const oldServer = checker.hold({ firstDelayMs: 1000, intervalMs: 5000 });
    const newServer = checker.hold({ firstDelayMs: 1000, intervalMs: 5000 });
    await vi.advanceTimersByTimeAsync(999);
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    oldServer();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetch).toHaveBeenCalledTimes(2);
    newServer();
    await vi.advanceTimersByTimeAsync(20000);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
