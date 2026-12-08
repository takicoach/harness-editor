/**
 * 人物の切り抜きの実行ファイル（cutout/harness-cutout.swift）を見つける・組み立てる・使えるかを判定する・動かす（計画 2）。
 * Mac アプリ: 組み立て済みの物を HARNESS_CUTOUT（main.cjs が runtime/tools/harness-cutout を渡す）で使い、組み立て直さない。
 * ソースから動かす時（start.command・開発中）: 初めて使う時に swiftc で組み立て、node_modules/.cache/harness-cutout/<ソースの指紋>/ に置く。
 * 使えない環境（Mac 以外・macOS 13 以前・swiftc が無い・組み立てや確認の失敗）は理由つきで返す。
 */
import { execFile, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { release } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// import.meta.url が file URL でない文脈（jsdom の画面試験が agent.ts 経由で読み込む時など）でも、読み込みを壊さない。その文脈では切り抜きを動かさないので空にする。
const hereFile = (relative: string): string => { try { return fileURLToPath(new URL(relative, import.meta.url)); } catch { return ''; } };
export const CUTOUT_SOURCE = hereFile('./cutout/harness-cutout.swift');
export const CUTOUT_CACHE = hereFile('../../../node_modules/.cache/harness-cutout/');
/** macOS 14 は Darwin 23。VNGenerateForegroundInstanceMaskRequest は macOS 14 から。 */
const DARWIN_MACOS_14 = 23;
const CHECK_TIMEOUT_MS = 10_000, BUILD_TIMEOUT_MS = 300_000, RUN_TIMEOUT_MS = 60_000;

export type CutoutUnavailableReason = 'not-mac' | 'old-macos' | 'no-compiler' | 'build-failed' | 'missing-tool' | 'check-failed';
const REASON_TEXT: Readonly<Record<CutoutUnavailableReason, string>> = {
  'not-mac': '切り抜きは Mac でだけ使えます',
  'old-macos': 'macOS 14 以降が必要です',
  'no-compiler': '切り抜きに使う Apple の開発用ツールが入っていません',
  'build-failed': '切り抜きの道具を準備できませんでした',
  'missing-tool': 'アプリに切り抜きの道具が入っていません。アプリを入れ直してください',
  'check-failed': '切り抜きの道具が動きませんでした',
};
export const cutoutUnavailableMessage = (reason: CutoutUnavailableReason): string => `この Mac では切り抜けません（${REASON_TEXT[reason]}）`;
export type CutoutUnavailable = { available: false; reason: CutoutUnavailableReason; message: string };
export type CutoutAvailability = { available: true; bin: string | null } | CutoutUnavailable;
export type CutoutReady = { available: true; bin: string } | CutoutUnavailable;
export interface CutoutBounds { x: number; y: number; width: number; height: number }
export type CutoutRunResult = { ok: true; people: number; width: number; height: number; bounds: CutoutBounds }
  | { ok: false; code: 'NO_PERSON' | 'BAD_INPUT' | 'FAILED'; message: string };
export interface ThumbnailCutoutTool {
  /** 速い判定（画面の照会・harness-editor thumbnail read）。組み立てはしない。 */
  availability(): CutoutAvailability;
  /** 使う直前。要れば組み立て、初回は --check で動くかを確かめる。 */
  ensure(signal?: AbortSignal): Promise<CutoutReady>;
  run(input: { bin: string; input: string; output: string; compare: string; signal: AbortSignal }): Promise<CutoutRunResult>;
}
export interface CutoutExecResult { code: number | null; stdout: string; stderr: string }
export interface CutoutToolDeps {
  platform: NodeJS.Platform; darwinRelease: string; env: NodeJS.ProcessEnv; arch: string;
  hasCompiler(): boolean; source: string; cacheDir: string;
  exec(file: string, args: readonly string[], options: { timeout: number; signal?: AbortSignal }): Promise<CutoutExecResult>;
}

const defaultExec: CutoutToolDeps['exec'] = (file, args, { timeout, signal }) => new Promise(done => {
  execFile(file, [...args], { timeout, signal, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
    const code = !error ? 0 : typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : null;
    done({ code, stdout: stdout ?? '', stderr: stderr || (error?.message ?? '') });
  });
});
/** /usr/bin/swiftc は開発用ツールが無いと導入の案内を画面に出すので呼ばない。先に xcode-select で入っているかを見る。 */
function defaultHasCompiler(): boolean {
  if (spawnSync('/usr/bin/xcode-select', ['-p'], { stdio: 'ignore', timeout: 5000 }).status !== 0) return false;
  return spawnSync('/usr/bin/xcrun', ['--find', 'swiftc'], { stdio: 'ignore', timeout: 10_000 }).status === 0;
}
const unavailable = (reason: CutoutUnavailableReason): CutoutUnavailable => ({ available: false, reason, message: cutoutUnavailableMessage(reason) });
function lastJson(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text.trim().split('\n').at(-1) ?? '');
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}
const executable = (file: string) => { try { accessSync(file, constants.X_OK); return true; } catch { return false; } };

