import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SaveLock } from './saveLock';

/**
 * 古い鍵の回収で、判定の後・退避（rename）の前に別のプロセスが新しい鍵を取ると、退避したのは新しい鍵になる。
 * 入れ違いを見つけて元の名前へ戻す時、ハードリンクの使えないドライブ（exFAT など）で linkSync が失敗しても、
 * 新しい鍵（他者の物）を消さない。試験は既存の saveLock の試験の差し込みを変えないよう別のファイルにする。
 */
const fsControl = vi.hoisted(() => ({
  /** 真を返す場所の中身の読み取りを EIO で失敗させる。 */
  unreadable: undefined as ((path: string) => boolean) | undefined,
  /** 鍵を .stale- へ退避する rename の直前に 1 回だけ呼ぶ（入れ違いの差し込み口）。 */
  beforeStaleRename: undefined as (() => void) | undefined,
  /** linkSync を、この符号で失敗させる（ハードリンクの使えないドライブ）。呼ぶ前に beforeLinkFail を 1 回だけ呼ぶ。 */
  linkFails: undefined as string | undefined,
  beforeLinkFail: undefined as (() => void) | undefined,
  /** 退避した鍵を元の名前へ戻す書き込み（rename・copyFile）の直前に 1 回だけ呼ぶ。 */
  beforeRestore: undefined as (() => void) | undefined,
  /** 真なら statSync の ino をどのファイルも同じ値にする（消した直後に作ると同じ番号が付くドライブ）。 */
  sameIno: false,
}));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const readFileSync = ((...args: Parameters<typeof actual.readFileSync>) => {
    if (fsControl.unreadable?.(String(args[0]))) throw Object.assign(new Error(`EIO: i/o error, ${String(args[0])}`), { code: 'EIO' });
    return actual.readFileSync(...args);
  }) as typeof actual.readFileSync;
  const renameSync = ((...args: Parameters<typeof actual.renameSync>) => {
    if (String(args[1]).includes('.stale-') && fsControl.beforeStaleRename) { const hook = fsControl.beforeStaleRename; fsControl.beforeStaleRename = undefined; hook(); }
    if (String(args[0]).includes('.stale-')) restoreHook();
    return actual.renameSync(...args);
  }) as typeof actual.renameSync;
  const restoreHook = () => { const hook = fsControl.beforeRestore; fsControl.beforeRestore = undefined; hook?.(); };
  const copyFileSync = ((...args: Parameters<typeof actual.copyFileSync>) => {
    if (String(args[0]).includes('.stale-')) restoreHook();
    return actual.copyFileSync(...args);
  }) as typeof actual.copyFileSync;
  const statSync = ((...args: Parameters<typeof actual.statSync>) => {
    const stats = actual.statSync(...args);
    if (fsControl.sameIno && stats) Object.defineProperty(stats, 'ino', { value: 7 });
    return stats;
  }) as typeof actual.statSync;
  const linkSync = ((...args: Parameters<typeof actual.linkSync>) => {
    if (fsControl.linkFails) {
      const hook = fsControl.beforeLinkFail; fsControl.beforeLinkFail = undefined; hook?.();
      throw Object.assign(new Error(`${fsControl.linkFails}: operation not permitted, link`), { code: fsControl.linkFails });
    }
    return actual.linkSync(...args);
  }) as typeof actual.linkSync;
  return { ...actual, readFileSync, renameSync, linkSync, copyFileSync, statSync, default: { ...actual, readFileSync, renameSync, linkSync, copyFileSync, statSync } };
});

let directory = '';
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'save-lock-race-')); });
afterEach(() => {
  fsControl.unreadable = undefined; fsControl.beforeStaleRename = undefined; fsControl.linkFails = undefined; fsControl.beforeLinkFail = undefined; fsControl.beforeRestore = undefined; fsControl.sameIno = false;
  rmSync(directory, { recursive: true, force: true });
});

const lockFile = () => join(directory, 'test.lock');
const nonceOf = (path: string) => (JSON.parse(readFileSync(path, 'utf8')) as { nonce: string }).nonce;
const staleFiles = () => readdirSync(directory).filter(name => name.includes('.stale-'));
/** 別のプロセス（親）が今取った新しい鍵に差し替える（古い鍵を消して作る。実体は別になる）。 */
const takeNewLock = (nonce: string) => () => {
  unlinkSync(lockFile());
  writeFileSync(lockFile(), JSON.stringify({ pid: process.ppid, startedAt: new Date().toISOString(), nonce }));
};

