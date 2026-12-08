import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, uptime } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SaveLock } from './saveLock';

// os.uptime() は固定の値（1 時間）を返す。本物は権限の制限で EPERM を投げる環境があり、試験が製品の判定に入る前に落ちる。
// uptimeThrows で、その EPERM を投げる環境を再現する。
const osControl = vi.hoisted(() => ({ uptimeThrows: false, uptimeSeconds: 60 * 60 }));
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  const uptime = () => {
    if (osControl.uptimeThrows) throw Object.assign(new Error('EPERM: operation not permitted, uv_uptime'), { code: 'EPERM' });
    return osControl.uptimeSeconds;
  };
  return { ...actual, uptime, default: { ...actual, uptime } };
});

let directory = '';
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'save-lock-')); });
afterEach(() => { osControl.uptimeThrows = false; rmSync(directory, { recursive: true, force: true }); });

const lockFile = () => join(directory, 'test.lock');
/** 生きている別のプロセス（親）が、ago ミリ秒前から持つロック。 */
const liveLockFrom = (ago: number) => writeFileSync(lockFile(), JSON.stringify({ pid: process.ppid, startedAt: new Date(Date.now() - ago).toISOString(), nonce: 'other' }));
const holder = () => (JSON.parse(readFileSync(lockFile(), 'utf8')) as { nonce: string }).nonce;
const MINUTE = 60_000;

it('持ち主が生きていて maxAgeMs より新しいロックは回収せず、使用中で断る', () => {
  liveLockFrom(10 * MINUTE);
  expect(() => new SaveLock(lockFile(), '使用中', { maxAgeMs: 30 * MINUTE }).acquire()).toThrow('使用中');
  expect(holder()).toBe('other');
});
it('持ち主が生きていても maxAgeMs より古いロックは回収する', () => {
  liveLockFrom(31 * MINUTE);
  const lock = new SaveLock(lockFile(), '使用中', { maxAgeMs: 30 * MINUTE });
  const handle = lock.acquire();
  expect(holder()).toBe(handle.nonce);
  lock.release(handle.nonce);
  expect(existsSync(lockFile())).toBe(false);
});
it('maxAgeMs を渡さなければ、従来どおり 5 分より古いロックを回収する', () => {
  liveLockFrom(4 * MINUTE);
  expect(() => new SaveLock(lockFile(), '使用中').acquire()).toThrow('使用中');
  liveLockFrom(6 * MINUTE);
  const handle = new SaveLock(lockFile(), '使用中').acquire();
  expect(holder()).toBe(handle.nonce);
});
// 再起動の後は pid が別のプロセスに使い回される。起動より前に作られたロックの持ち主は、生きて見えても居ない。
it('今回の起動より前に作られたロックは、持ち主の pid が生きていて maxAgeMs より新しくても回収する', () => {
  liveLockFrom(uptime() * 1000 + MINUTE);
  const handle = new SaveLock(lockFile(), '使用中', { maxAgeMs: 365 * 24 * 60 * MINUTE }).acquire();
  expect(holder()).toBe(handle.nonce);
});
// 起動時刻が取れない環境でも、既存の鍵を見るたびに例外で落ちず、pid の生存と古さで判定を続ける。
it('os.uptime() が EPERM を投げても、生きている持ち主の新しいロックは使用中（REVISION_CONFLICT）で断る', () => {
  liveLockFrom(MINUTE);
  osControl.uptimeThrows = true;
  expect(() => new SaveLock(lockFile(), '使用中').acquire()).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT', message: '使用中' }));
  expect(holder()).toBe('other');
});
it('os.uptime() が EPERM を投げても、持ち主の pid が死んだロックは回収できる', () => {
  writeFileSync(lockFile(), JSON.stringify({ pid: spawnSync(process.execPath, ['-e', '']).pid, startedAt: new Date().toISOString(), nonce: 'other' }));
  osControl.uptimeThrows = true;
  const lock = new SaveLock(lockFile(), '使用中');
  const handle = lock.acquire();
  expect(holder()).toBe(handle.nonce);
  lock.release(handle.nonce);
  expect(existsSync(lockFile())).toBe(false);
});
