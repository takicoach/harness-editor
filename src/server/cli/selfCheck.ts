/**
 * 端末を開いた直後に、サーバーが同じ環境（PATH・接続先・合言葉）で harness-editor を 1 回試し打ちする。
 * AI は頼まれるまでエディタを呼ばないので、「AI が使えるか」を AI からの呼び出しでは決められない。
 * 通れば、コマンドの置き場・node・受け口・合言葉が揃っている。置き忘れや設定の不備は、利用者が頼む前に分かる。
 */
import { execFile } from 'node:child_process';

export interface CliCheck { sessionId: string; state: 'pending' | 'ok' | 'failed'; message: string | null }
export type CliCheckRun = (env: Record<string, string>) => Promise<{ code: number; output: string }>;

/**
 * Windows の harness-editor は .cmd で、コマンドの解釈役（cmd.exe）を通さないと起動できない。引数は固定の 1 語だけなので、解釈役を通しても安全。
 * （Codex レビュー 2026-11-17: 通さないと Windows では試し打ちが必ず落ち、「部品を確かめられませんでした」と出続ける）
 */
export function selfCheckSpawnOptions(platform: NodeJS.Platform): { shell: boolean } { return { shell: platform === 'win32' }; }

const runCommand: CliCheckRun = env => new Promise(done => {
  execFile('harness-editor', ['agent-context'], { env: { ...env, HARNESS_EDITOR_CHECK: '1', HARNESS_EDITOR_TIMEOUT_MS: '8000' }, timeout: 10_000, encoding: 'utf8', ...selfCheckSpawnOptions(process.platform) },
    (error, stdout, stderr) => done({ code: error ? Number((error as { code?: number | string }).code) || 1 : 0, output: `${stdout}${stderr}${error && !stdout ? error.message : ''}` }));
});

let current: CliCheck | null = null;
export function cliSelfCheck(): CliCheck | null { return current; }
export function resetCliSelfCheck(): void { current = null; }

export async function runCliSelfCheck(sessionId: string, env: Record<string, string>, run: CliCheckRun = runCommand): Promise<void> {
  current = { sessionId, state: 'pending', message: null };
  let result: { code: number; output: string };
  try { result = await run(env); } catch (error) { result = { code: 1, output: error instanceof Error ? error.message : String(error) }; }
  // 待っている間に別の端末が開かれていたら、古い結果は捨てる。
  if (current?.sessionId !== sessionId) return;
  current = result.code === 0 ? { sessionId, state: 'ok', message: null }
    : { sessionId, state: 'failed', message: result.output.trim().slice(0, 300) || `終了コード ${result.code}` };
}
