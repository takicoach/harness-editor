import { lstatSync, realpathSync, statSync } from 'node:fs';
import { readdir, realpath as realpathAsync, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path';
import { HttpError } from './http';
import { UnresponsiveFileError, unresponsiveReadMessage, volumeStalled, watchedFs } from './sequence/fsWatch';
import { VIDEO_EXTENSIONS } from '../shared/videoExtensions';
import { CREATE_MEDIA_EXTENSIONS } from '../shared/createMedia';
/** 「フォルダから選ぶ」（media=all）の拡張子。作成で受け付ける集合と同じ正本を使う（設計 M5）。 */
export const BROWSE_MEDIA_EXTENSIONS=CREATE_MEDIA_EXTENSIONS;

/**
 * 外付けストレージ等の動画を symlink で取り込むための「フォルダ走査」。
 *
 * ブラウザの file input は選んだファイルの絶対パスを渡さないため、サーバ側に
 * 限定的なファイラを持つ。任意のパスを列挙できる API にはせず、**起点（roots）配下だけ**を
 * 許可する。起点外への脱出は realpath 解決後の封じ込め判定で潰す。
 */

/** 走査の起点。UI の切り替えタブに 1:1 で対応する。 */
export interface BrowseRoot {
  key: string;
  label: string;
  path: string;
  /** The desktop supplies a canonical path. Never resolve this anchor to a new target. */
  userAdded?: true;
}

/** 1 フォルダあたりの返却上限。巨大フォルダで UI とサーバを詰まらせない。 */
export const MAX_BROWSE_ENTRIES = 2000;

/**
 * 走査の起点を解決する。
 *
 * 既定は macOS 想定（/Volumes ＝外付け、ホームの主要フォルダ）。SME_BROWSE_ROOTS で
 * 差し替えられる（区切りは OS の path.delimiter。Windows のドライブ文字と衝突する
 * `:` 固定にはしない）。存在しない起点は落とす（外付け未接続なら黙って消える）。
 */
export function browseRoots(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  exists: (p: string) => boolean = (p) => {
    try { return statSync(p).isDirectory(); } catch { return false; }
  },
): BrowseRoot[] {
  const override = env.SME_BROWSE_ROOTS?.trim();
  const candidates: BrowseRoot[] = override
    ? override.split(delimiter).filter((p) => p !== '').map((p) => ({
        key: p,
        label: basename(p) || p,
        path: resolve(p),
      }))
    : [
        { key: 'volumes', label: '外付け', path: '/Volumes' },
        { key: 'desktop', label: 'デスクトップ', path: join(home, 'Desktop') },
        { key: 'downloads', label: 'ダウンロード', path: join(home, 'Downloads') },
        { key: 'movies', label: 'ムービー', path: join(home, 'Movies') },
      ];
  let choices: unknown;
  try { choices = JSON.parse(env.HARNESS_DESKTOP_MEDIA_ROOTS ?? '[]'); } catch { choices = []; }
  const fixed = new Set(candidates.map(root => root.path));
  const project = env.HARNESS_PROJECT_ROOT && resolve(env.HARNESS_PROJECT_ROOT);
  const paths = Array.isArray(choices) ? [...new Set(choices)] : [];
  const extra: BrowseRoot[] = paths.flatMap(path => {
    if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path ||
      dirname(path) === path || isContained(resolve(home), path) || fixed.has(path) ||
      (project && (isContained(project, path) || isContained(path, project)))) return [];
    return [{key:`added:${path}`, label:basename(path), path, userAdded:true}];
  });
  // Keep added entries visible even when their disk is disconnected, so they can be removed.
  return [...candidates.filter(r => exists(r.path)), ...extra];
}

/** path がちょうど root か root 配下に収まるかを文字列で判定する。 */
function isContained(path: string, root: string): boolean {
  return path === root || path.startsWith(root + sep);
}

