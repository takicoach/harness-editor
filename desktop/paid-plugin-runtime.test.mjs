import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {createHash, generateKeyPairSync, sign} from 'node:crypto';
import {once} from 'node:events';
import fsPromises from 'node:fs/promises';
import {copyFile, mkdir, mkdtemp, readFile, readdir, readlink, rename, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {basename, dirname, join, win32} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {crc32} from 'node:zlib';
import {PAID_PLUGIN_API, createPaidPluginRuntime, loadPaidPluginCore} from './paid-plugin-runtime.mjs';
import {createPaidPluginController, handlePaidPluginMessage} from './paid-plugin-main.mjs';
import {prepareLayeredBackendEnv, startWithPaidPlugins, waitForDesktopReady} from './paid-plugin-startup.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const keys = generateKeyPairSync('ed25519');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const signedFile = 'overlay/src/server/proFeatures/startup.ts';

async function fixture(t, extra = {}, parent = tmpdir()) {
  const folder = await mkdtemp(join(parent, '.paid-runtime-'));
  t.after(() => rm(folder, {recursive: true, force: true}));
  const base = join(folder, 'base'), root = join(folder, 'plugins');
  await mkdir(join(base, 'src/server'), {recursive: true});
  await writeFile(join(base, 'src/server/base.ts'), '// base');
  await symlink('base.ts', join(base, 'src/server/alias.ts'));
  const options = {base, root, appVersion: '1.0.0', buildId: 'build-a', trustedKeys: new Map([['test', keys.publicKey]]),
    loadCore: () => loadPaidPluginCore(repo), ...extra};
  return {folder, options, base, root, service: await createPaidPluginRuntime(options)};
}

async function signedStore(root, {id = 'harness.pro', version = '1.0.0', file = signedFile, code = 'export const ready = true;', badSignature = false, extras = {}, pluginApi = PAID_PLUGIN_API} = {}) {
  const folder = join(root, 'store', id, version);
  const entries = Object.entries({[file]:code, ...extras});
  const manifest = Buffer.from(JSON.stringify({id, name: '試験パック', version, kind: id === 'harness.pro' ? 'feature' : 'telop',
    requires: {app: {min: '1.0.0', maxExclusive: '2.0.0'}, pluginApi},
    files: entries.map(([path, bytes]) => ({path, sha256: sha(bytes)}))}));
  for (const [path, bytes] of entries) {
    await mkdir(dirname(join(folder, path)), {recursive: true});
    await writeFile(join(folder, path), bytes);
  }
  await writeFile(join(folder, 'plugin.json'), manifest);
  await writeFile(join(folder, 'plugin.sig'), JSON.stringify({keyId: 'test',
    signature: sign(null, badSignature ? Buffer.from('{}') : manifest, keys.privateKey).toString('base64')}));
  return folder;
}

async function archiveAt(place, payload = [signedFile]) {
  const local = [], central = [];
  let offset = 0;
  const files = ['plugin.json', 'plugin.sig', ...payload];
  for (const path of files) {
    const name = Buffer.from(path), bytes = await readFile(join(place, path));
    const header = Buffer.alloc(30), entry = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50); entry.writeUInt32LE(0x02014b50);
    for (const [at, value] of [[14, crc32(bytes)], [18, bytes.length], [22, bytes.length]]) {
      header.writeUInt32LE(value, at); entry.writeUInt32LE(value, at + 2);
    }
    header.writeUInt16LE(name.length, 26); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(offset, 42);
    local.push(header, name, bytes); central.push(entry, name);
    offset += header.length + name.length + bytes.length;
  }
  const table = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(table.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, table, end]);
}

async function prepareLifecycleBackend(base) {
  await mkdir(join(base,'desktop'));
  for (const file of ['server.mjs','paid-plugin-probes.mjs'])
    await copyFile(join(repo,'desktop',file), join(base,'desktop',file));
  const sourceUrl = file => JSON.stringify(pathToFileURL(join(repo,'src/server',file)).href);
  await writeFile(join(base,'vite.config.ts'), `
    import { existsSync } from 'node:fs';
    import { createPaidPluginDesktopBridge } from ${sourceUrl('paidPlugin/desktopBridge.ts')};
    import { handlePaidPluginRoute, PaidPluginRoutes } from ${sourceUrl('paidPluginRoutes.ts')};
    const bridge = createPaidPluginDesktopBridge();
    const routes = new PaidPluginRoutes(bridge);
    const entry = new URL('./src/server/proFeatures/startup.ts', import.meta.url);
    const version = existsSync(entry) ? (await import(entry.href)).version : null;
    export default { optimizeDeps: { noDiscovery: true }, plugins: [{ name: 'fixture-paid-plugin-api', configureServer(server) {
      server.httpServer.once('close', () => bridge.close());
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (url.pathname === '/fixture/loaded-version') {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ version }));
          return;
        }
        void handlePaidPluginRoute(req, res, url, routes).then(handled => { if (!handled) next(); }, next);
      });
    } }] };
  `);
}

