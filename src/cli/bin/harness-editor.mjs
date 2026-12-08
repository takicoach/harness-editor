// harness-editor: Harness Editor のサーバーへ命令を送る薄い窓口。依存を持たない。
// 接続先と合言葉は、AI タブの端末が環境変数（HARNESS_EDITOR_URL・HARNESS_EDITOR_TOKEN）で渡す。
import { readFileSync, writeFileSync } from 'node:fs';

// fail は以降の処理を止めるため即終了する。出すのは 1 行の小さな JSON で、パイプの受け皿（64KB）に収まるので切れない。
const fail = (code, message, exit) => { process.stdout.write(`${JSON.stringify({ error: { code, message } })}\n`); process.exit(exit); };

const words = [], flags = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];
  if (!arg.startsWith('--')) { words.push(arg); continue; }
  const next = argv[i + 1];
  if (next === undefined || next.startsWith('--')) flags[arg.slice(2)] = true;
  else { flags[arg.slice(2)] = next; i += 1; }
}

const url = process.env.HARNESS_EDITOR_URL, token = process.env.HARNESS_EDITOR_TOKEN;
if (!url || !token) fail('NOT_IN_EDITOR', 'Harness Editor の AI タブの中で実行してください（接続先が渡されていません）', 2);
if (words.length === 0) fail('NO_COMMAND', '命令を指定してください（例: harness-editor context）', 2);

// 入力の渡し方は 2 つ。--json は引数にそのまま書く（ファイルも他のコマンドも要らないので、AI に実行の確認が出ない）。--file はファイルか標準入力（-）。
const { file, json, out, ...args } = flags;
let input;
if (typeof file === 'string' && typeof json === 'string') fail('INPUT_TWICE', '--file と --json は同時に指定できません', 2);
if (typeof json === 'string') {
  try { input = JSON.parse(json); } catch { fail('INVALID_JSON', '--json の中身が JSON として読めません', 2); }
} else if (typeof file === 'string') {
  let text;
  try { text = readFileSync(file === '-' ? 0 : file, 'utf8'); } catch (error) { fail('FILE_UNREADABLE', `--file を読めません: ${file}（${error.message}）`, 2); }
  try { input = JSON.parse(text); } catch { fail('INVALID_JSON', `--file の中身が JSON として読めません: ${file}`, 2); }
}

let response, text;
try {
  response = await fetch(`${url.replace(/\/$/, '')}/api/cli/${words.map(encodeURIComponent).join('/')}`, {
    method: 'POST',
    // HARNESS_EDITOR_CHECK=1: 端末を開いた直後にサーバーが行う試し打ち。AI が呼んだ事に数えさせない。
    headers: { 'content-type': 'application/json', 'x-harness-editor-token': token, ...(process.env.HARNESS_EDITOR_CHECK === '1' ? { 'x-harness-editor-check': '1' } : {}) },
    body: JSON.stringify({ args, input }),
    signal: AbortSignal.timeout(Number(process.env.HARNESS_EDITOR_TIMEOUT_MS) || 300_000),
  });
  text = await response.text();
} catch (error) {
  fail('EDITOR_UNREACHABLE', `エディタに届きません: ${error instanceof Error ? error.message : String(error)}`, 1);
}

if (response.ok && typeof out === 'string') {
  writeFileSync(out, text);
  process.stdout.write(`${JSON.stringify({ ok: true, out, bytes: Buffer.byteLength(text) })}\n`);
} else {
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}
// process.exit は使わない。標準出力がパイプ（AI が受け取る時）だと書き込みが非同期になり、書き終わる前に終わって応答が途中で切れる。
process.exitCode = response.ok ? 0 : 1;
