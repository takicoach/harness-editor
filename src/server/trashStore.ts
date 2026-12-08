// src/server/trashStore.ts
import {
  closeSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync,
  renameSync, rmSync, statSync, symlinkSync, writeFileSync, type Stats,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { SequenceError } from '../core/sequence/errors';
import { HttpError } from './http';
import { isContained } from './projectRoot';
import { SaveLock } from './saveLock';

/**
 * ゴミ箱方式の削除（設計書 Phase 1 ④）。
 * - 素材: <project>/.trash/、プロジェクト: <root>/.trash/ に UUID tombstone として保持
 * - trash-manifest.json に元パス・種別・削除日時を記録（復元可能性の正本）
 * - 移動は renameSync（同一ボリューム内の原子的 rename。アップロード一時ファイルと同方式）
 * - symlink は削除対象外（外部実体の誤削除防止 — Codex レビュー P1 対応）
 */
export const TRASH_DIR = '.trash';
const MANIFEST = 'trash-manifest.json';
/** 記録の鍵（`.trash` の直下）。UUID の名前ではないので、孤児の掃除の対象にならない。 */
const MANIFEST_LOCK = 'trash-manifest.lock';
const TRASH_BUSY_MESSAGE = '別の操作がゴミ箱を書き換えています。少し待ってから、もう一度お試しください。';

/** manifest の読み取り上限（巨大ファイルによる DoS 防止）。 */
export const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;

export interface TrashEntry {
  /** UUID。tombstone ディレクトリ名。 */
  id: string;
  /** 'se' | 'image' | 'bgm' | 'video' | 'project' | 'asset'（新しい編集画面の素材の組）。 */
  kind: string;
  /** 表示名（元のベース名）。 */
  name: string;
  /** baseDir からの相対の元パス（復元先）。 */
  originalPath: string;
  /** ISO 8601 削除日時。 */
  deletedAt: string;
  /** 以下は kind 'asset' だけが持つ（{@link AssetTrashEntry}）。 */
  companions?: string[];
  assetId?: string;
  displayName?: string;
  mediaType?: string;
  link?: boolean;
}

/**
 * 新しい編集画面の素材の組（kind 'asset'）。本体（管理素材のファイル、またはリンク素材のリンク）と、
 * 同じフォルダにある付属ファイル（台帳）を 1 つの tombstone へ一緒に入れる。
 * 本体だけを動かすと台帳が残って素材の一覧が壊れ、本体だけを戻すと台帳を失うため、組で動かし組で戻す。
 */
export interface AssetTrashFields {
  /** 本体と一緒に入れた付属ファイル（台帳）の名前。本体と同じフォルダから来て、同じフォルダへ戻る。 */
  companions: string[];
  /** 文書での素材 ID（復元後に文書へ入れ直すため）。 */
  assetId: string;
  /** 一覧に出す名前（素材名）。 */
  displayName: string;
  /** 一覧に出す種類（'video' | 'image' | 'lut' | 'effect' | 'music' | 'audio'）。 */
  mediaType: string;
}
export type AssetTrashEntry = TrashEntry & AssetTrashFields & { kind: 'asset'; link: boolean };

export const ASSET_TRASH_KIND = 'asset';
const MEDIA_TYPES = ['video', 'image', 'lut', 'effect', 'music', 'audio'];
const ASSET_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** ファイル名 1 つ分（パス区切り・`.`・`..` を含まない）か。 */
function isPlainName(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value !== '.' && value !== '..' && basename(value) === value && !value.includes('\\');
}

export function isAssetTrashEntry(entry: TrashEntry): entry is AssetTrashEntry {
  return entry.kind === ASSET_TRASH_KIND;
}

/** kind 'asset' の追加項目の検証（isValidTrashEntry の一部）。 */
function isValidAssetFields(e: Record<string, unknown>): boolean {
  const companions = e['companions'];
  if (!Array.isArray(companions) || companions.length === 0 || companions.length > 4) return false;
  if (!companions.every(isPlainName) || new Set(companions).size !== companions.length || companions.includes(e['name'] as string)) return false;
  if (!isPlainName(e['name'])) return false;
  if (typeof e['assetId'] !== 'string' || !ASSET_ID_RE.test(e['assetId'])) return false;
  if (typeof e['displayName'] !== 'string' || e['displayName'] === '' || e['displayName'].length > 512) return false;
  if (typeof e['mediaType'] !== 'string' || !MEDIA_TYPES.includes(e['mediaType'])) return false;
  return typeof e['link'] === 'boolean';
}

interface TrashManifest {
  version: 1;
  entries: TrashEntry[];
}

function manifestPath(baseDir: string): string {
  return join(baseDir, TRASH_DIR, MANIFEST);
}

/** tombstone ディレクトリ名に使える id（randomUUID の形）だけを許す。 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * クライアントから来た entryId が tombstone 名として扱える形か。
 * 検証は manifest を引く前段で使う（他経路が UUID 判定を再実装しないための正本）。
 */
export function isTrashEntryId(value: string): boolean {
  return UUID_RE.test(value);
}

/**
 * manifest の 1 entry を検証する。manifest は .trash 配下の JSON で、
 * 手で編集される・別プロセスに書かれる・バックアップから戻される可能性がある。
 * その値をそのまま rmSync(recursive) / renameSync のパスに使うと baseDir 外を
 * 壊せてしまうため、読み込み時点で「安全に扱える形」だけを通す
 * （通らない entry は例外にせず一覧から落とす — 1 件の破損でゴミ箱全体を使えなくしない）。
 */
export function isValidTrashEntry(baseDir: string, value: unknown): value is TrashEntry {
  if (typeof value !== 'object' || value === null) return false;
  const e = value as Record<string, unknown>;
  if (typeof e['id'] !== 'string' || !UUID_RE.test(e['id'])) return false;
  if (typeof e['kind'] !== 'string' || e['kind'] === '') return false;
  // name は tombstone 直下のファイル名。パス区切りを含めば別階層へ書き出せてしまう。
  if (typeof e['name'] !== 'string' || e['name'] === '' || basename(e['name']) !== e['name']) {
    return false;
  }
  const orig = e['originalPath'];
  if (typeof orig !== 'string' || orig === '' || isAbsolute(orig)) return false;
  if (orig.split(/[\\/]/).includes('..')) return false;
  if (!isContained(resolve(baseDir, orig), resolve(baseDir))) return false;
  if (typeof e['deletedAt'] !== 'string' || Number.isNaN(Date.parse(e['deletedAt']))) return false;
  if (e['kind'] === ASSET_TRASH_KIND && !isValidAssetFields(e)) return false;
  return true;
}

/** 記録の読み取りの結果。ok の invalid は検証を通らなかった項目（生のまま）。 */
type ManifestRead =
  | { state: 'ok'; manifest: TrashManifest; invalid: unknown[] }
  | { state: 'unreadable'; cause: unknown }
  | { state: 'invalid' };
/**
 * manifest を読む。無い（ENOENT）だけを空の記録とする。読み取りの I/O の失敗は unreadable、通常のファイルでない・大きすぎる・
 * JSON / 形が不正は invalid。検証を通らない項目は invalid に生のまま分ける（書き換えで捨てない・孤児の掃除で実体を消さないため）。
 */
function readManifestState(baseDir: string): ManifestRead {
  const path = manifestPath(baseDir);
  let text: string;
  try {
    // FIFO・ディレクトリ・巨大ファイルを readFileSync に渡すと恒久ブロック / DoS になる。
    // 姉妹経路（projectSteps・scanProjects・materialUsage）と同じガードをここにも一貫適用する。
    const st = statSync(path);
    if (!st.isFile() || st.size > MAX_MANIFEST_BYTES) return { state: 'invalid' };
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'ok', manifest: { version: 1, entries: [] }, invalid: [] };
    return { state: 'unreadable', cause: error };
  }
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return { state: 'invalid' }; }
  if (typeof parsed !== 'object' || parsed === null || !Array.isArray((parsed as TrashManifest).entries)) return { state: 'invalid' };
  const entries: TrashEntry[] = [];
  const invalid: unknown[] = [];
  for (const e of (parsed as { entries: unknown[] }).entries) {
    if (isValidTrashEntry(baseDir, e)) entries.push(e);
    else invalid.push(e);
  }
  // 検証落ちは一覧に出ない（実体は .trash に残り、記録にも生のまま残す）。原因調査の手掛かりが
  // 何も無いと「削除したはずの素材がゴミ箱にも無い」の切り分けができないので件数を出す。
  // 正常時は鳴らさない（正常時に鳴る警告は本当の異常のとき無視される）。
  if (invalid.length > 0) {
    console.warn(`[sme] ゴミ箱の記録 ${invalid.length} 件を検証で除外しました（${manifestPath(baseDir)}）`);
  }
  return { state: 'ok', manifest: { version: 1, entries }, invalid };
}
/** 一覧（表示）用。読めない・不正なら空（エディタは落とさない。書き換える経路は readManifestForWrite が止める・退ける）。 */
function readManifest(baseDir: string): TrashManifest {
  return loadManifest(baseDir) ?? { version: 1, entries: [] };
}
/** manifest を読む。無ければ空、あるのに読めない（通常のファイルでない・大きすぎる・JSON / 形が不正・I/O の失敗）なら null。 */
function loadManifest(baseDir: string): TrashManifest | null {
  const read = readManifestState(baseDir);
  return read.state === 'ok' ? read.manifest : null;
}
/** 書き換えの前に読む記録。preserved は検証を通らなかった項目（書き戻す時に生のまま残す）。 */
interface ManifestForWrite { manifest: TrashManifest; preserved: unknown[] }
const MANIFEST_UNREADABLE_MESSAGE = 'ゴミ箱の記録を読み取れませんでした。ドライブの状態を確かめてから、もう一度やり直してください';
/** 退けた不正な記録の名前（`.trash` の直下）。1 つでも残る間は孤児の掃除をしない（sweepOrphanTombstones）。 */
const BROKEN_MANIFEST_RE = /^manifest\.broken-.+\.json$/;
/**
 * 記録を書き換える経路（移動・復元・完全削除。鍵の中）の読み取り。記録があるのに読めなければ（I/O の失敗）503 で止める
 * （空の記録とみなして書くと、記録が失われ、続く「空にする」の孤児の掃除が全部の実体を消す）。
 * 中身が不正（JSON・形・通常のファイルでない・大きすぎる）なら、版の目録と同じく `.trash/manifest.broken-<時刻>-<乱数>.json` へ
 * 退けて（消さない）空の記録から続ける。退けた記録に載る実体は、退けた記録が残る間は孤児の掃除で消さない。
 */
