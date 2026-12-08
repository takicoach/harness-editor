/**
 * AI の道具（Claude Code・Codex）を入れる管理フォルダの形。
 *
 *   <管理フォルダ>/<道具>/<版>/node_modules/.bin/<実行ファイル>
 *   <管理フォルダ>/<道具>/current.json   … 今使う版（起動の確かめに通った版）と 1 つ前の版
 *   <管理フォルダ>/node_modules/.bin/claude … 旧: 道具をまたいだ共用の置き場（今の利用者の Claude Code）
 *
 * 道具ごと・版ごとに分けるのは、2 つの導入を同時に走らせてもぶつからないようにするためと、
 * 入れた版が起動の確かめに落ちた時に、今の版へ触らずにその版のフォルダだけを消せるようにするため。
 * 管理フォルダの外は書かない・消さない（版の名前は決まった形だけを受け、リンクはたどらない）。
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, isAbsolute } from 'node:path';
import type { AiToolId } from '../shared/aiToolId';

/** 管理フォルダ。Mac のアプリは HARNESS_MANAGED_AI_DIR（アプリの外。アプリを入れ替えても消えない）、ブラウザ版は <エディタ>/.claude-runtime。 */
export function managedRuntimeDir(editorDir: string): string {
  return process.env.HARNESS_MANAGED_AI_DIR || join(editorDir, '.claude-runtime');
}

/** 版の名前の形。フォルダの名前にそのまま使うので、区切り（/ \）や空白を通さない。 */
const VERSION_NAME = /^\d+\.\d+\.\d+[0-9A-Za-z.+-]*$/;

/** 版の名前として受けてよいか。`..` は正規表現の文字の並びでは通ってしまうので別に断る。 */
export function isValidVersionName(version: string): boolean {
  return VERSION_NAME.test(version) && !version.includes('..');
}

function assertVersionName(version: string): void {
  if (!isValidVersionName(version)) throw new Error(`版の名前として受け付けられません: ${JSON.stringify(version)}`);
}

export function managedToolRoot(editorDir: string, toolId: AiToolId): string {
  return join(managedRuntimeDir(editorDir), toolId);
}

export function managedVersionDir(editorDir: string, toolId: AiToolId, version: string): string {
  assertVersionName(version);
  return join(managedToolRoot(editorDir, toolId), version);
}

/** npm install --prefix <dir> が作る実行ファイルの場所。Windows の npm は .cmd のシムを置く。 */
export function managedBin(dir: string, binName: string, platform: NodeJS.Platform = process.platform): string {
  return join(dir, 'node_modules', '.bin', platform === 'win32' ? `${binName}.cmd` : binName);
}

/** 旧: 共用の置き場。ここに入っている Claude Code は、入れ直さなくても見つかり続ける（今の利用者を壊さない）。 */
export function legacyManagedBin(editorDir: string, binName: string, platform: NodeJS.Platform = process.platform): string {
  return managedBin(managedRuntimeDir(editorDir), binName, platform);
}

export interface CurrentVersion {
  version: string;
  /** 1 つ前に確かめが通った版。片付けで残す。 */
  previous: string | null;
  verifiedAt: string;
}

const CURRENT_FILE = 'current.json';

/** 今の版。無い・壊れている・形が違う時は null（投げない: 道具を探す処理の途中で読むため）。 */
export function readCurrent(editorDir: string, toolId: AiToolId): CurrentVersion | null {
  let value: unknown;
  try { value = JSON.parse(readFileSync(join(managedToolRoot(editorDir, toolId), CURRENT_FILE), 'utf8')); }
  catch { return null; }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { version, previous, verifiedAt } = value as Record<string, unknown>;
  if (typeof version !== 'string' || !isValidVersionName(version)) return null;
  if (previous !== null && (typeof previous !== 'string' || !isValidVersionName(previous))) return null;
  if (typeof verifiedAt !== 'string') return null;
  return { version, previous, verifiedAt };
}

/**
 * 今の版を書く。今の版は previous へ送る（同じ版を書き直す時は previous を変えない）。
 * 一時ファイルに書いてから名前を変える: 書いている途中で落ちても、current.json が半端な中身にならない。
 */
