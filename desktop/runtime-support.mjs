import {chmod, cp, mkdir, mkdtemp, rm} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join, relative} from 'node:path';

/** Source-only staging shared by the desktop build and package-boundary tests. */
export async function stageEditorSources(repo, runtime) {
  await mkdir(runtime, {recursive:true});
  for (const entry of ['src','public','project-template','index.html','native-render.html','tsconfig.json','LICENSE','THIRD_PARTY_NOTICES.md']) {
    await cp(join(repo,entry),join(runtime,entry),{recursive:true,filter:source=>{
      const path=relative(repo,source);
      return !/(^|\/)(__fixtures__|node_modules)(\/|$)|\.(test|spec)\.[^/]+$/.test(path);
    }});
  }
}

/** Both transcription entry points resolve this file relative to runtime/src/server. */
export async function stageTranscriptionScript(repo, runtime) {
  const scripts = join(runtime, 'scripts');
  await mkdir(scripts, {recursive: true});
  await cp(join(repo, 'scripts', 'transcribe.py'), join(scripts, 'transcribe.py'));
}

const NODE_PLATFORMS = 'aix|android|darwin|freebsd|linux|openbsd|sunos|win32';
const PREBUILD_DIR = new RegExp(`(?:^|/)node_modules/(?:@[^/]+/)?[^/]+/prebuilds/(${NODE_PLATFORMS})-([^/]+)(?:/|$)`);
const CONPTY_ROOT = /(?:^|\/)node_modules\/node-pty\/third_party(?:\/|$)/;
const CONPTY_CPU_DIR = /(?:^|\/)node_modules\/node-pty\/third_party\/conpty\/[^/]+\/win10-([^/]+)(?:\/|$)/;
/**
 * 組み立て先（target の OS・CPU）では使われない部品なら true。runtime からアプリへ写す時に外す（runtime 自体は消さない）。
 * - パッケージの prebuilds/<OS>-<CPU>/（node-pty の Windows 用 約 58 MB など）は、組み立て先に合う物だけ残す。
 *   両用の名前（prebuildify の darwin-x64+arm64 など）は、OS が合い CPU の並びに組み立て先を含めば残す
 * - node-pty の third_party/conpty は Windows の端末部品。Windows 以外では外し、Windows では CPU の合う物だけ残す
 */
export function foreignPlatformPath(relativePath, target) {
  const path = String(relativePath).replaceAll('\\', '/');
  const prebuild = PREBUILD_DIR.exec(path);
  if (prebuild && (prebuild[1] !== target.platform || !prebuild[2].split('+').includes(target.arch))) return true;
  if (CONPTY_ROOT.test(path)) {
    if (target.platform !== 'win32') return true;
    const cpu = CONPTY_CPU_DIR.exec(path);
    if (cpu && cpu[1] !== target.arch) return true;
  }
  return false;
}

/** サムネの人物の切り抜き（計画 2）のソース。src/server/thumbnail/cutoutTool.ts の CUTOUT_SOURCE と同じファイル。 */
export const CUTOUT_SOURCE = 'src/server/thumbnail/cutout/harness-cutout.swift';
/**
 * 切り抜きの実行ファイルを arm64 と x86_64 の 1 本に組み立てて output に置き、ad-hoc 署名する。
 * アプリは Apple Silicon 専用なので、この Mac で --check が通ることだけを確かめる（x86_64 は組み立てるだけ）。
 */
export async function buildCutoutTool(repo, output) {
  const work = await mkdtemp(join(tmpdir(), 'harness-cutout-build-'));
  const run = (bin, args) => {
    const result = spawnSync(bin, args, {encoding: 'utf8'});
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${bin} ${args.join(' ')} が失敗しました（${result.status}）\n${result.stderr}`);
    return result.stdout;
  };
  try {
    for (const arch of ['arm64', 'x86_64'])
      run('/usr/bin/xcrun', ['swiftc', '-O', '-swift-version', '5', '-target', `${arch}-apple-macos14`, '-o', join(work, arch), join(repo, CUTOUT_SOURCE)]);
    run('/usr/bin/lipo', ['-create', '-output', output, join(work, 'arm64'), join(work, 'x86_64')]);
    await chmod(output, 0o755);
    run('/usr/bin/codesign', ['--force', '--sign', '-', output]);
    const archs = run('/usr/bin/lipo', ['-archs', output]).trim().split(/\s+/).sort();
    if (archs.join(' ') !== 'arm64 x86_64') throw new Error(`切り抜きの実行ファイルの CPU が足りません（${archs.join(' ')}）`);
    const check = JSON.parse(run(output, ['--check']).trim());
    if (check.ok !== true) throw new Error('切り抜きの実行ファイルが動きません');
    return {archs};
  } finally {
    await rm(work, {recursive: true, force: true});
  }
}