function readManifestForWrite(baseDir: string): ManifestForWrite {
  let read = readManifestState(baseDir);
  // 不正に見えたら、退ける前に 1 回読み直す（途中までしか読めなかった一時的な失敗で、正しい記録を退けない）。
  if (read.state === 'invalid') read = readManifestState(baseDir);
  if (read.state === 'unreadable') throw new HttpError(503, MANIFEST_UNREADABLE_MESSAGE, { cause: read.cause });
  if (read.state === 'invalid') {
    const stamp = new Date().toISOString().replace(/[-:.]/g, '');
    const aside = join(baseDir, TRASH_DIR, `manifest.broken-${stamp}-${randomUUID().slice(0, 8)}.json`);
    try { renameSync(manifestPath(baseDir), aside); }
    catch (error) { throw new HttpError(503, `${MANIFEST_UNREADABLE_MESSAGE}（壊れた記録を退けられませんでした）`, { cause: error }); }
    console.warn(`[sme] 壊れたゴミ箱の記録を退けて、空の記録から続けます: ${aside}`);
    return { manifest: { version: 1, entries: [] }, preserved: [] };
  }
  return { manifest: read.manifest, preserved: read.invalid };
}
/**
 * 完全削除の対象を決める一覧（削除日時降順）。記録があるのに読めなければ（I/O の失敗）空とせず 503。
 * 中身が不正なら空（書き換えの時に readManifestForWrite が退ける）。表示用は listTrash。
 */
