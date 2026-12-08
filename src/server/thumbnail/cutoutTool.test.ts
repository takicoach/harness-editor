import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCutoutTool, cutoutUnavailableMessage, type CutoutToolDeps } from './cutoutTool';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks(); });
const scratch = () => { const dir = mkdtempSync(join(tmpdir(), 'cutout-tool-')); dirs.push(dir); return dir; };
const executable = (file: string) => { writeFileSync(file, '#!/bin/sh\n'); chmodSync(file, 0o755); return file; };
/** swiftc は -o の場所に実行できるファイルを作り、--check は ok、それ以外（切り抜き）は人物 1 人を返す偽物。 */
function fakeExec() {
  return vi.fn<CutoutToolDeps['exec']>(async (_file, args) => {
    if (args[0] === 'swiftc') { executable(args[args.indexOf('-o') + 1]!); return { code: 0, stdout: '', stderr: '' }; }
    if (args[0] === '--check') return { code: 0, stdout: '{"ok":true,"version":1}\n', stderr: '' };
    return { code: 0, stdout: '{"bounds":{"height":4,"width":3,"x":1,"y":2},"height":1080,"instances":1,"ok":true,"width":1920}\n', stderr: '' };
  });
}
function make(dir: string, over: Partial<CutoutToolDeps> = {}) {
  const source = join(dir, 'harness-cutout.swift');
  if (!existsSync(source)) writeFileSync(source, '// v1\n');
  const exec = fakeExec();
  return { exec, tool: createCutoutTool({ platform: 'darwin', darwinRelease: '25.6.0', env: {}, arch: 'arm64', hasCompiler: () => true, source, cacheDir: join(dir, 'cache'), exec, ...over }) };
}

describe('使えるかの判定', () => {
  it('Mac 以外は not-mac、macOS 13 以前（Darwin 22）は old-macos。文は「この Mac では切り抜けません（…）」', () => {
    expect(make(scratch(), { platform: 'win32' }).tool.availability()).toEqual({ available: false, reason: 'not-mac', message: cutoutUnavailableMessage('not-mac') });
    expect(make(scratch(), { darwinRelease: '22.6.0' }).tool.availability()).toEqual({ available: false, reason: 'old-macos', message: 'この Mac では切り抜けません（macOS 14 以降が必要です）' });
  });
  it('アプリの実行ファイル（HARNESS_CUTOUT）を使い、組み立てない。--check は 1 回だけ。無ければ missing-tool', async () => {
    const dir = scratch(), bin = executable(join(dir, 'app-cutout')), { tool, exec } = make(dir, { env: { HARNESS_CUTOUT: bin } });
    expect(tool.availability()).toEqual({ available: true, bin });
    expect(await tool.ensure()).toEqual({ available: true, bin });
    await tool.ensure();
    expect(exec.mock.calls.map(call => call[1][0])).toEqual(['--check']);
    const missing = make(scratch(), { env: { HARNESS_CUTOUT: '/存在しない/harness-cutout' } });
    expect(missing.tool.availability()).toMatchObject({ available: false, reason: 'missing-tool' });
    expect(await missing.tool.ensure()).toMatchObject({ available: false, reason: 'missing-tool' });
    expect(missing.exec).not.toHaveBeenCalled();
  });
  it('ソースから: swiftc が無ければ no-compiler で、組み立てない', async () => {
    const { tool, exec } = make(scratch(), { hasCompiler: () => false });
    expect(tool.availability()).toMatchObject({ available: false, reason: 'no-compiler' });
    expect(await tool.ensure()).toMatchObject({ available: false, reason: 'no-compiler' });
    expect(exec).not.toHaveBeenCalled();
  });
});