test('HTTPと実際の親子通信で、署名したパックを追加・再起動・更新し、失敗から戻して外す', {timeout: 60_000}, async t => {
  // The copied server resolves the same npm modules as the normal desktop server.
  const {folder, base, root, options} = await fixture(t, {}, repo);
  const downloads = join(folder,'downloads'), state = join(root,'state.json');
  const warnings = [], confirmations = [], notices = [], launches = [], logs = [];
  await mkdir(downloads);
  await prepareLifecycleBackend(base);
  const id = 'harness.pro';
  let parent, backend, origin, chosen, answer = 1, restarts = 0;
  const dialog = {
    async showOpenDialog() { return {canceled: false, filePaths: [chosen]}; },
    async showMessageBox(_owner, box) {
      if (box.type === 'warning') { warnings.push(box.detail); return {response: 0}; }
      if (box.type === 'info') { notices.push(box.message); return {response: 0}; }
      confirmations.push(box.buttons[1]);
      return {response: answer};
    },
  };

  async function stopBackend() {
    if (!backend) return;
    const {child, exited} = backend;
    backend = undefined;
    if (child.connected) child.send('shutdown', () => {});
    const deadline = setTimeout(() => child.kill('SIGKILL'), 5000);
    try { await exited; } finally { clearTimeout(deadline); }
  }
  async function start() {
    const plugins = await createPaidPluginRuntime(options);
    const controller = createPaidPluginController({plugins, dialog, window: () => ({}), downloads,
      restart: () => { restarts++; }, log: message => logs.push(message)});
    parent = {plugins, controller};
    await startWithPaidPlugins({base, plugins, stop: stopBackend,
      notify: () => { notices.push('base fallback'); }, log: message => logs.push(message),
      async launch(runtime, plan) {
        launches.push(plan?.selection[id] ?? null);
        const env = {...process.env, HARNESS_PROJECT_ROOT: join(folder,'projects'), HARNESS_DESKTOP_SECRETS: '1',
          HARNESS_DESKTOP_PORT: '0', HARNESS_DESKTOP_CACHE: join(folder,'base-cache'), SME_NO_OPEN: '1'};
        for (const key of ['NODE_OPTIONS','NODE_PATH','ELECTRON_RUN_AS_NODE','HARNESS_PAID_PLUGIN_PROBE']) delete env[key];
        if (plan) await prepareLayeredBackendEnv(env, join(folder,'layered-cache'));
        const child = spawn(process.execPath, ['--import','tsx',join(runtime,'desktop/server.mjs')],
          {cwd: runtime, env, stdio: ['ignore','pipe','pipe','ipc']});
        const exited = once(child,'exit');
        void exited.catch(() => {});
        backend = {child, exited};
        const ready = waitForDesktopReady(child, Boolean(plan), 10_000);
        const send = message => { if (child.connected) child.send(message, () => {}); };
        child.on('message', message => void handlePaidPluginMessage(controller, message, send));
        child.stdout.on('data', data => logs.push(String(data)));
        child.stderr.on('data', data => logs.push(String(data)));
        origin = await ready.origin;
        if (plan) send({type: 'paid-plugin-probe', probes: plan.probes});
        ready.painted();
        await ready.done;
      }});
    backend.child.send({type:'paid-plugin-ready'});
    for (let attempt = 0; attempt < 40; attempt++) {
      if ((await list()).available) return;
      await delay(25);
    }
    assert.fail('paid plugin IPC did not become available');
  }
  async function stop() {
    try { await parent?.controller.close(); } finally { await stopBackend(); }
  }
  async function call(path, body, expected = body ? 202 : 200) {
    const response = await fetch(origin + path, {signal: AbortSignal.timeout(5000), ...(body ? {
      method: 'POST', headers: {'content-type': 'application/json', origin}, body: JSON.stringify(body),
    } : {})});
    const value = await response.json();
    assert.equal(response.status, expected, JSON.stringify(value));
    return value;
  }
  const route = '/api/paid-plugins';
  const list = () => call(route);
  const loaded = async () => (await call('/fixture/loaded-version')).version;
  async function request(path, body) {
    assert.deepEqual(await call(route + path, body), {requested: true});
    await parent.controller.idle();
  }
  async function restartTo(version) {
    const before = restarts;
    assert.equal((await list()).restartRequired, true);
    await request('/manage', {action:'restart'});
    assert.equal(restarts, before + 1);
    await stop();
    await start();
    assert.equal(await loaded(), version);
  }
  async function download(version, {badSignature = false, badPayload = false} = {}) {
    const guide = 'guides/example.md';
    const place = await signedStore(join(folder,'source'), {version,badSignature,
      code: `export const ready = true; export const version = ${JSON.stringify(version)};`,
      extras: badPayload ? {[guide]:'Signed sample guide'} : {}});
    // The ZIP stays structurally valid. Its second payload differs from the signed list.
    if (badPayload) await writeFile(join(place,guide), 'Different sample guide');
    const file = join(downloads,`${version}.harnessplugin`);
    await writeFile(file,await archiveAt(place, badPayload ? [signedFile,guide] : [signedFile]));
    return file;
  }
  async function candidate(version) {
    const found = (await list()).candidates.find(item => item.version === version);
    assert.ok(found, `missing candidate ${version}`);
    assert.deepEqual(Object.keys(found).sort(), ['candidateId','id','name','version']);
    return {candidateId:found.candidateId};
  }

  try {
    await start();
    assert.equal(await loaded(), null);
    const initial = await download('1.0.0');
    answer = 0;
    await request('/confirm', await candidate('1.0.0'));
    await assert.rejects(stat(state), {code:'ENOENT'});
    answer = 1;
    await request('/confirm', await candidate('1.0.0'));
    assert.equal(confirmations.at(-1), '追加する');
    assert.equal((await list()).restartRequired, true);
    assert.equal(await loaded(), null);
    await restartTo('1.0.0');
    assert.deepEqual((await list()).installed.map(item => [item.version,item.state]), [['1.0.0','active']]);

    const updated = await download('1.1.0');
    await request('/confirm', await candidate('1.1.0'));
    assert.equal(confirmations.at(-1), '更新する');
    assert.equal(await loaded(), '1.0.0');
    await restartTo('1.1.0');

    const good = await readFile(state);
    chosen = await download('1.3.0', {badSignature:true});
    assert.deepEqual((await list()).candidates, []);
    await request('/manage', {action:'choose'});
    assert.match(warnings.at(-1), /署名/);
    await rm(chosen);
    chosen = initial;
    await request('/manage', {action:'choose'});
    assert.match(warnings.at(-1), /インストール済みの版より新しい/);
    assert.deepEqual(await readFile(state), good);
    assert.equal(await loaded(), '1.1.0');
    await rm(initial);
    await rm(updated);

    const partial = await download('1.2.0', {badPayload:true});
    await request('/confirm', await candidate('1.2.0'));
    assert.match(warnings.at(-1), /目録と一致/);
    await rm(partial);
    await assert.rejects(stat(join(root,'store',id,'1.2.0')), {code:'ENOENT'});
    assert.deepEqual(await readdir(join(root,'.staging')), []);
    assert.deepEqual(await readFile(state), good);

    await request('/manage', {action:'rollback',pluginId:id,version:'1.1.0',previousVersion:'1.0.0'});
    assert.equal(confirmations.at(-1), '前の版に戻す');
    await restartTo('1.0.0');
    const trial = await download('1.2.0');
    await request('/confirm', await candidate('1.2.0'));
    await rm(trial);
    const interrupted = await parent.plugins.plan();
    await parent.plugins.begin(interrupted);
    await stop(); // The process ended before it could mark the new runtime healthy.
    const beforeRecovery = launches.length;
    await start();
    assert.deepEqual(launches.slice(beforeRecovery), ['1.0.0']);
    assert.equal(await loaded(), '1.0.0');
    assert.equal((await list()).restartRequired, undefined);
    assert.deepEqual(notices, ['中断したパックの操作から復旧しました']);

    await request('/manage', {action:'remove',pluginId:id,version:'1.0.0'});
    assert.equal(confirmations.at(-1), '外す');
    assert.equal(await loaded(), '1.0.0');
    await restartTo(null);
    assert.deepEqual((await list()).installed, []);
    assert.deepEqual(await readdir(join(root,'store',id)), []);
    await assert.rejects(stat(join(base,signedFile.slice('overlay/'.length))), {code:'ENOENT'});
  } catch (error) {
    t.diagnostic(logs.join('\n'));
    throw error;
  } finally { await stop(); }
});