/**
 * OS 側の実パス解決（realpath(3)）。ディスク上の形（Unicode の正規化・大文字小文字）で返す。
 * Node の JS 版 realpathSync は渡された文字列の形を残すため、macOS（APFS は正規化・大小を区別しない）では
 * 同じファイルでも後で fs/promises の realpath（OS 側）と比べると一致しない。受付と準備の再確認を同じ形で揃えるため、こちらを既定にする。
 */
export const resolveRealPath = (p: string): string => realpathSync.native(p);

const outsideBrowseRoots = (path: string) => new HttpError(403, `この場所は選べません。「フォルダから選ぶ」で、表示中の場所を選ぶか、場所を足してください: ${path}`);
function browseFsError(error: unknown, path: string): HttpError {
  if (error instanceof UnresponsiveFileError) return new HttpError(503, unresponsiveReadMessage(path));
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'EACCES' || code === 'EPERM') {
    return new HttpError(403, `アクセスが許可されていません。macOS の「プライバシーとセキュリティ」でアクセスを許可してください: ${path}`, {reason:'browse-permission'});
  }
  return new HttpError(404, `見つかりません。フォルダやドライブの接続を確認してください: ${path}`);
}

/** フォルダ 1 階層の中身。 */
export interface BrowseListing {
  roots: BrowseRoot[];
  /** 表示中のフォルダ（realpath）。起点一覧を返す時は null。 */
  path: string | null;
  /** 一つ上のフォルダ。起点そのもの・起点一覧では null。 */
  parent: string | null;
  dirs: Array<{ name: string; path: string }>;
  files: Array<{ name: string; path: string; sizeBytes: number }>;
  /** MAX_BROWSE_ENTRIES で打ち切ったら true。 */
  truncated: boolean;
}

/** 一つ上のフォルダ。起点そのものなら null（起点の外へは上がれない）。 */
export function parentOf(dir: string, roots: BrowseRoot[], realpath: (p: string) => string = resolveRealPath): string | null {
  for (const root of roots) {
    try {
      if ((root.userAdded ? root.path : realpath(root.path)) === dir) return null;
    } catch {
      // 解決できない起点は無視
    }
  }
  const up = dirname(dir);
  return up === dir ? null : up;
}

/** 外付けの回転待ちより長く、利用者が固まったと感じる前に案内を返せる長さ。 */
const BROWSE_UNRESPONSIVE_MS = 5000;
type BrowseStat = { isDirectory(): boolean; isFile(): boolean; size: number };

/**
 * 起点内なら、実体の確認も待ち時間つきで行う。同期の realpath は応答しないドライブでサーバー全体を止める（2026-11-04 実測）。
 * 起点の外のパスにはこの段階では触れない。
 */
export async function assertPathResponds(
  path: string,
  roots: BrowseRoot[],
  deps: { realpath?: (p: string) => Promise<string>; limitMs?: number } = {},
): Promise<string | undefined> {
  if (!isAbsolute(path)) return;
  const target = resolve(path);
  if (!roots.some((root) => isContained(target, root.path))) return;
  const check = deps.realpath ?? ((p: string) => realpathAsync(p));
  try {
    return await watchedFs('realpath', target, () => check(target), { limitMs: deps.limitMs ?? BROWSE_UNRESPONSIVE_MS });
  } catch (error) {
    throw browseFsError(error, target);
  }
}

/**
 * 許可された起点と、その配下の実体だけを受け付ける。リンクを解決してから照合するため、
 * 起点の外に出られない。追加した起点は選択時の実パスを使い、別の場所を指すリンクに変わっても辿らない。
 */
export async function resolveBrowsablePath(path: string, roots: BrowseRoot[] = browseRoots()): Promise<string> {
  if (!isAbsolute(path)) throw new HttpError(400, `絶対パスを指定してください: ${path}`);
  const read = (target: string) => watchedFs('realpath', target, () => realpathAsync(target), {limitMs:BROWSE_UNRESPONSIVE_MS});
  let real: string;
  try { real = await assertPathResponds(path, roots) ?? await read(resolve(path)); }
  catch (error) { throw error instanceof HttpError ? error : browseFsError(error, path); }
  const fixed = roots.filter(root => !root.userAdded);
  if (roots.some(root => root.userAdded && isContained(real, root.path))) return real;
  const resolved = await Promise.allSettled(fixed.map(root => read(root.path)));
  if (resolved.some(root => root.status === 'fulfilled' && isContained(real, root.value))) return real;
  throw outsideBrowseRoots(path);
}

