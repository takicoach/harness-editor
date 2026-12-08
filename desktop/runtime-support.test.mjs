import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {release, tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {buildCutoutTool, foreignPlatformPath, stageTranscriptionScript} from './runtime-support.mjs';

test('packaged runtime resolves the transcription script from both server entry points', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'desktop-runtime-support-'));
  const source = join(scratch, 'source'), runtime = join(scratch, 'runtime');
  try {
    await mkdir(join(source, 'scripts'), {recursive: true});
    await mkdir(join(runtime, 'src/server/sequence'), {recursive: true});
    await writeFile(join(source, 'scripts/transcribe.py'), '# local test script\n');
    await stageTranscriptionScript(source, runtime);
    const apiPath = resolve(runtime, 'src/server', '..', '..', 'scripts', 'transcribe.py');
    const runnerPath = resolve(runtime, 'src/server/sequence', '../../../scripts/transcribe.py');
    assert.equal(apiPath, runnerPath);
    assert.equal(await readFile(apiPath, 'utf8'), '# local test script\n');
  } finally {
    await rm(scratch, {recursive: true, force: true});
  }
});

const canBuildCutout = process.platform === 'darwin' && Number.parseInt(release(), 10) >= 23
  && spawnSync('/usr/bin/xcode-select', ['-p'], {stdio: 'ignore'}).status === 0 && spawnSync('/usr/bin/xcrun', ['--find', 'swiftc'], {stdio: 'ignore'}).status === 0;
test('切り抜きの実行ファイルを arm64 と x86_64 の 1 本に組み立て、この Mac で --check が通る',
  {skip: canBuildCutout ? false : 'macOS 14 以上と swiftc が無いので飛ばす'}, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'desktop-cutout-'));
  try {
    const output = join(scratch, 'harness-cutout');
    const result = await buildCutoutTool(resolve(import.meta.dirname, '..'), output);
    assert.deepEqual(result.archs, ['arm64', 'x86_64']);
    const check = spawnSync(output, ['--check'], {encoding: 'utf8'});
    assert.equal(check.status, 0, check.stderr);
    assert.deepEqual(JSON.parse(check.stdout), {ok: true, version: 1});
  } finally {
    await rm(scratch, {recursive: true, force: true});
  }
});

test('組み立て先の OS・CPU に要らない端末部品（node-pty の他 OS 用）を外し、要る物は残す', () => {
  const mac = {platform: 'darwin', arch: 'arm64'};
  for (const path of [
    'node_modules/node-pty/prebuilds/win32-x64/pty.node',
    'node_modules/node-pty/prebuilds/win32-arm64',
    'node_modules/node-pty/prebuilds/darwin-x64/pty.node',
    'node_modules/node-pty/prebuilds/linux-x64/pty.node',
    'node_modules/node-pty/third_party',
    'node_modules/node-pty/third_party/conpty/1.23.251008001/win10-x64/conpty.dll',
    'node_modules/@scope/native/prebuilds/win32-x64/a.node',
    'node_modules/classic-level/prebuilds/linux-x64+arm64/node.napi.node',
  ]) assert.equal(foreignPlatformPath(path, mac), true, path);
  for (const path of [
    'node_modules/node-pty/prebuilds',
    'node_modules/node-pty/prebuilds/darwin-arm64/pty.node',
    'node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper',
    'node_modules/classic-level/prebuilds/darwin-x64+arm64/node.napi.node',
    'node_modules/node-pty/lib/windowsPtyAgent.js',
    'node_modules/node-pty/package.json',
    'src/server/ptySession.ts',
    'src/prebuilds/win32-x64/not-a-package.txt',
    'tools/chrome-for-testing/157/chrome-mac-arm64',
    '',
  ]) assert.equal(foreignPlatformPath(path, mac), false, path);
  // Windows 用の組み立ての時は、Windows の CPU に合う物と conpty を残す（消すのではなく、組み立ての時に外す）。
  const win = {platform: 'win32', arch: 'x64'};
  assert.equal(foreignPlatformPath('node_modules/node-pty/prebuilds/win32-x64/pty.node', win), false);
  assert.equal(foreignPlatformPath('node_modules/node-pty/third_party/conpty/1.23.251008001/win10-x64/conpty.dll', win), false);
  assert.equal(foreignPlatformPath('node_modules/node-pty/third_party/conpty/1.23.251008001/win10-arm64/conpty.dll', win), true);
  assert.equal(foreignPlatformPath('node_modules/node-pty/prebuilds/darwin-arm64/pty.node', win), true);
  assert.equal(foreignPlatformPath('node_modules\\node-pty\\prebuilds\\darwin-arm64\\pty.node', win), true);
});