describe('組み立て', () => {
  it('初回に xcrun swiftc（Swift 5・macOS 14 向け）で組み立ててキャッシュに置く。同時に呼んでも 1 回、2 回目は組み立てない', async () => {
    const dir = scratch(), { tool, exec } = make(dir);
    expect(tool.availability()).toEqual({ available: true, bin: null });
    const [first, second] = await Promise.all([tool.ensure(), tool.ensure()]);
    expect(second).toEqual(first);
    if (!first.available) throw new Error(first.message);
    expect(first.bin.startsWith(join(dir, 'cache'))).toBe(true);
    await tool.ensure();
    expect(exec.mock.calls.map(call => call[1][0])).toEqual(['swiftc', '--check']);
    expect(exec.mock.calls[0]![0]).toBe('/usr/bin/xcrun');
    expect(exec.mock.calls[0]![1]).toEqual(expect.arrayContaining(['-O', '-swift-version', '5', '-target', 'arm64-apple-macos14']));
    expect(tool.availability()).toEqual(first);
  });
  it('ソースの中身が変わると、別の場所に組み立て直す（再起動の後の新しい道具）', async () => {
    const dir = scratch(), first = await make(dir).tool.ensure();
    writeFileSync(join(dir, 'harness-cutout.swift'), '// v2\n');
    const second = await make(dir).tool.ensure();
    if (!first.available || !second.available) throw new Error('使えない');
    expect(second.bin).not.toBe(first.bin);
  });
  it('組み立てに失敗したら build-failed。以後は組み立て直さず、availability も使えないを返す', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { tool, exec } = make(scratch());
    exec.mockImplementationOnce(async () => ({ code: 1, stdout: '', stderr: 'error: no such module' }));
    expect(await tool.ensure()).toEqual({ available: false, reason: 'build-failed', message: 'この Mac では切り抜けません（切り抜きの道具を準備できませんでした）' });
    expect(tool.availability()).toMatchObject({ available: false, reason: 'build-failed' });
    await tool.ensure();
    expect(exec).toHaveBeenCalledTimes(1);
  });
  it('--check が通らなければ check-failed', async () => {
    const dir = scratch(), { tool, exec } = make(dir, { env: { HARNESS_CUTOUT: executable(join(dir, 'app-cutout')) } });
    exec.mockImplementation(async () => ({ code: null, stdout: '', stderr: 'Killed: 9' }));
    expect(await tool.ensure()).toMatchObject({ available: false, reason: 'check-failed' });
    expect(tool.availability()).toMatchObject({ available: false, reason: 'check-failed' });
  });
});

describe('run', () => {
  it('0 は結果、2 は NO_PERSON、1 は BAD_INPUT、それ以外と読めない返事は FAILED', async () => {
    const { tool, exec } = make(scratch()), input = { bin: '/x/harness-cutout', input: '/i.png', output: '/o.png', compare: '/c.jpg', signal: new AbortController().signal };
    expect(await tool.run(input)).toEqual({ ok: true, people: 1, width: 1920, height: 1080, bounds: { x: 1, y: 2, width: 3, height: 4 } });
    expect(exec.mock.calls.at(-1)!.slice(0, 2)).toEqual(['/x/harness-cutout', ['/i.png', '/o.png', '/c.jpg']]);
    exec.mockResolvedValueOnce({ code: 2, stdout: '{"code":"NO_PERSON","message":"人物が見つかりません","ok":false}\n', stderr: '' });
    expect(await tool.run(input)).toEqual({ ok: false, code: 'NO_PERSON', message: '人物が見つかりません' });
    exec.mockResolvedValueOnce({ code: 1, stdout: '{"code":"BAD_INPUT","message":"画像を読めません","ok":false}\n', stderr: '' });
    expect(await tool.run(input)).toEqual({ ok: false, code: 'BAD_INPUT', message: '画像を読めません' });
    exec.mockResolvedValueOnce({ code: null, stdout: '', stderr: 'Killed: 9' });
    expect(await tool.run(input)).toMatchObject({ ok: false, code: 'FAILED' });
    exec.mockResolvedValueOnce({ code: 0, stdout: 'こわれた返事', stderr: '' });
    expect(await tool.run(input)).toMatchObject({ ok: false, code: 'FAILED' });
  });
});
