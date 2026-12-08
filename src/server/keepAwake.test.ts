import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AI_WORKING_STALE_MS, CAFFEINATE, KeepAwake, aiKnownWorking, isKeepAwakeMode } from './keepAwake';

class FakeChild extends EventEmitter { killed = false; kill = vi.fn(() => { this.killed = true; this.emit('exit', 0); return true; }); }

function setup(options: { platform?: NodeJS.Platform; busy?: boolean; saved?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'keep-awake-'));
  const file = join(dir, 'keep-awake.json');
  if (options.saved !== undefined) writeFileSync(file, options.saved);
  const children: FakeChild[] = [];
  const spawn = vi.fn((_command: string, _args: readonly string[]) => { const child = new FakeChild(); children.push(child); return child as never; });
  let busy = options.busy ?? false;
  const keep = new KeepAwake({ platform: options.platform ?? 'darwin', pid: 4242, spawn, file, isBusy: () => busy, intervalMs: 60_000 });
  return { keep, spawn, children, file, setBusy: (value: boolean) => { busy = value; } };
}

const releases: Array<() => void> = [];
afterEach(() => { while (releases.length) releases.pop()?.(); });

describe('KeepAwake', () => {
  it('既定は「作業中だけ」で、作業が無ければ caffeinate を出さない', async () => {
    const { keep, spawn } = setup();
    releases.push(keep.hold());
    await keep.load();
    expect(keep.status()).toEqual({ mode: 'auto', active: false, supported: true });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('作業中だけ: 作業が始まると -w に自分の pid を付けて出し、終わると消す', async () => {
    const { keep, spawn, children, setBusy } = setup();
    releases.push(keep.hold());
    await keep.load();
    setBusy(true);
    keep.tick();
    expect(spawn).toHaveBeenCalledWith(CAFFEINATE, ['-i', '-s', '-w', '4242']);
    expect(keep.status().active).toBe(true);
    keep.tick();
    expect(spawn).toHaveBeenCalledTimes(1);
    setBusy(false);
    keep.tick();
    expect(children[0]!.kill).toHaveBeenCalled();
    expect(keep.status().active).toBe(false);
  });

  it('入にすると作業が無くても出し、切にすると消す。モードはファイルに残る', async () => {
    const { keep, spawn, children, file } = setup();
    releases.push(keep.hold());
    await keep.load();
    expect((await keep.setMode('on')).active).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ mode: 'on' });
    expect((await keep.setMode('off')).active).toBe(false);
    expect(children[0]!.kill).toHaveBeenCalled();
  });

  it('覚えたモードを読む。壊れたファイルは既定に戻す', async () => {
    const saved = setup({ saved: '{"mode":"off"}' });
    releases.push(saved.keep.hold());
    await saved.keep.load();
    expect(saved.keep.status().mode).toBe('off');
    const broken = setup({ saved: '{oops' });
    releases.push(broken.keep.hold());
    await broken.keep.load();
    expect(broken.keep.status().mode).toBe('auto');
  });

  it('Mac 以外は使えない扱いで、入でも出さない', async () => {
    const { keep, spawn } = setup({ platform: 'linux' });
    releases.push(keep.hold());
    await keep.setMode('on');
    expect(keep.status()).toEqual({ mode: 'on', active: false, supported: false });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('caffeinate が起動できなければ使えない扱いにする', async () => {
    const { keep, children } = setup();
    releases.push(keep.hold());
    await keep.setMode('on');
    children[0]!.emit('error', new Error('ENOENT'));
    expect(keep.status()).toMatchObject({ active: false, supported: false });
  });

  it('外から caffeinate が消えたら、次の見直しで出し直す', async () => {
    const { keep, spawn, children } = setup();
    releases.push(keep.hold());
    await keep.setMode('on');
    children[0]!.emit('exit', 1);
    expect(keep.status().active).toBe(false);
    keep.tick();
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('持ち手が全部手放した時だけ止める（新しいサーバーの準備が古いサーバーの終了より先に来る）', async () => {
    const { keep, children } = setup();
    const oldServer = keep.hold();
    const newServer = keep.hold();
    await keep.setMode('on');
    oldServer();
    expect(children[0]!.kill).not.toHaveBeenCalled();
    newServer();
    expect(children[0]!.kill).toHaveBeenCalled();
  });

  it('モードの判定は 3 つだけを通す', () => {
    expect(['on', 'auto', 'off'].every(isKeepAwakeMode)).toBe(true);
    expect(isKeepAwakeMode('ON')).toBe(false);
    expect(isKeepAwakeMode(undefined)).toBe(false);
  });
});

describe('作業中の判定（AI）', () => {
  const NOW = 1_000_000_000;
  const snapshot = (over: Partial<{ hooks: boolean; lastEvent: string | null; phase: string; updatedAt: number }>) =>
    ({ terminalSessionId: 't', hooks: true, lastEvent: 'UserPromptSubmit', phase: 'working', updatedAt: NOW - 1000, ...over }) as never;

  it('知らせ（hooks）が届いている AI の「作業中」だけを数える', () => {
    expect(aiKnownWorking(snapshot({}), NOW)).toBe(true);
    expect(aiKnownWorking(snapshot({ phase: 'idle' }), NOW)).toBe(false);
    expect(aiKnownWorking(null, NOW)).toBe(false);
  });

  it('知らせの無い AI（Codex・Antigravity）と、まだ 1 つも知らせが届いていない起動は数えない', () => {
    expect(aiKnownWorking(snapshot({ hooks: false }), NOW)).toBe(false);
    expect(aiKnownWorking(snapshot({ lastEvent: null }), NOW)).toBe(false);
  });

  it('知らせが途絶えても、端末の出力が続いている間は作業中のまま（1 時間を超える自走で眠らせない）', () => {
    const old = snapshot({ updatedAt: NOW - AI_WORKING_STALE_MS * 3 });
    expect(aiKnownWorking(old, NOW, NOW - 1000)).toBe(true);
    expect(aiKnownWorking(old, NOW, NOW - AI_WORKING_STALE_MS - 1)).toBe(false);
    expect(aiKnownWorking(snapshot({ hooks: false, updatedAt: NOW - AI_WORKING_STALE_MS * 3 }), NOW, NOW)).toBe(false);
    expect(aiKnownWorking(snapshot({ phase: 'idle' }), NOW, NOW)).toBe(false);
  });

  it('最後の知らせから長く経った「作業中」は数えない（Stop の取りこぼしで眠れないままにしない）', () => {
    expect(aiKnownWorking(snapshot({ updatedAt: NOW - AI_WORKING_STALE_MS + 1000 }), NOW)).toBe(true);
    expect(aiKnownWorking(snapshot({ updatedAt: NOW - AI_WORKING_STALE_MS - 1 }), NOW)).toBe(false);
  });
});

describe('モードの保存の順', () => {
  it('素早く 2 回切り替えても、最後に選んだモードがファイルに残る', async () => {
    const written: string[] = [];
    let first = true;
    const write = (_file: string, text: string) => new Promise<void>(resolve => {
      const delay = first ? 40 : 0; first = false;
      setTimeout(() => { written.push(JSON.parse(text).mode); resolve(); }, delay);
    });
    const keep = new KeepAwake({ platform: 'darwin', pid: 1, spawn: (() => new FakeChild()) as never, file: '/tmp/x/keep-awake.json', write, intervalMs: 60_000 });
    releases.push(keep.hold());
    await Promise.all([keep.setMode('on'), keep.setMode('off')]);
    expect(written).toEqual(['on', 'off']);
    expect(keep.status().mode).toBe('off');
  });
});