test('鍵がなければ設定も保存先も中核も調べず、利用不可のまま', async t => {
  const {service} = await fixture(t, {trustedKeys: new Map(), loadCore: () => assert.fail('loaded')});
  assert.equal(service, null);
});

test('Electron main の検証モジュールの変換結果を tsx のディスクに置かない', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'paid-tsx-'));
  t.after(() => rm(tmp, {recursive: true, force: true}));
  const url = new URL('./paid-plugin-runtime.mjs', import.meta.url).href;
  const env = {...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp, TSX_DISABLE_CACHE: ''};
  execFileSync(process.execPath, ['--input-type=module', '--eval', `
    import {loadPaidPluginCore} from ${JSON.stringify(url)};
    const {verifyPluginManifest} = await loadPaidPluginCore(${JSON.stringify(repo)});
    if (typeof verifyPluginManifest !== 'function') throw new Error('missing verifier');
  `], {env});
  assert.deepEqual(await readdir(tmp), []);
});

test('検証済みの2パックを実体へ足し、組み立ての印で再利用し、アプリの移動後もリンクは内部で解決する', async t => {
  const {service, options, root, base, folder} = await fixture(t);
  await signedStore(root);
  await signedStore(root, {id: 'harness.telop', file: 'overlay/src/server/packs/textStylePack.json', code: '{}'});
  await service.setSelection({'harness.pro': '1.0.0', 'harness.telop': '1.0.0'});
  const plan = await service.plan();
  assert.equal(await readFile(join(plan.runtime, 'src/server/proFeatures/startup.ts'), 'utf8'), 'export const ready = true;');
  assert.equal(await readFile(join(plan.runtime, 'src/server/packs/textStylePack.json'), 'utf8'), '{}');
  assert.equal(await readlink(join(plan.runtime, 'src/server/alias.ts')), 'base.ts');
  assert.equal((await service.plan()).runtime, plan.runtime);
  const moved = join(folder, 'moved');
  await rename(base, moved);
  const relocated = await createPaidPluginRuntime({...options, base: moved});
  assert.equal((await relocated.plan()).runtime, plan.runtime);
  assert.equal(await readFile(join(plan.runtime, 'src/server/alias.ts'), 'utf8'), '// base');
});