/**
 * フォルダの中身を返す。サブフォルダと動画ファイルのみ。
 * 隠しファイルは除外、個々の stat 失敗（権限・未マウント）はその項目だけ捨てる
 * （一覧全体を落とさない）。件数は MAX_BROWSE_ENTRIES で打ち切る。
 */
export async function listDirectory(
  dir: string,
  roots: BrowseRoot[] = browseRoots(),
  deps: {
    readdir?: (p: string) => string[] | Promise<string[]>;
    stat?: (p: string) => BrowseStat | Promise<BrowseStat>;
    realpath?: (p: string) => string;
    extensions?: readonly string[];
    limitMs?: number;
  } = {},
): Promise<BrowseListing> {
  const read = deps.readdir ?? ((p: string) => readdir(p));
  const info = deps.stat ?? ((p: string) => stat(p));
  const realpath = deps.realpath ?? resolveRealPath;
  const limitMs = deps.limitMs ?? BROWSE_UNRESPONSIVE_MS;
  const added = roots.filter(root => root.userAdded && isContained(dir, root.path));

  let entries: string[];
  try {
    entries = await watchedFs('readdir', dir, async () => read(dir), { limitMs });
  } catch (error) {
    throw browseFsError(error, dir);
  }
  const dirs: BrowseListing['dirs'] = [];
  const files: BrowseListing['files'] = [];
  let truncated = false;
  for (const name of entries) {
    if (name.startsWith('.')) continue;
    if (dirs.length + files.length >= MAX_BROWSE_ENTRIES) {
      truncated = true;
      break;
    }
    const full = join(dir, name);
    let st: BrowseStat;
    try {
      if (volumeStalled(full, limitMs)) continue;
      let target = full;
      if (added.length) {
        const real = await watchedFs('realpath', full, () => realpathAsync(full), {limitMs});
        if (!added.some(root => isContained(real, root.path))) continue;
        target = real;
      }
      st = await watchedFs('stat', target, async () => info(target), { limitMs });
    } catch {
      continue; // 切れたリンク・権限なし・未マウント・応答しないドライブは飛ばす
    }
    if (st.isDirectory()) {
      dirs.push({ name, path: full });
    } else if (st.isFile() && (deps.extensions??VIDEO_EXTENSIONS).includes(extname(name).toLowerCase())) {
      files.push({ name, path: full, sizeBytes: st.size });
    }
  }
  const collator = new Intl.Collator('ja');
  dirs.sort((a, b) => collator.compare(a.name, b.name));
  files.sort((a, b) => collator.compare(a.name, b.name));
  return { roots, path: dir, parent: parentOf(dir, roots, realpath), dirs, files, truncated };
}

/**
 * この環境でシンボリックリンクを作れるかの事前診断。
 * Windows（Developer Mode 無効）や一部のファイルシステムでは作れないため、
 * 取り込み前に判定して理由を返す。
 */
export function canCreateSymlink(
  probe: () => void,
): { ok: true } | { ok: false; message: string } {
  try {
    probe();
    return { ok: true };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      message: `この環境ではリンクを作れませんでした（${detail}）。「パソコンから選ぶ」でコピー取り込みしてください`,
    };
  }
}

/** 切れたリンクか（lstat では在るが stat が失敗する）を判定する。 */
export function isBrokenLink(
  path: string,
  deps: { lstat?: (p: string) => unknown; stat?: (p: string) => unknown } = {},
): boolean {
  const lstat = deps.lstat ?? ((p: string) => lstatSync(p));
  const stat = deps.stat ?? ((p: string) => statSync(p));
  try {
    lstat(path);
  } catch {
    return false; // そもそも何も無い＝「動画未配置」であってリンク切れではない
  }
  try {
    stat(path);
    return false;
  } catch {
    return true;
  }
}
