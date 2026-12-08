/**
 * AI のログイン状態を CLI で確かめる（AI タブの「使えるまでの案内」）。
 * 事前の確認（T0）で、ログイン済みは終了コード 0、未ログインは 0 以外になることを確かめた。
 * 区別できなかったツールは null にして unknown を返す（起動は止めない）。
 */
import { execFile } from 'node:child_process';
import type { AiLoginState } from '../shared/aiFocus';
import { resolveToolForPty } from './aiToolBin';
import { AI_TOOLS, type AiToolId } from './aiTools';
import { buildPtyPath } from './ptyPath';
import { sanitizeEnv } from './ptySession';

// Antigravity は端末なしでログインの状態を確かめる命令が見つかっていない（2026-11-28・版 1.5.18）ので null（unknown）。起動すると本体が案内する。
export const LOGIN_STATUS_ARGS: Readonly<Record<AiToolId, readonly string[] | null>> = { claude: ['auth', 'status'], codex: ['login', 'status'], antigravity: null };
export type ExitRunner = (file: string, args: string[], env: NodeJS.ProcessEnv) => Promise<number | null>;
/** 終了コードを返す。起動できない・8 秒で終わらない時は null。 */
export const runForExitCode: ExitRunner = (file, args, env) => new Promise(resolve => {
  const child = execFile(file, args, { env, timeout: 8000 }, error => {
    if (!error) { resolve(0); return; }
    const code = (error as { code?: unknown }).code;
    resolve(typeof code === 'number' ? code : null);
  });
  child.stdin?.end();
});
/**
 * 道具の命令を、ログインの判定と同じ環境で起動するための実行ファイル・前置の引数・環境を作る。
 * 判定（aiLoginState）とログインの命令（setup/loginJob）が同じ物を使う: 環境が違うと、Codex はエディタ専用の
 * CODEX_HOME ではなく ~/.codex にログインしてしまい、「ログインしたのに『まだ』と出る」になる。
 * 実際の起動（ptySession）と同じく、課金系の環境変数を除き、PATH を補う（Finder 起動でも node 形式の CLI が動くように）。
 * 見つからなければ null。testOverride は試験用の偽の AI（判定は確かめずに ok にする）。
 */
export async function toolCommandEnv(tool: AiToolId, ctx: { editorDir: string; env: NodeJS.ProcessEnv }):
  Promise<{ file: string; args: string[]; env: NodeJS.ProcessEnv; testOverride: boolean } | null> {
  const adapter = AI_TOOLS[tool], loc = await resolveToolForPty(adapter, ctx.editorDir, ctx.env);
  if (!loc) return null;
  const base = sanitizeEnv(ctx.env, adapter.billingEnvKeys).env;
  const env: NodeJS.ProcessEnv = {
    ...base,
    ...(adapter.prepare?.({ editorDir: ctx.editorDir, env: ctx.env }).env ?? {}),
    PATH: buildPtyPath(base.PATH ?? base.Path, loc.file, process.execPath),
  };
  if (process.platform === 'win32') env.Path = env.PATH;
  return { file: loc.file, args: [...loc.args], env, testOverride: loc.source === 'test-override' };
}

export async function aiLoginState(tool: AiToolId, ctx: { editorDir: string; env: NodeJS.ProcessEnv }, run: ExitRunner = runForExitCode): Promise<AiLoginState> {
  const args = LOGIN_STATUS_ARGS[tool];
  if (!args) return 'unknown';
  const command = await toolCommandEnv(tool, ctx);
  if (!command) return 'unknown';
  if (command.testOverride) return 'ok';
  const code = await run(command.file, [...command.args, ...args], command.env);
  return code === 0 ? 'ok' : code === null ? 'unknown' : 'missing';
}