test('失敗した clone は通常コピーへ切り替え、途中の書き込み失敗は完成扱いにしない', async t => {
  const attempts = [];
  const {service, root, options} = await fixture(t, {copyFile: async (from, to, mode) => {
    attempts.push(mode);
    if (mode) throw Object.assign(new Error('clone unavailable'), {code: 'ENOTSUP'});
    const {copyFile} = await import('node:fs/promises');
    await copyFile(from, to);
  }});
  await signedStore(root);
  await service.setSelection({'harness.pro': '1.0.0'});
  const plan = await service.plan();
  assert.ok(attempts.some(Boolean) && attempts.includes(0));
  const failing = await createPaidPluginRuntime({...options, buildId: 'build-b', copyFile: async () => {
    throw Object.assign(new Error('full'), {code: 'ENOSPC'});
  }});
  await assert.rejects(failing.plan(), {code: 'ENOSPC'});
  assert.deepEqual(await readdir(join(root, 'runtime')), [basename(plan.runtime)]);
  assert.equal(await readFile(join(plan.runtime, 'src/server/base.ts'), 'utf8'), '// base');
});

test('Windows 用のコピーは、まだコピーされていないリンク先を元の木で調べる', async t => {
  const types = new Map();
  const {service, root, base} = await fixture(t, {platform: 'win32', createSymlink: async (target, path, type) => {
    types.set(basename(path), type);
    // Windows defaults to a file link when its target has not been created yet.
    const logical = win32.join('C:\\runtime\\src\\server', target);
    if (win32.basename(logical) === 'zz-target') assert.equal(type, 'dir');
    await symlink(target, path, type);
  }});
  await mkdir(join(base, 'src/server/zz-target'));
  await writeFile(join(base, 'src/server/zz-target/data.ts'), 'target');
  await symlink('zz-target', join(base, 'src/server/aa-dir'), 'dir');
  await signedStore(root);
  await service.setSelection({'harness.pro': '1.0.0'});
  const plan = await service.plan();
  assert.deepEqual(types, new Map([['aa-dir', 'dir'], ['alias.ts', 'file']]));
  assert.equal(await readFile(join(plan.runtime, 'src/server/aa-dir/data.ts'), 'utf8'), 'target');
});

