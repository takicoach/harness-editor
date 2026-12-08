import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { createToolInstallJobs, pickVersionLine, type ToolInstallDeps, type ToolInstallStatus } from './toolInstallJob';
import { managedBin, managedToolRoot, managedVersionDir, readCurrent, writeCurrent } from './managedTools';
import { clearToolCache, findTool } from './aiToolBin';
import { AI_TOOLS, type AiToolId } from './aiTools';

/** pid・kill スパイを持つ最小限の ChildProcess 互換フェイク（renderJob.test.ts と同じ流儀）。 */
function makeFakeProc(pid?: number): ChildProcess {
  const em = new EventEmitter() as unknown as ChildProcess;
  (em as unknown as { stdout: EventEmitter }).stdout = new EventEmitter();
  (em as unknown as { stderr: EventEmitter }).stderr = new EventEmitter();
  (em as unknown as { kill: (signal?: NodeJS.Signals | number) => boolean }).kill = vi.fn(() => true);
  (em as unknown as { pid?: number }).pid = pid;
  return em;
}

const HELP: Record<AiToolId, string> = {
  claude: 'Usage: claude [options]\n  --append-system-prompt <prompt>\n  --strict-mcp-config\n  --settings <file-or-json>\n  --no-chrome\n',
  codex: 'Usage: codex [OPTIONS]\n  -c, --config <key=value>\n',
  antigravity: 'Usage: agy [options]\n  -i, --prompt-interactive <prompt>\n  --settings <json>\n',
};
const VERSION_OUT: Record<AiToolId, (v: string) => string> = { claude: v => `${v} (Claude Code)`, codex: v => `codex-cli ${v}`, antigravity: v => v };

let editorDir: string;
beforeEach(() => {
  editorDir = mkdtempSync(join(tmpdir(), 'sme-tool-install-'));
  vi.stubEnv('HARNESS_MANAGED_AI_DIR', '');
  clearToolCache();
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(editorDir, { recursive: true, force: true });
});

/**
 * 既定の差し替え: 最新版は latest、npm は「実行ファイルを置いて 0 で終わる」、起動の確かめは
 * 置いた版を --version で返し、--help に必要な引数を全部載せる。個々の試験が一部を上書きする。
 */
function fakes(tool: AiToolId, latest: string, over: Partial<ToolInstallDeps> & { exitCode?: number; help?: string; reportedVersion?: string } = {}) {
  const spawned: Array<{ dir: string; spec: string; proc: ChildProcess }> = [];
  let pid = 1000;
  const deps: ToolInstallDeps = {
    latestVersion: vi.fn(async () => latest),
    spawnInstall: vi.fn((dir: string, spec: string) => {
      const proc = makeFakeProc(pid++);
      spawned.push({ dir, spec, proc });
      setTimeout(() => {
        const bin = managedBin(dir, AI_TOOLS[tool].binName);
        mkdirSync(dirname(bin), { recursive: true });
        writeFileSync(bin, '#!/bin/sh\n', { mode: 0o755 });
        proc.stdout?.emit('data', Buffer.from('added 3 packages\n'));
        proc.emit('exit', over.exitCode ?? 0);
      }, 5);
      return proc;
    }),
    runTool: vi.fn(async (_bin: string, args: string[]) => args[0] === '--help'
      ? { code: 0, output: over.help ?? HELP[tool] }
      : { code: 0, output: VERSION_OUT[tool](over.reportedVersion ?? latest) }),
    killGroup: vi.fn(),
    now: () => new Date('2026-11-17T03:00:00Z'),
    ...over,
  };
  return { deps, spawned };
}

async function settle(jobs: ReturnType<typeof createToolInstallJobs>, tool: AiToolId): Promise<ToolInstallStatus> {
  await vi.waitFor(() => { expect(['done', 'failed']).toContain(jobs.status(tool).phase); }, { timeout: 3000, interval: 5 });
  return jobs.status(tool);
}

/** 管理フォルダに入っている版を作る（実行ファイルと current.json）。 */
function installed(tool: AiToolId, ...versions: string[]): void {
  for (const v of versions) {
    const bin = managedBin(managedVersionDir(editorDir, tool, v), AI_TOOLS[tool].binName);
    mkdirSync(dirname(bin), { recursive: true });
    writeFileSync(bin, '#!/bin/sh\n', { mode: 0o755 });
    writeCurrent(editorDir, tool, v);
  }
}