export function createCutoutTool(overrides: Partial<CutoutToolDeps> = {}): ThumbnailCutoutTool {
  const deps: CutoutToolDeps = { platform: process.platform, darwinRelease: release(), env: process.env, arch: process.arch, hasCompiler: defaultHasCompiler,
    source: CUTOUT_SOURCE, cacheDir: CUTOUT_CACHE, exec: defaultExec, ...overrides };
  const target = `${deps.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macos14`;
  let compiler: boolean | undefined, cachedBin: string | undefined, failure: CutoutUnavailable | null = null, checked: string | null = null, pending: Promise<CutoutReady> | null = null;
  // ソースの中身と組み立て先の CPU で場所を分ける（中身が変われば別の場所に組み立て直す）。
  const cached = () => cachedBin ??= join(deps.cacheDir, createHash('sha256').update(readFileSync(deps.source)).update(`\n${target}`).digest('hex').slice(0, 16), 'harness-cutout');
  const availability = (): CutoutAvailability => {
    if (deps.platform !== 'darwin') return unavailable('not-mac');
    if (Number.parseInt(deps.darwinRelease, 10) < DARWIN_MACOS_14) return unavailable('old-macos');
    if (failure) return failure;
    const packaged = deps.env.HARNESS_CUTOUT?.trim();
    if (packaged) return executable(packaged) ? { available: true, bin: packaged } : unavailable('missing-tool');
    if (!existsSync(deps.source)) return unavailable('missing-tool');
    if (executable(cached())) return { available: true, bin: cached() };
    compiler ??= deps.hasCompiler();
    return compiler ? { available: true, bin: null } : unavailable('no-compiler');
  };
  const build = async (signal?: AbortSignal): Promise<string | null> => {
    const bin = cached(), temporary = `${bin}.${randomUUID()}.tmp`;
    mkdirSync(dirname(bin), { recursive: true });
    const result = await deps.exec('/usr/bin/xcrun', ['swiftc', '-O', '-swift-version', '5', '-target', target, '-o', temporary, deps.source], { timeout: BUILD_TIMEOUT_MS, signal });
    if (result.code !== 0 || !existsSync(temporary)) {
      rmSync(temporary, { force: true });
      console.error(`[cutout] 切り抜きの道具の組み立てに失敗しました: ${result.stderr.slice(-2000)}`);
      return null;
    }
    renameSync(temporary, bin);
    return bin;
  };
  const prepare = async (signal?: AbortSignal): Promise<CutoutReady> => {
    const state = availability();
    if (!state.available) return state;
    const bin = state.bin ?? await build(signal);
    if (bin === null) { if (!signal?.aborted) failure = unavailable('build-failed'); return unavailable('build-failed'); }
    if (checked !== bin) {
      const check = await deps.exec(bin, ['--check'], { timeout: CHECK_TIMEOUT_MS, signal });
      if (check.code !== 0 || lastJson(check.stdout)?.ok !== true) { if (!signal?.aborted) failure = unavailable('check-failed'); return unavailable('check-failed'); }
      checked = bin;
    }
    return { available: true, bin };
  };
  return {
    availability,
    // 同時に呼ばれても組み立ては 1 回（最初の呼び出しの結果を分け合う）。
    ensure(signal) { pending ??= prepare(signal).finally(() => { pending = null; }); return pending; },
    async run({ bin, input, output, compare, signal }) {
      const result = await deps.exec(bin, [input, output, compare], { timeout: RUN_TIMEOUT_MS, signal }), json = lastJson(result.stdout);
      const message = typeof json?.message === 'string' ? json.message : null;
      if (result.code === 2) return { ok: false, code: 'NO_PERSON', message: message ?? '人物が見つかりません' };
      if (result.code === 1) return { ok: false, code: 'BAD_INPUT', message: message ?? '画像を読めませんでした' };
      const bounds = (json?.bounds ?? null) as Partial<CutoutBounds> | null;
      const numbers = [json?.instances, json?.width, json?.height, bounds?.x, bounds?.y, bounds?.width, bounds?.height];
      if (result.code === 0 && json && json.ok === true && bounds && numbers.every(value => typeof value === 'number' && Number.isFinite(value)))
        return { ok: true, people: json.instances as number, width: json.width as number, height: json.height as number,
          bounds: { x: bounds.x!, y: bounds.y!, width: bounds.width!, height: bounds.height! } };
      return { ok: false, code: 'FAILED', message: message ?? `切り抜けませんでした（${(result.stderr.trim() || '返事を読めません').slice(-300)}）` };
    },
  };
}
export const thumbnailCutoutTool = createCutoutTool();
