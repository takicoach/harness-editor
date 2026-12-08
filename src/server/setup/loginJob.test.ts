import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { createLoginJobs, pickLoginUrl, type LoginJobDeps } from './loginJob';
import type { toolCommandEnv } from '../aiLogin';
import { AI_TOOLS, type AiToolId } from '../aiTools';

/** 出力・終了を試験から起こせる最小限の ChildProcess 互換フェイク（toolInstallJob.test.ts と同じ流儀）。 */
function makeFakeProc(pid: number): ChildProcess {
  const em = new EventEmitter() as unknown as ChildProcess;
  (em as unknown as { stdout: EventEmitter }).stdout = new EventEmitter();
  (em as unknown as { stderr: EventEmitter }).stderr = new EventEmitter();
  (em as unknown as { kill: () => boolean }).kill = vi.fn(() => true);
  (em as unknown as { pid: number }).pid = pid;
  return em;
}

const ctx = { editorDir: '/editor', env: { PATH: '/usr/bin' } as NodeJS.ProcessEnv };
const AUTH_URL = 'https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_x&state=SECRET123';
const CLAUDE_URL = 'https://claude.ai/oauth/authorize?code=true&client_id=abc&state=SECRET456';

function fakes(over: Partial<LoginJobDeps> = {}) {
  const spawned: Array<{ file: string; args: string[]; env: NodeJS.ProcessEnv; proc: ChildProcess }> = [];
  let pid = 4000;
  const resolve = vi.fn<typeof toolCommandEnv>(async tool => ({
    file: `/managed/${tool}/bin/${tool}`, args: ['--prefix-arg'], env: { PATH: '/managed/bin:/usr/bin', CODEX_HOME: '/editor-codex-home' }, testOverride: false,
  }));
  const deps = {
    resolve,
    spawn: vi.fn((file: string, args: string[], env: NodeJS.ProcessEnv) => {
      const proc = makeFakeProc(pid++);
      spawned.push({ file, args, env, proc });
      return proc;
    }),
    loginState: vi.fn(async () => 'ok' as const),
    killGroup: vi.fn(),
    ...over,
  } satisfies LoginJobDeps;
  return { deps, spawned, jobs: createLoginJobs(deps) };
}
const flush = () => new Promise(r => setTimeout(r, 0));

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('pickLoginUrl', () => {
  it('OSC 8 のリンクで包んだ URL を取り出す（制御文字を外す）', () => {
    const out = `Opening browser to sign in…\nIf the browser didn't open, visit: \x1b]8;;${CLAUDE_URL}\x1b\\${CLAUDE_URL}\x1b]8;;\x1b\\\nPaste code here if prompted > `;
    expect(pickLoginUrl(out)).toBe(CLAUDE_URL);
  });
  it('OSC 8 の終わりが BEL でも、表示の文字が URL でなくても取り出す', () => {
    expect(pickLoginUrl(`visit: \x1b]8;;${CLAUDE_URL}\x07ここを開く\x1b]8;;\x07\n`)).toBe(CLAUDE_URL);
  });
  it('素の行の URL（色の制御文字つき）を取り出し、http:// の待ち受けの行は採らない', () => {
    const out = 'Starting local login server on http://localhost:1455.\nIf your browser did not open, navigate to this URL to authenticate:\n\n'
      + `\x1b[94m${AUTH_URL}\x1b[0m\n`;
    expect(pickLoginUrl(out)).toBe(AUTH_URL);
  });
  it('URL が無ければ null', () => {
    expect(pickLoginUrl('Opening browser to sign in…\n')).toBeNull();
    expect(pickLoginUrl('Starting local login server on http://localhost:1455.\n')).toBeNull();
  });
});

