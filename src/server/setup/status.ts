/**
 * AI の準備の 7 項目（Node.js・ffmpeg・Chrome・harness-editor コマンド・Claude Code・Codex・Antigravity）の状態を集める
 * （計画 B1 Task 4・設計 6 節）。画面（計画 B2）は /api/setup/status でこれを読むだけにする。
 * Mac のアプリは前の 4 つを同梱しているので「入っています」と出るだけになり、足りないのは AI の道具だけになる。
 */
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import type { AiLoginState } from '../../shared/aiFocus';
import { aiLoginState } from '../aiLogin';
import { checkToolVersion, findTool } from '../aiToolBin';
import { AI_TOOLS, type AiToolAdapter, type AiToolId } from '../aiTools';
import { buildPtyPath } from '../ptyPath';
import { resolveFfmpegBin, type ResolveFfmpegResult } from '../resolveFfmpeg';
import type { ResolveChromiumResult } from '../resolveChromium';
import { resolveNativeChromiumBin } from '../resolveNativeChromium';
import { quoteOneForCmdShell } from '../spawnShell';
import { toolInstallJobs, type ToolInstallStatus } from '../toolInstallJob';
import { chromeInstallJob, type ChromeInstallStatus } from './chromeInstall';
import { loginJobs } from './loginJob';
import { setupItemUsable, type LoginJobStatus } from '../../shared/aiSetup';

// 型は画面と共用するので shared に置き、ここから出し直す（呼び出し元はこれまでどおり ./status から読める）。
export { SETUP_ITEM_IDS, type SetupItemId, type SetupItem, type SetupStatus } from '../../shared/aiSetup';
import type { SetupItem, SetupStatus } from '../../shared/aiSetup';

export interface SetupStatusDeps {
  ffmpeg?(): ResolveFfmpegResult;
  chrome?(editorDir: string): ResolveChromiumResult;
  chromeInstall?: { status(): ChromeInstallStatus };
  /** harness-editor コマンドを接続先なしで実行する。起動できない・上限を過ぎた時の終了コードは null。 */
  runCli?(editorDir: string, env: NodeJS.ProcessEnv): Promise<{ code: number | null; output: string }>;
  findTool?: typeof findTool;
  checkToolVersion?(tool: AiToolAdapter, loc: NonNullable<Awaited<ReturnType<typeof findTool>>>): ReturnType<typeof checkToolVersion>;
  installStatus?(toolId: AiToolId, editorDir: string): ToolInstallStatus;
  loginState?(toolId: AiToolId, ctx: { editorDir: string; env: NodeJS.ProcessEnv }): Promise<AiLoginState>;
  loginJob?(toolId: AiToolId): LoginJobStatus;
}

const AI_LABELS: Record<AiToolId, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };

/**
 * 既定の CLI の確かめ。AI タブの端末と同じく、コマンドの置き場と node の bin を PATH の先頭に置き、
 * 接続先と合言葉は渡さない。Windows の harness-editor は .cmd なので、コマンドの解釈役を通す（cli/selfCheck.ts と同じ理由）。
 */
const defaultRunCli: NonNullable<SetupStatusDeps['runCli']> = (editorDir, env) => new Promise(done => {
  const binDir = join(editorDir, 'src', 'cli', 'bin');
  const file = join(binDir, process.platform === 'win32' ? 'harness-editor.cmd' : 'harness-editor');
  const { HARNESS_EDITOR_URL: _url, HARNESS_EDITOR_TOKEN: _token, ...rest } = env;
  const childEnv: NodeJS.ProcessEnv = { ...rest, PATH: buildPtyPath(env.PATH ?? env.Path, file, process.execPath) };
  if (process.platform === 'win32') childEnv.Path = childEnv.PATH;
  // Windows は shell 経由なので、エディタの置き場に空白があると最初の空白でパスが切れる。quote して渡す。
  const win = process.platform === 'win32';
  execFile(win ? quoteOneForCmdShell(file) : file, [], { env: childEnv, timeout: 10_000, encoding: 'utf8', shell: win }, (error, stdout, stderr) => {
    const code = error ? (error as { code?: unknown }).code : 0;
    done({ code: typeof code === 'number' ? code : null, output: `${stdout}${stderr}${error && !stdout ? error.message : ''}` });
  });
});

/** 接続先なしで実行した harness-editor は、終了コード 2 と NOT_IN_EDITOR を返す。返れば置き場・実行の権限・Node が揃っている。 */
function cliItem(result: { code: number | null; output: string } | Error): SetupItem {
  const base = { id: 'cli' as const, label: 'harness-editor コマンド', installable: false };
  if (result instanceof Error) return { ...base, state: 'failed', detail: `実行できませんでした: ${result.message}` };
  let code: unknown = null;
  try { code = (JSON.parse(result.output.trim().split(/\r?\n/).at(-1) ?? '') as { error?: { code?: unknown } }).error?.code; } catch { /* 下で failed */ }
  if (result.code === 2 && code === 'NOT_IN_EDITOR') return { ...base, state: 'ok', detail: null };
  const output = result.output.trim().slice(0, 200);
  return { ...base, state: 'failed', detail: `確かめられませんでした（終了コード ${result.code ?? '不明'}）${output ? `: ${output}` : ''}。アプリを入れ直してください` };
}

