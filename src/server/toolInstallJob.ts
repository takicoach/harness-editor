/**
 * AI の道具（Claude Code・Codex）を管理フォルダへ入れる仕事（道具ごとに 1 本。別の道具は同時に流せる）。
 * 旧 claudeInstallJob（Claude 専用・版固定・共用の置き場）を置き換える（計画 B1 Task 3・設計 6 節）。
 *
 * 流れ: checking（npm view で最新版を調べる）→ installing（<管理フォルダ>/<道具>/<版>/ へ npm install --prefix）
 *   → verifying（入れた実行ファイルの --version が最低の版以上で、--help に起動で使う引数が全部ある）
 *   → current.json を書き換えて切り替え・古い版の片付け。
 * 確かめに落ちた版は消して、今の版のまま使い続ける（入れた版が起動で落ちると AI タブが使えなくなるため、
 * 切り替えは確かめに通ってから）。PC 全体には何も入れない（-g を使わない・管理者の権限を求めない）。
 * 進捗はポーリング（/api/ai/install/status・/api/setup/status）で返す。
 */
import { execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { clearToolCache, isVersionAtLeast, parseVersion } from './aiToolBin';
import { AI_TOOLS, type AiToolId } from './aiTools';
import { isValidVersionName, managedBin, managedVersionDir, pruneVersions, readCurrent, removeRepairStaging, removeVersionDir, repairStagingDir, swapInRepairedVersion, writeCurrent } from './managedTools';
import { spawnCommand } from './spawnShell';

export type InstallPhase = 'idle' | 'checking' | 'installing' | 'verifying' | 'done' | 'failed';
export interface ToolInstallStatus {
  phase: InstallPhase;
  /** 入れようとしている版（調べ終えたら入る）。 */
  version: string | null;
  /** 今、管理フォルダで使っている版（無ければ null）。 */
  current: string | null;
  /** npm と確かめの出力の末尾（最大 200 行）。必ず drain する（未 drain ハングは既知事故）。 */
  log: string[];
  /** failed の時の、利用者に見せる 1 行。 */
  error?: string;
}
export interface ToolInstallDeps {
  /** 最新版を調べる（既定: npm view <name> version）。 */
  latestVersion?(name: string): Promise<string>;
  /** 入れる（既定: npm install --prefix <dir> --no-fund --no-audit <name>@<version>）。 */
  spawnInstall?(dir: string, spec: string): ChildProcess;
  /** 起動の確かめ（既定: <bin> --version と --help を実行）。 */
  runTool?(bin: string, args: string[]): Promise<{ code: number; output: string }>;
  /**
   * プロセスツリー全体（孫プロセスを含む）を kill する。npm install はダウンロード・展開で
   * 孫プロセスを派生させるため、本体だけ SIGTERM すると孤児化して残ることがある（renderJob.ts と同じ DI）。
   */
  killGroup?(pid: number): void;
  now?(): Date;
  /** npm install の上限（既定 15 分）。通信が詰まった時に「導入中」のまま止まらないように。 */
  installTimeoutMs?: number;
}

const MAX_LOG_LINES = 200;
const LOOKUP_TIMEOUT_MS = 30_000;
const VERIFY_TIMEOUT_MS = 30_000;
const DEFAULT_INSTALL_TIMEOUT_MS = 15 * 60_000;
const RUNNING: ReadonlySet<InstallPhase> = new Set(['checking', 'installing', 'verifying']);

/** 既定の killGroup（renderJob.ts の defaultDeps.killGroup と同じ実装）。 */
function defaultKillGroup(pid: number): void {
  if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
  else process.kill(-pid, 'SIGTERM');
}

const npmCommand = (): string => (process.platform === 'win32' ? 'npm.cmd' : 'npm');

/**
 * コマンドを流して、終了コードと出力（stdout と stderr をまとめた物）を返す。上限を過ぎたらツリーごと止める。
 * spawnCommand を使うのは、Windows の .cmd（npm.cmd・道具のシム）を shell 経由でないと起動できないため。
 */
function runCollect(command: string, args: string[], timeoutMs: number): Promise<{ code: number; output: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawnCommand({ command, args });
    let output = '';
    const onData = (chunk: Buffer | string): void => { output += String(chunk); };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setTimeout(() => {
      try { if (child.pid) defaultKillGroup(child.pid); else child.kill('SIGTERM'); } catch { child.kill('SIGTERM'); }
      reject(new Error(`${command} が ${timeoutMs}ms 以内に終わりませんでした`));
    }, timeoutMs);
    child.on('error', (error: Error) => { clearTimeout(timer); reject(error); });
    // 'exit' ではなく 'close' で受ける: 'exit' は出力を読み切る前に来る事があり、--help の後ろが欠けると
    // 「起動で使う引数が無い」と誤って判定してしまう。
    child.on('close', (code: number | null) => { clearTimeout(timer); resolvePromise({ code: code ?? 1, output }); });
  });
}