it('中身の読めない古い鍵の回収で、入れ違いの新しい鍵を退避し linkSync が EPERM なら、新しい鍵を元の名前に残して回収は失敗する', () => {
  writeFileSync(lockFile(), JSON.stringify({ pid: process.ppid, startedAt: new Date().toISOString(), nonce: 'old' }));
  const old = new Date(Date.now() - 10 * 60_000);
  utimesSync(lockFile(), old, old);
  let oldUnreadable = true;
  fsControl.unreadable = path => oldUnreadable && path === lockFile();
  fsControl.beforeStaleRename = () => { oldUnreadable = false; takeNewLock('newer')(); };
  fsControl.linkFails = 'EPERM';
  expect(() => new SaveLock(lockFile(), '使用中', { maxAgeMs: 5 * 60_000 }).acquire()).toThrow('使用中');
  expect(fsControl.beforeStaleRename).toBeUndefined(); // 退避の直前に実際に入れ違えた
  expect(nonceOf(lockFile())).toBe('newer');
  expect(staleFiles()).toEqual([]);
});

it('持ち主不在の古い鍵の回収で、入れ違いの新しい鍵を退避し linkSync が ENOTSUP なら、新しい鍵を元の名前に残して回収は失敗する', () => {
  writeFileSync(lockFile(), JSON.stringify({ pid: process.ppid, startedAt: new Date(Date.now() - 10 * 60_000).toISOString(), nonce: 'old' }));
  fsControl.beforeStaleRename = takeNewLock('newer');
  fsControl.linkFails = 'ENOTSUP';
  expect(() => new SaveLock(lockFile(), '使用中').acquire()).toThrow('使用中');
  expect(fsControl.beforeStaleRename).toBeUndefined();
  expect(nonceOf(lockFile())).toBe('newer');
  expect(staleFiles()).toEqual([]);
});

it('戻す前に元の名前へさらに別の鍵ができていたら、上書きせず、退避した鍵も消さずに残して回収は失敗する', () => {
  writeFileSync(lockFile(), JSON.stringify({ pid: process.ppid, startedAt: new Date(Date.now() - 10 * 60_000).toISOString(), nonce: 'old' }));
  fsControl.beforeStaleRename = takeNewLock('newer');
  fsControl.linkFails = 'EPERM';
  fsControl.beforeLinkFail = () => writeFileSync(lockFile(), JSON.stringify({ pid: process.ppid, startedAt: new Date().toISOString(), nonce: 'third' }));
  expect(() => new SaveLock(lockFile(), '使用中').acquire()).toThrow('使用中');
  expect(nonceOf(lockFile())).toBe('third');
  const [left] = staleFiles();
  expect(left).toBeDefined();
  expect(nonceOf(join(directory, left!))).toBe('newer');
  expect(existsSync(lockFile())).toBe(true);
});

it('元の名前が空いていると確かめた後・戻す書き込みの前に別の鍵ができたら、その鍵を上書きせず、退避した鍵を残して回収は失敗する', () => {
  writeFileSync(lockFile(), JSON.stringify({ pid: process.ppid, startedAt: new Date(Date.now() - 10 * 60_000).toISOString(), nonce: 'old' }));
  fsControl.beforeStaleRename = takeNewLock('newer');
  fsControl.linkFails = 'EPERM';
  fsControl.beforeRestore = () => writeFileSync(lockFile(), JSON.stringify({ pid: process.ppid, startedAt: new Date().toISOString(), nonce: 'third' }));
  expect(() => new SaveLock(lockFile(), '使用中').acquire()).toThrow('使用中');
  expect(fsControl.beforeRestore).toBeUndefined(); // 戻す書き込みの直前に実際に入れ違えた
  expect(nonceOf(lockFile())).toBe('third');
  const [left] = staleFiles();
  expect(left).toBeDefined();
  expect(nonceOf(join(directory, left!))).toBe('newer');
});

it('中身の読めない古い鍵の回収で、入れ違いの新しい鍵に同じ ino が付いても、更新時刻で見分けて新しい鍵を残す', () => {
  writeFileSync(lockFile(), JSON.stringify({ pid: process.ppid, startedAt: new Date().toISOString(), nonce: 'old' }));
  const old = new Date(Date.now() - 10 * 60_000);
  utimesSync(lockFile(), old, old);
  let oldUnreadable = true;
  fsControl.unreadable = path => oldUnreadable && path === lockFile();
  fsControl.beforeStaleRename = () => { oldUnreadable = false; takeNewLock('newer')(); };
  fsControl.sameIno = true;
  expect(() => new SaveLock(lockFile(), '使用中', { maxAgeMs: 5 * 60_000 }).acquire()).toThrow('使用中');
  expect(fsControl.beforeStaleRename).toBeUndefined();
  expect(nonceOf(lockFile())).toBe('newer');
  expect(staleFiles()).toEqual([]);
});