function chromeItem(resolved: ResolveChromiumResult, job: ChromeInstallStatus): SetupItem {
  const base = { id: 'chrome' as const, label: 'Chrome（書き出し用）' };
  if (resolved.ok) return { ...base, state: 'ok', detail: resolved.bin, installable: true };
  // 未対応の OS・HARNESS_CHROMIUM の指定先が無い時は、入れても使われないので入れられない扱いにする。
  const installable = resolved.kind === 'chromium-missing';
  if (installable && job.phase === 'installing') return { ...base, state: 'installing', detail: '入れています', installable };
  if (installable && job.phase === 'failed') return { ...base, state: 'failed', detail: job.error ?? '入れられませんでした', installable };
  return { ...base, state: 'missing', detail: resolved.message, installable };
}

async function aiItem(tool: AiToolAdapter, ctx: { editorDir: string; env: NodeJS.ProcessEnv }, deps: Required<Pick<SetupStatusDeps, 'findTool' | 'checkToolVersion' | 'installStatus' | 'loginState'>>): Promise<SetupItem> {
  // 端末なしのログインの命令が無い道具（Antigravity）は、ログインを AI タブの端末に任せる。
  const base = { id: tool.id, label: AI_LABELS[tool.id], installable: tool.installPackage !== null, ...(tool.browserLoginArgs === null ? { loginInTab: true } : {}) };
  const job = deps.installStatus(tool.id, ctx.editorDir);
  if (job.phase === 'checking' || job.phase === 'installing' || job.phase === 'verifying') {
    return { ...base, state: 'installing', detail: job.version ? `版 ${job.version} を入れています` : '最新版を調べています', login: 'unknown' };
  }
  const failed = job.phase === 'failed' ? job.error ?? '入れられませんでした' : null;
  const loc = await deps.findTool(tool, { editorDir: ctx.editorDir });
  // 自動で入れられない道具は、直し方を 1 行で出す（外部のページを自動で開いたりはしない）。
  const missingDetail = tool.installPackage === null ? `まだ入っていません。使う時は ${tool.label} の公式の手順で入れてください` : 'まだ入っていません';
  if (loc === null) return { ...base, state: failed ? 'failed' : 'missing', detail: failed ?? missingDetail, login: 'unknown' };
  const version = await deps.checkToolVersion(tool, loc);
  if (version.ok === false) {
    return { ...base, state: failed ? 'failed' : 'outdated', login: 'unknown',
      detail: failed ?? `版 ${version.found ?? '不明'} は古いです（${tool.minVersion} 以上が必要）` };
  }
  // 更新に失敗しても前の版で使えるので ok のまま、理由だけ知らせる。
  const login = await deps.loginState(tool.id, ctx);
  return { ...base, state: 'ok', detail: failed ?? (version.ok === 'unverified' ? `版を確かめられませんでした（${loc.path}）` : loc.path), login };
}

export async function collectSetupStatus(ctx: { editorDir: string; env: NodeJS.ProcessEnv }, deps: SetupStatusDeps = {}): Promise<SetupStatus> {
  const ffmpeg = (deps.ffmpeg ?? (() => resolveFfmpegBin()))();
  const chrome = (deps.chrome ?? (editorDir => resolveNativeChromiumBin({ editorRoot: editorDir })))(ctx.editorDir);
  const runCli = deps.runCli ?? defaultRunCli;
  const aiDeps = {
    findTool: deps.findTool ?? findTool,
    checkToolVersion: deps.checkToolVersion ?? ((tool: AiToolAdapter, loc: Parameters<typeof checkToolVersion>[1]) => checkToolVersion(tool, loc)),
    installStatus: deps.installStatus ?? ((id: AiToolId, editorDir: string) => toolInstallJobs.status(id, editorDir)),
    loginState: deps.loginState ?? ((id: AiToolId, c: { editorDir: string; env: NodeJS.ProcessEnv }) => aiLoginState(id, c)),
  };
  const loginJob = deps.loginJob ?? ((id: AiToolId) => loginJobs.status(id));
  const withLoginJob = (item: SetupItem, id: AiToolId): SetupItem => {
    const job = loginJob(id);
    return job.phase === 'idle' ? item : { ...item, loginJob: job };
  };
  const [cli, claude, codex, antigravity] = await Promise.all([
    runCli(ctx.editorDir, ctx.env).catch((error: unknown) => (error instanceof Error ? error : new Error(String(error)))),
    aiItem(AI_TOOLS.claude, ctx, aiDeps).then(item => withLoginJob(item, 'claude')),
    aiItem(AI_TOOLS.codex, ctx, aiDeps).then(item => withLoginJob(item, 'codex')),
    aiItem(AI_TOOLS.antigravity, ctx, aiDeps).then(item => withLoginJob(item, 'antigravity')),
  ]);
  const items: SetupItem[] = [
    // サーバーが動いている以上、Node.js はある。
    { id: 'node', label: 'Node.js', state: 'ok', detail: process.version, installable: false },
    ffmpeg.ok
      ? { id: 'ffmpeg', label: 'ffmpeg', state: 'ok', detail: ffmpeg.bin, installable: false }
      : { id: 'ffmpeg', label: 'ffmpeg', state: 'missing', detail: ffmpeg.message, installable: false },
    chromeItem(chrome, (deps.chromeInstall ?? chromeInstallJob).status()),
    cliItem(cli),
    claude,
    codex,
    antigravity,
  ];
  return { items, ready: [claude, codex, antigravity].some(setupItemUsable) };
}
