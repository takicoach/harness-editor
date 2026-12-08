import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createPaidPluginController} from './paid-plugin-main.mjs';
import {createPaidPluginRuntime} from './paid-plugin-runtime.mjs';
import {startWithPaidPlugins} from './paid-plugin-startup.mjs';
import {id, keyring, manifestFor, names, overlay, pack, payloadFor, publicPem, repo, seededRandom, signedStore, temporary} from './paid-plugin-fuzz-fixture.mjs';

export const CRASH_CASES = [
  ['add', 'prepared'], ['add', 'extracting'], ['add', 'stored'],
  ['update', 'prepared'], ['update', 'before state'], ['update', 'after state'], ['update', 'building'], ['update', 'trial'],
  ['rollback', 'before state'], ['rollback', 'after state'],
  ['remove', 'before state'], ['remove', 'after state'], ['concurrent', 'request'],
  ['add', 'before state'], ['add', 'after state'], ['add', 'building'], ['add', 'trial'],
  ['update', 'extracting'], ['update', 'stored'], ['rollback', 'building'], ['rollback', 'trial'],
  ['restart', 'trial'],
];
const OLD = '1.0.0';
const SIBLING = 'harness.telop', SIBLING_VERSION = '1.5.0', SIBLING_FILE = 'overlay/src/server/packs/seed.ts';

async function killAt(input) {
  const child = fork(new URL('./paid-plugin-crash-worker.mjs', import.meta.url), [], {
    cwd: repo, execArgv: ['--max-old-space-size=96'], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({code, signal}));
  });
  let timer;
  try {
    const checkpoint = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Checkpoint deadline')), 4000);
      child.once('message', message => {
        if (message?.type === 'checkpoint') resolve(message);
        else reject(new Error(message?.message ?? 'Unexpected worker message'));
      });
      void closed.then(result => reject(new Error('Worker closed before checkpoint: ' + JSON.stringify(result))), reject);
      child.send(input, error => { if (error) reject(error); });
    });
    assert.equal(child.kill('SIGKILL'), true);
    assert.deepEqual(await closed, {code: null, signal: 'SIGKILL'});
    assert.ok(Number.isSafeInteger(checkpoint.peakBytes) && checkpoint.peakBytes > 0, 'Missing crash child peak RSS');
    return checkpoint.peakBytes;
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null && !child.killed) child.kill('SIGKILL');
    await closed.catch(() => {});
  }
}

async function writePack(folder, version, deflate = false) {
  const payload = payloadFor(version), path = join(folder, `test-${version}.harnessplugin`);
  await writeFile(path, pack(manifestFor(version, payload), payload, {deflate}));
  return path;
}

function start(service, base) {
  const notices = [];
  return startWithPaidPlugins({base, plugins: service, async launch(runtime, plan) {
    const loaded = plan?.selection?.[id], sibling = plan?.selection?.[SIBLING];
    if (loaded) assert.equal(await readFile(join(runtime, overlay.slice('overlay/'.length)), 'utf8'), payloadFor(loaded)[0][1]);
    if (sibling) assert.equal(await readFile(join(runtime, SIBLING_FILE.slice('overlay/'.length)), 'utf8'), payloadFor(sibling)[0][1]);
    return {loaded, sibling, notices};
  }, stop: async () => {}, notify: () => { notices.push('base fallback'); }});
}

async function catalogNotice(service, downloads) {
  const displayed = [], owner = {};
  const controller = createPaidPluginController({plugins: service, window: () => owner, downloads,
    dialog: {async showMessageBox(_owner, message) { displayed.push(message.message); return {response: 0}; }},
    log: () => {}, restart: () => {}});
  try { await controller.request({op: 'catalog'}); await controller.request({op: 'catalog'}); }
  finally { await controller.close(); }
  return displayed;
}

async function concurrent(service, folder, version) {
  const first = await writePack(folder, version), other = await writePack(folder, '1.9.0');
  let selected = 0, approve, entered;
  const waiting = new Promise(resolve => { approve = resolve; });
  const asked = new Promise(resolve => { entered = resolve; });
  const controller = createPaidPluginController({plugins: service, window: () => ({}), downloads: join(folder, 'empty'),
    dialog: {
      async showOpenDialog() { return {filePaths: [selected++ === 0 ? first : other]}; },
      async showMessageBox() { entered(); await waiting; return {response: 1}; },
    },
    log: () => {}, restart: () => {},
  });
  try {
    assert.deepEqual(await controller.request({op: 'manage', action: 'choose'}), {requested: true});
    await asked;
    await assert.rejects(controller.request({op: 'manage', action: 'choose'}), {code: 'busy'});
    approve();
    await controller.idle();
    assert.equal(selected, 1);
    assert.deepEqual((await service.status()).installed.filter(item => item.id === id).map(item => item.version), [version]);
  } finally { approve(); await controller.close(); }
}

