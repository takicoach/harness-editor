/**
 * 「AI の準備」の「ログインする」ボタンの仕事（計画 B2a Task 1・設計 6 節）。道具ごとに 1 本で、別の道具は同時に流せる。
 *
 * 流れ: 道具のログインの命令（aiTools の browserLoginArgs）を端末なし（stdin を閉じる）で起動 → waiting。
 *   道具がブラウザを開いて待つ。出力に「ブラウザが開かない時の URL」が出たら拾って url に入れる（画面がリンクにする）。
 *   終了コード 0 → ログインの判定で確かめて ok なら done、違えば failed。0 以外 → failed。
 *   上限を過ぎた・cancel → 止めて idle（利用者が止めた・放っておいただけなので、失敗としては見せない）。
 * 起動の環境は判定（aiLoginState）と同じ toolCommandEnv で作る（Codex はエディタ専用の CODEX_HOME。違うと、
 * ログインしたのに判定が「まだ」になる）。
 * URL にはログインの合言葉が入るので、console にもファイルにも書かない（画面へ返すだけ）。出力も記録しない。
 */
import { execFileSync, spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import type { AiLoginState } from '../../shared/aiFocus';
import { aiLoginState, toolCommandEnv } from '../aiLogin';
import { AI_TOOLS, type AiToolId } from '../aiTools';
import { spawnPlan } from '../spawnShell';

// 型は画面と共用するので shared に置き、ここから出し直す。
export type { LoginPhase, LoginJobStatus } from '../../shared/aiSetup';
import type { LoginJobStatus } from '../../shared/aiSetup';
type LoginCtx = { editorDir: string; env: NodeJS.ProcessEnv };
export interface LoginJobDeps {
  resolve?: typeof toolCommandEnv;
  spawn?(file: string, args: string[], env: NodeJS.ProcessEnv): ChildProcess;
  loginState?(tool: AiToolId, ctx: LoginCtx): Promise<AiLoginState>;
  /** プロセスツリーごと止める（道具がブラウザを開く小さな子を作る事があるため。toolInstallJob と同じ差し替え口）。 */
  killGroup?(pid: number): void;
  /** 既定 10 分。ブラウザを閉じて放っておかれた時に、待ちのまま残らないように。 */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10 * 60_000;
/** URL を探すのに読む出力の上限。URL は最初の数行に出るので、これを超えた分は捨てる（際限なく溜めない）。 */
const MAX_OUTPUT_CHARS = 64 * 1024;
const NOT_VERIFIED = 'ログインを確かめられませんでした。もう一度お試しください';
const NOT_FINISHED = 'ログインが終わりませんでした。もう一度お試しください';
const NOT_STARTED = 'ログインを始められませんでした。もう一度お試しください';

function defaultKillGroup(pid: number): void {
  if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
  else process.kill(-pid, 'SIGTERM');
}

/**
 * 既定の起動。spawnPlan を使う: Windows の道具は .cmd なので shell 経由で、実行ファイルの道（空白入りの管理フォルダ）も quote する。
 * POSIX は detached（プロセスグループのリーダー）にして、止める時にツリーごと止められるようにする。stdin は閉じる（端末なし）。
 */
function defaultSpawn(file: string, args: string[], env: NodeJS.ProcessEnv): ChildProcess {
  const plan = spawnPlan(file, args);
  return nodeSpawn(plan.file, plan.args, { env, stdio: ['ignore', 'pipe', 'pipe'], detached: plan.detached, shell: plan.shell, windowsHide: true });
}

/** OSC 8 のリンクの行き先（ESC ] 8 ; 引数 ; URL の後に BEL か ESC \）。表示の文字が URL でなくても行き先を採る。 */
const OSC8_TARGET = /\x1b\]8;[^;\x07\x1b]*;([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
/** そのほかの OSC（ESC ] … BEL / ESC \）と、色などの CSI（ESC [ …）。 */
const OSC_ANY = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const HTTPS_URL = /https:\/\/[^\s\x00-\x1f\x7f"'<>`]+/;

/** 出力から URL を取り出す（色や OSC 8 のリンクの制御文字を外す）。https:// で始まる物だけ（Codex の待ち受け http://localhost は採らない）。 */
export function pickLoginUrl(output: string): string | null {
  for (const match of output.matchAll(OSC8_TARGET)) {
    if (match[1]?.startsWith('https://')) return match[1];
  }
  const plain = output.replace(OSC_ANY, '').replace(CSI, '');
  const found = HTTPS_URL.exec(plain)?.[0];
  // 文の終わりの句読点が付いていたら外す。
  return found ? found.replace(/[.,;:)\]]+$/, '') : null;
}

export function createLoginJobs(deps: LoginJobDeps = {}) {
  const resolve = deps.resolve ?? toolCommandEnv;
  const spawn = deps.spawn ?? defaultSpawn;
  const loginState = deps.loginState ?? ((tool: AiToolId, ctx: LoginCtx) => aiLoginState(tool, ctx));
  const killGroup = deps.killGroup ?? defaultKillGroup;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  /** 1 回の起動。cancel・上限の後に古い子から届く知らせで、やり直した後の状態を上書きしないよう、今の Job かを比べて捨てる。 */
  interface Job { status: LoginJobStatus; child: ChildProcess | null; timer: ReturnType<typeof setTimeout> | null; output: string }
  const jobs = new Map<AiToolId, Job>();
  const isCurrent = (tool: AiToolId, job: Job): boolean => jobs.get(tool) === job;

  function stopChild(job: Job): void {
    if (job.timer) clearTimeout(job.timer);
    job.timer = null;
    const child = job.child;
    job.child = null;
    if (!child) return;
    if (child.pid) {
      try { killGroup(child.pid); return; } catch { /* プロセスグループを持たない等: 本体だけ止める */ }
    }
    try { child.kill(); } catch { /* もう終わっている */ }
  }

  /** 止めて idle に戻す（cancel・上限・サーバーが閉じる時）。中止は失敗として見せない。 */
  function stop(tool: AiToolId): void {
    const job = jobs.get(tool);
    if (!job || job.status.phase !== 'waiting') return;
    stopChild(job);
    jobs.delete(tool);
  }

  function onOutput(job: Job, chunk: Buffer | string): void {
    if (job.status.url !== null || job.output.length >= MAX_OUTPUT_CHARS) return;
    job.output = (job.output + String(chunk)).slice(0, MAX_OUTPUT_CHARS);
    // 行が届き切ってから読む: 塊の境目で URL が切れると、途中までの URL を拾ってしまう。
    const complete = job.output.slice(0, job.output.lastIndexOf('\n') + 1);
    const url = pickLoginUrl(complete);
    if (url !== null) job.status = { ...job.status, url };
  }

  async function onExit(tool: AiToolId, job: Job, ctx: LoginCtx, code: number | null): Promise<void> {
    if (!isCurrent(tool, job) || job.status.phase !== 'waiting') return;
    if (job.timer) clearTimeout(job.timer);
    job.timer = null;
    job.child = null;
    if (code !== 0) { job.status = { phase: 'failed', url: null, error: NOT_FINISHED }; return; }
    // 終了 0 でも、判定と同じ方法で確かめる（違う場所にログインした・途中で閉じた、を done にしない）。
    let state: AiLoginState;
    try { state = await loginState(tool, ctx); } catch { state = 'unknown'; }
    if (!isCurrent(tool, job)) return;
    job.status = state === 'ok' ? { phase: 'done', url: null } : { phase: 'failed', url: null, error: NOT_VERIFIED };
  }

  return {
    async start(tool: AiToolId, ctx: LoginCtx): Promise<{ ok: true } | { ok: false; error: string }> {
      // 端末なしのログインの命令が無い道具（Antigravity）は、AI タブで起動すると道具の画面がログインを案内する。
      const loginArgs = AI_TOOLS[tool].browserLoginArgs;
      if (loginArgs === null) return { ok: false, error: `${AI_TOOLS[tool].label} は、AI タブで起動するとログインの案内が出ます` };
      if (jobs.get(tool)?.status.phase === 'waiting') return { ok: false, error: 'ログインは既に進んでいます' };
      // 道具を探す間（await）に同じボタンがもう一度押されても 2 本起動しないよう、先に席を取る。
      const job: Job = { status: { phase: 'waiting', url: null }, child: null, timer: null, output: '' };
      const previous = jobs.get(tool);
      jobs.set(tool, job);
      const giveBack = (): void => { if (isCurrent(tool, job)) { if (previous) jobs.set(tool, previous); else jobs.delete(tool); } };
      let command: Awaited<ReturnType<typeof toolCommandEnv>>;
      try { command = await resolve(tool, ctx); } catch { command = null; }
      if (!isCurrent(tool, job)) return { ok: false, error: 'ログインを中止しました' };
      if (command === null) { giveBack(); return { ok: false, error: `${AI_TOOLS[tool].label} が見つかりません。先に「準備を始める」で入れてください` }; }
      let child: ChildProcess;
      try { child = spawn(command.file, [...command.args, ...loginArgs], command.env); } catch {
        job.status = { phase: 'failed', url: null, error: NOT_STARTED };
        return { ok: true };
      }
      job.child = child;
      child.stdout?.on('data', chunk => onOutput(job, chunk));
      child.stderr?.on('data', chunk => onOutput(job, chunk));
      child.on('error', () => {
        if (!isCurrent(tool, job) || job.status.phase !== 'waiting') return;
        stopChild(job);
        job.status = { phase: 'failed', url: null, error: NOT_STARTED };
      });
      child.on('exit', (code: number | null) => { void onExit(tool, job, ctx, code); });
      job.timer = setTimeout(() => stop(tool), timeoutMs);
      return { ok: true };
    },
    /** 状態の写し。 */
    status(tool: AiToolId): LoginJobStatus {
      const job = jobs.get(tool);
      return job ? { ...job.status } : { phase: 'idle', url: null };
    },
    cancel(tool: AiToolId): void { stop(tool); },
    killAll(): void { for (const tool of [...jobs.keys()]) stop(tool); },
  };
}

/** サーバー全体で共有するシングルトン。 */
export const loginJobs = createLoginJobs();
