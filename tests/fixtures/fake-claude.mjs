import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// e2e 用の偽 claude。起動バナーを出し、stdin をそのままエコーする。
// 起動ごとの合言葉を OS の一時フォルダへ書く（作業ツリーには書かない）。終わる時は、自分が書いたままのファイルだけ消す（次に起動した偽の AI が書いたものは消さない）。
function keepSecret(file, value) {
  writeFileSync(file, JSON.stringify({ ...value, pid: process.pid }));
  process.on('exit', () => {
    try { if (JSON.parse(readFileSync(file, 'utf8')).pid === process.pid) rmSync(file, { force: true }); } catch { /* 無ければよい */ }
  });
}
// harness-editor コマンドの合言葉（試験は tests/aiTabHelpers.ts の aiCli で命令を打つ）。バナーより先に書く（バナーを見た試験がすぐ打てるように）。
const cliUrl = process.env.HARNESS_EDITOR_URL, cliToken = process.env.HARNESS_EDITOR_TOKEN;
if (cliUrl && cliToken) keepSecret(join(tmpdir(), `harness-fake-ai-cli-${new URL(cliUrl).port}.json`), { url: cliUrl, token: cliToken });
// 編集指示の e2e: hooks の合言葉（試験は tests/aiTabHelpers.ts の fakeAiHook で知らせを送る）。
const hookUrl = process.env.SME_AI_HOOK_URL, hookToken = process.env.SME_AI_HOOK_TOKEN;
if (hookUrl && hookToken) keepSecret(join(tmpdir(), `harness-fake-ai-hook-${new URL(hookUrl).port}.json`), { url: hookUrl, token: hookToken });
process.stdout.write('FAKE-CLAUDE READY\r\n');
// 起動の引数で受け取った最初の依頼のモードを出す。harness-editor コマンドの起動では、編集指示の未起動からの依頼だけが渡る。
// それ以外の起動は「なし」を出す（最初の依頼が入らないことを e2e が数える）。
const firstPrompt = process.argv[2];
// 編集指示の依頼は依頼 ID（enr-<UUID>）で見分ける（依頼 ID で見分けるのは、「編集指示の依頼」の語だけだと、ほかの文にも当たりうるため）。
const mode = firstPrompt === undefined ? 'なし' : /編集指示の依頼 enr-[0-9a-f]/.test(firstPrompt) ? '編集指示'
  : /（(動画|スライド|サムネ)）を見ています/.exec(firstPrompt)?.[1] ?? (firstPrompt.includes('ホームにいます') ? 'ホーム' : 'なし');
process.stdout.write(`FAKE-CLAUDE PROMPT ${mode}\r\n`);
// 入力（直近32文字のローリングバッファ、チャンク境界をまたぐ "exit" も検出）に
// "exit" が来たら自死する。claude-terminal.spec.ts の exited→restart 回帰テスト
// （C-1）が pty を落とすために使う。既存テストの入力（"ping-123" 等）には
// "exit" を含まないため影響しない。
let buf = '';
process.stdin.on('data', (b) => {
  process.stdout.write(b);
  buf = (buf + b.toString()).slice(-32);
  if (buf.includes('exit')) process.exit(0);
});
// SIGTERM で綺麗に終了（サーバ close 時の kill 検証を邪魔しない）
process.on('SIGTERM', () => process.exit(0));
