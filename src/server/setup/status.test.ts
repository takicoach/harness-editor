import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectSetupStatus, type SetupStatusDeps, type SetupItem } from './status';
import type { ToolInstallStatus } from '../toolInstallJob';
import type { AiToolId } from '../aiTools';

const idle = (): ToolInstallStatus => ({ phase: 'idle', version: null, current: null, log: [] });
const loc = (id: AiToolId) => ({ file: `/usr/local/bin/${id}`, args: [], path: `/usr/local/bin/${id}`, source: 'path' as const });

/** 全部そろっている状態の差し替え。個々の試験が一部を上書きする。 */
function deps(over: Partial<SetupStatusDeps> = {}): SetupStatusDeps {
  return {
    ffmpeg: () => ({ ok: true, bin: '/opt/homebrew/bin/ffmpeg' }),
    chrome: () => ({ ok: true, bin: '/editor/tools/chrome-for-testing/157/chrome', source: 'tools' }),
    chromeInstall: { status: () => ({ phase: 'idle' }) },
    runCli: vi.fn(async () => ({ code: 2, output: '{"error":{"code":"NOT_IN_EDITOR","message":"…"}}\n' })),
    findTool: vi.fn(async tool => loc(tool.id)),
    checkToolVersion: vi.fn(async () => ({ ok: true as const })),
    installStatus: vi.fn(() => idle()),
    loginState: vi.fn(async () => 'ok' as const),
    ...over,
  };
}
const ctx = { editorDir: '/editor', env: {} };
const item = (items: SetupItem[], id: SetupItem['id']) => items.find(i => i.id === id)!;