export function listTrashForChange(baseDir: string): TrashEntry[] {
  const read = readManifestState(baseDir);
  if (read.state === 'unreadable') throw new HttpError(503, MANIFEST_UNREADABLE_MESSAGE, { cause: read.cause });
  return read.state === 'ok' ? [...read.manifest.entries].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt)) : [];
}
/** 検証を通らなかった項目の ID（UUID の形の物だけ。孤児の掃除が実体を消さないように残す）。 */
function preservedIds(preserved: readonly unknown[]): string[] {
  return preserved.flatMap((e) => {
    const id = typeof e === 'object' && e !== null ? (e as Record<string, unknown>)['id'] : undefined;
    return typeof id === 'string' && UUID_RE.test(id) ? [id] : [];
  });
}

/**
 * 契約: 記録を書き換える経路（移動・復元・完全削除）は、readManifestForWrite → 変更 → writeManifest を withTrashLock の中で行い、
 * 間に await を挟まない。同じプロセスの中は「読み書きの間に他のタスクへ制御が渡らない」ことで、別のプロセス（別のサーバー）とは
 * `.trash/trash-manifest.lock` の鍵で、「読んだ後に他者が書いた分」を後勝ちで消さない（消えた項目の実体は孤児として掃除される）。
 * 途中に await（fs/promises・fetch 等）を入れると、同じプロセスの他のハンドラが鍵に当たって 409 になる。
 * preserved（検証を通らなかった項目）は生のまま書き戻す（新しい版のアプリが書いた項目などを、書き換えのたびに失わない）。
 */
