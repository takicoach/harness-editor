import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {access, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// desktop/server.mjs をリポジトリ直下（実 vite.config.ts・実 node_modules）で起動して検査する。
// デスクトップ版は設定ファイルの読み込み方式（configLoader）が CLI の `vite` と異なるため、
// CLI 経由の e2e では見えない不具合がここでだけ出る（2026-09-21: 'runner' は読み込み直後に
// module runner を閉じるので、ptySession.ts の `await import('node-pty')` が
// 「Vite module runner has been closed.」で失敗し AI タブだけが使えなかった）。
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function startServer(env) {
  return new Promise((accept, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'desktop/server.mjs'], {
      cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    let log = '';
    child.stdout.on('data', (d) => { log += d; });
    child.stderr.on('data', (d) => { log += d; });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`server did not become ready\n${log}`)); }, 90000);
    child.on('message', (m) => {
      if (m && m.type === 'ready') { clearTimeout(timer); accept({child, origin: m.origin}); }
    });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited early (${code})\n${log}`)); });
  });
}

function stopServer(child) {
  return new Promise((accept) => {
    const killer = setTimeout(() => { child.kill('SIGKILL'); accept('killed'); }, 10000);
    child.once('exit', (code) => { clearTimeout(killer); accept(code); });
    child.send('shutdown');
  });
}

test('desktop shelf switching preserves existing files and can show a missing shelf', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'harness-desktop-shelf-'));
  t.after(() => rm(scratch, {recursive:true, force:true}));
  const root = join(scratch, 'projects'), project = join(root, 'case');
  const generated = join(project, 'out', 'cut-filter-existing.txt');
  await mkdir(join(project, 'src', 'テロップテンプレート'), {recursive:true});
  await mkdir(join(project, 'out'));
  await writeFile(join(project, 'src', 'videoConfig.ts'), '');
  await writeFile(join(project, 'src', 'テロップテンプレート', 'telopData.ts'), '');
  await writeFile(generated, 'leave this file where it is');
  const env = {
    ...process.env, HARNESS_DESKTOP_CACHE:join(scratch, 'cache'), HARNESS_DESKTOP_PORT:'0',
    HARNESS_DESKTOP_MANAGES_PROJECT_ROOT:'1', HARNESS_DESKTOP_SHELF_SWITCH:'1', SME_NO_OPEN:'1',
  };
  const existing = await startServer({...env, HARNESS_PROJECT_ROOT:root});
  try { assert.equal(await readFile(generated, 'utf8'), 'leave this file where it is'); }
  finally { assert.equal(await stopServer(existing.child), 0); }
  const missingPath = join(scratch, 'missing');
  const missing = await startServer({...env, HARNESS_PROJECT_ROOT:missingPath});
  try {
    const response = await fetch(`${missing.origin}/api/projects`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {root:missingPath, projects:[]});
    for (const route of ['create-project?native=1&name=New&video=test.mp4', 'create-project-empty?native=1&name=New', 'create-project-images?native=1&name=New']) {
      const create = await fetch(`${missing.origin}/api/${route}`, {method:'POST', body:'sample'});
      assert.equal(create.status, 409, await create.clone().text());
      assert.equal((await create.json()).reason, 'PROJECT_ROOT_UNAVAILABLE');
    }
    await assert.rejects(access(missingPath), {code:'ENOENT'});
  } finally { assert.equal(await stopServer(missing.child), 0); }
});

test('desktop server: AI terminal loads node-pty after the config loader has finished', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'harness-desktop-server-'));
  const env = {
    ...process.env,
    HARNESS_DESKTOP_CACHE: join(scratch, 'cache'),
    HARNESS_PROJECT_ROOT: join(scratch, 'projects'),
    HARNESS_DESKTOP_PORT: '0',
    SME_NO_OPEN: '1',
    // tests/fixtures 配下は aiToolBin.ts の差し替えゲート内。本物の claude は起動しない。
    SME_CLAUDE_BIN: join(repo, 'tests', 'fixtures', 'fake-claude.mjs'),
  };
  const {child, origin} = await startServer(env);
  let exitCode;
  try {
    const response = await fetch(`${origin}/api/pty/ensure`, {
      method: 'POST',
      headers: {'content-type': 'application/json', origin},
      body: JSON.stringify({tool: 'claude'}),
    });
    const body = await response.json();
    // 存在検査: 差し替えた claude が pty で実際に起動している＝ node-pty の読み込みを通過した。
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.equal(body.state, 'running', JSON.stringify(body));
    assert.equal(body.actualTool, 'claude', JSON.stringify(body));
  } finally {
    exitCode = await stopServer(child);
    await rm(scratch, {recursive: true, force: true});
  }
  assert.equal(exitCode, 0, 'server shuts down cleanly on the shutdown message');
});

// 2026-10-20: 同梱アプリの画面は本番ビルドで配る（開発ビルドのままだと React の二重描画と検査で操作→描画が約 1.5 倍遅い）。
test('desktop server: serves the client as a production build (React production, mode production)', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'harness-desktop-server-prod-'));
  const env = {
    ...process.env,
    HARNESS_DESKTOP_CACHE: join(scratch, 'cache'),
    HARNESS_PROJECT_ROOT: join(scratch, 'projects'),
    HARNESS_DESKTOP_PORT: '0',
    SME_NO_OPEN: '1',
  };
  delete env.NODE_ENV;   // アプリと同じく未指定で起動する（server.mjs が production を既定にする）
  const {child, origin} = await startServer(env);
  let exitCode;
  try {
    const main = await (await fetch(`${origin}/src/app/main.tsx`)).text();
    // 変換後の入口から React DOM の事前バンドルの URL を取り、その中身が本番版（react-dom.production）であることを見る。
    const dep = main.match(/from\s+"([^"]*react-dom_client[^"]*)"/)?.[1];
    assert.ok(dep, `react-dom の依存 URL が見つかりません\n${main.slice(0, 800)}`);
    const wrapper = await (await fetch(`${origin}${dep}`)).text();
    // client.js は薄い包みで、本体は import 先のチャンクにある。包みと import 先をまとめて見る。
    const chunks = [...wrapper.matchAll(/from\s+"([^"]+)"/g)].map(m => m[1]);
    const bodies = await Promise.all(chunks.map(async url => (await fetch(url.startsWith('http') ? url : `${origin}${url}`)).text()));
    const reactDom = [wrapper, ...bodies].join('\n');
    assert.match(reactDom, /react-dom\.production/);
    assert.doesNotMatch(reactDom, /react-dom\.development/);
    // 自前のコードの import.meta.env は開発サーバーでは実行時に差し込まれる（文字列では見えない）ので、ここでは React の本番版だけを見る。
  } finally {
    exitCode = await stopServer(child);
    await rm(scratch, {recursive: true, force: true});
  }
  assert.equal(exitCode, 0, 'server shuts down cleanly on the shutdown message');
});