describe('ログインの仕事', () => {
  it('判定と同じ環境（toolCommandEnv）で、端末なしのログインの命令を起動して waiting になる', async () => {
    const { deps, spawned, jobs } = fakes();
    expect(await jobs.start('codex', ctx)).toEqual({ ok: true });
    expect(deps.resolve).toHaveBeenCalledWith('codex', ctx);
    expect(spawned).toHaveLength(1);
    expect(spawned[0]).toMatchObject({ file: '/managed/codex/bin/codex', args: ['--prefix-arg', ...AI_TOOLS.codex.browserLoginArgs!] });
    expect(spawned[0]!.env).toMatchObject({ CODEX_HOME: '/editor-codex-home' });
    expect(jobs.status('codex')).toEqual({ phase: 'waiting', url: null });
  });

  it('ログインの命令は Claude が auth login --claudeai、Codex が login（AI タブの端末用の loginArgs は変えない）', () => {
    expect(AI_TOOLS.claude.browserLoginArgs).toEqual(['auth', 'login', '--claudeai']);
    expect(AI_TOOLS.codex.browserLoginArgs).toEqual(['login']);
    expect(AI_TOOLS.claude.loginArgs).toBeNull();
    expect(AI_TOOLS.codex.loginArgs).toEqual(['login']);
  });

  it('Antigravity は端末なしのログインの命令が無いので、起動せず AI タブへ案内する（席も取らない）', async () => {
    const { deps, spawned, jobs } = fakes();
    expect(AI_TOOLS.antigravity.browserLoginArgs).toBeNull();
    expect(AI_TOOLS.antigravity.loginArgs).toEqual([]);
    expect(await jobs.start('antigravity', ctx)).toEqual({ ok: false, error: 'Antigravity は、AI タブで起動するとログインの案内が出ます' });
    expect(deps.resolve).not.toHaveBeenCalled();
    expect(spawned).toHaveLength(0);
    expect(jobs.status('antigravity')).toEqual({ phase: 'idle', url: null });
  });

  it('道具が見つからなければ断り、起動しない', async () => {
    const { spawned, jobs } = fakes({ resolve: vi.fn(async () => null) });
    const result = await jobs.start('claude', ctx);
    expect(result.ok).toBe(false);
    expect(spawned).toHaveLength(0);
    expect(jobs.status('claude').phase).toBe('idle');
  });

  it('出力から URL を拾う（行が分かれて届いても、途中の URL は採らない）', async () => {
    const { spawned, jobs } = fakes();
    await jobs.start('codex', ctx);
    const proc = spawned[0]!.proc;
    proc.stdout!.emit('data', Buffer.from('If your browser did not open, navigate to this URL to authenticate:\n\nhttps://auth.openai.com/oauth/auth'));
    expect(jobs.status('codex').url).toBeNull();
    proc.stdout!.emit('data', Buffer.from(`${AUTH_URL.slice('https://auth.openai.com/oauth/auth'.length)}\n`));
    expect(jobs.status('codex').url).toBe(AUTH_URL);
  });

  it('stderr の OSC 8 のリンクからも拾う', async () => {
    const { spawned, jobs } = fakes();
    await jobs.start('claude', ctx);
    spawned[0]!.proc.stderr!.emit('data', `If the browser didn't open, visit: \x1b]8;;${CLAUDE_URL}\x1b\\${CLAUDE_URL}\x1b]8;;\x1b\\\n`);
    expect(jobs.status('claude').url).toBe(CLAUDE_URL);
  });

  it('終了 0 かつ判定が ok なら done', async () => {
    const { deps, spawned, jobs } = fakes();
    await jobs.start('claude', ctx);
    spawned[0]!.proc.emit('exit', 0);
    await flush();
    expect(deps.loginState).toHaveBeenCalledWith('claude', ctx);
    expect(jobs.status('claude')).toMatchObject({ phase: 'done' });
  });

  it('終了 0 でも判定が ok でなければ failed（確かめられなかった旨）', async () => {
    const { spawned, jobs } = fakes({ loginState: vi.fn(async () => 'missing' as const) });
    await jobs.start('codex', ctx);
    spawned[0]!.proc.emit('exit', 0);
    await flush();
    expect(jobs.status('codex')).toMatchObject({ phase: 'failed', error: 'ログインを確かめられませんでした。もう一度お試しください' });
  });

  it('終了 0 以外は failed。その後はやり直せる', async () => {
    const { spawned, jobs } = fakes();
    await jobs.start('codex', ctx);
    spawned[0]!.proc.emit('exit', 1);
    await flush();
    expect(jobs.status('codex').phase).toBe('failed');
    expect(jobs.status('codex').error).toBeTruthy();
    expect(await jobs.start('codex', ctx)).toEqual({ ok: true });
    expect(spawned).toHaveLength(2);
    expect(jobs.status('codex')).toEqual({ phase: 'waiting', url: null });
  });

  it('起動に失敗（error）したら failed', async () => {
    const { spawned, jobs } = fakes();
    await jobs.start('codex', ctx);
    spawned[0]!.proc.emit('error', new Error('spawn ENOENT'));
    await flush();
    expect(jobs.status('codex').phase).toBe('failed');
  });

  it('上限を過ぎたら止めて idle（失敗として見せない）', async () => {
    vi.useFakeTimers();
    const { deps, spawned, jobs } = fakes({ timeoutMs: 1000 });
    await jobs.start('claude', ctx);
    await vi.advanceTimersByTimeAsync(1001);
    expect(deps.killGroup).toHaveBeenCalledWith(spawned[0]!.proc.pid);
    expect(jobs.status('claude').phase).toBe('idle');
    // 止めた後に届いた終了は、状態を変えない。
    spawned[0]!.proc.emit('exit', null);
    await vi.advanceTimersByTimeAsync(0);
    expect(jobs.status('claude').phase).toBe('idle');
  });

  it('cancel で止めて idle。止めた子の終了は、やり直した後の状態を変えない', async () => {
    const { deps, spawned, jobs } = fakes();
    await jobs.start('codex', ctx);
    jobs.cancel('codex');
    expect(deps.killGroup).toHaveBeenCalledWith(spawned[0]!.proc.pid);
    expect(jobs.status('codex')).toEqual({ phase: 'idle', url: null });
    await jobs.start('codex', ctx);
    spawned[0]!.proc.emit('exit', 1);
    await flush();
    expect(jobs.status('codex').phase).toBe('waiting');
  });

  it('killGroup が投げたら本体だけ止める', async () => {
    const { spawned, jobs } = fakes({ killGroup: vi.fn(() => { throw new Error('ESRCH'); }) });
    await jobs.start('codex', ctx);
    jobs.cancel('codex');
    expect(spawned[0]!.proc.kill).toHaveBeenCalled();
  });

  it('同じ道具の 2 回目は断り（同時に押しても 1 本だけ）、別の道具は同時に流せる', async () => {
    const { spawned, jobs } = fakes();
    const [a, b] = await Promise.all([jobs.start('claude', ctx), jobs.start('claude', ctx)]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(await jobs.start('claude', ctx)).toMatchObject({ ok: false });
    expect(await jobs.start('codex', ctx)).toEqual({ ok: true });
    expect(spawned.map(s => s.file)).toEqual(['/managed/claude/bin/claude', '/managed/codex/bin/codex']);
  });

  it('killAll は待っている物を全部止める', async () => {
    const { deps, spawned, jobs } = fakes();
    await jobs.start('claude', ctx);
    await jobs.start('codex', ctx);
    jobs.killAll();
    expect(deps.killGroup).toHaveBeenCalledTimes(2);
    for (const tool of ['claude', 'codex'] as AiToolId[]) expect(jobs.status(tool).phase).toBe('idle');
    expect(spawned).toHaveLength(2);
  });

  it('URL（合言葉を含む）を console に出さない', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(m => vi.spyOn(console, m).mockImplementation(() => {}));
    const { spawned, jobs } = fakes({ loginState: vi.fn(async () => 'missing' as const) });
    await jobs.start('codex', ctx);
    spawned[0]!.proc.stdout!.emit('data', `${AUTH_URL}\n`);
    spawned[0]!.proc.emit('exit', 0);
    await flush();
    await jobs.start('codex', ctx);
    spawned[1]!.proc.stdout!.emit('data', `${AUTH_URL}\n`);
    spawned[1]!.proc.emit('exit', 3);
    await flush();
    const written = spies.flatMap(s => s.mock.calls.flat().map(String)).join('\n');
    expect(written).not.toContain('SECRET123');
    expect(JSON.stringify(jobs.status('codex'))).not.toContain('SECRET123');
  });
});
