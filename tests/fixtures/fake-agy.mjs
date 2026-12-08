import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// e2e 用の偽 agy（Antigravity）。起動バナーを出し、stdin をそのままエコーする。
// 契約は fake-codex.mjs と同じ（バナー文字列だけが違う）。加えて、最初の依頼が --prompt-interactive で届いたかを 1 行で出す
// （本物は位置引数の依頼を読まないため。依頼の本文は長いので出さない）。
// harness-editor コマンドの合言葉を OS の一時フォルダへ書く（試験は tests/aiTabHelpers.ts の aiCli で命令を打つ）。
// バナーより先に書き、終わる時は自分が書いたままのファイルだけ消す。
const cliUrl = process.env.HARNESS_EDITOR_URL, cliToken = process.env.HARNESS_EDITOR_TOKEN;
if (cliUrl && cliToken) {
  const cliFile = join(tmpdir(), `harness-fake-ai-cli-${new URL(cliUrl).port}.json`);
  writeFileSync(cliFile, JSON.stringify({ url: cliUrl, token: cliToken, pid: process.pid }));
  process.on('exit', () => {
    try { if (JSON.parse(readFileSync(cliFile, 'utf8')).pid === process.pid) rmSync(cliFile, { force: true }); } catch { /* 無ければよい */ }
  });
}
const args = process.argv.slice(2);
const at = args.indexOf('--prompt-interactive');
process.stdout.write('FAKE-AGY READY\r\n');
if (at >= 0 && typeof args[at + 1] === 'string') process.stdout.write(`FAKE-AGY PROMPT-INTERACTIVE (${args.length - 2} other args)\r\n`);
let buf = '';
process.stdin.on('data', (b) => {
  process.stdout.write(b);
  buf = (buf + b.toString()).slice(-32);
  if (buf.includes('exit')) process.exit(0);
});
process.on('SIGTERM', () => process.exit(0));