test('Windows でドライブ相対になるリンクは別の保存先へ持ち込まない', {skip: process.platform === 'win32'}, async t => {
  const target = 'C:base.ts';
  assert.equal(win32.isAbsolute(target), false);
  assert.equal(win32.parse(target).root, 'C:');
  const {service, root, base} = await fixture(t, {platform: 'win32'});
  await symlink(target, join(base, 'drive-relative.ts'));
  await signedStore(root);
  await service.setSelection({'harness.pro': '1.0.0'});
  await assert.rejects(service.plan(), {code: 'path'});
  assert.deepEqual(await readdir(join(root, 'runtime')), []);
});

test('接続点の版 1（トラック配置を含んでいた頃）のパックは重ねず、更新を求める（2026-11-29 段 2）', async t => {
  const {service, root} = await fixture(t);
  assert.equal(PAID_PLUGIN_API, 2);
  await signedStore(root, {pluginApi: 1});
  await service.setSelection({'harness.pro': '1.0.0'});
  await assert.rejects(service.plan(), {code: 'compatibility'});
});

test('署名違い、書き換え、余分なファイル、既存ファイルとの衝突は重ねない', async t => {
  const {service, root} = await fixture(t);
  const selected = {'harness.pro': '1.0.0'};
  const bad = await signedStore(root, {badSignature: true});
  await service.setSelection(selected);
  await assert.rejects(service.plan(), {code: 'signature'});
  await rm(bad, {recursive: true});
  const installed = await signedStore(root);
  await writeFile(join(installed, signedFile), '// modified');
  await assert.rejects(service.plan(), {code: 'hash'});
  await rm(installed, {recursive: true});
  const withExtra = await signedStore(root);
  await writeFile(join(withExtra, 'overlay/src/server/extra.ts'), '// unsigned');
  await assert.rejects(service.plan(), {code: 'manifest'});
  await rm(withExtra, {recursive: true});
  await signedStore(root, {file: 'overlay/src/server/BASE.ts'});
  await assert.rejects(service.plan(), {code: 'path'});
});

test('未検証のコードがある場合、起動経路は同梱の本体だけを渡す', async t => {
  const {service, base, root} = await fixture(t);
  await signedStore(root, {badSignature: true});
  await service.setSelection({'harness.pro':'1.0.0'});
  const launches = [];
  await startWithPaidPlugins({base, plugins: service, launch: async runtime => launches.push(runtime),
    stop: async () => assert.fail('不正なパックを起動した'), notify: () => {}});
  assert.deepEqual(launches, [base]);
  assert.equal((await service.plan()).runtime, base);
});

test('再利用する写しの未署名ファイルを消して作り直す', async t => {
  const {service, root} = await fixture(t);
  await signedStore(root);
  await service.setSelection({'harness.pro': '1.0.0'});
  const first = await service.plan();
  await writeFile(join(first.runtime, 'src/server/base.ts'), '// tampered');
  const next = await service.plan();
  assert.equal(next.runtime, first.runtime);
  assert.equal(await readFile(join(next.runtime, 'src/server/base.ts'), 'utf8'), '// base');
});

test('試している段階で終了した版を次の起動で使わず、前に確認できた版へ戻す', async t => {
  const {service, root, options} = await fixture(t);
  await signedStore(root);
  await signedStore(root, {version: '1.1.0'});
  await service.setSelection({'harness.pro': '1.0.0'});
  const good = await service.plan();
  await service.begin(good);
  await service.healthy(good);
  await service.setSelection({'harness.pro': '1.1.0'});
  await service.begin(await service.plan());
  const restarted = await createPaidPluginRuntime(options);
  await assert.rejects(restarted.plan(), /前回の起動/);
  await restarted.recover();
  assert.equal((await restarted.plan()).selection['harness.pro'], '1.0.0');
  assert.deepEqual((await restarted.status()).installed.map(item => [item.version, item.state]), [['1.0.0', 'inactive']]);
});