async function defaultLatestVersion(name: string): Promise<string> {
  const { code, output } = await runCollect(npmCommand(), ['view', name, 'version'], LOOKUP_TIMEOUT_MS);
  // 失敗の理由（通信できない・npm が無い）を記録に残す。理由が無いと、利用者にも私たちにも直しようが無い。
  if (code !== 0) throw new Error(`npm view が終了コード ${code} で失敗しました: ${output.trim().slice(-300)}`);
  return pickVersionLine(output);
}

/**
 * npm view の出力から版を取り出す。npm は版の後ろに「npm notice 新しい npm があります」などを足す事があるので、
 * 最後の行ではなく、版の形をした最後の行を採る。無ければ空（呼び出し側が「調べられませんでした」にする）。
 */
export function pickVersionLine(output: string): string {
  const lines = output.split(/\r?\n/).map(line => line.trim()).filter(isValidVersionName);
  return lines.at(-1) ?? '';
}

function defaultSpawnInstall(dir: string, spec: string): ChildProcess {
  // POSIX は detached（＝プロセスグループのリーダー）になるので、killAll がツリーごと止められる。
  return spawnCommand({ command: npmCommand(), args: ['install', '--prefix', dir, '--no-fund', '--no-audit', spec] }) as unknown as ChildProcess;
}

function defaultRunTool(bin: string, args: string[]): Promise<{ code: number; output: string }> {
  return runCollect(bin, args, VERIFY_TIMEOUT_MS);
}

