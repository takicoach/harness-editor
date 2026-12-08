import { describe, expect, it, vi } from 'vitest';
import { createChromeInstallJob } from './chromeInstall';

describe('Chrome（書き出し用）の導入の仕事', () => {
  it('始めると installing、終われば done。実行中の 2 回目は断る', async () => {
    let finish: () => void = () => {};
    const install = vi.fn(() => new Promise<{ bin: string; installed: boolean }>(done => { finish = () => done({ bin: '/x', installed: true }); }));
    const job = createChromeInstallJob(install);
    expect(job.status()).toEqual({ phase: 'idle' });
    expect(job.start('/editor')).toEqual({ ok: true });
    expect(job.status()).toEqual({ phase: 'installing' });
    expect(job.start('/editor')).toEqual({ ok: false, error: '導入は既に実行中です' });
    expect(install).toHaveBeenCalledWith(expect.objectContaining({ editorRoot: '/editor' }));
    finish();
    await vi.waitFor(() => { expect(job.status()).toEqual({ phase: 'done' }); });
  });

  it('失敗は failed と理由', async () => {
    const job = createChromeInstallJob(vi.fn(async () => { throw new Error('archive-sha256-mismatch'); }));
    job.start('/editor');
    await vi.waitFor(() => { expect(job.status()).toEqual({ phase: 'failed', error: 'archive-sha256-mismatch' }); });
  });

  it('stop は導入を中断する（サーバーが閉じる時）', async () => {
    let signal: AbortSignal | undefined;
    const job = createChromeInstallJob(vi.fn(opts => { signal = opts.signal; return new Promise<never>(() => {}); }));
    job.start('/editor');
    job.stop();
    expect(signal?.aborted).toBe(true);
  });
});
