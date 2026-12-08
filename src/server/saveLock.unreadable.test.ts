import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SaveLock } from './saveLock';

/**
 * 鍵のファイルの読み取り（中身・時刻）が無い（ENOENT）以外の理由で失敗した時は、回収の判断に使わない（busy で断る）。
 * 読めないだけの生きている持ち主の鍵を「中身の読めない古い鍵」とみなして回収すると、保存が重なる。
 * 試験は既存の saveLock.test.ts を変えないよう別のファイルにする。
 */
const fsControl = vi.hoisted(() => ({ unreadable: undefined as ((path: string) => boolean) | undefined, statUnreadable: undefined as ((path: string) => boolean) | undefined,
  /** 真を返す場所の中身の読み取りを、次の 1 回だけ EIO で失敗させる。 */
  unreadableOnce: undefined as ((path: string) => boolean) | undefined }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const eio = (path: unknown) => { throw Object.assign(new Error(`EIO: i/o error, ${String(path)}`), { code: 'EIO' }); };
  const readFileSync = ((...args: Parameters<typeof actual.readFileSync>) => {
    if (fsControl.unreadableOnce?.(String(args[0]))) { fsControl.unreadableOnce = undefined; return eio(args[0]); }
    return fsControl.unreadable?.(String(args[0])) ? eio(args[0]) : actual.readFileSync(...args);
  }) as typeof actual.readFileSync;
  const statSync = ((...args: Parameters<typeof actual.statSync>) =>
    fsControl.statUnreadable?.(String(args[0])) ? eio(args[0]) : actual.statSync(...args)) as typeof actual.statSync;
  return { ...actual, readFileSync, statSync, default: { ...actual, readFileSync, statSync } };
});

let directory = '';
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'save-lock-unreadable-')); });
afterEach(() => { fsControl.unreadable = undefined; fsControl.statUnreadable = undefined; fsControl.unreadableOnce = undefined;
  try { chmodSync(lockFile(), 0o600); } catch { /* 無い */ }
  rmSync(directory, { recursive: true, force: true }); });

const lockFile = () => join(directory, 'test.lock');
const holder = () => (JSON.parse(readFileSync(lockFile(), 'utf8')) as { nonce: string }).nonce;
/** 生きている別のプロセス（親）の鍵。更新時刻は 1 分前（中身の読めない鍵の猶予 30 秒を過ぎている）。 */
function liveLock(content: Record<string, unknown>): void {
  writeFileSync(lockFile(), JSON.stringify({ pid: process.ppid, nonce: 'other', ...content }));
  const past = new Date(Date.now() - 60_000);
  utimesSync(lockFile(), past, past);
}

it('鍵の中身の読み取りが I/O の失敗なら、中身の読めない鍵として回収せずに使用中で断る', () => {
  liveLock({ startedAt: new Date().toISOString() });
  fsControl.unreadable = path => path.startsWith(lockFile());
  expect(() => new SaveLock(lockFile(), '使用中').acquire()).toThrow('使用中');
  fsControl.unreadable = undefined;
  expect(holder()).toBe('other');
});

it('時刻の無い鍵で、更新時刻の読み取りが I/O の失敗なら、年齢不明として回収せずに使用中で断る', () => {
  liveLock({});
  fsControl.statUnreadable = path => path === lockFile();
  expect(() => new SaveLock(lockFile(), '使用中').acquire()).toThrow('使用中');
  fsControl.statUnreadable = undefined;
  expect(holder()).toBe('other');
});

it('中身が空・壊れた鍵（書きかけ）は、従来どおり 30 秒を過ぎたら回収する', () => {
  writeFileSync(lockFile(), '{"pid":');
  const past = new Date(Date.now() - 60_000);
  utimesSync(lockFile(), past, past);
  const lock = new SaveLock(lockFile(), '使用中');
  const handle = lock.acquire();
  expect(holder()).toBe(handle.nonce);
  lock.release(handle.nonce);
});

it('自分の鍵でも、外す時に中身が読めなければ消さない（持ち主を確かめられない）', () => {
  const lock = new SaveLock(lockFile(), '使用中');
  const handle = lock.acquire();
  fsControl.unreadable = path => path === lockFile();
  lock.release(handle.nonce);
  fsControl.unreadable = undefined;
  expect(holder()).toBe(handle.nonce);
});

// 別の OS ユーザーの 0600 の鍵（EACCES）など、中身が読めないまま残り続ける鍵を二度と回収しないと、その案件の保存がずっと断られる。
// 中身が読めなくても更新時刻が取れて maxAgeMs より古ければ回収する（中身が読める鍵が maxAgeMs を超えたら、持ち主が生きていても回収するのと同じ）。
it('EACCES が続き、更新時刻が maxAgeMs より古い鍵は回収できる。新しければ回収しない', () => {
  writeFileSync(lockFile(), JSON.stringify({ pid: process.ppid, startedAt: new Date().toISOString(), nonce: 'other' }));
  chmodSync(lockFile(), 0o000);
  const recent = new Date(Date.now() - 60_000);
  utimesSync(lockFile(), recent, recent);
  expect(() => new SaveLock(lockFile(), '使用中', { maxAgeMs: 5 * 60_000 }).acquire()).toThrow('使用中');
  expect(existsSync(lockFile())).toBe(true);
  const old = new Date(Date.now() - 10 * 60_000);
  utimesSync(lockFile(), old, old);
  const lock = new SaveLock(lockFile(), '使用中', { maxAgeMs: 5 * 60_000 });
  const handle = lock.acquire();
  expect(holder()).toBe(handle.nonce);
  lock.release(handle.nonce);
  expect(existsSync(lockFile())).toBe(false);
});

it('外す時の中身の読み取りが 1 回だけ失敗しても、読み直して自分の鍵を外す', () => {
  const lock = new SaveLock(lockFile(), '使用中');
  const handle = lock.acquire();
  fsControl.unreadableOnce = path => path === lockFile();
  lock.release(handle.nonce);
  expect(fsControl.unreadableOnce).toBeUndefined(); // 失敗が実際に起きた
  expect(existsSync(lockFile())).toBe(false);
});