for (const cleanup of ['state file', 'building directory', 'other pack directory']) {
  test(`片付けに失敗しても健全な版を起動する (${cleanup})`, async t => {
    const logs = [], {service, options, root, base} = await fixture(t, {log: message => logs.push(message)});
    await signedStore(root);
    await service.setSelection({'harness.pro': '1.0.0'});
    const healthy = await service.plan();
    await service.begin(healthy);
    await service.healthy(healthy);
    const temporary = join(root, '.state-12345678-1234-1234-1234-123456789abc.json');
    const building = join(root, 'runtime', '.building-123abc');
    const other = join(root, 'store', 'harness.telop');
    await writeFile(temporary, '{}');
    await mkdir(building);
    await mkdir(other);
    const originalRm = fsPromises.rm, originalReaddir = fsPromises.readdir;
    const blocked = () => Object.assign(new Error('cleanup EACCES'), {code: 'EACCES'});
    const rmMock = t.mock.method(fsPromises, 'rm', (path, ...args) => {
      if (path === (cleanup === 'state file' ? temporary : cleanup === 'building directory' ? building : null)) throw blocked();
      return originalRm(path, ...args);
    });
    const readMock = t.mock.method(fsPromises, 'readdir', (path, ...args) => {
      if (cleanup === 'other pack directory' && path === other) throw blocked();
      return originalReaddir(path, ...args);
    });
    syncBuiltinESMExports();
    try {
      const restarted = await createPaidPluginRuntime(options);
      const loaded = await startWithPaidPlugins({base, plugins: restarted, launch: (_runtime, plan) => plan?.selection['harness.pro'],
        stop: () => assert.fail('healthy launch was stopped'), notify: () => {}, log: message => logs.push(message)});
      assert.equal(loaded, '1.0.0');
      assert.equal((await restarted.status()).installed[0].state, 'active');
      assert.ok(logs.includes('cleanup EACCES'));
    } finally { rmMock.mock.restore(); readMock.mock.restore(); syncBuiltinESMExports(); }
  });
}

test('確認した写しを格納し、前の版に戻した後も同一の登録済み版なら更新できる', async t => {
  const {service, root, folder} = await fixture(t);
  await signedStore(root);
  await service.setSelection({'harness.pro':'1.0.0'});
  const version = '1.1.0', pack = await signedStore(root, {version});
  const archive = await archiveAt(pack), source = join(folder, 'pack.harnessplugin');
  await rm(pack, {recursive:true});
  await writeFile(source, archive);
  const confirmed = await service.prepare(source);
  await writeFile(source, 'Downloads が変わった');
  await service.install(confirmed);
  assert.equal((await service.plan()).selection['harness.pro'], version);
  await service.rollback('harness.pro', version, '1.0.0');
  assert.equal((await service.plan()).selection['harness.pro'], '1.0.0');
  await writeFile(source, archive);
  await service.install(await service.prepare(source));
  assert.equal((await service.plan()).selection['harness.pro'], version);
  await service.remove('harness.pro', version);
  assert.equal((await service.status()).installed.length, 0);
  assert.equal((await service.plan()).stamp, undefined);
});

test('初回起動に失敗した版とそれ以前の版は一覧にも手動選択にも出さない', async t => {
  const {service, root, folder} = await fixture(t);
  const id = 'harness.pro', version = '2.0.0';
  await signedStore(root, {version});
  await service.setSelection({[id]: version});
  await service.recover();
  assert.deepEqual((await service.status()).installed.map(item => [item.version, item.state]), [[version, 'inactive']]);
  const downloads = join(folder, 'downloads');
  await mkdir(downloads);
  for (const old of ['1.0.0', version]) {
    const source = join(downloads, `${old}.harnessplugin`);
    await writeFile(source, await archiveAt(await signedStore(join(folder, 'source'), {version: old})));
    await assert.rejects(service.prepare(source), {code: 'version'});
  }
  const newer = join(downloads, '3.0.0.harnessplugin');
  await writeFile(newer, await archiveAt(await signedStore(join(folder, 'source'), {version: '3.0.0'})));
  const found = await service.discover(downloads);
  assert.deepEqual(found.map(item => item.version), ['3.0.0']);
  await Promise.all(found.map(item => service.discard(item)));
});

test('最後のパックを外した後、素の本体で始める時だけ使われなくなった実体を片付ける', async t => {
  const {service, root, options, base} = await fixture(t);
  await signedStore(root);
  await service.setSelection({'harness.pro': '1.0.0'});
  const plan = await service.plan();
  await service.begin(plan);
  await service.healthy(plan);
  const cache = dirname(plan.runtime);
  await mkdir(join(cache, 'unrelated'));
  await service.remove('harness.pro', '1.0.0');
  assert.deepEqual(await service.plan(), {runtime: base});
  assert.ok((await readdir(cache)).includes(plan.stamp));
  const restarted = await createPaidPluginRuntime(options);
  assert.deepEqual(await restarted.plan(), {runtime: base});
  assert.deepEqual(await readdir(cache), ['unrelated']);
});

