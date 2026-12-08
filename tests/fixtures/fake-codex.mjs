import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// e2e 用の偽 codex。起動バナーを出し、stdin をそのままエコーする。
// 契約は fake-claude.mjs と同じ（バナー文字列だけが違う）。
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
process.stdout.write('FAKE-CODEX READY\r\n');
let buf = '';
process.stdin.on('data', (b) => {
  process.stdout.write(b);
  buf = (buf + b.toString()).slice(-32);
  if (buf.includes('exit')) process.exit(0);
});
process.on('SIGTERM', () => process.exit(0));
