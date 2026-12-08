// scripts/harness-cli-server-check.ts が AI の代わりに端末として起動する。harness-editor を実行し、結果を HARNESS_CLI_CHECK_OUT へ書く。
// 差し替え（SME_CLAUDE_BIN）は tests/fixtures の中のファイルだけが通るので、ここに置く。
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const run = (args, env = process.env) => {
  try { return { code: 0, out: JSON.parse(execFileSync('harness-editor', args, { encoding: 'utf8', env })) }; }
  catch (error) { let out = {}; try { out = JSON.parse(String(error.stdout || '{}')); } catch { out = { raw: String(error.stdout || error.message) }; } return { code: error.status ?? -1, out }; }
};
// 製品の送信のフック（Claude Code の UserPromptSubmit で動くスクリプト）を、端末の環境変数のまま、打った文を渡して動かす。
// 出力（hookSpecificOutput.additionalContext）に、エディターが作った依頼の番号が入る。
const hookScript = fileURLToPath(new URL('../../src/server/aiHookNotify.mjs', import.meta.url));
const notify = (event, input = {}) => { try { execFileSync(process.execPath, [hookScript, event], { input: JSON.stringify({ hook_event_name: event, ...input }), encoding: 'utf8' }); } catch { /* 知らせの失敗は確かめる側が落第にする */ } };
const hook = (prompt) => {
  const script = hookScript;
  try {
    const stdout = execFileSync(process.execPath, [script, 'UserPromptSubmit'], { input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt }), encoding: 'utf8' });
    const context = stdout ? JSON.parse(stdout).hookSpecificOutput?.additionalContext ?? null : null;
    return { stdout, context, requestId: /依頼番号: (r-[0-9a-f]{8})/.exec(context ?? '')?.[1] ?? null };
  } catch (error) { return { stdout: String(error.stdout ?? ''), context: null, requestId: null, error: error.message }; }
};
// 命令を打つ前に待つ（その間に、AI がまだ何も呼んでいない状態の「使えるか」を確かめられるように）。
await new Promise(done => setTimeout(done, Number(process.env.HARNESS_CLI_CHECK_DELAY_MS) || 0));
if (process.env.HARNESS_CLI_CHECK_OUT) {
  const project = process.env.HARNESS_CLI_CHECK_PROJECT ?? 'check-project';
  // 端末に直接打った依頼（印なし）と、画面のボタンの依頼（印あり）の送信のフック。
  const typed = hook('冒頭を詰めて'), pasted = hook('【案件「確認」（ID: x）】スライド: 構成案を作って（依頼 #1）');
  const asked = typed.requestId ?? 'r-00000000';
  // M2: 画面を開いていない案件（主画面の案件。編集画面は開いていない）へ、--project だけで読み・検証し・適用する。
  const videoRead = run(['video', 'read', '--project', project, '--section', 'clips']);
  const edit = { schemaVersion: 1, projectId: project, operationId: 'server-check-edit', baseRevision: videoRead.out.revision ?? 'none', changes: [],
    sequence: { documentId: videoRead.out.documentId ?? 'none', commands: [{ type: 'set-caption-text', clipId: 'caption', text: 'サーバー確認' }] } };
  const videoValidate = run(['video', 'validate', '--project', project, '--json', JSON.stringify(edit)]);
  const videoApplyNoRequest = run(['video', 'apply', '--project', project, '--json', JSON.stringify(edit)]);
  const videoApply = run(['video', 'apply', '--project', project, '--request', asked, '--json', JSON.stringify(edit)]);
  writeFileSync(process.env.HARNESS_CLI_CHECK_OUT, JSON.stringify({
    // 起動の引数（最初の依頼が渡っていないこと）。
    argv: process.argv.slice(2),
    context: run(['context']), guide: run(['guide', 'video']), list: run(['agent-context']),
    hookTyped: typed, hookPasted: pasted,
    contextRequest: run(['context', '--request', asked]),
    // スライドの一覧（読み取り）と、サムネの開始の照合（番号なし・知らない番号・別の案件・別のモードは断られる）。
    slides: run(['slides', 'read']),
    thumbnailBegin: run(['thumbnail', 'begin', '--projectId', 'no-such-project', '--kind', 'new']),
    beginUnknown: run(['thumbnail', 'begin', '--projectId', project, '--kind', 'new', '--request', 'r-00000000']),
    beginOtherProject: run(['thumbnail', 'begin', '--projectId', 'no-such-project', '--kind', 'new', '--request', asked]),
    beginWrongMode: run(['thumbnail', 'begin', '--projectId', project, '--kind', 'new', '--request', asked]),
    videoRead, videoValidate, videoApplyNoRequest, videoApply,
    // 合言葉だけを別の値にした実行。断られること。
    noToken: run(['context'], { ...process.env, HARNESS_EDITOR_TOKEN: '0'.repeat(64) }),
  }));
}
// 届け方の確かめ（M3）: 端末から届いた文字をそのままファイルへ書き、Claude と同じ形の知らせを出す。
// 送信の Enter を受けたら、それまでに入った文を本文にして送信のフック（UserPromptSubmit）を出す（画面のボタンの依頼の印があれば pasted になる）。
// 確かめる側が置く合図のファイル（.permission・.stop）で、確認の画面の知らせ・入力待ちへの戻りを出す。
const OUT = process.env.HARNESS_CLI_CHECK_OUT;
if (OUT) {
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  let typed = '';
  process.stdin.on('data', chunk => {
    const text = chunk.toString('utf8');
    appendFileSync(`${OUT}.stdin`, text);
    typed += text;
    if (text.includes('\r')) { notify('UserPromptSubmit', { prompt: typed }); typed = ''; }
  });
  notify('Stop');
  writeFileSync(`${OUT}.idle`, '1');
  const sent = new Set();
  setInterval(() => {
    for (const signal of ['permission', 'stop']) {
      if (sent.has(signal) || !existsSync(`${OUT}.${signal}`)) continue;
      sent.add(signal);
      notify(signal === 'permission' ? 'PermissionRequest' : 'Stop');
      writeFileSync(`${OUT}.${signal}-sent`, '1');
    }
  }, 100);
}
setInterval(() => {}, 1000);