export function writeCurrent(editorDir: string, toolId: AiToolId, version: string, now: Date = new Date()): void {
  assertVersionName(version);
  const root = managedToolRoot(editorDir, toolId);
  mkdirSync(root, { recursive: true });
  const existing = readCurrent(editorDir, toolId);
  const previous = existing === null ? null : existing.version === version ? existing.previous : existing.version;
  const next: CurrentVersion = { version, previous, verifiedAt: now.toISOString() };
  const temporary = join(root, `.${CURRENT_FILE}.${process.pid}.${Date.now()}.tmp`);
  writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`);
  try { renameSync(temporary, join(root, CURRENT_FILE)); }
  catch (error) { rmSync(temporary, { force: true }); throw error; }
}

const UPDATE_CHECK_FILE = 'update-check.json';

/**
 * 前に更新を確かめた時刻（1 日 1 回の見張り `setup/autoUpdate.ts` が読む）。
 * 無い・壊れている・形が違う時は null（＝まだ確かめていない扱い。投げると見張りが止まるため）。
 */
export function readUpdateCheck(editorDir: string, toolId: AiToolId): Date | null {
  let value: unknown;
  try { value = JSON.parse(readFileSync(join(managedToolRoot(editorDir, toolId), UPDATE_CHECK_FILE), 'utf8')); }
  catch { return null; }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { checkedAt } = value as Record<string, unknown>;
  if (typeof checkedAt !== 'string') return null;
  const at = new Date(checkedAt);
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * 更新を確かめた時刻を書く。current.json と同じく一時ファイル → 名前を変える（半端な中身を残さない）。
 * 道具のフォルダがリンクなら書かない: 外を指しているかもしれず、管理フォルダの外は書かない決まりのため。
 */
export function writeUpdateCheck(editorDir: string, toolId: AiToolId, at: Date): void {
  const root = managedToolRoot(editorDir, toolId);
  mkdirSync(root, { recursive: true });
  const stat = lstatSync(root);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`管理フォルダがリンクか、フォルダではありません: ${root}`);
  const temporary = join(root, `.${UPDATE_CHECK_FILE}.${process.pid}.${Date.now()}.tmp`);
  writeFileSync(temporary, `${JSON.stringify({ checkedAt: at.toISOString() })}\n`);
  try { renameSync(temporary, join(root, UPDATE_CHECK_FILE)); }
  catch (error) { rmSync(temporary, { force: true }); throw error; }
}

/**
 * 道具のフォルダの中の、版のフォルダを消す。消す前に、
 * - 道具のフォルダ自体がリンクでない事（リンクなら外を指しているかもしれない）
 * - 正規化したパスが道具のフォルダの直下にある事
 * - 消す物がリンクでない実物のフォルダである事
 * を確かめる。無ければ何もしない。
 */
function removeInsideToolRoot(root: string, version: string): boolean {
  assertVersionName(version);
  let rootStat;
  try { rootStat = lstatSync(root); } catch { return false; }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error(`管理フォルダがリンクか、フォルダではありません: ${root}`);
  const target = resolve(root, version);
  const rel = relative(resolve(root), target);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel) || rel.includes('/') || rel.includes('\\')) {
    throw new Error(`管理フォルダの外は消しません: ${target}`);
  }
  let stat;
  try { stat = lstatSync(target); } catch { return false; }
  if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
  rmSync(target, { recursive: true, force: true });
  return true;
}

/**
 * 同じ版の入れ直し用の置き場（道具のフォルダの直下の `.repair-<版>`）と、入れ替えで退けた前の中身（`.replaced-<版>`）。
 * 版の名前の形ではないので、片付け（pruneVersions）は触らない。消すのは下の関数だけ。
 */
export function repairStagingDir(editorDir: string, toolId: AiToolId, version: string): string {
  assertVersionName(version);
  return join(managedToolRoot(editorDir, toolId), `.repair-${version}`);
}
function replacedDir(editorDir: string, toolId: AiToolId, version: string): string {
  assertVersionName(version);
  return join(managedToolRoot(editorDir, toolId), `.replaced-${version}`);
}
/** 道具のフォルダの直下の、リンクでない実物のフォルダだけを消す（removeInsideToolRoot と同じ確かめ。名前はこのファイルが作った物だけ）。 */
function removeOwnDir(root: string, target: string): void {
  let rootStat;
  try { rootStat = lstatSync(root); } catch { return; }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error(`管理フォルダがリンクか、フォルダではありません: ${root}`);
  const rel = relative(resolve(root), resolve(target));
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel) || rel.includes('/') || rel.includes('\\')) throw new Error(`管理フォルダの外は消しません: ${target}`);
  let stat;
  try { stat = lstatSync(target); } catch { return; }
  if (stat.isSymbolicLink() || !stat.isDirectory()) return;
  rmSync(target, { recursive: true, force: true });
}
/** 入れ直し用の置き場と、前の入れ替えが残した退けた中身を消す（入れ直しの前・失敗した後）。 */
export function removeRepairStaging(editorDir: string, toolId: AiToolId, version: string): void {
  const root = managedToolRoot(editorDir, toolId);
  removeOwnDir(root, repairStagingDir(editorDir, toolId, version));
  // 版のフォルダが在る時だけ、退けた中身を消す（入れ替えの途中で止まり、版のフォルダが無い時は、退けた中身が唯一の使える物）。
  if (existsSync(managedVersionDir(editorDir, toolId, version))) removeOwnDir(root, replacedDir(editorDir, toolId, version));
}
/**
 * 入れ直し用の置き場の中身を、版のフォルダと入れ替える（前の中身は退けておく）。返り値で、元へ戻す・退けた中身を消す。
 * 2 回目の名前の付け替えに失敗したら、退けた中身をすぐ元の名前へ戻して投げる。
 */
export function swapInRepairedVersion(editorDir: string, toolId: AiToolId, version: string): { rollback(): void; discardOld(): void } {
  const root = managedToolRoot(editorDir, toolId), dir = managedVersionDir(editorDir, toolId, version);
  const staging = repairStagingDir(editorDir, toolId, version), old = replacedDir(editorDir, toolId, version);
  const folder = (path: string, missingOk = false): boolean => {
    let stat;
    try { stat = lstatSync(path); } catch (error) { if (missingOk && (error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`管理フォルダがリンクか、フォルダではありません: ${path}`);
    return true;
  };
  folder(root); folder(staging);
  // 版のフォルダが無い時（手で消した・前の入れ替えの途中で止まった）は、置き場をそのまま版のフォルダにする。
  // 退けた中身が残っていれば、通るまで触らない（唯一残った前の中身）。
  if (!folder(dir, true)) {
    renameSync(staging, dir);
    return { rollback() { removeOwnDir(root, dir); }, discardOld() { removeOwnDir(root, old); } };
  }
  removeOwnDir(root, old);
  renameSync(dir, old);
  try { renameSync(staging, dir); }
  catch (error) { renameSync(old, dir); throw error; }
  return {
    rollback() { removeOwnDir(root, dir); renameSync(old, dir); },
    discardOld() { removeOwnDir(root, old); },
  };
}

/** 版のフォルダを 1 つ消す（起動の確かめに落ちた版を戻す時）。 */
export function removeVersionDir(editorDir: string, toolId: AiToolId, version: string): void {
  removeInsideToolRoot(managedToolRoot(editorDir, toolId), version);
}

/**
 * 今の版と previous 以外の版のフォルダを消し、消した版を返す（1 つ 250〜300 MB あるため）。
 * 今の版が分からない時は何も消さない。版の名前でないフォルダ・リンクには触らない。
 */
export function pruneVersions(editorDir: string, toolId: AiToolId): string[] {
  const current = readCurrent(editorDir, toolId);
  if (current === null) return [];
  const root = managedToolRoot(editorDir, toolId);
  let names: string[];
  try { names = readdirSync(root); } catch { return []; }
  const keep = new Set([current.version, current.previous].filter((v): v is string => v !== null));
  const removed: string[] = [];
  for (const name of names) {
    if (!isValidVersionName(name) || keep.has(name)) continue;
    if (removeInsideToolRoot(root, name)) removed.push(name);
  }
  return removed;
}
