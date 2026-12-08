import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {createHash, generateKeyPairSync, sign} from 'node:crypto';
import {once} from 'node:events';
import {cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {dirname, join, relative} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {PAID_PLUGIN_API, createPaidPluginRuntime, loadPaidPluginCore} from './paid-plugin-runtime.mjs';
import {backendArgs, prepareLayeredBackendEnv, waitForDesktopReady} from './paid-plugin-startup.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const keys = generateKeyPairSync('ed25519');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const UI_MARKER = 'layered-ui-marker-7f3a';

/** A packaged runtime in miniature: the shipped sources, the launcher files and the prebuilt bundle (like build.mjs). */
async function prebuiltBase(folder) {
  const base = join(folder, 'base');
  await cp(join(repo, 'src'), join(base, 'src'), {recursive: true, filter: source => {
    const path = relative(repo, source);
    return !/(^|\/)(__fixtures__|node_modules)(\/|$)|\.(test|spec)\.[^/]+$/.test(path);
  }});
  for (const file of ['index.html', 'native-render.html', 'tsconfig.json', 'package.json']) await cp(join(repo, file), join(base, file));
  await mkdir(join(base, 'desktop'));
  for (const file of ['server-prebuilt.mjs', 'prebuild.mjs', 'prebuild-optional-ui.mjs', 'paid-plugin-probes.mjs']) await cp(join(repo, 'desktop', file), join(base, 'desktop', file));
  execFileSync(process.execPath, [join(base, 'desktop/prebuild.mjs'), '--root', base, '--out', join(base, 'prebuilt')]);
  return base;
}

async function signedStore(root, files) {
  const id = 'harness.pro', version = '1.0.0', folder = join(root, 'store', id, version);
  const manifest = Buffer.from(JSON.stringify({id, name: '試験パック', version, kind: 'feature',
    requires: {app: {min: '1.0.0', maxExclusive: '2.0.0'}, pluginApi: PAID_PLUGIN_API},
    files: Object.entries(files).map(([path, bytes]) => ({path, sha256: sha(bytes)}))}));
  for (const [path, bytes] of Object.entries(files)) {
    await mkdir(dirname(join(folder, path)), {recursive: true});
    await writeFile(join(folder, path), bytes);
  }
  await writeFile(join(folder, 'plugin.json'), manifest);
  await writeFile(join(folder, 'plugin.sig'), JSON.stringify({keyId: 'test', signature: sign(null, manifest, keys.privateKey).toString('base64')}));
}

test('a signed pack on a prebuilt runtime is rebuilt into the cache: the probe loads its server part from the bundle and the UI bundle has its part', {timeout: 120_000}, async t => {
  // Inside the repository so the copied runtime resolves the same npm modules (as the lifecycle test in paid-plugin-runtime.test.mjs).
  const folder = await mkdtemp(join(repo, '.paid-prebuilt-'));
  t.after(() => rm(folder, {recursive: true, force: true}));
  const base = await prebuiltBase(folder);
  const service = await createPaidPluginRuntime({base, root: join(folder, 'plugins'), appVersion: '1.0.0', buildId: 'build-prebuilt',
    trustedKeys: new Map([['test', keys.publicKey]]), loadCore: () => loadPaidPluginCore(base)});
  // The enum is TypeScript that plain Node cannot strip: only the bundled part (esbuild) passes, never a direct import of the .ts file.
  await signedStore(join(folder, 'plugins'), {
    'overlay/src/server/proFeatures/startup.ts': 'enum Health { Ready = 1 }\nexport const ready = Health.Ready === 1;\n',
    'overlay/src/app/native/fixturepack/researchSettings.tsx': `export const researchSettingsMarker = ${JSON.stringify(UI_MARKER)};\n`,
  });
  await service.setSelection({'harness.pro': '1.0.0'});
  const plan = await service.plan();
  assert.ok(plan.stamp, 'the pack is layered');
  assert.deepEqual(backendArgs(plan.runtime, {packaged: true}), [join(plan.runtime, 'desktop', 'server-prebuilt.mjs')]);

  const cache = join(folder, 'layered-cache');
  const env = {...process.env, HARNESS_PROJECT_ROOT: join(folder, 'projects'), HARNESS_DESKTOP_PORT: '0', HARNESS_DESKTOP_CACHE: join(folder, 'base-cache'),
    SME_NO_OPEN: '1', HARNESS_AI_AUTO_UPDATE: '0', HARNESS_UPDATE_FIRST_DELAY_MS: '600000'};
  for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'ELECTRON_RUN_AS_NODE', 'HARNESS_PAID_PLUGIN_PROBE', 'HARNESS_PREBUILD_AT_LAUNCH']) delete env[key];
  await prepareLayeredBackendEnv(env, cache);
  const child = spawn(process.execPath, backendArgs(plan.runtime, {packaged: true}), {cwd: plan.runtime, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc']});
  const exited = once(child, 'exit');
  void exited.catch(() => {});
  let log = '';
  child.stdout.on('data', data => { log += data; });
  child.stderr.on('data', data => { log += data; });
  try {
    const ready = waitForDesktopReady(child, true, 60_000);
    const origin = await ready.origin;
    child.send({type: 'paid-plugin-probe', probes: plan.probes});
    ready.painted();
    await ready.done.catch(error => { throw new Error(`${error.message}\n${log}`); });
    assert.equal((await fetch(`${origin}/api/projects`)).status, 200);
    assert.match(log, /束ね直しました/);
    // The UI bundle served from the cache includes the pack's part; the packaged base bundle does not.
    const uiFiles = async dir => (await readdir(dir, {recursive: true})).filter(file => file.endsWith('.js')).map(file => join(dir, file));
    const contains = async dir => (await Promise.all((await uiFiles(dir)).map(file => readFile(file, 'utf8')))).some(text => text.includes(UI_MARKER));
    assert.equal(await contains(join(cache, 'prebuilt', 'ui')), true);
    assert.equal(await contains(join(base, 'prebuilt', 'ui')), false);
    const registry = await readFile(join(cache, 'prebuilt', 'server', 'server.mjs'), 'utf8');
    assert.match(registry, /src\/server\/proFeatures\/startup\.ts/);
  } finally {
    if (child.connected) child.send('shutdown');
    const deadline = setTimeout(() => child.kill('SIGKILL'), 5000);
    await exited; clearTimeout(deadline);
  }
});