describe('道具ごとの導入の仕事', () => {
  it('最新版を版のフォルダへ入れ、確かめてから切り替える。古い版は今と 1 つ前だけ残す', async () => {
    installed('claude', '2.1.200', '2.1.250');
    const { deps, spawned } = fakes('claude', '2.1.300');
    const jobs = createToolInstallJobs(deps);
    expect(jobs.start('claude', editorDir)).toEqual({ ok: true });
    const status = await settle(jobs, 'claude');
    expect(status).toMatchObject({ phase: 'done', version: '2.1.300', current: '2.1.300' });
    expect(status.error).toBeUndefined();
    expect(spawned.map(s => [s.dir, s.spec])).toEqual([[managedVersionDir(editorDir, 'claude', '2.1.300'), '@anthropic-ai/claude-code@2.1.300']]);
    expect(deps.latestVersion).toHaveBeenCalledWith('@anthropic-ai/claude-code');
    expect(readCurrent(editorDir, 'claude')).toEqual({ version: '2.1.300', previous: '2.1.250', verifiedAt: '2026-11-17T03:00:00.000Z' });
    expect(existsSync(managedVersionDir(editorDir, 'claude', '2.1.250'))).toBe(true);
    expect(existsSync(managedVersionDir(editorDir, 'claude', '2.1.200'))).toBe(false);
    expect(status.log.join('\n')).toContain('added 3 packages');
  });

  it('確かめは、入れた版の実行ファイルで --version と --help を実行する', async () => {
    const { deps } = fakes('codex', '0.150.0');
    const jobs = createToolInstallJobs(deps);
    jobs.start('codex', editorDir);
    await settle(jobs, 'codex');
    const bin = managedBin(managedVersionDir(editorDir, 'codex', '0.150.0'), 'codex');
    expect(vi.mocked(deps.runTool!).mock.calls).toEqual([[bin, ['--version']], [bin, ['--help']]]);
  });

  it('同じ版が入っていて確かめに通れば、入れ直さない', async () => {
    installed('codex', '0.150.0');
    const { deps } = fakes('codex', '0.150.0');
    const jobs = createToolInstallJobs(deps);
    jobs.start('codex', editorDir);
    expect(await settle(jobs, 'codex')).toMatchObject({ phase: 'done', version: '0.150.0', current: '0.150.0' });
    expect(deps.spawnInstall).not.toHaveBeenCalled();
  });

  it('確かめに落ちたら版のフォルダを消し、今の版と current.json を変えない', async () => {
    installed('claude', '2.1.250');
    const before = readCurrent(editorDir, 'claude');
    const { deps } = fakes('claude', '2.1.300', { help: HELP.claude.replace('--no-chrome', '') });
    const jobs = createToolInstallJobs(deps);
    jobs.start('claude', editorDir);
    const status = await settle(jobs, 'claude');
    expect(status.phase).toBe('failed');
    expect(status.error).toBe('最新版 2.1.300 は起動の確かめに通りませんでした。前の版 2.1.250 のまま使えます');
    expect(status.current).toBe('2.1.250');
    expect(existsSync(managedVersionDir(editorDir, 'claude', '2.1.300'))).toBe(false);
    expect(existsSync(managedVersionDir(editorDir, 'claude', '2.1.250'))).toBe(true);
    expect(readCurrent(editorDir, 'claude')).toEqual(before);
  });

  it('前の版が無い時に確かめに落ちたら「入れられませんでした」', async () => {
    const { deps } = fakes('codex', '0.150.0', { help: 'Usage: codex\n  --configuration\n' });
    const jobs = createToolInstallJobs(deps);
    jobs.start('codex', editorDir);
    const status = await settle(jobs, 'codex');
    expect(status.error).toBe('最新版 0.150.0 は起動の確かめに通らず、入れられませんでした');
    expect(readCurrent(editorDir, 'codex')).toBeNull();
  });

  it('入れた版の --version が最低の版より古ければ落ちる', async () => {
    const { deps } = fakes('codex', '0.150.0', { reportedVersion: '0.100.0' });
    const jobs = createToolInstallJobs(deps);
    jobs.start('codex', editorDir);
    expect((await settle(jobs, 'codex')).phase).toBe('failed');
    expect(readCurrent(editorDir, 'codex')).toBeNull();
  });

  it('--version・--help が 0 以外で終われば落ちる', async () => {
    const { deps } = fakes('codex', '0.150.0', { runTool: vi.fn(async () => ({ code: 1, output: `codex-cli 0.150.0\n${HELP.codex}` })) });
    const jobs = createToolInstallJobs(deps);
    jobs.start('codex', editorDir);
    expect((await settle(jobs, 'codex')).phase).toBe('failed');
  });

  it('最新版を調べられない時（通信できない・形が違う）は、入れずに理由を返す', async () => {
    for (const latestVersion of [vi.fn(async () => { throw new Error('ENOTFOUND registry.npmjs.org'); }), vi.fn(async () => '../../etc')]) {
      const { deps } = fakes('claude', '2.1.300', { latestVersion });
      const jobs = createToolInstallJobs(deps);
      jobs.start('claude', editorDir);
      const status = await settle(jobs, 'claude');
      expect(status).toMatchObject({ phase: 'failed', version: null, error: '最新版を調べられませんでした。通信を確かめてください' });
      expect(deps.spawnInstall).not.toHaveBeenCalled();
    }
  });

  it('npm が 0 以外で終わったら failed。入れかけの版のフォルダを消す', async () => {
    installed('claude', '2.1.250');
    const { deps } = fakes('claude', '2.1.300', { exitCode: 1 });
    const jobs = createToolInstallJobs(deps);
    jobs.start('claude', editorDir);
    const status = await settle(jobs, 'claude');
    expect(status.phase).toBe('failed');
    expect(status.error).toContain('終了コード 1');
    expect(existsSync(managedVersionDir(editorDir, 'claude', '2.1.300'))).toBe(false);
    expect(readCurrent(editorDir, 'claude')?.version).toBe('2.1.250');
  });

  it('今の版が確かめに落ちて入れ直しも失敗した時は、今の版のフォルダを消さない', async () => {
    installed('codex', '0.150.0');
    const { deps } = fakes('codex', '0.150.0', { help: 'Usage: codex\n' });
    const jobs = createToolInstallJobs(deps);
    jobs.start('codex', editorDir);
    expect((await settle(jobs, 'codex')).phase).toBe('failed');
    expect(existsSync(managedVersionDir(editorDir, 'codex', '0.150.0'))).toBe(true);
    expect(readCurrent(editorDir, 'codex')?.version).toBe('0.150.0');
  });

  // 今の版と最新版が同じで、起動の確かめが一時的に落ちた時に、今の版のフォルダへ直接入れ直していた。入れ直しが途中で失敗すると、
  // current.json は書き換え途中のフォルダを指したままになり、使えていた道具まで起動できなくなる。別の場所に入れ、確かめが通ってから入れ替える。
  const markCurrent = (tool: AiToolId, version: string) => {
    const bin = managedBin(managedVersionDir(editorDir, tool, version), AI_TOOLS[tool].binName);
    writeFileSync(bin, '#!/bin/sh\n# 使えていた版\n', { mode: 0o755 });
    return bin;
  };
  /** 最初の起動の確かめ（今の版）だけ落とす。 */
  const failFirstVerify = (tool: AiToolId, version: string) => {
    let calls = 0;
    return vi.fn(async (_bin: string, args: string[]) => {
      if (calls++ === 0) throw new Error('一時的に起動できない');
      return args[0] === '--help' ? { code: 0, output: HELP[tool] } : { code: 0, output: VERSION_OUT[tool](version) };
    });
  };
  it('今の版と同じ版の入れ直しは別の場所へ入れる。npm が失敗しても、今の版のフォルダの中身は変わらない', async () => {
    installed('codex', '0.150.0');
    const bin = markCurrent('codex', '0.150.0');
    const { deps, spawned } = fakes('codex', '0.150.0', { exitCode: 1, runTool: failFirstVerify('codex', '0.150.0') });
    const jobs = createToolInstallJobs(deps);
    jobs.start('codex', editorDir);
    expect((await settle(jobs, 'codex')).phase).toBe('failed');
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.dir).not.toBe(managedVersionDir(editorDir, 'codex', '0.150.0'));
    expect(readFileSync(bin, 'utf8')).toContain('使えていた版');
    expect(readCurrent(editorDir, 'codex')?.version).toBe('0.150.0');
    expect(readdirSync(managedToolRoot(editorDir, 'codex')).sort()).toEqual(['0.150.0', 'current.json']);
  });
  it('同じ版の入れ直しが確かめに通ったら、今の版のフォルダと入れ替え、入れ直し用の置き場を残さない', async () => {
    installed('codex', '0.150.0');
    const bin = markCurrent('codex', '0.150.0');
    const { deps } = fakes('codex', '0.150.0', { runTool: failFirstVerify('codex', '0.150.0') });
    const jobs = createToolInstallJobs(deps);
    jobs.start('codex', editorDir);
    expect(await settle(jobs, 'codex')).toMatchObject({ phase: 'done', current: '0.150.0' });
    expect(readFileSync(bin, 'utf8')).toBe('#!/bin/sh\n');
    expect(readCurrent(editorDir, 'codex')?.version).toBe('0.150.0');
    expect(readdirSync(managedToolRoot(editorDir, 'codex')).sort()).toEqual(['0.150.0', 'current.json']);
  });
  it('同じ版の入れ直しが起動の確かめに落ちたら、今の版のフォルダはそのまま残し、入れ直し用の置き場を消す', async () => {
    installed('codex', '0.150.0');
    const bin = markCurrent('codex', '0.150.0');
    const { deps } = fakes('codex', '0.150.0', { help: 'Usage: codex\n' });
    const jobs = createToolInstallJobs(deps);
    jobs.start('codex', editorDir);
    expect((await settle(jobs, 'codex')).phase).toBe('failed');
    expect(readFileSync(bin, 'utf8')).toContain('使えていた版');
    expect(readdirSync(managedToolRoot(editorDir, 'codex')).sort()).toEqual(['0.150.0', 'current.json']);
  });
  it('今の版のフォルダが無くても（手で消した・入れ替えの途中で止まった）、同じ版を入れ直せる。退けた中身は通ったら消す', async () => {
    installed('codex', '0.150.0');
    const root = managedToolRoot(editorDir, 'codex');
    renameSync(managedVersionDir(editorDir, 'codex', '0.150.0'), join(root, '.replaced-0.150.0'));
    const { deps } = fakes('codex', '0.150.0', { runTool: failFirstVerify('codex', '0.150.0') });
    const jobs = createToolInstallJobs(deps);
    jobs.start('codex', editorDir);
    expect(await settle(jobs, 'codex')).toMatchObject({ phase: 'done', current: '0.150.0' });
    expect(readdirSync(root).sort()).toEqual(['0.150.0', 'current.json']);
  });
  it('今の版のフォルダが無く、入れ直しも確かめに落ちた時は、退けた中身（唯一残った物）を消さない', async () => {
    installed('codex', '0.150.0');
    const root = managedToolRoot(editorDir, 'codex');
    renameSync(managedVersionDir(editorDir, 'codex', '0.150.0'), join(root, '.replaced-0.150.0'));
    const { deps } = fakes('codex', '0.150.0', { help: 'Usage: codex\n' });
    const jobs = createToolInstallJobs(deps);
    jobs.start('codex', editorDir);
    expect((await settle(jobs, 'codex')).phase).toBe('failed');
    expect(readdirSync(root).sort()).toEqual(['.replaced-0.150.0', 'current.json']);
  });
  it('前に止まった入れ直し用の置き場が残っていても、消してから入れ直す', async () => {
    installed('codex', '0.150.0');
    const bin = markCurrent('codex', '0.150.0');
    mkdirSync(join(managedToolRoot(editorDir, 'codex'), '.repair-0.150.0', 'node_modules'), { recursive: true });
    writeFileSync(join(managedToolRoot(editorDir, 'codex'), '.repair-0.150.0', 'leftover'), 'x');
    const { deps } = fakes('codex', '0.150.0', { runTool: failFirstVerify('codex', '0.150.0') });
    const jobs = createToolInstallJobs(deps);
    jobs.start('codex', editorDir);
    expect(await settle(jobs, 'codex')).toMatchObject({ phase: 'done' });
    expect(readFileSync(bin, 'utf8')).toBe('#!/bin/sh\n');
    expect(existsSync(join(managedVersionDir(editorDir, 'codex', '0.150.0'), 'leftover'))).toBe(false);
    expect(readdirSync(managedToolRoot(editorDir, 'codex')).sort()).toEqual(['0.150.0', 'current.json']);
  });

  it("子プロセスの 'error' イベントで failed になる", async () => {
    const proc = makeFakeProc(77);
    const { deps } = fakes('claude', '2.1.300', { spawnInstall: vi.fn(() => { setTimeout(() => proc.emit('error', new Error('spawn npm ENOENT')), 5); return proc; }) });
    const jobs = createToolInstallJobs(deps);
    jobs.start('claude', editorDir);
    const status = await settle(jobs, 'claude');
    expect(status.phase).toBe('failed');
    expect(status.error).toContain('spawn npm ENOENT');
  });

  it('2 つの道具は同時に流せる。同じ道具の 2 回目は断る', async () => {
    const claude = fakes('claude', '2.1.300'), codex = fakes('codex', '0.150.0');
    const jobs = createToolInstallJobs({
      ...claude.deps,
      latestVersion: async name => name === '@openai/codex' ? '0.150.0' : '2.1.300',
      spawnInstall: (dir, spec) => (spec.startsWith('@openai/codex') ? codex : claude).deps.spawnInstall!(dir, spec),
      runTool: async (bin, args) => (bin.includes(`${join('codex', '0.150.0')}`) ? codex : claude).deps.runTool!(bin, args),
    });
    expect(jobs.start('claude', editorDir)).toEqual({ ok: true });
    expect(jobs.start('codex', editorDir)).toEqual({ ok: true });
    expect(jobs.start('claude', editorDir)).toEqual({ ok: false, error: '導入は既に実行中です' });
    expect((await settle(jobs, 'claude')).phase).toBe('done');
    expect((await settle(jobs, 'codex')).phase).toBe('done');
    expect(readCurrent(editorDir, 'claude')?.version).toBe('2.1.300');
    expect(readCurrent(editorDir, 'codex')?.version).toBe('0.150.0');
    // 終わった後は、もう一度始められる。
    expect(jobs.start('claude', editorDir)).toEqual({ ok: true });
    await settle(jobs, 'claude');
  });

  it('始める前の状態は idle。editorDir を渡すと今の版を読む', () => {
    installed('codex', '0.150.0');
    const jobs = createToolInstallJobs(fakes('codex', '0.150.0').deps);
    expect(jobs.status('codex')).toEqual({ phase: 'idle', version: null, current: null, log: [] });
    expect(jobs.status('codex', editorDir).current).toBe('0.150.0');
  });

  it('ログは 200 行まで（古い行から捨てる）', async () => {
    const { deps } = fakes('claude', '2.1.300', {
      spawnInstall: vi.fn((dir: string) => {
        const proc = makeFakeProc(5);
        setTimeout(() => {
          proc.stdout?.emit('data', Buffer.from(Array.from({ length: 250 }, (_, i) => `line ${i}`).join('\n')));
          proc.emit('exit', 1);
        }, 5);
        void dir;
        return proc;
      }),
    });
    const jobs = createToolInstallJobs(deps);
    jobs.start('claude', editorDir);
    const { log } = await settle(jobs, 'claude');
    expect(log).toHaveLength(200);
    expect(log.at(-1)).toBe('line 249');
  });

  it('導入が終わったら（成功・失敗とも）道具の検出キャッシュを消す', async () => {
    const which = vi.fn(async (): Promise<string | null> => null);
    const find = () => findTool(AI_TOOLS.codex, { editorDir, which, knownDirs: [], loginShell: async () => null });
    await find(); await find();
    expect(which).toHaveBeenCalledTimes(1);
    const jobs = createToolInstallJobs(fakes('codex', '0.150.0', { exitCode: 1 }).deps);
    jobs.start('codex', editorDir);
    await settle(jobs, 'codex');
    await find();
    expect(which).toHaveBeenCalledTimes(2);
  });

  it('入れて切り替えた版は、道具を探す処理で管理フォルダの物として見つかる', async () => {
    const jobs = createToolInstallJobs(fakes('codex', '0.150.0').deps);
    jobs.start('codex', editorDir);
    await settle(jobs, 'codex');
    const loc = await findTool(AI_TOOLS.codex, { editorDir, which: async () => null, knownDirs: [], loginShell: async () => null, exec: async () => 'codex-cli 0.150.0' });
    expect(loc).toMatchObject({ source: 'managed', file: managedBin(managedVersionDir(editorDir, 'codex', '0.150.0'), 'codex') });
  });

  it('時間内に npm が終わらなければ、プロセスの木ごと止めて failed', async () => {
    const proc = makeFakeProc(321);
    const { deps } = fakes('claude', '2.1.300', { spawnInstall: vi.fn(() => proc), installTimeoutMs: 20 });
    const jobs = createToolInstallJobs(deps);
    jobs.start('claude', editorDir);
    await vi.waitFor(() => { expect(deps.killGroup).toHaveBeenCalledWith(321); }, { timeout: 2000, interval: 5 });
    proc.emit('exit', null);
    const status = await settle(jobs, 'claude');
    expect(status.error).toContain('時間内に終わりませんでした');
  });
});