function writeManifest(baseDir: string, m: TrashManifest, preserved: readonly unknown[]): void {
  mkdirSync(join(baseDir, TRASH_DIR), { recursive: true });
  // 書き込み途中のクラッシュで manifest を壊さないよう tmp → rename（原子的）。
  // 一時の名前は書くたびに変える（鍵を持たない古い版のサーバーと同時に書いても、互いの書きかけを上書き・横取りしない）。
  const tmp = `${manifestPath(baseDir)}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify({ ...m, entries: [...m.entries, ...preserved] }, null, 2) + '\n', 'utf8');
    renameSync(tmp, manifestPath(baseDir));
  } catch (e) {
    // 書き込み（途中まで書けて投げた時も）・差し替えに失敗したら書きかけの .tmp を残さない
    // （名前が毎回違うので、残すと失敗のたびに溜まる）。
    try { rmSync(tmp, { force: true }); } catch { /* 消せなくても元の失敗を返す */ }
    throw e;
  }
}

/**
 * 記録を書き換える処理（読み → 変更 → 書き、移動は実体の rename と記録の書きまで）を、プロセスをまたぐ鍵の中で行う。
 * 鍵は既存の保存ロック（同期・待たない）。取れなければ待たずに 409。`.trash` が外を指すリンクなら鍵を作る前に断る。
 * create: `.trash` が無い時に作るか。作らない時（復元）は、記録も実体も無く書き換える物が無いので鍵を取らずに進める（404 になる）。
 *
 * 鍵の順序: この鍵は常に一番内側で取り、中でほかの鍵（完全削除の本体の保存の鍵 withSaveLockForPurge・参照台帳の鍵
 * withSequenceReferenceLock・保存ロック）を取らない。外側の鍵の中から呼ばれても（sequence/assetTrash.ts の完全削除・移動・戻す）、
 * 逆の順序で取る経路が無く、しかもこの鍵は待たずに 409 で返すので、行き詰まらない。
 */
function withTrashLock<T>(baseDir: string, create: boolean, run: () => T): T {
  const state = inspectTrashDir(baseDir);
  if (state === 'symlink') throw new HttpError(400, 'ゴミ箱がプロジェクトの外を指しているため操作できません');
  if (state === 'unreadable') throw new HttpError(503, TRASH_DIR_UNREADABLE_MESSAGE);
  if (state === 'missing' && !create) return run();
  mkdirSync(join(baseDir, TRASH_DIR), { recursive: true });
  const lock = new SaveLock(join(baseDir, TRASH_DIR, MANIFEST_LOCK), TRASH_BUSY_MESSAGE);
  let handle: ReturnType<SaveLock['acquire']>;
  try {
    handle = lock.acquire();
  } catch (error) {
    if (error instanceof SequenceError && error.code === 'REVISION_CONFLICT') throw new HttpError(409, TRASH_BUSY_MESSAGE, { cause: error });
    throw new HttpError(500, `ゴミ箱の記録を書き換えられませんでした（${(error as Error).message}）`, { cause: error });
  }
  try {
    return run();
  } finally {
    try { closeSync(handle.fd); } catch { /* 閉じ済み */ }
    lock.release(handle.nonce);
  }
}

/**
 * ゴミ箱一覧（削除日時降順）。listTrash と違い、記録があるのに読めない時は空にせず null を返す
 * （「ゴミ箱に無い」と決めつけると困る確かめ用。版に戻す・複製する前の素材の確かめなど）。
 */
export function listTrashIfReadable(baseDir: string): TrashEntry[] | null {
  // 検証を通らない行が 1 つでもあれば確かめられない（その行が捨てた素材を「ゴミ箱に無い」と取り違えない）。
  const read = readManifestState(baseDir);
  if (read.state !== 'ok' || read.invalid.length > 0) return null;
  return [...read.manifest.entries].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}

/** ゴミ箱一覧（削除日時降順）。 */
export function listTrash(baseDir: string): TrashEntry[] {
  return [...readManifest(baseDir).entries].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}

/** 封じ込め違反のメッセージに使う操作名。経路ごとに文言を分ける（再レビュー M-1）。 */
type ContainmentVerb = '削除' | '復元';

/**
 * 対象の親ディレクトリ（実体）が baseDir（実体）配下にあることを確かめる。
 * verb は利用者へ返す文言だけを切り替える（削除経路で「復元できません」と出さない）。
 */
function assertParentContained(
  baseDir: string,
  abs: string,
  relPath: string,
  verb: ContainmentVerb,
): void {
  let realParent: string;
  let realBase: string;
  try {
    realParent = realpathSync(dirname(abs));
    realBase = realpathSync(baseDir);
  } catch {
    throw new HttpError(400, `不正なパスです: ${relPath}`);
  }
  if (!isContained(realParent, realBase)) {
    throw new HttpError(400, `プロジェクトの外を指すパスは${verb}できません: ${relPath}`);
  }
}

/**
 * destDir の「実在する最上位の祖先」の実体が baseDir 配下かを確かめる（再レビュー M-2）。
 * 復元先が未作成のとき、封じ込め検査を mkdirSync より後ろに置くと「弾いたのに
 * 外部 symlink の先へ空ディレクトリが生えている」状態になる。realpath は実在する
 * パスにしか掛けられないので、実在する所まで遡って検査する
 * （その祖先が baseDir 配下なら、そこから下へ普通のディレクトリを作る限り外へは出ない）。
 */
function assertNewDirContained(baseDir: string, destDir: string, relPath: string): void {
  let cur = resolve(destDir);
  for (;;) {
    if (existsSync(cur)) break;
    const parent = dirname(cur);
    if (parent === cur) break; // ルートまで遡っても実在しない（通常は起きない）
    cur = parent;
  }
  let realCur: string;
  let realBase: string;
  try {
    realCur = realpathSync(cur);
    realBase = realpathSync(baseDir);
  } catch {
    throw new HttpError(400, `不正なパスです: ${relPath}`);
  }
  if (!isContained(realCur, realBase)) {
    throw new HttpError(400, `プロジェクトの外を指すパスは復元できません: ${relPath}`);
  }
}

/** baseDir/relPath を .trash/<uuid>/<basename> へ原子的 rename で移動する。 */
export function moveToTrash(baseDir: string, relPath: string, kind: string): TrashEntry {
  const abs = join(baseDir, relPath);
  let st;
  try {
    st = lstatSync(abs);
  } catch {
    throw new HttpError(404, `対象が見つかりません: ${relPath}`);
  }
  if (st.isSymbolicLink()) {
    throw new HttpError(400, 'リンク取り込みされた素材は削除できません（外部の実体を守るため）');
  }
  // 末端の lstat だけでは「親ディレクトリが symlink」を検出できない
  // （例: public/BGM が外部フォルダへの symlink なら public/BGM/x.mp3 は symlink ではない）。
  // 親の実体が baseDir 配下にあることを rename 前に確かめる（HTTP 層の
  // resolvePublicAsset と同じ realpath 封じ込めの二重防御）。
  assertParentContained(baseDir, abs, relPath, '削除');
  // 移動先（.trash）自体が外部への symlink だと、下の mkdirSync + renameSync が
  // **データをプロジェクト外へ持ち出す**。削除（emptyTrash）・掃除（sweep）と同じ
  // 入口ガードを移動経路にも通す（ガードの 3 経路目・Codex レビュー P1）。
  assertTrashDirNotSymlink(baseDir);
  // 実体の rename と記録の書きを同じ鍵の中で行う（記録の前の tombstone を、別のサーバーの掃除が孤児と見ない）。
  return withTrashLock(baseDir, true, () => {
    // 記録を先に読む（読めなければ実体を動かす前に止める）。
    const { manifest: m, preserved } = readManifestForWrite(baseDir);
    const id = randomUUID();
    const tombstone = join(baseDir, TRASH_DIR, id);
    mkdirSync(tombstone, { recursive: true });
    try {
      renameSync(abs, join(tombstone, basename(relPath)));
    } catch (e) {
      // rename が失敗（自分自身への移動・別ボリューム・権限）した場合、作りかけの
      // tombstone を残すとゴミ箱に空ディレクトリが溜まり続ける。作った分だけ巻き戻す。
      rmSync(tombstone, { recursive: true, force: true });
      throw new HttpError(500, `削除に失敗しました: ${relPath}（${(e as Error).message}）`);
    }
    const entry: TrashEntry = {
      id,
      kind,
      name: basename(relPath),
      originalPath: relPath,
      deletedAt: new Date().toISOString(),
    };
    m.entries.push(entry);
    try {
      writeManifest(baseDir, m, preserved);
    } catch (e) {
      // 逆側の部分失敗: 実体は移動済みなのに記録が残らない状態（＝ゴミ箱にも元の場所にも
      // 見えない素材）を作らない。rename を巻き戻してから失敗を返す。
      try {
        renameSync(join(tombstone, basename(relPath)), abs);
        rmSync(tombstone, { recursive: true, force: true });
      } catch {
        // 巻き戻し自体が失敗した場合は tombstone に実体が残る（ゴミ箱一覧には出ないが
        // ファイルは消えていない）。利用者に伝えるため下でエラーにする。
      }
      throw new HttpError(500, `削除の記録に失敗しました: ${relPath}（${(e as Error).message}）`);
    }
    return entry;
  });
}

/** 同名衝突時に name-2.ext, name-3.ext … を選ぶ（uploadMaterial の連番規則と同一）。 */
function uniqueRestoreName(dir: string, name: string): string {
  if (!presentAt(join(dir, name))) return name;
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 2; i < 1000; i++) {
    const candidate = `${stem}-${i}${ext}`;
    if (!presentAt(join(dir, candidate))) return candidate;
  }
  throw new HttpError(409, `同名ファイルが多すぎて復元できません: ${name}`);
}

/**
 * 復元先が symlink なら外す（実体ではなくリンクだけを消す）。
 * 外したときは**リンク先を返す** — 復元を巻き戻すとき同じリンクを張り直すため。
 * リンクでない・何も無い場合は null（既存ファイルは絶対に消さない — 連番で逃げる）。
 */
function removeLinkAtRestorePath(destDir: string, name: string): string | null {
  const dest = join(destDir, name);
  let target: string;
  try {
    if (!lstatSync(dest).isSymbolicLink()) return null;
    target = readlinkSync(dest);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; // 何も無い＝そのまま元の名前で戻せる
    throw unreadablePlace(dest, error);
  }
  rmSync(dest, { force: true });
  return target;
}

/** tombstone から元パスへ復元する。同名衝突は -2 連番、復元先ディレクトリ消失は再作成。 */
export function restoreFromTrash(baseDir: string, entryId: string): { restoredPath: string } {
  return withTrashLock(baseDir, false, () => restoreFromTrashLocked(baseDir, entryId));
}
function restoreFromTrashLocked(baseDir: string, entryId: string): { restoredPath: string } {
  const { manifest: m, preserved } = readManifestForWrite(baseDir);
  const entry = m.entries.find((e) => e.id === entryId);
  if (entry === undefined) throw new HttpError(404, `ゴミ箱に見つかりません: ${entryId}`);
  // 素材の組は本体と台帳を一緒に戻す専用の経路（restoreAssetBundleFromTrash）でだけ戻す。
  // ここで戻すと本体だけが戻って台帳を失い、素材として読めなくなる。
  if (isAssetTrashEntry(entry)) {
    throw new HttpError(409, 'この素材は編集画面の素材欄の「ゴミ箱」から戻してください');
  }
  const stored = join(baseDir, TRASH_DIR, entry.id, entry.name);
  if (!existsSync(stored)) throw new HttpError(404, `ゴミ箱の実体が見つかりません: ${entry.name}`);
  const destDirRel = dirname(entry.originalPath);
  const destDir = join(baseDir, destDirRel);
  // readManifest の検証を通った entry のみが手に入るはずだが、復元は「書き込み先を
  // 決める」操作なので、実際に mkdir/rename する直前にもう一度封じ込めを確かめる
  // （検証と使用の間に条件が変わらないことを、検証側の実装に依存せず担保する）。
  if (!isContained(resolve(destDir), resolve(baseDir))) {
    throw new HttpError(400, `復元先が不正です: ${entry.originalPath}`);
  }
  // 字面（resolve）の包含検査は「途中のディレクトリが外を指す symlink」を見抜けない。
  // 削除後に元の場所が symlink へすり替えられていると、rename が baseDir 外へ着地する。
  // realpath 検査を二段で掛ける（再レビュー M-2）:
  //   ① mkdir の前 — 実在する最上位の祖先で検査する。後段だけだと、弾く前に mkdirSync が
  //      外部 symlink の先へ空ディレクトリを作ってしまう（弾いたのに副作用が残る）。
  //   ② mkdir の後 — **削除側と同じヘルパー**で復元先そのものを検査する（破壊的な
  //      書き込み経路ごとに検査を再実装しない・再レビュー M-1）。①が通っても、その後に
  //      destDir 自身が symlink として実在していた場合はここで落ちる。
  assertNewDirContained(baseDir, destDir, entry.originalPath);
  mkdirSync(destDir, { recursive: true });
  assertParentContained(baseDir, join(baseDir, entry.originalPath), entry.originalPath, '復元');
  // 動画の復元先に symlink が居座っている＝リンク化のあとで元のコピーを戻す操作（I-2）。
  // 連番で逃げると main-2.mp4 になり videoConfig.ts と食い違って**リンク切れが直らない**。
  // symlink を外して元の名前で戻し、リンク記録も消して「コピー実体のプロジェクト」へ揃える。
  // 消すのはリンク（実体ではない）だけ。外付けの原本には触れない。
  const replacedLinkTarget =
    entry.kind === 'video' ? removeLinkAtRestorePath(destDir, entry.name) : null;
  const name = uniqueRestoreName(destDir, entry.name);
  const restoredAbs = join(destDir, name);
  renameSync(stored, restoredAbs);

  // **manifest を先にコミットする**（Codex レビュー P2）。tombstone の削除を先に済ませて
  // しまうと、その後の writeManifest が失敗したときに「実体は復元済みなのに manifest には
  // 古い entry が残る」状態が固定される。以後の復元試行は tombstone を見に行って
  // 「ゴミ箱の実体が見つかりません」となり、一覧から消すこともできず**恒久に壊れる**。
  // 記録を先に確定させ、失敗したら rename を巻き戻して「無かったこと」にする。
  try {
    writeManifest(baseDir, { ...m, entries: m.entries.filter((e) => e.id !== entryId) }, preserved);
  } catch (e) {
    try {
      renameSync(restoredAbs, stored);
      // 外したリンクも張り直す（巻き戻し後の状態を呼び出し前と同じにする）。
      if (replacedLinkTarget !== null) symlinkSync(replacedLinkTarget, join(destDir, entry.name));
    } catch {
      // 巻き戻し自体が失敗した場合は実体が復元先に残る（記録も残るので一覧には
      // 出たままになるが、ファイルは失われていない）。下のエラーで利用者へ伝える。
    }
    throw new HttpError(
      500,
      `復元の記録に失敗しました: ${entry.originalPath}（${(e as Error).message}）`,
    );
  }

  // ここから先は後片付け。記録は確定済みなので、失敗しても復元は成立している。
  // 残った tombstone は孤児として sweepOrphanTombstones（「空にする」）が回収する。
  if (replacedLinkTarget !== null) rmSync(join(baseDir, '.sme', 'videoLink.json'), { force: true });
  try {
    rmSync(join(baseDir, TRASH_DIR, entry.id), { recursive: true, force: true });
  } catch (e) {
    console.warn(`[sme] 復元後のゴミ箱の残骸を削除できませんでした: ${entry.id}`, e);
  }
  return { restoredPath: destDirRel === '.' ? name : join(destDirRel, name) };
}

const PLACE_UNREADABLE_MESSAGE = '戻し先の状態を読み取れませんでした。ドライブの状態を確かめてから、もう一度やり直してください';
const unreadablePlace = (path: string, cause: unknown) => new HttpError(503, `${PLACE_UNREADABLE_MESSAGE}（${path}）`, { cause });
/**
 * 書き込み先に何かあるか（リンクはたどらない）。無い（ENOENT）だけを false とし、ほかの読み取りの失敗は 503 で止める
 * （読めない物を「空いている」とみなして rename すると、在るファイルを上書きする）。
 */
function presentAt(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw unreadablePlace(path, error);
  }
}

/** lstat して種類を返す（無ければ null）。動かす前の確かめ用（null なら 404 で断る側）。 */
function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/**
 * 素材の組（本体＋台帳）を 1 つの tombstone へ移す。
 * - `link: true` なら本体はリンクでなければならず、**リンクそのもの**を動かす（リンク先の元ファイルには触れない）。
 * - `link: false` なら本体は通常のファイルでなければならない（リンクへ差し替わっていれば断る）。
 * - 付属ファイル（台帳）は本体と同じフォルダの通常のファイルでなければならない。
 * 途中で失敗したら、動かした分を元へ戻してから投げる（組の片方だけがゴミ箱にある状態を作らない）。
 * moveToTrash と同じく同期 API だけで組む（manifest の読み書きの間に他の処理を挟まない）。
 */
export function moveAssetBundleToTrash(
  baseDir: string,
  relPath: string,
  fields: AssetTrashFields,
  options: { link: boolean },
): AssetTrashEntry {
  const name = basename(relPath);
  const names = [name, ...fields.companions];
  if (!isPlainName(name) || !fields.companions.every(isPlainName) || new Set(names).size !== names.length) {
    throw new HttpError(400, `素材の組が不正です: ${relPath}`);
  }
  const srcDir = join(baseDir, dirname(relPath));
  for (const [index, item] of names.entries()) {
    const st = lstatOrNull(join(srcDir, item));
    if (st === null) throw new HttpError(404, `対象が見つかりません: ${join(dirname(relPath), item)}`);
    const ok = index === 0 && options.link ? st.isSymbolicLink() : st.isFile() && !st.isSymbolicLink();
    if (!ok) throw new HttpError(400, `素材の保存先が想定と違うため移せません: ${join(dirname(relPath), item)}`);
  }
  assertParentContained(baseDir, join(baseDir, relPath), relPath, '削除');
  assertTrashDirNotSymlink(baseDir);
  // 実体の rename と記録の書きを同じ鍵の中で行う（moveToTrash と同じ）。
  return withTrashLock(baseDir, true, () => {
    const { manifest: m, preserved } = readManifestForWrite(baseDir);
    const id = randomUUID();
    const tombstone = join(baseDir, TRASH_DIR, id);
    mkdirSync(tombstone, { recursive: true });
    const moved: string[] = [];
    const rollback = (): void => {
      for (const item of [...moved].reverse()) {
        try {
          renameSync(join(tombstone, item), join(srcDir, item));
        } catch {
          // 戻せなかった分は tombstone に残る（消えてはいない）。下のエラーで伝える。
        }
      }
      // 戻しきれなかった物が残っていれば tombstone は消さない（中身ごと消すと素材を失う）。
      try {
        if (readdirSync(tombstone).length === 0) rmSync(tombstone, { recursive: true, force: true });
      } catch {
        // 残骸は「空にする」の孤児回収が片付ける。
      }
    };
    try {
      for (const item of names) {
        renameSync(join(srcDir, item), join(tombstone, item));
        moved.push(item);
      }
    } catch (e) {
      rollback();
      throw new HttpError(500, `ゴミ箱へ移せませんでした: ${relPath}（${(e as Error).message}）`);
    }
    const entry: AssetTrashEntry = {
      id,
      kind: ASSET_TRASH_KIND,
      name,
      originalPath: relPath,
      deletedAt: new Date().toISOString(),
      companions: [...fields.companions],
      assetId: fields.assetId,
      displayName: fields.displayName,
      mediaType: fields.mediaType,
      link: options.link,
    };
    m.entries.push(entry);
    try {
      writeManifest(baseDir, m, preserved);
    } catch (e) {
      rollback();
      throw new HttpError(500, `ゴミ箱の記録に失敗しました: ${relPath}（${(e as Error).message}）`);
    }
    return entry;
  });
}

/**
 * 素材の組を元の場所へ戻す。
 * - 戻し先に組の名前が **全部** あれば（捨てた後に同じ中身をもう一度取り込んだ）、何も動かさず `reused: true` を返す。
 *   ゴミ箱の分の片付けは、呼び手が戻し先の台帳を読めると確かめてから emptyTrash で行う（連番で逃げない —
 *   管理素材・リンク素材の名前は中身の指紋なので、別名にすると台帳と食い違う）。
 * - 一部だけあれば 409（どちらを正とするか決められない）。何も動かさない。
 * - 何も無ければ組ごと戻し、記録を確定してから tombstone を消す（restoreFromTrash と同じ順序）。
 */
export function restoreAssetBundleFromTrash(baseDir: string, entryId: string): { restoredPath: string; reused: boolean } {
  return withTrashLock(baseDir, false, () => restoreAssetBundleFromTrashLocked(baseDir, entryId));
}
function restoreAssetBundleFromTrashLocked(baseDir: string, entryId: string): { restoredPath: string; reused: boolean } {
  const { manifest: m, preserved } = readManifestForWrite(baseDir);
  const entry = m.entries.find((e) => e.id === entryId);
  if (entry === undefined) throw new HttpError(404, `ゴミ箱に見つかりません: ${entryId}`);
  if (!isAssetTrashEntry(entry)) throw new HttpError(409, `この項目は素材の組ではありません: ${entry.name}`);
  const names = [entry.name, ...entry.companions];
  const tombstone = join(baseDir, TRASH_DIR, entry.id);
  for (const [index, item] of names.entries()) {
    const st = lstatOrNull(join(tombstone, item));
    const ok = st !== null && (index === 0 && entry.link ? st.isSymbolicLink() : st.isFile() && !st.isSymbolicLink());
    if (!ok) throw new HttpError(404, `ゴミ箱の実体が見つかりません: ${item}`);
  }
  const destDirRel = dirname(entry.originalPath);
  const destDir = join(baseDir, destDirRel);
  if (!isContained(resolve(destDir), resolve(baseDir))) {
    throw new HttpError(400, `復元先が不正です: ${entry.originalPath}`);
  }
  assertNewDirContained(baseDir, destDir, entry.originalPath);
  // 戻し先の有無は、無い（ENOENT）だけを無いとする（読めない物を無いとみなして rename すると、在る物を上書きする）。
  const present = names.filter((item) => presentAt(join(destDir, item)));
  if (present.length === names.length) return { restoredPath: entry.originalPath, reused: true };
  if (present.length > 0) {
    throw new HttpError(409, `戻し先に同じ素材の一部だけが残っているため戻せません: ${present.join('、')}`);
  }
  mkdirSync(destDir, { recursive: true });
  assertParentContained(baseDir, join(baseDir, entry.originalPath), entry.originalPath, '復元');
  const moved: string[] = [];
  const rollback = (): void => {
    for (const item of [...moved].reverse()) {
      try {
        renameSync(join(destDir, item), join(tombstone, item));
      } catch {
        // 戻せなかった分は復元先に残る（消えてはいない）。下のエラーで伝える。
      }
    }
  };
  try {
    for (const item of names) {
      renameSync(join(tombstone, item), join(destDir, item));
      moved.push(item);
    }
  } catch (e) {
    rollback();
    throw new HttpError(500, `復元に失敗しました: ${entry.originalPath}（${(e as Error).message}）`);
  }
  try {
    writeManifest(baseDir, { ...m, entries: m.entries.filter((e) => e.id !== entryId) }, preserved);
  } catch (e) {
    rollback();
    throw new HttpError(500, `復元の記録に失敗しました: ${entry.originalPath}（${(e as Error).message}）`);
  }
  try {
    rmSync(tombstone, { recursive: true, force: true });
  } catch (e) {
    console.warn(`[sme] 復元後のゴミ箱の残骸を削除できませんでした: ${entry.id}`, e);
  }
  return { restoredPath: entry.originalPath, reused: false };
}

/**
 * manifest から参照されていない tombstone ディレクトリを掃除する（孤児回収・再レビュー M-3）。
 * 孤児は manifest の保存失敗・手で編集された manifest で生まれ（検証落ちの項目は記録に生のまま残し、その実体は消さない）、
 * 一覧に出ないため利用者はどう操作しても消せずディスクを食い続ける。
 * 「空にする（全件）」だけの掃除に限定し、消すのは **UUID 形式の名前を持つディレクトリ**
 * のみ（第三者が .trash 直下へ置いたファイル・manifest 自体は触らない）。
 */
/**
 * `.trash` 自体が symlink でないことを確かめる。
 *
 * .trash が外部への symlink だと、その中身は baseDir 外の実体になる。tombstone は
 * 名前が UUID 形式というだけで recursive 削除するので、この検査を通さないと
 * **外部フォルダごと消える**。個々の tombstone の lstat は .trash 自身を見ていないため、
 * 破壊的な経路の入口で必ずここを通す（移動・削除・掃除の 3 経路）。
 *
 * 戻り値: `'ok'`（symlink でない）/ `'missing'`（.trash が無い）/ `'symlink'`（違反）/ `'unreadable'`（読めない。入口で 503）。
 */
function inspectTrashDir(baseDir: string): 'ok' | 'missing' | 'symlink' | 'unreadable' {
  try {
    return lstatSync(join(baseDir, TRASH_DIR)).isSymbolicLink() ? 'symlink' : 'ok';
  } catch (error) {
    // 無い（ENOENT）だけを無いとする。読めない時に無いとみなすと、リンクの検査を素通りして鍵を取らずに進む。
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable';
  }
}
const TRASH_DIR_UNREADABLE_MESSAGE = 'ゴミ箱のフォルダを読み取れませんでした。ドライブの状態を確かめてから、もう一度やり直してください';

/**
 * 破壊的経路の入口ガード。`.trash` が symlink なら拒否する。
 * `.trash` が無いのは正常（まだ何も捨てていない）なので通す。
 */
function assertTrashDirNotSymlink(baseDir: string): void {
  const state = inspectTrashDir(baseDir);
  if (state === 'symlink') {
    throw new HttpError(400, 'ゴミ箱がプロジェクトの外を指しているため操作できません');
  }
  if (state === 'unreadable') throw new HttpError(503, TRASH_DIR_UNREADABLE_MESSAGE);
}

/**
 * 一覧に無い tombstone を孤児として消してよい古さ。ゴミ箱への移動は「tombstone を作って実体を移す → manifest に記録する」の
 * 順なので、別のサーバー（別プロセス）が移している最中の tombstone は、manifest に載る前の一瞬だけ一覧に無い。
 * 移動と掃除は記録の鍵（withTrashLock）で囲んだが、鍵を持たない古い版のサーバーが同じ案件を開いていることがあるので、
 * 作られた（中身が移された）時刻から十分に経った物だけを孤児とみなす。
 * 応答の遅い外付けで移動が長引いても届かない長さにする。孤児は場所を食うだけなので、回収が遅れても害は無い。
 */
export const ORPHAN_TOMBSTONE_MIN_AGE_MS = 60 * 60_000;

/** keep: 記録に残した項目の ID（全件の空にするで残した素材の組）。その tombstone は孤児ではないので消さない。 */
function sweepOrphanTombstones(baseDir: string, keep: ReadonlySet<string> = new Set()): void {
  const dir = join(baseDir, TRASH_DIR);
  // 掃除は「空にする（全件）」のついでなので、違反や不在では黙って何もしない
  // （呼び出し元の emptyTrash が既に assertTrashDirNotSymlink を通している）。
  if (inspectTrashDir(baseDir) !== 'ok') return;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  // 退けた不正な記録が残る間は掃除しない（その記録に載っていた実体を、記録に無い孤児と取り違えて消さない。場所を食うだけ）。
  if (names.some((name) => BROKEN_MANIFEST_RE.test(name))) return;
  for (const name of names) {
    if (!UUID_RE.test(name) || keep.has(name)) continue;
    const target = join(dir, name);
    try {
      const stat = lstatSync(target);
      if (!stat.isDirectory()) continue; // symlink・ファイルは触らない
      // 新しい物は別のサーバーが移している最中かもしれない（manifest への記録の前）。古い物だけを孤児として消す。
      if (Date.now() - stat.mtimeMs < ORPHAN_TOMBSTONE_MIN_AGE_MS) continue;
      rmSync(target, { recursive: true, force: true });
    } catch (e) {
      // 1 件の失敗で「空にする」全体を落とさない。ただし黙って握り潰すと
      // 「空にしたのに減らない」の原因が何も残らないので警告だけ出す。
      console.warn(`[sme] ゴミ箱の残骸を削除できませんでした: ${target}`, e);
    }
  }
}

/**
 * 完全削除（entryId で 1 件、省略で全件）。全件の時に options.keep が真を返す項目は残し、残した数を left で返す
 * （旧経路の「空にする」が、編集画面の素材のゴミ箱の確かめを通らずに素材の組を消さないため）。
 * 全件の時に options.only を渡すと、その ID の項目だけを消し、ほかは残す（left には数えない）。呼び手が一覧を読んで確かめた
 * 後に、別のサーバーがゴミ箱へ移した項目（確かめていない項目）を消さないため。
 */
export function emptyTrash(baseDir: string, entryId?: string,
  options: { keep?: (entry: TrashEntry) => boolean; only?: ReadonlySet<string> } = {}): { removed: number; left?: number } {
  // 単件経路（entryId 指定）も全件経路と同じ入口ガードを通す。単件でも削除は
  // `.trash/<uuid>` の recursive rm なので、.trash が外部 symlink なら被害は同じ。
  assertTrashDirNotSymlink(baseDir);
  // 記録の読み直しから書きまでを鍵の中で行う（読んだ後に別のサーバーが移した項目を記録から消さない）。
  const { targets, remaining, kept, preserved } = withTrashLock(baseDir, entryId === undefined, () => commitEmptyTrash(baseDir, entryId, options));

  // ここから先は後片付けで、鍵の外で行う（大きな実体の削除の間、ほかの移動・復元を 409 で締め出さない）。鍵の外で安全な理由:
  // - 消す tombstone（targets）は確定した記録から既に外れているので、ほかの操作（復元・完全削除）はもう触らない。
  // - 孤児の掃除が残す物は、確定した記録に残る項目（remaining）と、1 時間より新しい tombstone。鍵を外した後に別の操作が
  //   作った tombstone（記録の前・後を問わず）は新しいので消さない。復元で記録から外れた項目の tombstone は、その復元が自分で消す。
  // 記録は確定済みなので、失敗しても「空にした」ことは成立している。消せなかった tombstone は孤児として次回の sweepOrphanTombstones が回収する。
  for (const e of targets) {
    try {
      rmSync(join(baseDir, TRASH_DIR, e.id), { recursive: true, force: true });
    } catch (err) {
      console.warn(`[sme] ゴミ箱の実体を削除できませんでした: ${e.id}`, err);
    }
  }
  // 検証を通らずに記録へ生のまま残した項目（preserved）の実体も孤児ではない。
  if (entryId === undefined) sweepOrphanTombstones(baseDir, new Set([...remaining.map((e) => e.id), ...preserved]));
  // removed は「一覧に出ていた件数」＝利用者が見ていた数。孤児は数に入れない
  // （見えていなかったものを足すと「2 件のはずが 3 件削除」と食い違う）。
  return options.keep ? { removed: targets.length, left: kept.length } : { removed: targets.length };
}
/** 完全削除の記録の書き換え（鍵の中）。消す項目・残る項目・keep で残した項目を返す。 */
function commitEmptyTrash(baseDir: string, entryId: string | undefined,
  options: { keep?: (entry: TrashEntry) => boolean; only?: ReadonlySet<string> }): { targets: TrashEntry[]; remaining: TrashEntry[]; kept: TrashEntry[]; preserved: string[] } {
  // 記録が読めない・不正なら、ここで止まる（書き換えも、後の実体の削除・孤児の掃除もしない）。
  const { manifest: m, preserved } = readManifestForWrite(baseDir);
  const unchecked = entryId === undefined && options.only ? m.entries.filter((e) => !options.only!.has(e.id)) : [];
  const kept = entryId === undefined && options.keep ? m.entries.filter((e) => !unchecked.includes(e) && options.keep!(e)) : [];
  const targets = entryId === undefined ? m.entries.filter((e) => !kept.includes(e) && !unchecked.includes(e)) : m.entries.filter((e) => e.id === entryId);
  const remaining = m.entries.filter((e) => !targets.includes(e));
  if (entryId !== undefined && targets.length === 0) {
    throw new HttpError(404, `ゴミ箱に見つかりません: ${entryId}`);
  }
  // **manifest を先にコミットする**（復元と同じ規約）。tombstone を先に消してしまうと、
  // その後 writeManifest が失敗したときに「実体は消えたのに記録だけ残る」ゴースト entry
  // ができる。一覧には出るが復元は必ず「ゴミ箱の実体が見つかりません」で失敗し、
  // 利用者はその行をどうやっても消せない。
  // ここで失敗した場合はまだ何も消していないので、巻き戻しは要らない（そのまま throw）。
  writeManifest(baseDir, {
    ...m,
    entries: remaining,
  }, preserved);
  return { targets, remaining, kept, preserved: preservedIds(preserved) };
}