/** --help に引数が載っているか。`--settings` が `--settings-file` に当たらないよう、前後の文字を見る。 */
function helpHasFlag(help: string, flag: string): boolean {
  const escaped = flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[\\s,\\[(])${escaped}(?![\\w-])`, 'm').test(help);
}

const idle = (): ToolInstallStatus => ({ phase: 'idle', version: null, current: null, log: [] });

export function createToolInstallJobs(deps: ToolInstallDeps = {}) {
  const latestVersion = deps.latestVersion ?? defaultLatestVersion;
  const spawnInstall = deps.spawnInstall ?? defaultSpawnInstall;
  const runTool = deps.runTool ?? defaultRunTool;
  const killGroup = deps.killGroup ?? defaultKillGroup;
  const now = deps.now ?? (() => new Date());
  const installTimeoutMs = deps.installTimeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS;

  interface Job { status: ToolInstallStatus; child: ChildProcess | null; cancelled: boolean }
  const jobs = new Map<AiToolId, Job>();

  function pushLog(job: Job, chunk: Buffer | string): void {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (line === '') continue;
      job.status.log.push(line);
      if (job.status.log.length > MAX_LOG_LINES) job.status.log.shift();
    }
  }

  /**
   * プロセス（と孫プロセス）を終了させる。pid が取得できる場合はツリーごと kill。
   * killGroup が失敗した場合（プロセスグループを持たない等）、または pid 不明の場合は本体プロセスのみ SIGTERM。
   */
  function killProcessTree(proc: ChildProcess): void {
    if (proc.pid) {
      try { killGroup(proc.pid); return; } catch { /* フォールバック: 本体プロセスのみ */ }
    }
    proc.kill();
  }

  /** npm install を流して、終了を待つ。0 以外・起動の失敗・上限超過・中止は理由つきで投げる。 */
  function install(job: Job, dir: string, spec: string): Promise<void> {
    return new Promise((resolvePromise, reject) => {
      let child: ChildProcess;
      try { child = spawnInstall(dir, spec); } catch (error) { reject(error); return; }
      job.child = child;
      let timedOut = false, settled = false;
      const finish = (error: Error | null): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        job.child = null;
        if (error) reject(error); else resolvePromise();
      };
      const timer = setTimeout(() => { timedOut = true; killProcessTree(child); }, installTimeoutMs);
      child.stdout?.on('data', chunk => pushLog(job, chunk));
      child.stderr?.on('data', chunk => pushLog(job, chunk));
      child.on('error', (error: Error) => finish(error));
      child.on('exit', (code: number | null) => {
        if (job.cancelled) finish(new Error('導入を中止しました'));
        else if (timedOut) finish(new Error('npm install が時間内に終わりませんでした。通信を確かめて、もう一度試してください'));
        else if (code === 0) finish(null);
        else finish(new Error(`npm install が終了コード ${code} で失敗しました`));
      });
    });
  }

  /** 入れた版の起動の確かめ。通らない理由を返す（通れば null）。 */
  async function verify(job: Job, toolId: AiToolId, dir: string): Promise<string | null> {
    const adapter = AI_TOOLS[toolId], bin = managedBin(dir, adapter.binName);
    try {
      const version = await runTool(bin, ['--version']);
      const found = parseVersion(version.output);
      if (version.code !== 0 || found === null) return `--version を読めませんでした: ${version.output.trim().slice(0, 200)}`;
      if (adapter.minVersion !== null && !isVersionAtLeast(found, adapter.minVersion)) return `版 ${found} は最低の版 ${adapter.minVersion} より古いです`;
      const help = await runTool(bin, ['--help']);
      if (help.code !== 0) return `--help が終了コード ${help.code} で終わりました`;
      const missing = adapter.requiredHelpFlags.filter(flag => !helpHasFlag(help.output, flag));
      if (missing.length > 0) return `--help に起動で使う引数がありません: ${missing.join(' ')}`;
      pushLog(job, `起動を確かめました: ${found}`);
      return null;
    } catch (error) {
      return `起動できませんでした: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  /** 入れ直し用の置き場を消す。消せなくても導入の結果は変えない（次の入れ直しの前にも消す）。 */
  function discardRepair(job: Job, toolId: AiToolId, editorDir: string, version: string): void {
    try { removeRepairStaging(editorDir, toolId, version); }
    catch (error) { pushLog(job, `入れ直し用の置き場を消せませんでした: ${error instanceof Error ? error.message : String(error)}`); }
  }

  async function run(job: Job, toolId: AiToolId, editorDir: string, packageName: string): Promise<void> {
    const current = readCurrent(editorDir, toolId);
    job.status.current = current?.version ?? null;
    // 今の版と 1 つ前の版のフォルダは、失敗しても消さない（使っている・戻る先の版）。
    const keep = new Set([current?.version, current?.previous].filter((v): v is string => typeof v === 'string'));
    let latest: string;
    try {
      latest = (await latestVersion(packageName)).trim();
      if (!isValidVersionName(latest)) throw new Error(`版の形ではありません: ${latest.slice(0, 80)}`);
    } catch (error) {
      pushLog(job, error instanceof Error ? error.message : String(error));
      job.status = { ...job.status, phase: 'failed', error: '最新版を調べられませんでした。通信を確かめてください' };
      return;
    }
    job.status.version = latest;
    const dir = managedVersionDir(editorDir, toolId, latest);
    if (current?.version === latest && await verify(job, toolId, dir) === null) {
      pushLog(job, `最新版 ${latest} は入っています`);
      job.status.phase = 'done';
      return;
    }
    // 最新版を調べている間に止められた（サーバーが閉じる）なら、npm を起動しない。
    if (job.cancelled) { job.status = { ...job.status, phase: 'failed', error: '導入を中止しました' }; return; }
    job.status.phase = 'installing';
    // 今の版と同じ版の入れ直し（今の版が起動の確かめに落ちた）は、今の版のフォルダへ直接入れない: 入れ直しが途中で失敗すると、
    // current.json が書き換え途中のフォルダを指したままになり、確かめが一時的に落ちただけの使えていた道具まで起動できなくなる。
    // 別の置き場に入れ、起動の確かめが通ってから版のフォルダと入れ替える。
    const repair = current?.version === latest;
    const target = repair ? repairStagingDir(editorDir, toolId, latest) : dir;
    try {
      if (repair) removeRepairStaging(editorDir, toolId, latest);
      mkdirSync(target, { recursive: true });
      await install(job, target, `${packageName}@${latest}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 中止（サーバーが閉じる時）は版のフォルダを残す: 次回は同じフォルダへ続きから入れ直せる。入れ直し用の置き場は毎回作り直すので消す。
      if (repair) discardRepair(job, toolId, editorDir, latest);
      else if (!job.cancelled && !keep.has(latest)) removeVersionDir(editorDir, toolId, latest);
      job.status = { ...job.status, phase: 'failed', error: message };
      return;
    }
    job.status.phase = 'verifying';
    let reason = await verify(job, toolId, target);
    if (reason === null && repair) {
      // 入れ替えた後の場所でも起動を確かめ、通らなければ前の中身へ戻す。
      try {
        const swapped = swapInRepairedVersion(editorDir, toolId, latest);
        reason = await verify(job, toolId, dir);
        if (reason !== null) swapped.rollback();
        // 退けた前の中身を消せなくても、入れ替えは済んでいる（次の入れ直しの前にもう一度消す）。
        else try { swapped.discardOld(); } catch (error) { pushLog(job, `前の中身を消せませんでした: ${error instanceof Error ? error.message : String(error)}`); }
      } catch (error) { reason = `入れ直した版へ入れ替えられませんでした: ${error instanceof Error ? error.message : String(error)}`; }
    }
    if (reason !== null) {
      pushLog(job, reason);
      if (repair) discardRepair(job, toolId, editorDir, latest);
      else if (!keep.has(latest)) removeVersionDir(editorDir, toolId, latest);
      const fallback = current !== null && current.version !== latest ? current.version : null;
      job.status = {
        ...job.status, phase: 'failed',
        error: fallback !== null
          ? `最新版 ${latest} は起動の確かめに通りませんでした。前の版 ${fallback} のまま使えます`
          : `最新版 ${latest} は起動の確かめに通らず、入れられませんでした`,
      };
      return;
    }
    writeCurrent(editorDir, toolId, latest, now());
    const removed = pruneVersions(editorDir, toolId);
    if (removed.length > 0) pushLog(job, `古い版を片付けました: ${removed.join(', ')}`);
    job.status = { ...job.status, phase: 'done', current: latest };
  }

  return {
    start(toolId: AiToolId, editorDir: string): { ok: true } | { ok: false; error: string } {
      const pkg = AI_TOOLS[toolId].installPackage;
      if (pkg === null) return { ok: false, error: `${AI_TOOLS[toolId].label} は自動導入に対応していません` };
      const existing = jobs.get(toolId);
      if (existing && RUNNING.has(existing.status.phase)) return { ok: false, error: '導入は既に実行中です' };
      const job: Job = { status: { phase: 'checking', version: null, current: null, log: [] }, child: null, cancelled: false };
      jobs.set(toolId, job);
      void run(job, toolId, editorDir, pkg.name)
        .catch((error: unknown) => {
          job.status = { ...job.status, phase: 'failed', error: error instanceof Error ? error.message : String(error) };
        })
        // 導入の後は findTool/checkToolVersion のキャッシュ（TTL 5 秒）を即座に消す。これが無いと「導入したのに
        // 『入っていません』と出る」が TTL 満了まで続く。失敗時も消す: 途中で失敗した npm install が
        // 部分的な成果物を残しうるため、「失敗なら何も変わっていない」は事実として成り立たない。
        .finally(() => clearToolCache());
      return { ok: true };
    },
    /** 状態の写し。editorDir を渡すと、まだ流していない道具でも今の版（current）を読んで返す。 */
    status(toolId: AiToolId, editorDir?: string): ToolInstallStatus {
      const job = jobs.get(toolId);
      const status = job ? { ...job.status, log: [...job.status.log] } : idle();
      if (editorDir !== undefined && !RUNNING.has(status.phase)) status.current = readCurrent(editorDir, toolId)?.version ?? null;
      return status;
    },
    killAll(): void {
      for (const job of jobs.values()) {
        if (!RUNNING.has(job.status.phase)) continue;
        job.cancelled = true;
        if (job.child) killProcessTree(job.child);
      }
    },
  };
}

/** サーバー全体で共有するシングルトン。 */
export const toolInstallJobs = createToolInstallJobs();
