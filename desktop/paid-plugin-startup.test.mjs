import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import {probePaidPluginParts} from './paid-plugin-probes.mjs';
import {backendArgs, prepareLayeredBackendEnv, startWithPaidPlugins, waitForDesktopReady} from './paid-plugin-startup.mjs';

test('重ねた子プロセスも tsx のディスクを使わず、Vite の前回の写しを空にする', async t => {
  const root = await mkdtemp(join(tmpdir(), 'paid-backend-cache-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const temp = join(root, 'temp'), vite = join(root, 'vite'), source = join(root, 'parts.mts');
  await mkdir(temp);
  await mkdir(vite);
  await writeFile(join(vite, 'previous'), 'previous');
  await writeFile(source, 'enum Health { Ready }; if (Health.Ready !== 0) throw new Error("not ready");');
  const env = {...process.env, TMPDIR: temp, TMP: temp, TEMP: temp, TSX_DISABLE_CACHE: '', HARNESS_DESKTOP_CACHE: 'base'};
  await prepareLayeredBackendEnv(env, vite);
  assert.equal(env.HARNESS_DESKTOP_CACHE, vite);
  assert.equal(env.HARNESS_PAID_PLUGIN_PROBE, '1');
  assert.equal(env.HARNESS_PREBUILD_AT_LAUNCH, '1');
  assert.deepEqual((await readdir(root)).sort(), ['parts.mts', 'temp']);
  execFileSync(process.execPath, ['--import', 'tsx', source], {cwd: fileURLToPath(new URL('..', import.meta.url)), env});
  assert.deepEqual(await readdir(temp), []);
});

test('起動試験の窓だけに描画完了の通知を公開する', async () => {
  const preload = await readFile(new URL('./preload.cjs', import.meta.url), 'utf8');
  const sent = [];
  const bridge = argv => {
    let exposed;
    runInNewContext(preload, {process:{argv}, require: () => ({
      contextBridge:{exposeInMainWorld: (_name, value) => { exposed = value; }},
      webUtils:{getPathForFile: () => '/picked'}, ipcRenderer:{send: channel => sent.push(channel)},
    })});
    return exposed;
  };
  assert.equal(bridge(undefined).getPathForFile({}), '/picked');
  assert.equal(bridge([]).editorPainted, undefined);
  bridge(['--harness-plugin-startup']).editorPainted();
  assert.deepEqual(sent, ['harness-editor-painted']);
});

test('サーバー準備・部品・描画がそろった時だけ起動成功', async () => {
  const child = new EventEmitter();
  const ready = waitForDesktopReady(child, true, 1000);
  let completed = false;
  void ready.done.then(() => { completed = true; });
  child.emit('message', {type: 'ready', origin: 'http://127.0.0.1:12345'});
  assert.equal(await ready.origin, 'http://127.0.0.1:12345');
  ready.painted();
  await Promise.resolve();
  assert.equal(completed, false);
  child.emit('message', {type: 'paid-plugin-parts-ready'});
  await ready.done;
  assert.equal(completed, true);
});

test('白画面の期限とプロセスの早い終了を成功にしない', async () => {
  const child = new EventEmitter();
  const ready = waitForDesktopReady(child, true, 20);
  child.emit('message', {type: 'ready', origin: 'http://127.0.0.1:12345'});
  child.emit('message', {type: 'paid-plugin-parts-ready'});
  await assert.rejects(ready.done, /時間/);
  const early = waitForDesktopReady(child, true, 1000);
  child.emit('exit', 1);
  await assert.rejects(early.done, /終了/);
});

test('失敗時は異常の状態を戻し、終了とポート解放の後に素の本体を一度だけ起動する', async () => {
  const calls = [];
  const plan = {runtime: 'paid', stamp: 'trial'};
  const plugins = {plan: async () => plan, begin: async () => calls.push('trying'), healthy: async () => assert.fail('healthy'),
    recover: async () => calls.push('restore')};
  const options = {base: 'base', plugins, launch: async runtime => {
    calls.push(runtime); throw new Error('startup failure');
  }, stop: async () => { calls.push('exit', 'port released'); }, notify: () => calls.push('notify')};
  await assert.rejects(startWithPaidPlugins(options), /startup failure/);
  assert.deepEqual(calls, ['trying', 'paid', 'exit', 'port released', 'restore', 'base']);
});

test('署名検査で止まった場合は重ねた runtime を開始せず、通常起動して知らせる', async () => {
  const calls = [];
  const plugins = {plan: async () => { throw new Error('signature'); }, recover: async () => calls.push('restore')};
  await startWithPaidPlugins({base: 'base', plugins, launch: async runtime => calls.push(runtime),
    stop: async () => assert.fail('unstarted'), notify: () => calls.push('notice')});
  assert.deepEqual(calls, ['restore', 'base', 'notice']);
});

test('部品の検査は確認済みの機能を読み、書き起こしたテロップをモジュールとして評価する', async t => {
  const root = await mkdtemp(join(tmpdir(), 'paid-probe-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  await symlink(fileURLToPath(new URL('../node_modules', import.meta.url)), join(root, 'node_modules'));
  const folder = 'src/server/packs';
  await mkdir(join(root, folder), {recursive:true});
  await writeFile(join(root, folder, 'textStylePack.json'), '{"count":1}');
  await writeFile(join(root, folder, 'manifest.json'), '[{}]');
  const probes = [
    {id:'harness.pro', files:['src/server/proFeatures/startup.ts']},
    {id:'harness.telop', files:['textStylePack.json', 'manifest.json', 'Telop.tsx'].map(name => folder + '/' + name)},
  ];
  const calls = [];
  let code = 'import React from "react"; export function Telop() { return React.createElement("div"); } if (!React.createElement) throw new Error("React");';
  const load = async path => {
    calls.push(path);
    if (path.endsWith('/startup.ts')) return {ready:true};
    if (path.endsWith('/installedTextStylePack.ts')) return {parseInstalledTextStylePackInfo: data => data};
    if (path.endsWith('/components.ts')) return {compileSequenceComponent: async () => Buffer.from(code), SHARED_COMPONENT_MODULES: new Set(['react'])};
    assert.fail('unexpected module');
  };
  await probePaidPluginParts(root, probes, load);
  assert.equal(calls.length, 3);
  code = 'throw new Error("読めません"); export function Telop() {}';
  await assert.rejects(probePaidPluginParts(root, probes, load), /読めません/);
});

test('the compiled telop imports the frame runtime the caller names (the prebuilt bundle in a packaged runtime)', async t => {
  const root = await mkdtemp(join(tmpdir(), 'paid-probe-frame-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  await symlink(fileURLToPath(new URL('../node_modules', import.meta.url)), join(root, 'node_modules'));
  const folder = 'src/server/packs';
  await mkdir(join(root, folder), {recursive:true});
  await writeFile(join(root, folder, 'textStylePack.json'), '{"count":1}');
  await writeFile(join(root, folder, 'manifest.json'), '[{}]');
  const frameRuntime = join(root, 'frame-runtime.mjs');
  await writeFile(frameRuntime, 'export const marker = "prebuilt-frame-runtime"; globalThis.__probeFrameRuntime = marker;');
  const code = 'import {marker} from "@harness/frame-runtime"; export function Telop() { return marker; }';
  const load = async path => {
    if (path.endsWith('/installedTextStylePack.ts')) return {parseInstalledTextStylePackInfo: data => data};
    if (path.endsWith('/components.ts')) return {compileSequenceComponent: async () => Buffer.from(code), SHARED_COMPONENT_MODULES: new Set(['@harness/frame-runtime'])};
    assert.fail('unexpected module');
  };
  delete globalThis.__probeFrameRuntime;
  await probePaidPluginParts(root, [{id:'harness.telop', files:['textStylePack.json', 'manifest.json', 'Telop.tsx'].map(name => folder + '/' + name)}], load, {frameRuntime});
  assert.equal(globalThis.__probeFrameRuntime, 'prebuilt-frame-runtime');
});

test('a runtime with the prebuilt bundle starts with plain Node; without it (development) the Vite server under tsx', async t => {
  const runtime = await mkdtemp(join(tmpdir(), 'backend-args-'));
  t.after(() => rm(runtime, {recursive: true, force: true}));
  const source = ['--import', 'tsx', join(runtime, 'desktop', 'server.mjs')];
  assert.deepEqual(backendArgs(runtime, {packaged: true}), source);
  await mkdir(join(runtime, 'prebuilt', 'server'), {recursive: true});
  await writeFile(join(runtime, 'prebuilt', 'server', 'server.mjs'), '');
  assert.deepEqual(backendArgs(runtime, {packaged: true}), [join(runtime, 'desktop', 'server-prebuilt.mjs')]);
  // In development the runtime is the worktree: a leftover prebuilt/ must not start a stale bundle.
  assert.deepEqual(backendArgs(runtime, {packaged: false}), source);
  assert.deepEqual(backendArgs(runtime), source);
});