export async function runCrashSeed(core, seed, parent) {
  const [operation, checkpoint] = CRASH_CASES[seed % CRASH_CASES.length];
  const random = seededRandom(seed), version = '1.1.' + random(100_000_000);
  const sibling = operation !== 'restart' && random(3) === 1 ? SIBLING_VERSION : undefined;
  const folder = await temporary(parent);
  const base = join(folder, 'base'), root = join(folder, 'plugins');
  try {
    await mkdir(join(base, 'src', 'server'), {recursive: true});
    await writeFile(join(base, 'src', 'server', 'base.ts'), '// fixture');
    const options = {base, root, appVersion: '1.0.0', buildId: 'test-build', trustedKeys: keyring, loadCore: async () => core};
    const service = await createPaidPluginRuntime(options);
    const existing = {};
    if (sibling) {
      await signedStore(root, sibling, SIBLING, SIBLING_FILE);
      existing[SIBLING] = sibling;
    }
    if (operation !== 'add' && operation !== 'concurrent') {
      await signedStore(root, OLD);
      existing[id] = OLD;
    }
    if (Object.keys(existing).length) {
      await service.setSelection(existing);
      const initial = await start(service, base);
      assert.equal(initial.loaded, existing[id]);
      assert.equal(initial.sibling, sibling);
    }
    if (operation === 'concurrent') {
      await concurrent(service, folder, version);
      assert.deepEqual(await names(join(root, '.staging')), []);
      const restarted = await start(await createPaidPluginRuntime(options), base);
      assert.equal(restarted.loaded, version);
      assert.equal(restarted.sibling, sibling);
      return {operation, checkpoint};
    }
    const source = await writePack(folder, version, random(2) === 1);
    if (operation === 'rollback') {
      await service.install(await service.prepare(source));
      assert.equal((await start(service, base)).loaded, version);
    }
    const selected = ['remove', 'restart'].includes(operation) ? OLD : version;
    const peakBytes = await killAt({repo, root, base, pem: publicPem, source, operation, checkpoint, version: selected, previousVersion: OLD});
    if (checkpoint === 'extracting') {
      const stages = await names(join(root, '.staging'));
      assert.equal(stages.length, 1);
      const stage = join(root, '.staging', stages[0]);
      assert.deepEqual(await readFile(join(stage, 'archive.zip')), await readFile(source));
      const partial = await readFile(join(stage, 'payload', overlay), 'utf8');
      const expected = payloadFor(version)[0][1];
      assert.ok(partial.length > 0 && partial.length < expected.length && expected.startsWith(partial));
    }

    const restarted = await createPaidPluginRuntime(options);
    const result = await start(restarted, base);
    const committed = checkpoint === 'after state';
    const previous = ['add', 'restart'].includes(operation) ? undefined : operation === 'rollback' ? version : OLD;
    const next = operation === 'remove' ? undefined : operation === 'rollback' ? OLD : version;
    const expected = committed ? next : previous;
    const startedBuild = ['after state', 'trial', 'building'].includes(checkpoint);
    const expectedStored = [
      ...(operation !== 'add' && !(operation === 'remove' && committed) ? [OLD] : []),
      ...(operation === 'rollback' || (operation === 'add' || operation === 'update') && startedBuild ? [version] : []),
    ].sort();
    const state = await readFile(join(root, 'state.json'), 'utf8').then(JSON.parse, error => {
      if (error.code !== 'ENOENT') throw error;
    });
    assert.deepEqual({
      selected: result.loaded,
      savedSelection: state?.selected[id], lastGood: state?.lastGood[id], trial: state?.trial ?? null,
      sibling: result.sibling, savedSibling: state?.selected[SIBLING], lastGoodSibling: state?.lastGood[SIBLING],
      stored: await names(join(root, 'store', id)),
      stages: await names(join(root, '.staging')),
      stateTemps: (await names(root)).filter(name => name.startsWith('.state-')),
      builds: (await names(join(root, 'runtime'))).filter(name => name.startsWith('.building-')),
      notices: [...result.notices, ...await catalogNotice(restarted, join(folder, 'empty'))],
    }, {
      selected: expected, savedSelection: expected, lastGood: expected, trial: null,
      sibling, savedSibling: sibling, lastGoodSibling: sibling,
      stored: expectedStored, stages: [], stateTemps: [], builds: [],
      notices: checkpoint === 'after state' && operation !== 'remove' ? [] :
        operation === 'restart' ? ['base fallback'] : ['中断したパックの操作から復旧しました'],
    });
    if (operation === 'rollback' && ['building', 'trial'].includes(checkpoint)) {
      const installed = (await restarted.status()).installed.find(item => item.id === id);
      assert.equal(installed.previousVersion, OLD);
      await restarted.rollback(id, version, OLD);
      assert.equal((await start(await createPaidPluginRuntime(options), base)).loaded, OLD);
    }
    return {operation, checkpoint, peakBytes};
  } catch (error) {
    throw new Error(`${operation}/${checkpoint}: ${error.message}`, {cause: error});
  } finally { await rm(folder, {recursive: true, force: true}); }
}