test('更新は選択・戻す版・復旧に使う版を残し、外す時は過去の版も全て片付ける', async t => {
  const {service, root, folder} = await fixture(t);
  const id = 'harness.pro', parent = join(root, 'store', id);
  async function install(version) {
    const archive = join(folder, version + '.harnessplugin');
    await writeFile(archive, await archiveAt(await signedStore(join(folder, 'source'), {version})));
    await service.install(await service.prepare(archive));
  }
  async function establish() {
    const plan = await service.plan();
    await service.begin(plan);
    await service.healthy(plan);
  }
  await install('1.0.0');
  await establish();
  await install('2.0.0');
  await install('3.0.0');
  assert.deepEqual((await readdir(parent)).sort(), ['1.0.0', '2.0.0', '3.0.0']);
  await establish();
  assert.deepEqual((await readdir(parent)).sort(), ['2.0.0', '3.0.0']);
  await signedStore(root, {version: '0.9.0'});
  await signedStore(root, {id: 'harness.telop', file: 'overlay/src/server/packs/textStylePack.json'});
  await mkdir(join(parent, 'unrelated'));
  await service.remove(id, '3.0.0');
  assert.deepEqual(await readdir(parent), ['unrelated']);
  assert.deepEqual(await readdir(join(root, 'store', 'harness.telop')), ['1.0.0']);
});

test('Downloads が応答しなくても設定の一覧とファイルの選択は使える', async () => {
  const protocol = (await loadPaidPluginCore(repo)).paidPluginManagement;
  const installed = [{id: 'harness.pro', name: '試験パック', version: '1.2.0', state: 'active'}];
  let chose = false;
  const controller = createPaidPluginController({
    plugins: {protocol, status: async () => ({installed, restartRequired: true}),
      discover: async () => { throw Object.assign(new Error('timeout'), {code: 'ETIMEDOUT'}); }},
    dialog: {showOpenDialog: async () => { chose = true; return {canceled: true}; }},
    window: () => ({}), downloads: '/unresponsive', log: () => {},
  });
  assert.deepEqual(await controller.request({op: 'catalog'}), {
    management: true, installed, restartRequired: true, candidates: [], discoveryFailed: true,
  });
  assert.deepEqual(await controller.request({op: 'manage', action: 'choose'}), {requested: true});
  await controller.idle();
  assert.equal(chose, true);
});

test('期限を過ぎた探索が遅れて戻した候補は格納せずに片付ける', async () => {
  const candidate = {id: 'harness.pro', name: '試験パック', version: '1.2.0', archiveSha256: 'a'.repeat(64)};
  const {promise: scan, resolve: finish} = Promise.withResolvers();
  const {promise: discarded, resolve: discard} = Promise.withResolvers();
  const keepAlive = setTimeout(() => finish([]), 1000);
  try {
    const controller = createPaidPluginController({plugins: {
      status: async () => ({installed: []}), discover: () => scan, discard,
    }, downloads: '/unresponsive', discoveryLimitMs: 10, log: () => {}});
    assert.deepEqual(await controller.request({op: 'catalog'}), {management: true, installed: [], candidates: [], discoveryFailed: true});
    finish([candidate]);
    assert.equal(await discarded, candidate);
  } finally { clearTimeout(keepAlive); }
});

test('OS の確認と書き込みが終わるまで一覧は処理中を返す', async () => {
  const candidate = {id: 'harness.pro', name: '試験パック', version: '1.2.0', archiveSha256: 'a'.repeat(64)};
  const {promise: confirmation, resolve: approve} = Promise.withResolvers();
  const {promise: storage, resolve: finish} = Promise.withResolvers();
  let installed = [];
  const controller = createPaidPluginController({plugins: {
    status: async () => ({installed, restartRequired: installed.length > 0}),
    discover: async () => installed.length ? [] : [candidate], discard: async () => {},
    install: async () => { await storage; installed = [candidate]; },
  }, dialog: {showMessageBox: () => confirmation}, window: () => ({}), log: () => {}});
  const {candidates: [item]} = await controller.request({op: 'catalog'});
  assert.deepEqual(await controller.request({op: 'confirm', snapshotId: item.snapshotId, archiveSha256: item.archiveSha256}), {requested: true});
  assert.equal((await controller.request({op: 'catalog'})).operationPending, true);
  approve({response: 1});
  assert.equal((await controller.request({op: 'catalog'})).operationPending, true);
  finish();
  await controller.idle();
  const complete = await controller.request({op: 'catalog'});
  assert.notEqual(complete.operationPending, true);
  assert.equal(complete.restartRequired, true);
  assert.deepEqual(complete.candidates, []);
});