// 旧 claudeInstallJob.test.ts から移した: killAll() のプロセスツリー kill（renderJob.ts と同じ DI パターン・意味論）。
describe('toolInstallJobs.killAll — プロセスツリー kill', () => {
  async function startHanging(killGroup: ToolInstallDeps['killGroup'], pids: Array<number | undefined>) {
    const procs = pids.map(makeFakeProc);
    let i = 0;
    const jobs = createToolInstallJobs({
      latestVersion: async name => name === '@openai/codex' ? '0.150.0' : '2.1.300',
      spawnInstall: () => procs[i++]!,
      runTool: async () => ({ code: 0, output: '' }),
      killGroup,
    });
    const tools = (['claude', 'codex'] as const).slice(0, pids.length);
    for (const tool of tools) jobs.start(tool, editorDir);
    await vi.waitFor(() => { for (const tool of tools) expect(jobs.status(tool).phase).toBe('installing'); }, { timeout: 2000, interval: 5 });
    return { jobs, procs };
  }

  it('両方の道具の導入を止める（pid があれば killGroup、proc.kill は呼ばない）', async () => {
    const killGroup = vi.fn();
    const { jobs, procs } = await startHanging(killGroup, [4321, 4322]);
    jobs.killAll();
    expect(killGroup.mock.calls.map(c => c[0]).sort()).toEqual([4321, 4322]);
    for (const proc of procs) expect(proc.kill).not.toHaveBeenCalled();
    for (const proc of procs) proc.emit('exit', null);
    expect((await settle(jobs, 'claude')).error).toBe('導入を中止しました');
  });

  it('killGroup が throw したら proc.kill にフォールバックする', async () => {
    const killGroup = vi.fn(() => { throw new Error('ESRCH'); });
    const { jobs, procs } = await startHanging(killGroup, [4321]);
    jobs.killAll();
    expect(killGroup).toHaveBeenCalledWith(4321);
    expect(procs[0]!.kill).toHaveBeenCalled();
  });

  it('pid 無しは killGroup を呼ばず proc.kill のみ', async () => {
    const killGroup = vi.fn();
    const { jobs, procs } = await startHanging(killGroup, [undefined]);
    jobs.killAll();
    expect(killGroup).not.toHaveBeenCalled();
    expect(procs[0]!.kill).toHaveBeenCalled();
  });

  it('中止した版のフォルダは残す（次回に続きから入れ直せる）', async () => {
    const { jobs, procs } = await startHanging(vi.fn(), [4321]);
    jobs.killAll();
    procs[0]!.emit('exit', null);
    await settle(jobs, 'claude');
    expect(existsSync(managedVersionDir(editorDir, 'claude', '2.1.300'))).toBe(true);
  });
});

describe('pickVersionLine — npm view の出力から版を取り出す', () => {
  it('版だけの出力', () => { expect(pickVersionLine('2.1.326\n')).toBe('2.1.326'); });
  it('版の後ろに npm の知らせが足されても、版の形をした行を採る', () => {
    expect(pickVersionLine('0.169.0\nnpm notice\nnpm notice New major version of npm available! 10.9.0 -> 11.0.0\nnpm notice To update run: npm install -g npm@11.0.0\n')).toBe('0.169.0');
  });
  it('版の前に警告があっても読める', () => { expect(pickVersionLine('npm warn config something\r\n2.1.326\r\n')).toBe('2.1.326'); });
  it('版が無ければ空（呼び出し側が「調べられませんでした」にする）', () => { expect(pickVersionLine('npm error code ENOTFOUND\n')).toBe(''); });
});