describe('AI の準備の 7 項目', () => {
  it('全部そろっている: 7 項目が順に ok で、ready', async () => {
    const status = await collectSetupStatus(ctx, deps());
    expect(status.items.map(i => [i.id, i.label, i.state])).toEqual([
      ['node', 'Node.js', 'ok'], ['ffmpeg', 'ffmpeg', 'ok'], ['chrome', 'Chrome（書き出し用）', 'ok'],
      ['cli', 'harness-editor コマンド', 'ok'], ['claude', 'Claude Code', 'ok'], ['codex', 'Codex', 'ok'], ['antigravity', 'Antigravity', 'ok'],
    ]);
    expect(item(status.items, 'node').detail).toBe(process.version);
    expect(item(status.items, 'claude')).toMatchObject({ login: 'ok', installable: true });
    expect(status.ready).toBe(true);
  });

  it('AI の道具が両方無い: missing・入れられる・ready でない', async () => {
    const status = await collectSetupStatus(ctx, deps({ findTool: vi.fn(async () => null) }));
    for (const id of ['claude', 'codex'] as const) expect(item(status.items, id)).toMatchObject({ state: 'missing', installable: true });
    // Antigravity は自動で入れられない。入れ方は公式の手順へ文で案内する（URL は開かない）。
    expect(item(status.items, 'antigravity')).toMatchObject({ state: 'missing', installable: false, loginInTab: true,
      detail: 'まだ入っていません。使う時は Antigravity の公式の手順で入れてください' });
    expect(status.ready).toBe(false);
  });

  it('Antigravity だけ入っている: ログインの状態は確かめられない（unknown）が、ログインを AI タブに任せるので ready', async () => {
    const status = await collectSetupStatus(ctx, deps({
      findTool: vi.fn(async tool => tool.id === 'antigravity' ? loc('antigravity') : null),
      loginState: vi.fn(async () => 'unknown' as const),
    }));
    expect(item(status.items, 'antigravity')).toMatchObject({ state: 'ok', login: 'unknown', loginInTab: true, installable: false });
    expect(item(status.items, 'claude').loginInTab).toBeUndefined();
    expect(status.ready).toBe(true);
  });

  it('Antigravity のログインが切れていると分かっている時は ready にしない', async () => {
    const status = await collectSetupStatus(ctx, deps({
      findTool: vi.fn(async tool => tool.id === 'antigravity' ? loc('antigravity') : null),
      loginState: vi.fn(async () => 'missing' as const),
    }));
    expect(status.ready).toBe(false);
  });

  it('片方が古い: outdated と見つかった版・必要な版。もう片方で ready', async () => {
    const status = await collectSetupStatus(ctx, deps({
      checkToolVersion: vi.fn(async tool => tool.id === 'codex' ? { ok: false as const, found: '0.100.0' } : { ok: true as const }),
    }));
    expect(item(status.items, 'codex')).toMatchObject({ state: 'outdated', installable: true });
    expect(item(status.items, 'codex').detail).toContain('0.100.0');
    expect(item(status.items, 'codex').detail).toContain('0.145.0');
    expect(status.ready).toBe(true);
  });

  it('片方が導入中・もう片方が失敗', async () => {
    const status = await collectSetupStatus(ctx, deps({
      findTool: vi.fn(async () => null),
      installStatus: vi.fn((id: AiToolId) => id === 'claude'
        ? { ...idle(), phase: 'installing' as const, version: '2.1.300' }
        : { ...idle(), phase: 'failed' as const, version: '0.150.0', error: '最新版 0.150.0 は起動の確かめに通らず、入れられませんでした' }),
    }));
    expect(item(status.items, 'claude')).toMatchObject({ state: 'installing' });
    expect(item(status.items, 'claude').detail).toContain('2.1.300');
    expect(item(status.items, 'codex')).toMatchObject({ state: 'failed', detail: '最新版 0.150.0 は起動の確かめに通らず、入れられませんでした' });
  });

  it('更新に失敗しても前の版が使えれば ok のまま、理由を detail に出す', async () => {
    const status = await collectSetupStatus(ctx, deps({
      installStatus: vi.fn(() => ({ ...idle(), phase: 'failed' as const, error: '最新版 2.1.300 は起動の確かめに通りませんでした。前の版 2.1.250 のまま使えます' })),
    }));
    expect(item(status.items, 'claude')).toMatchObject({ state: 'ok', detail: '最新版 2.1.300 は起動の確かめに通りませんでした。前の版 2.1.250 のまま使えます' });
  });

  it('ffmpeg が無い: 入れられない・直し方の文言を出す', async () => {
    const status = await collectSetupStatus(ctx, deps({ ffmpeg: () => ({ ok: false, code: 'ffmpeg-not-found', message: 'ffmpeg が見つかりません。setup をもう一度実行してください' }) }));
    expect(item(status.items, 'ffmpeg')).toMatchObject({ state: 'missing', installable: false, detail: 'ffmpeg が見つかりません。setup をもう一度実行してください' });
  });

  it('Chrome が無い: 入れられる。入れている間は installing、失敗は failed', async () => {
    const chrome = () => ({ ok: false as const, kind: 'chromium-missing' as const, message: '独自書き出し用ブラウザが見つかりません。setup をもう一度実行してください。' });
    expect(item((await collectSetupStatus(ctx, deps({ chrome }))).items, 'chrome')).toMatchObject({ state: 'missing', installable: true });
    expect(item((await collectSetupStatus(ctx, deps({ chrome, chromeInstall: { status: () => ({ phase: 'installing' }) } }))).items, 'chrome').state).toBe('installing');
    expect(item((await collectSetupStatus(ctx, deps({ chrome, chromeInstall: { status: () => ({ phase: 'failed', error: 'archive-sha256-mismatch' }) } }))).items, 'chrome'))
      .toMatchObject({ state: 'failed', detail: 'archive-sha256-mismatch', installable: true });
  });

  it('Chrome を入れられない OS は installable でない', async () => {
    const chrome = () => ({ ok: false as const, kind: 'unsupported-platform' as const, message: '未対応の OS/CPU 構成です（linux/arm64）。' });
    expect(item((await collectSetupStatus(ctx, deps({ chrome }))).items, 'chrome')).toMatchObject({ state: 'missing', installable: false });
  });

  it('CLI: 接続先なしで実行して、終了コード 2 と NOT_IN_EDITOR が返れば ok。違えば failed', async () => {
    const runCli = vi.fn(async () => ({ code: 2, output: '{"error":{"code":"NOT_IN_EDITOR"}}' }));
    await collectSetupStatus(ctx, deps({ runCli }));
    expect(runCli).toHaveBeenCalledWith('/editor', {});
    for (const result of [{ code: 127, output: 'node: command not found' }, { code: 2, output: '{"error":{"code":"NO_COMMAND"}}' }, { code: null, output: '' }]) {
      const cli = item((await collectSetupStatus(ctx, deps({ runCli: vi.fn(async () => result) }))).items, 'cli');
      expect(cli).toMatchObject({ state: 'failed', installable: false });
      expect(cli.detail).toBeTruthy();
    }
    const thrown = item((await collectSetupStatus(ctx, deps({ runCli: vi.fn(async () => { throw new Error('EACCES'); }) }))).items, 'cli');
    expect(thrown).toMatchObject({ state: 'failed' });
    expect(thrown.detail).toContain('EACCES');
  });

  it('ready は「入っていてログイン済みの AI が 1 つ以上」', async () => {
    const loginOnly = (who: AiToolId | null) => vi.fn(async (id: AiToolId) => id === who ? 'ok' as const : 'missing' as const);
    expect((await collectSetupStatus(ctx, deps({ loginState: loginOnly(null) }))).ready).toBe(false);
    expect((await collectSetupStatus(ctx, deps({ loginState: loginOnly('codex') }))).ready).toBe(true);
    // ログイン済みでも入っていなければ数えない。
    expect((await collectSetupStatus(ctx, deps({ loginState: loginOnly('codex'), findTool: vi.fn(async tool => tool.id === 'codex' ? null : loc(tool.id)) }))).ready).toBe(false);
  });

  it('ログインの仕事が動いていれば、AI の項目に loginJob を付ける（idle の時は付けない）', async () => {
    const loginJob = vi.fn((id: AiToolId) => id === 'codex'
      ? { phase: 'waiting' as const, url: 'https://auth.openai.com/oauth/authorize?x=1' }
      : { phase: 'idle' as const, url: null });
    const status = await collectSetupStatus(ctx, deps({ loginJob }));
    expect(item(status.items, 'codex').loginJob).toEqual({ phase: 'waiting', url: 'https://auth.openai.com/oauth/authorize?x=1' });
    expect('loginJob' in item(status.items, 'claude')).toBe(false);
    for (const id of ['node', 'ffmpeg', 'chrome', 'cli'] as const) expect('loginJob' in item(status.items, id)).toBe(false);
  });

  it('入っていない道具のログインは確かめない', async () => {
    const loginState = vi.fn(async () => 'ok' as const);
    const status = await collectSetupStatus(ctx, deps({ findTool: vi.fn(async () => null), loginState }));
    expect(loginState).not.toHaveBeenCalled();
    expect(item(status.items, 'claude').login).toBe('unknown');
  });
});

describe('CLI の確かめ（既定: 実物の harness-editor コマンドを接続先なしで実行する。通信はしない）', () => {
  const withoutCli = (over: Partial<SetupStatusDeps> = {}) => { const d = deps(over); delete d.runCli; return d; };

  it.skipIf(process.platform === 'win32')('このリポジトリのコマンドは ok。端末の接続先が環境にあっても渡さない', async () => {
    const env = { ...process.env, HARNESS_EDITOR_URL: 'http://127.0.0.1:9', HARNESS_EDITOR_TOKEN: 'x' };
    const status = await collectSetupStatus({ editorDir: process.cwd(), env }, withoutCli());
    expect(item(status.items, 'cli')).toMatchObject({ state: 'ok' });
  });

  it('コマンドが無いフォルダは failed', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'sme-setup-cli-'));
    try {
      const status = await collectSetupStatus({ editorDir: empty, env: process.env }, withoutCli());
      expect(item(status.items, 'cli').state).toBe('failed');
    } finally { rmSync(empty, { recursive: true, force: true }); }
  });
});