test('親の確認窓を通り、確認対象のハッシュが一致する時だけ選択に加える', async () => {
  const candidate = {id: 'harness.pro', name: '試験パック', version: '1.2.0', archiveSha256: 'a'.repeat(64)};
  const calls = [];
  let response = 0;
  const controller = createPaidPluginController({
    dialog: {showMessageBox: async (_window, options) => { calls.push(options.message); return {response}; }},
    window: () => ({}),
    plugins: {
      discover: async () => [candidate], discard: async () => {}, install: async item => { calls.push(item); },
      status: async () => ({installed: [], restartRequired: false}),
    },
    downloads: '/unused', restart: () => assert.fail('restarted'), log: () => {},
  });
  const catalog = await controller.request({op: 'catalog'});
  const {snapshotId, archiveSha256} = catalog.candidates[0];
  await assert.rejects(controller.request({op: 'confirm', snapshotId, archiveSha256: 'b'.repeat(64)}), {code: 'stale'});
  assert.deepEqual(calls, []);
  await controller.request({op: 'confirm', snapshotId, archiveSha256});
  await controller.idle();
  assert.equal(calls.length, 1);
  response = 1;
  await controller.request({op: 'confirm', snapshotId, archiveSha256});
  await controller.idle();
  assert.equal(calls[2], candidate);
});

test('設定の選択・外す・戻す・再起動は親で受け、承認しない操作は確定しない', async () => {
  const log = [], choices = [1, 0, 1, 1, 1];
  const core = await loadPaidPluginCore(repo);
  const candidate = {id:'harness.pro', name:'試験パック', version:'1.2.0', archiveSha256:'a'.repeat(64)};
  const controller = createPaidPluginController({
    dialog:{
      showOpenDialog: async () => ({canceled:false, filePaths:['/picked.harnessplugin']}),
      showMessageBox: async (_owner, options) => { assert.equal(options.cancelId, 0); return {response:choices.shift()}; },
    },
    window: () => ({}), downloads: '/unused', restart: () => log.push('restart'), log: entry => assert.fail(entry),
    plugins:{
      protocol:core.paidPluginManagement, status:async () => ({
        installed:[{...candidate, previousVersion:'1.1.0'}], restartRequired:true,
      }),
      prepare: async path => { log.push(path); return candidate; }, discard:async () => {},
      install:async item => { assert.equal(item, candidate); log.push('install'); },
      remove:async (_id, version) => log.push('remove:' + version),
      rollback:async (_id, _version, previous) => log.push('rollback:' + previous),
    },
  });
  const id = '00000000-0000-4000-8000-000000000001';
  const request = async fields => {
    const replies = [];
    await handlePaidPluginMessage(controller, {type:'paid-plugin', id, op:'manage', ...fields}, msg => replies.push(msg));
    await controller.idle();
    return replies[0];
  };
  assert.equal((await request({action:'choose', path:'/guessed'})).ok, false);
  assert.equal((await request({action:'choose'})).ok, true);
  await request({action:'remove', pluginId:candidate.id, version:candidate.version});
  await request({action:'remove', pluginId:candidate.id, version:candidate.version});
  await request({action:'rollback', pluginId:candidate.id, version:candidate.version, previousVersion:'1.1.0'});
  await request({action:'restart'});
  assert.deepEqual(log, ['/picked.harnessplugin', 'install', 'remove:1.2.0', 'rollback:1.1.0', 'restart']);
});

test('the packaged runtime loads the prebuilt pack checks with the same exports as the TypeScript sources', {timeout: 60_000}, async t => {
  const base = await mkdtemp(join(tmpdir(), 'paid-core-prebuilt-'));
  t.after(() => rm(base, {recursive: true, force: true}));
  await symlink(join(repo, 'node_modules'), join(base, 'node_modules'), 'dir');
  execFileSync(process.execPath, [join(repo, 'desktop/prebuild.mjs'), '--root', repo, '--out', join(base, 'prebuilt')]);
  const prebuilt = await loadPaidPluginCore(base), source = await loadPaidPluginCore(repo);
  assert.deepEqual(Object.keys(prebuilt).sort(), Object.keys(source).sort());
  assert.equal(typeof prebuilt.verifyPluginManifest, 'function');
  assert.equal(typeof prebuilt.paidPluginManagement, typeof source.paidPluginManagement);
});
