/**
 * 版の履歴（束 D2・O17）の記録。案件の編集データ（シーケンス文書）だけを、保存の節目ごとに控える。
 *
 * git は使わない: 配布する Mac アプリは git を同梱しておらず、編集者の Mac に git が無いと `/usr/bin/git` の呼び出しで
 * Xcode の導入の窓が出る。代わりに自前の記録にする。
 *   `.harness/versions/index.json`        目録（版ごとの時刻・誰が・何をしたか・変わった物の数・中身のハッシュ）
 *   `.harness/versions/<内容ハッシュ>.json.gz` 文書の控え（gzip。同じ中身は 1 つを共有する）
 * 素材・プロキシ・波形・書き出し物は文書の外にあるので入らない（文書は素材を場所と指紋で指すだけ）。
 * 名前の無い版は新しい物から VERSION_KEEP 件・控えの合計 VERSION_BYTES_KEEP まで残し、名前を付けた版は消さない。
 * 記録は保険なので、呼び手は失敗しても保存そのものを止めない（service.ts）。
 * 版の履歴を変える処理は全部、本体の保存の鍵（`.harness/sequence.save.lock`）の中だけで行う（同じ案件を 2 つのサーバープロセスが
 * 開いても控えを消し合わない。保存の節目は保存の中で記録するので競合せず、後回しが要らない）。
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { lstat, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { z } from 'zod';
import type { SequenceAsset, SequenceDocument } from '../../core/sequence/model';
import { serializeSequence } from '../../core/sequence/validate';
import { documentForStorage, readStoredDocument } from './storedFolderHierarchy';
import { changeCounts, describeChangeSummary, summarizeSequenceChanges, type VersionChangeCounts, type VersionChangeSummary } from '../../core/sequence/versionDiff';
import { SequenceError } from '../../core/sequence/errors';
import { backupStamp } from '../backupProject';
import { HttpError } from '../http';
import { isAssetTrashEntry, listTrashIfReadable } from '../trashStore';
import { isUnresponsiveFileError, watchedFs } from './fsWatch';
import { isSequenceReferenceFile } from './references';
import { SequenceStore, sequenceContentHash } from './store';

/** 誰が・どの節目で。ai = AI の依頼 1 件、manual = 手での保存 1 回、named = 名前を付けて残した版、restore = 戻した結果、
 *  backup = 戻す前の控え、start = 記録を始めた時点、external = 記録の外（別のアプリ・外部）で書き換わった中身。 */
export const VERSION_KINDS = ['ai', 'manual', 'named', 'restore', 'backup', 'start', 'external'] as const;
export type VersionKind = typeof VERSION_KINDS[number];
export const VERSION_KEEP = 100;
export const VERSION_NAMED_KEEP = 200;
export const VERSION_BYTES_KEEP = 512 * 1024 * 1024;
const INDEX_MAX_BYTES = 8 * 1024 * 1024;
const SNAPSHOT_MAX_BYTES = 64 * 1024 * 1024;

const countsSchema = z.object({ clips: z.number().int().nonnegative(), captions: z.number().int().nonnegative(),
  audio: z.number().int().nonnegative(), other: z.number().int().nonnegative() }).strict();
const entrySchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9-]{1,64}$/), at: z.string().datetime(), kind: z.enum(VERSION_KINDS),
  label: z.string().max(200).optional(), operations: z.array(z.string().max(200)).max(16).optional(),
  revision: z.number().int().nonnegative(), contentHash: z.string().regex(/^[a-f0-9]{64}$/), counts: countsSchema,
  bytes: z.number().int().nonnegative(),
  /** 手での保存のまとまりの始まり（まとめた時だけ）。 */
  since: z.string().datetime().optional(),
}).strict();
const indexSchema = z.object({ format: z.literal('harness-versions'), version: z.literal(1), entries: z.array(entrySchema) }).strict();
export type VersionEntry = z.infer<typeof entrySchema>;

export interface RecordVersionInput {
  kind: VersionKind;
  document: SequenceDocument;
  /** 分かっていれば渡す（保存の結果の contentHash）。無ければ計算する。 */
  contentHash?: string;
  label?: string;
  operations?: readonly string[];
  /** この版の直前の中身（保存の前の保存済み文書）。履歴に無い中身なら、先にこれを版として挟む。件数はこれとの違いで数える。 */
  before?: { document: SequenceDocument; contentHash: string };
  now?: Date;
}
export interface VersionLimits { keep?: number; namedKeep?: number; bytes?: number; mergeMs?: number }
/** 手での保存をまとめる長さ。自動保存（数秒ごと）で版が溢れないよう、始まりからこの間の手での保存は 1 つの版（「手で編集したひとまとまり」）にする。 */
export const VERSION_MERGE_MS = 5 * 60_000;
/** まとまりの前の中身（件数の基準）。毎回控えを読み直さないための手元の写し。案件ごとに 1 つ・最大 8 案件。 */
const chunkBases = new Map<string, { entryId: string; base: SequenceDocument | null }>();

function folder(project: string): string {
  new SequenceStore(project); // 案件と .harness の検証（リンクや通常でないフォルダーを断る）
  const path = join(project, '.harness', 'versions');
  if (existsSync(path)) {
    const info = lstatSync(path);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('版の履歴の保存先が通常のフォルダーではありません');
  } else mkdirSync(path, { recursive: true });
  return path;
}
function writeAtomic(path: string, data: string | Buffer): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try { writeFileSync(temporary, data, { flag: 'wx', mode: 0o600 }); renameSync(temporary, path); }
  catch (error) { try { unlinkSync(temporary); } catch { /* 書けていない */ } throw error; }
}
/**
 * 目録を読む（何も変えない）。目録が無ければ []、中身が不正（大きすぎる・JSON や決まりに合わない）なら 'invalid'。
 * 読み取りの I/O の失敗（無い以外）はそのまま投げる: 「読めない」を「壊れている」と取り違えて空の履歴で記録し直すと、
 * 続く片付け（sweep）が名前付きの版を含む控えを全部消す。
 */
function readIndexAt(directory: string): VersionEntry[] | 'invalid' {
  const path = join(directory, 'index.json');
  let info: ReturnType<typeof lstatSync>;
  try { info = lstatSync(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('版の履歴の目録が通常のファイルではありません');
  if (info.size > INDEX_MAX_BYTES) return 'invalid';
  const text = readFileSync(path, 'utf8');
  try { return indexSchema.parse(JSON.parse(text)).entries; } catch { return 'invalid'; }
}
/**
 * 記録用に目録を読む（本体の保存の鍵の中だけ）。中身が不正な目録は、その時点の控え（*.json.gz）ごと `broken-<時刻>/` へ移して
 * （消さない）空から記録し直す。控えを先に移し、目録は最後に移す（途中で失敗しても、不正な目録が残って次の記録が移し直す）。
 * 片付け（sweep）は置き場の直下のファイルだけを見るので、移した物は以後も消されない。
 */
function readIndexForRecord(directory: string): VersionEntry[] {
  const read = readIndexAt(directory);
  if (read !== 'invalid') return read;
  const aside = join(directory, `broken-${backupStamp(new Date())}-${randomBytes(3).toString('hex')}`);
  mkdirSync(aside);
  for (const file of readdirSync(directory).filter(name => name.endsWith('.json.gz'))) renameSync(join(directory, file), join(aside, file));
  renameSync(join(directory, 'index.json'), join(aside, 'index.json'));
  return [];
}
/**
 * 一覧・版を探す時の読み取り（鍵の外）。置き場を作らず、何も変えない。置き場が無い・目録が無い・中身が不正なら []
 * （不正な目録は次の記録が退ける）。読み取りの I/O の失敗は投げる。
 */
function readIndexForList(project: string): VersionEntry[] {
  new SequenceStore(project); // 案件と .harness の検証
  const directory = join(project, '.harness', 'versions');
  let info: ReturnType<typeof lstatSync>;
  try { info = lstatSync(directory); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('版の履歴の保存先が通常のフォルダーではありません');
  const read = readIndexAt(directory);
  return read === 'invalid' ? [] : read;
}
function writeIndex(directory: string, entries: VersionEntry[]): void {
  writeAtomic(join(directory, 'index.json'), JSON.stringify({ format: 'harness-versions', version: 1, entries }) + '\n');
}
const snapshotPath = (directory: string, contentHash: string) => join(directory, `${contentHash}.json.gz`);

function writeSnapshot(directory: string, document: SequenceDocument, contentHash: string): number {
  const path = snapshotPath(directory, contentHash);
  if (existsSync(path)) return lstatSync(path).size;
  const bytes = gzipSync(Buffer.from(serializeSequence(documentForStorage(document)), 'utf8'));
  writeAtomic(path, bytes);
  return bytes.byteLength;
}
function readSnapshot(directory: string, contentHash: string): SequenceDocument {
  const path = snapshotPath(directory, contentHash);
  if (!existsSync(path)) throw new SequenceError('MISSING_TARGET', '版の控えが見つかりません');
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size > SNAPSHOT_MAX_BYTES) throw new Error('版の控えのファイルが不正です');
  const text=gunzipSync(readFileSync(path), { maxOutputLength: 4 * SNAPSHOT_MAX_BYTES }).toString('utf8');
  let value:unknown;
  try{value=JSON.parse(text);}catch{throw new SequenceError('INVALID_DOCUMENT','編集データのJSONを読み取れません');}
  return readStoredDocument(value);
}

const TEMPORARY_STALE_MS = 10 * 60_000;
function olderThan(path: string, ms: number): boolean {
  try { return Date.now() - lstatSync(path).mtimeMs > ms; } catch { return false; }
}
const newId = (now: Date) => `${now.getTime().toString(36)}-${randomBytes(4).toString('hex')}`;
const zero: VersionChangeCounts = { clips: 0, captions: 0, audio: 0, other: 0 };

/** 残す版を選ぶ（ファイルには触れない）。控えの片付けは目録を公開した後の sweep で行う。 */
function prune(entries: VersionEntry[], limits: VersionLimits): VersionEntry[] {
  const keep = limits.keep ?? VERSION_KEEP, namedKeep = limits.namedKeep ?? VERSION_NAMED_KEEP, byteLimit = limits.bytes ?? VERSION_BYTES_KEEP;
  const drop = new Set<string>();
  const unnamed = entries.filter(entry => entry.kind !== 'named'), named = entries.filter(entry => entry.kind === 'named');
  for (const entry of unnamed.slice(0, Math.max(0, unnamed.length - keep))) drop.add(entry.id);
  for (const entry of named.slice(0, Math.max(0, named.length - namedKeep))) drop.add(entry.id);
  // 控えの合計（共有する控えは 1 回だけ数える）。最新の 1 件は必ず残す。
  const total = (list: VersionEntry[]) => [...new Map(list.map(entry => [entry.contentHash, entry.bytes])).values()].reduce((sum, bytes) => sum + bytes, 0);
  let kept = entries.filter(entry => !drop.has(entry.id));
  for (const entry of unnamed) {
    if (total(kept) <= byteLimit || kept.length <= 1) break;
    if (drop.has(entry.id) || entry === entries.at(-1)) continue;
    drop.add(entry.id); kept = kept.filter(item => item.id !== entry.id);
  }
  return kept;
}
/** 公開済みの目録が指さなくなった控えと、古い書きかけを消す。目録より先に消すと、公開に失敗した時に古い目録が無い控えを指す。 */
function sweep(directory: string, kept: VersionEntry[]): void {
  const referenced = new Set(kept.map(entry => `${entry.contentHash}.json.gz`));
  for (const file of readdirSync(directory)) {
    // 書きかけの一時ファイルは、別の処理が書いている途中かもしれないので古い物だけ消す。
    const stale = (file.endsWith('.json.gz') && !referenced.has(file)) || (file.endsWith('.tmp') && olderThan(join(directory, file), TEMPORARY_STALE_MS));
    if (stale) { try { unlinkSync(join(directory, file)); } catch { /* 次の記録で再び試す */ } }
  }
}
/** 目録を先に公開し、その後で使われなくなった控えを消す。 */
function publish(directory: string, entries: VersionEntry[], limits: VersionLimits): void {
  const kept = prune(entries, limits);
  writeIndex(directory, kept);
  sweep(directory, kept);
}

/** 新しい順。 */
export function listVersions(project: string): VersionEntry[] {
  return readIndexForList(project).reverse();
}

const SAVE_BUSY = '別の保存が進行中です。少し待ってからやり直してください';
const SAVE_BUSY_FOR_PURGE = '保存が進行中です。少し待ってから、もう一度やり直してください';
/**
 * 素材のゴミ箱の完全削除（版の履歴の確かめと削除）を、本体の保存の鍵の中で行う。版の履歴を変える処理は全部この鍵の中なので、
 * 確かめの後・削除の前に、別のサーバーが保存（とその節目の記録）や名前付きの版で、ゴミ箱の素材を使う版を足せない。
 * stillHeld は、鍵をまだ自分が持っているか（保存 1 回の上限を超えて回収されていないか）。呼び手は削除の直前に見て、失っていれば消さない。
 * ゴミ箱の鍵は、この中の一番内側に取る（trashStore.withTrashLock）。鍵が取れなければ待たずに 409。body は同期（鍵の中で await しない）。
 * .harness が無い案件（旧画面だけの案件）は版の履歴も保存も無いので、鍵を作らずにそのまま行う。置き場（versions/）は作らない。
 */
export function withSaveLockForPurge<T>(project: string, body: (stillHeld: () => boolean) => T): T {
  const store = new SequenceStore(project); // 案件と .harness の検証
  // .harness が無い（ENOENT）案件だけ鍵なしで進む（保存の鍵も版の履歴も無い）。ほかの読み取りの失敗は投げて止める。
  try { lstatSync(join(project, '.harness')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    // 鍵なしで進む間の「鍵をまだ持つか」は「今も .harness が無いか」（確かめの後に別のサーバーが案件を作って保存を始めていたら false）。
    const harness = join(project, '.harness');
    return body(() => { try { lstatSync(harness); return false; } catch (missing) { return (missing as NodeJS.ErrnoException).code === 'ENOENT'; } });
  }
  return store.holdSaveLock(body, () => new HttpError(409, SAVE_BUSY_FOR_PURGE));
}

/**
 * 版を 1 つ記録する（名前付きの版・戻す前の控え・複製先の記録の開始・保存の鍵の外の後始末）。自分で本体の保存の鍵を取り、
 * 取れなければ待たずに REVISION_CONFLICT で断って、目録も控えも変えない。保存の鍵は再入できないので、鍵の中（store.save の
 * whileLocked）からは呼ばない（recordVersionInSaveLock を使う）。保存前の中身（before）は、鍵の中でディスクの保存済みの中身と
 * 同じ時だけ使う。
 * 中身が目録の最後の版と同じなら何もしない（null）。名前を付けた版だけは同じ中身でも残す。
 * 件数（「クリップ 1 · 字幕 4」）は直前の版の中身との違い。手での保存が続く間（VERSION_MERGE_MS）は最後の手での版に重ねる。
 */
export function recordVersion(project: string, input: RecordVersionInput, limits: VersionLimits = {}): VersionEntry | null {
  const directory = folder(project); // .harness の検証と置き場の用意を先に（鍵は .harness の下に作る）
  const store = new SequenceStore(project);
  return store.holdSaveLock(() => {
    // 保存前の中身（before）は呼び手が鍵の外で読んだ物で、鍵を取るまでに別のサーバーの保存で古くなっているかもしれない。
    // 鍵の中でディスクの保存済みの中身と違えば挟まない（間に完全削除された素材を指す「記録の外」の行を後から足さない）。
    const { before, ...rest } = input;
    const current = before && store.peek()?.contentHash === before.contentHash;
    return recordVersionLocked(directory, current ? input : rest, limits);
  }, () => new SequenceError('REVISION_CONFLICT', SAVE_BUSY));
}
/**
 * 保存の節目を版として記録する。呼び手が本体の保存の鍵を持っている時だけ（store.save の whileLocked）使い、鍵を取らない。
 * 記録は保険なので、呼び手は失敗しても保存を止めない（警告だけ）。記録できなかった節目の中身は、次の保存の「保存前の中身」として
 * （履歴に無ければ「記録の外」で）残る。
 */
export function recordVersionInSaveLock(project: string, input: RecordVersionInput, limits: VersionLimits = {}): VersionEntry | null {
  return recordVersionLocked(folder(project), input, limits);
}
function recordVersionLocked(directory: string, input: RecordVersionInput, limits: VersionLimits): VersionEntry | null {
  const now = input.now ?? new Date();
  let entries = readIndexForRecord(directory);
  const contentHash = input.contentHash ?? sequenceContentHash(input.document);
  const latestDocument = (): SequenceDocument | null => {
    const latest = entries.at(-1);
    if (!latest) return null;
    try { return readSnapshot(directory, latest.contentHash); } catch { return null; }
  };
  const push = (kind: VersionKind, document: SequenceDocument, hash: string, reference: SequenceDocument | null, extra: Pick<VersionEntry, 'label' | 'operations' | 'since'>, id = newId(now)) => {
    const bytes = writeSnapshot(directory, document, hash);
    const entry: VersionEntry = { id, at: now.toISOString(), kind, ...extra, revision: document.revision, contentHash: hash,
      counts: reference ? changeCounts(summarizeSequenceChanges(reference, document)) : zero, bytes };
    entries = [...entries, entrySchema.parse(entry)];
    return entry;
  };
  const label = input.label?.trim().slice(0, 200) || undefined;
  let reference: SequenceDocument | null = null, insertedBefore = false;
  // 直前の中身が履歴のどこにも無い時だけ挟む（名前を付けた版の後の保存など、履歴にある中身は重ねない）。
  if (input.before && !entries.some(entry => entry.contentHash === input.before!.contentHash)) {
    const previous = latestDocument();
    push(entries.length ? 'external' : 'start', input.before.document, input.before.contentHash, previous, {});
    reference = input.before.document; insertedBefore = true;
  } else if (input.before) reference = input.before.document;
  if (input.kind !== 'named' && entries.at(-1)?.contentHash === contentHash) {
    if (insertedBefore) publish(directory, entries, limits);
    return null;
  }
  const latest = entries.at(-1);
  const since = latest?.since ?? latest?.at;
  const merge = input.kind === 'manual' && !insertedBefore && latest?.kind === 'manual' && entries.length > 1 && since !== undefined
    && (!input.before || input.before.contentHash === latest.contentHash) && now.getTime() - Date.parse(since) < (limits.mergeMs ?? VERSION_MERGE_MS);
  let previousOperations: string[] = [];
  if (merge) {
    entries = entries.slice(0, -1); previousOperations = latest.operations ?? [];
    const cached = chunkBases.get(directory);
    reference = cached?.entryId === latest.id ? cached.base : latestDocument();
  }
  reference ??= latestDocument();
  const merged = [...previousOperations, ...(input.operations ?? [])];
  const operations = merged.length ? [...new Set(merged)].slice(0, 16).map(item => item.slice(0, 200)) : undefined;
  const entry = push(input.kind, input.document, contentHash, reference,
    { ...(label ? { label } : {}), ...(operations ? { operations } : {}), ...(merge ? { since } : {}) },
    // まとめた版は同じ行のまま（画面が持っている ID で戻す・比べるができる）。中身はまとまりの最後の状態。
    merge ? latest.id : undefined);
  chunkBases.delete(directory); chunkBases.set(directory, { entryId: entry.id, base: reference });
  while (chunkBases.size > 8) chunkBases.delete(chunkBases.keys().next().value!);
  publish(directory, entries, limits);
  return entry;
}

export function findVersion(project: string, id: string): VersionEntry {
  const entry = readIndexForList(project).find(item => item.id === id);
  if (!entry) throw new SequenceError('MISSING_TARGET', '指定した版が見つかりません');
  return entry;
}
/**
 * 確かめた版の中身ハッシュの控えを読む（戻す・別案として複製）。版 ID で目録を読み直さない: 確かめた後に別のプロセスが
 * 同じ版 ID の中身を更新すると、確かめていない中身を使ってしまう。控えが無ければ MISSING_TARGET で止める。
 */
export function readVersionSnapshot(project: string, entry: Pick<VersionEntry, 'contentHash'>): SequenceDocument {
  return readSnapshot(folder(project), entry.contentHash);
}
export function readVersionDocument(project: string, id: string): SequenceDocument {
  const entry = findVersion(project, id);
  return readSnapshot(folder(project), entry.contentHash);
}
/** 版と今を比べる。contentHash は比べた版の中身（同じ版 ID でも手での保存で中身が替わるので、画面が古い行に出さないために返す）。 */
export function compareWithVersion(project: string, id: string, current: SequenceDocument): { summary: VersionChangeSummary; counts: VersionChangeCounts; lines: string[]; contentHash: string } {
  const entry = findVersion(project, id);
  const summary = summarizeSequenceChanges(readSnapshot(folder(project), entry.contentHash), current);
  return { summary, counts: changeCounts(summary), lines: describeChangeSummary(summary), contentHash: entry.contentHash };
}
/**
 * 版の履歴を確かめられない（控えの読み取りの I/O の失敗、目録が読めない・中身が不正）。完全削除の確かめはこれで断る。
 * 控えの読み取りの失敗は、読み直せば読めるかもしれないので、戻せない控えとは分ける。
 */
export class VersionSnapshotReadError extends Error {}
const SNAPSHOT_FILE = /^([a-f0-9]{64})\.json\.gz$/;
/**
 * 不正な目録を退けた履歴の控え（置き場と中身ハッシュ）。`broken-*` のフォルダの中の控えと、前の形（置き場の直下に
 * `index.broken-*.json`。控えは直下に残る）なら直下の控えのうち今の目録に無い物。退けた版は目録に無いが、控えは残り、戻せる。
 * 置き場・退けたフォルダの一覧が読めない（I/O の失敗）時は VersionSnapshotReadError（呼び手は完全削除を断る）。
 */
function setAsideSnapshots(directory: string, entries: readonly VersionEntry[]): Array<{ folder: string; contentHash: string }> {
  const list = (folder: string): string[] => {
    try { return readdirSync(folder); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return [];
      throw new VersionSnapshotReadError('版の履歴の置き場を読み取れませんでした。ドライブの状態を確かめてから、もう一度やり直してください', { cause: error });
    }
  };
  const snapshots = (folder: string, names: readonly string[]) => names.flatMap(name => {
    const contentHash = SNAPSHOT_FILE.exec(name)?.[1];
    return contentHash ? [{ folder, contentHash }] : [];
  });
  const names = list(directory), found = names.filter(name => /^broken-/.test(name)).flatMap(name => snapshots(join(directory, name), list(join(directory, name))));
  if (names.some(name => /^index\.broken-.*\.json$/.test(name))) {
    const listed = new Set(entries.map(entry => entry.contentHash));
    found.push(...snapshots(directory, names).filter(item => !listed.has(item.contentHash)));
  }
  return found;
}
/** 退けた履歴の版を文で指す時の版（目録に無いので VersionEntry の形だけをそろえる）。 */
const SET_ASIDE_VERSION: VersionEntry = { id: 'set-aside', at: '1970-01-01T00:00:00.000Z', kind: 'external', label: '読めなくなった履歴の版',
  revision: 0, contentHash: '0'.repeat(64), counts: { clips: 0, captions: 0, audio: 0, other: 0 }, bytes: 0 };
/**
 * 完全削除の確かめ用に目録を読む。記録用の readIndex と違って何も変えない（壊れた目録を脇へ退けない・置き場を作らない）。
 * 目録が無い（置き場ごと無い）時だけ履歴が無いとみなして []。目録があるのに読めない・中身が不正な時は VersionSnapshotReadError:
 * 空とみなすと、ドライブの一時的な失敗で、残っている控えが使う素材を消してしまう。
 */
function readIndexForCheck(project: string): { directory: string; entries: VersionEntry[] } {
  new SequenceStore(project); // 案件と .harness の検証
  const directory = join(project, '.harness', 'versions'), path = join(directory, 'index.json');
  try {
    const folderInfo = lstatSync(directory);
    if (!folderInfo.isDirectory() || folderInfo.isSymbolicLink()) throw new Error('版の履歴の保存先が通常のフォルダーではありません');
    const info = lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > INDEX_MAX_BYTES) throw new Error('目録が不正です');
    return { directory, entries: indexSchema.parse(JSON.parse(readFileSync(path, 'utf8'))).entries };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { directory, entries: [] };
    throw new VersionSnapshotReadError('版の履歴の目録を読み取れませんでした。ドライブの状態を確かめてから、もう一度やり直してください', { cause: error });
  }
}
/** このアプリが読める文書の形式の最大。文書の形式を足したら、ここも上げる（下の型の確かめが tsc で知らせる）。 */
const SUPPORTED_SCHEMA_VERSION = 3;
const schemaVersionCovered: Exclude<SequenceDocument['schemaVersion'], 2 | 3> extends never ? true : never = true;
void schemaVersionCovered;
/**
 * 控えの中身。document = 文書として読めた、unreadable = JSON としては読めたが、このアプリの文書の検証を通らない
 * （新しい版のアプリが書いた控えかもしれない。text は展開した中身、newer はこのアプリより新しい形式か）。
 */
type SnapshotContent = { document: SequenceDocument } | { unreadable: { text: string; newer: boolean } };
/**
 * 控えを読む。戻せない控え（ファイルが無い・通常のファイルでない・gzip / JSON として不正）なら null。
 * 文書の検証だけが通らない控えは null にしない: 新しい版のアプリが書いた控えは、アプリを更新すれば戻せる。
 * ファイルの情報・中身を読む時の失敗は、無い（ENOENT）以外を一時的な失敗として VersionSnapshotReadError で投げる。
 */
function readSnapshotContent(directory: string, contentHash: string): SnapshotContent | null {
  const path = snapshotPath(directory, contentHash);
  let bytes: Buffer;
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > SNAPSHOT_MAX_BYTES) return null;
    bytes = readFileSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new VersionSnapshotReadError('版の履歴の控えを読み取れませんでした。ドライブの状態を確かめてから、もう一度やり直してください', { cause: error });
  }
  // ここから先はメモリの中だけ（展開・JSON・文書の検証）。失敗は中身で決まり、読み直しても変わらない。
  let text: string, value: unknown;
  try { text = gunzipSync(bytes, { maxOutputLength: 4 * SNAPSHOT_MAX_BYTES }).toString('utf8'); value = JSON.parse(text); }
  catch { return null; }
  try { return { document: readStoredDocument(value) }; }
  catch {
    const schemaVersion = typeof value === 'object' && value !== null ? (value as { schemaVersion?: unknown }).schemaVersion : undefined;
    return { unreadable: { text, newer: typeof schemaVersion === 'number' && schemaVersion > SUPPORTED_SCHEMA_VERSION } };
  }
}
/**
 * 案件の中の場所を比べる形にそろえる（区切りは '/'、文字は NFC、大文字・小文字は区別しない）。旧画面のゴミ箱の元の場所は、
 * Windows では path.join の '\\' 区切り（materialRelPath）、macOS ではファイル名が NFD で記録されることがあり、文書の素材一覧の
 * 場所とそのままでは一致しない。macOS・Windows の既定のドライブは大文字・小文字を区別しないので、Logo.png と logo.png は同じ
 * ファイルを指しうる。使っている物を消さない側に倒し、区別しない（区別するドライブで別物の組も、使用中として残すだけ）。
 */
export const projectPathKey = (path: string): string => path.replace(/\\/g, '/').normalize('NFC').toLowerCase();
/**
 * 文書が素材として使う案件の中のファイル（素材一覧の場所。projectPathKey でそろえた形）。描画部品の素材対応表（rendering.staticFiles）の値は素材 ID で
 * ファイルではない（validate.ts）。指す素材の場所は素材一覧に載っている。
 */
export function sequenceDocumentFiles(document: SequenceDocument): ReadonlySet<string> {
  return new Set(document.assets.map(asset => projectPathKey(asset.file)));
}
/**
 * 文書が使う素材 ID（多めに見積もる）。素材一覧の ID と、素材を指す欄（名前が assetId / AssetId で終わる欄・音声補正の由来 from・
 * 描画部品の素材対応表の値）にある文字列。sequenceAssetReferences が見る場所はすべてこの形の欄なので、それが見つける ID を必ず含む
 * （関係のない欄の文字列が混ざっても、完全削除を断る側に倒れるだけ）。
 */
export function assetIdsUsedBy(document: SequenceDocument): ReadonlySet<string> {
  const ids = new Set(document.assets.map(asset => asset.id));
  for (const id of Object.values(document.rendering?.staticFiles ?? {})) ids.add(id);
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) { for (const item of value) walk(item); return; }
    if (typeof value !== 'object' || value === null) return;
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === 'string') { if (/assetId$/i.test(key) || key === 'from') ids.add(item); }
      else walk(item);
    }
  };
  walk(document);
  return ids;
}
/** 控えが使う素材 ID とファイル（projectPathKey の形）。all = このアプリより新しい形式で、全部を使っているとみなす。 */
type SnapshotUses = { assets: ReadonlySet<string>; files: ReadonlySet<string> } | 'all';
/**
 * 控えが使う物の覚え（置き場と中身ハッシュごと）。控えは中身ハッシュの名前で中身が変わらないので、一度読んだ控えは読み直さない
 * （完全削除のたびに最大 300 の控えを同期で展開し直さない）。覚えるのは中身を読めた控えだけ: 無い・壊れた控えは、後で同じ
 * ハッシュの控えが書かれることがあるので毎回読む。古い物から捨て、SNAPSHOT_USES_KEEP 件まで。
 */
const snapshotUses = new Map<string, SnapshotUses>();
/** 控えのファイルがあるか（中身は読まない）。無ければ false、ほかの失敗は readSnapshotContent と同じく VersionSnapshotReadError。 */
function snapshotPresent(directory: string, contentHash: string): boolean {
  try { const info = lstatSync(snapshotPath(directory, contentHash)); return info.isFile() && !info.isSymbolicLink(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw new VersionSnapshotReadError('版の履歴の控えを読み取れませんでした。ドライブの状態を確かめてから、もう一度やり直してください', { cause: error });
  }
}
const SNAPSHOT_USES_KEEP = 2000;
function rememberSnapshotUses(key: string, uses: SnapshotUses): void {
  snapshotUses.delete(key); snapshotUses.set(key, uses);
  while (snapshotUses.size > SNAPSHOT_USES_KEEP) snapshotUses.delete(snapshotUses.keys().next().value!);
}
/**
 * 目録に残る版のうち、素材 ID ごと・案件の中のファイルごとに、それを使う版（新しい順）。素材のゴミ箱の完全削除が、版に戻す時に要る
 * 素材（新しい編集画面の素材の組は素材 ID、旧画面で捨てた public/ の元ファイルは場所）を消さないために使う。
 * 控えは 1 つにつき 1 回だけ読み、その控えが使う素材・ファイルの組を作ってから全部に当てる
 * （素材ごとに全部の控えを展開し直すと、素材と版が多い時にサーバー全体が止まる）。当てる物が無ければ何も読まない。
 * 読めた控えの組は覚えておき（snapshotUses）、次の完全削除では新しく記録された控えだけを読む。
 * 控えが無い・gzip / JSON として壊れた版は戻せないので、何も使っていないとみなす（1 つの壊れた控えで完全削除を止め続けない）。
 * 文書の検証だけが通らない控えは安全側に倒す: このアプリより新しい形式なら全部を、そうでなければ中身に素材の ID・ファイルの場所
 * （JSON の文字列の形）が書かれている物を使っているとみなす（古い版のアプリで完全削除して、更新後に戻せなくしない）。
 * 不正な目録を退けた履歴の控え（setAsideSnapshots）も同じ読み方で数え、版は SET_ASIDE_VERSION（「読めなくなった履歴の版」）とする。
 * 退けた控えのうち戻せるかを確かめられない物（壊れた・検証を通らない・新しい形式）があれば、全部を使っているとみなして VersionSnapshotReadError。
 * 控えが一時的に読めない・目録が読めない時は VersionSnapshotReadError（呼び手は完全削除を断る）。目録も控えも変えない。
 */
export function versionsReferencing(project: string, targets: { assetIds?: readonly string[]; files?: readonly string[] }):
  { assets: Map<string, VersionEntry[]>; files: Map<string, VersionEntry[]> } {
  const assetIds = [...new Set(targets.assetIds ?? [])], files = [...new Set(targets.files ?? [])];
  const result = { assets: new Map(assetIds.map(assetId => [assetId, [] as VersionEntry[]])), files: new Map(files.map(file => [file, [] as VersionEntry[]])) };
  if (!assetIds.length && !files.length) return result;
  const { directory, entries } = readIndexForCheck(project);
  type Uses = { assets: readonly string[]; files: readonly string[] };
  const fromRemembered = (known: SnapshotUses): Uses => known === 'all' ? { assets: assetIds, files }
    : { assets: assetIds.filter(assetId => known.assets.has(assetId)), files: files.filter(file => known.files.has(projectPathKey(file))) };
  const read = (contentHash: string): Uses => {
    const key = `${directory}\0${contentHash}`, known = snapshotUses.get(key);
    // 覚えている控えは中身を読まない。ファイルがまだあるかだけ確かめる（消えた控えの版は戻せないので、何も使っていないとみなす）。
    if (known) return snapshotPresent(directory, contentHash) ? fromRemembered(known) : { assets: [], files: [] };
    const content = readSnapshotContent(directory, contentHash);
    if (!content) return { assets: [], files: [] };
    if ('document' in content) {
      const remembered: SnapshotUses = { assets: assetIdsUsedBy(content.document), files: sequenceDocumentFiles(content.document) };
      rememberSnapshotUses(key, remembered);
      return fromRemembered(remembered);
    }
    if (content.unreadable.newer) { rememberSnapshotUses(key, 'all'); return fromRemembered('all'); }
    const text = content.unreadable.text, mentions = (value: string) => text.includes(JSON.stringify(value));
    // 場所はそろえた形（NFC・'/'）と NFD の形のどちらで、大文字・小文字がどう書かれていても使っているとみなす。
    const lower = text.toLowerCase();
    const mentionsFile = (file: string) => [file, projectPathKey(file), projectPathKey(file).normalize('NFD')].some(value => lower.includes(JSON.stringify(value).toLowerCase()));
    return { assets: assetIds.filter(mentions), files: files.filter(mentionsFile) };
  };
  const uses = new Map<string, Uses>();
  const usedBy = (contentHash: string): Uses => {
    let value = uses.get(contentHash);
    if (value === undefined) { value = read(contentHash); uses.set(contentHash, value); }
    return value;
  };
  const add = (used: Uses, version: VersionEntry) => {
    for (const assetId of used.assets) result.assets.get(assetId)!.push(version);
    for (const file of used.files) result.files.get(file)!.push(version);
  };
  for (const entry of [...entries].reverse()) add(usedBy(entry.contentHash), entry);
  // 退けた履歴の控えも、目録の版と同じ読み方で使う物を数える（退けた履歴があるだけで全部の完全削除を止めない）。
  // 戻せるかを確かめられない控え（gzip / JSON として壊れた・文書の検証を通らない・新しい形式）は、全部を使っているとみなして断る。
  let unverifiable = false;
  for (const { folder, contentHash } of setAsideSnapshots(directory, entries)) {
    const key = `${folder}\0${contentHash}`, known = snapshotUses.get(key);
    if (known === 'all') { unverifiable = true; continue; }
    if (known) { if (snapshotPresent(folder, contentHash)) add(fromRemembered(known), SET_ASIDE_VERSION); continue; }
    const content = readSnapshotContent(folder, contentHash);
    if (!content || !('document' in content)) { unverifiable = true; continue; }
    const remembered: SnapshotUses = { assets: assetIdsUsedBy(content.document), files: sequenceDocumentFiles(content.document) };
    rememberSnapshotUses(key, remembered);
    add(fromRemembered(remembered), SET_ASIDE_VERSION);
  }
  if (unverifiable) throw new VersionSnapshotReadError('読めなくなった版の履歴の控えを確かめられないため、素材を完全に削除できません。案件の .harness/versions の broken- で始まる場所の控えが要らなければ片付けてから、もう一度やり直してください');
  return result;
}
/** 素材 ID ごとに、その素材を使う版（新しい順）。{@link versionsReferencing} の素材 ID だけの形。 */
export function versionsReferencingAssets(project: string, assetIds: readonly string[]): Map<string, VersionEntry[]> {
  const { assets } = versionsReferencing(project, { assetIds });
  return new Map(assetIds.map(assetId => [assetId, assets.get(assetId)!]));
}
/**
 * 版の文書の素材のうち、案件の中にファイル（参照素材はリンク）が無い物。素材のゴミ箱へ移した素材・旧画面で捨てた素材を使う版が当たる。
 * current（今の文書）にも同じ場所の同じ素材があれば、ファイルを調べずゴミ箱の一覧で決める: 前から無い素材（旧形式の欠けた効果音など）は、
 * 戻しても今より悪くならないので数えない。ただし素材のゴミ箱にある素材は数える: 保存済みの文書の素材一覧に名前だけ残る・
 * 取り消しで一覧に戻ると、current にも載るが、ファイルはゴミ箱にあり、完全削除されれば戻した版・複製した案件から消える
 * （ゴミ箱の記録があっても同じ物を取り込み直してファイルがあれば数えない）。ファイルを調べるのは今に無い素材だけ
 * （素材の多い案件で、戻す・複製のたびに全部の素材をディスクへ問い合わせない）。
 * present: ファイルがあるか（trash は今のゴミ箱の一覧でその素材に当たる項目の ID）。戻す・複製は、versionAssetQuestions が問う素材を
 * 1 回だけ観測した表を渡す（{@link observeVersionAssets}）。既定は同期の lstat。
 */
export function missingVersionAssets(project: string, document: SequenceDocument, current?: SequenceDocument | null,
  present: VersionAssetPresence = file => usableAssetEntry(join(project, file)) === 'present'): SequenceAsset[] {
  const missing: SequenceAsset[] = [];
  for (const { asset, trashUnreadable, trash } of versionAssetQuestions(project, document, current)) {
    if (present(asset.file, trash)) continue;
    // ゴミ箱の一覧が読めない時は、今の文書にも載る素材のファイルが無ければ見逃さずに断る
    // （空の一覧とみなすと、ゴミ箱にある素材を「前から無い」と取り違え、完全削除で戻した版・複製から消える）。
    if (trashUnreadable) throw new SequenceError('REVISION_CONFLICT', '素材のゴミ箱の一覧を読み取れませんでした。この版の素材がそろっているか確かめられないため、戻す・複製するのをやめました。ゴミ箱を開き直してから、もう一度やり直してください');
    missing.push(asset);
  }
  return missing;
}
/** 素材の場所にファイルがあるか。trash は今のゴミ箱の一覧でその素材に当たる項目の ID（読めない・当たらなければ空）。 */
export type VersionAssetPresence = (file: string, trash: readonly string[]) => boolean;
/**
 * missingVersionAssets が有無を問う素材（観測と確かめの両方がこれを使う）。今の文書に無い素材と、今の文書にも載るがゴミ箱にある素材。
 * ゴミ箱の一覧が読めない時は今の文書にも載る素材も問う（trashUnreadable）。今の文書と同じで、ゴミ箱にも無い素材は問わない。
 * trash: その素材に当たるゴミ箱の項目の ID（観測の表が、観測の後にゴミ箱へ移された素材を見分けるのに使う）。
 */
export function versionAssetQuestions(project: string, document: SequenceDocument, current?: SequenceDocument | null):
  Array<{ asset: SequenceAsset; trashUnreadable: boolean; trash: readonly string[] }> {
  const inCurrent = new Set((current?.assets ?? []).map(asset => `${asset.id}\0${asset.file}`));
  // ゴミ箱の一覧は素材がある時に 1 回だけ読む（undefined = まだ読んでいない、null = 読めない）。
  // 素材の組は素材 ID で、旧画面で捨てた素材（public/ の元ファイル。素材 ID を持たない）は元の場所（projectPathKey でそろえた形）で当てる。
  let trashed: { ids: ReadonlyMap<string, string[]>; files: ReadonlyMap<string, string[]> } | null | undefined;
  const group = (pairs: Array<[string, string]>) => {
    const map = new Map<string, string[]>();
    for (const [key, id] of pairs) map.set(key, [...(map.get(key) ?? []), id]);
    return map;
  };
  const trashedMaps = () => {
    if (trashed === undefined) {
      const entries = listTrashIfReadable(project);
      trashed = entries && { ids: group(entries.filter(isAssetTrashEntry).map(entry => [entry.assetId, entry.id])),
        files: group(entries.filter(entry => !isAssetTrashEntry(entry)).map(entry => [projectPathKey(entry.originalPath), entry.id])) };
    }
    return trashed;
  };
  const trashOf = (asset: SequenceAsset): string[] | null => {
    const maps = trashedMaps();
    return maps && [...(maps.ids.get(asset.id) ?? []), ...(maps.files.get(projectPathKey(asset.file)) ?? [])];
  };
  const questions: Array<{ asset: SequenceAsset; trashUnreadable: boolean; trash: readonly string[] }> = [];
  for (const asset of document.assets) {
    const trash = trashOf(asset);
    if (!inCurrent.has(`${asset.id}\0${asset.file}`)) { questions.push({ asset, trashUnreadable: false, trash: trash ?? [] }); continue; }
    if (!trash) questions.push({ asset, trashUnreadable: true, trash: [] });
    else if (trash.length) questions.push({ asset, trashUnreadable: false, trash });
  }
  return questions;
}
/**
 * 戻す前の確かめに使う素材の有無の表。versionAssetQuestions が問う素材だけを、締め切りつきの非同期で 1 回ずつ観測する
 * （応答しなければ 503）。表に無い素材は「無い」（確かめの間に問う素材が増えても、見逃さない側）。
 * 観測の前のゴミ箱の一覧に無かった項目が確かめの時に当たれば「無い」（ほかの素材の観測を待つ間にゴミ箱へ移された素材を
 * 観測の結果で「ある」としない。前からゴミ箱にあり、同じ物を取り込み直した素材は観測のとおり）。
 */
export async function observeVersionAssets(project: string, document: SequenceDocument, current?: SequenceDocument | null): Promise<VersionAssetPresence> {
  const observed = new Map<string, { state: 'present' | 'absent' | 'unknown'; trash: Set<string> }>();
  const questions = versionAssetQuestions(project, document, current);
  for (const { asset, trash } of questions) {
    const seen = observed.get(asset.file) ?? { state: 'unknown' as const, trash: new Set<string>() };
    for (const id of trash) seen.trash.add(id);
    observed.set(asset.file, seen);
  }
  for (const [file, seen] of observed) seen.state = await observeAssetEntry(join(project, file));
  return (file, trash) => {
    const seen = observed.get(file);
    return seen?.state === 'present' && trash.every(id => seen.trash.has(id));
  };
}
/**
 * 素材の場所の状態（リンクはたどらない）。通常のファイルかリンクなら present、無い（ENOENT）なら absent、
 * ほか（フォルダ等の使えない物・読み取りの失敗）は unknown。戻す・複製の確かめは present だけを「ある」とする
 * （読み込みが受け付けない物を「ある」とすると、成功と出て再生できない版・案件ができる）。
 */
export function usableAssetEntry(path: string): 'present' | 'absent' | 'unknown' {
  try { const info = lstatSync(path); return info.isFile() || info.isSymbolicLink() ? 'present' : 'unknown'; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'unknown'; }
}
/** 戻す・複製の前の素材と参照先を調べる待ちの上限。外付けの回転待ちより長く、画面の操作を待たせすぎない長さ（試験で縮める）。 */
export const versionCheckTesting = { limitMs: 15_000 };
/**
 * usableAssetEntry と同じ判定を、締め切りつきの非同期で行う（素材は外付けの案件に置かれることが多い。同期では調べない）。
 * 応答しなければ 503 で、何も変えない。
 */
export async function observeAssetEntry(path: string): Promise<'present' | 'absent' | 'unknown'> {
  try {
    const info = await watchedFs('lstat', path, () => lstat(path), { limitMs: versionCheckTesting.limitMs });
    return info.isFile() || info.isSymbolicLink() ? 'present' : 'unknown';
  } catch (error) {
    if (isUnresponsiveFileError(error)) throw new HttpError(503, '素材のドライブが応答しません。ドライブの接続を確かめてから、もう一度やり直してください');
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'unknown';
  }
}
/**
 * 戻す・別案として複製する前に、版の参照素材の参照先があるかを確かめる（リンクだけ残って参照先が消えた・ドライブを外した版は、
 * 戻すと成功と出て再生できない）。今の文書にも同じ場所の同じ参照素材があれば数えない（今と同じで、戻しても悪くならない）。
 * 参照先は外付けのドライブのことが多いので同期では調べない（応答しないドライブでサーバー全体を止めない）。応答しなければ 503。
 * リンクそのものの有無は assertVersionAssetsPresent が見る。欠けがあれば REVISION_CONFLICT（409）で、何も変えない。
 */
export async function assertVersionReferenceTargetsPresent(project: string, document: SequenceDocument, current?: SequenceDocument | null): Promise<void> {
  const inCurrent = new Set((current?.assets ?? []).map(asset => `${asset.id}\0${asset.file}`));
  const missing: SequenceAsset[] = [];
  for (const asset of document.assets) {
    if (!isSequenceReferenceFile(asset.file) || inCurrent.has(`${asset.id}\0${asset.file}`)) continue;
    const path = join(project, asset.file);
    // 参照素材の読み込みは通常のファイルしか受け付けないので、ファイルでなければ（同じ名前のフォルダ等）欠けとして数える。
    try { if (!(await watchedFs('stat', path, () => stat(path), { limitMs: versionCheckTesting.limitMs })).isFile()) missing.push(asset); }
    catch (error) {
      if (isUnresponsiveFileError(error)) throw new HttpError(503, '参照素材の参照先のドライブが応答しません。ドライブの接続を確かめてから、もう一度やり直してください');
      missing.push(asset);
    }
  }
  if (!missing.length) return;
  const names = missing.slice(0, 3).map(asset => `「${asset.name}」`).join('') + (missing.length > 3 ? ` ほか ${missing.length - 3} 件` : '');
  throw new SequenceError('REVISION_CONFLICT', `この版で使う参照素材${names}の参照先が見つかりません。ドライブの接続を確かめてから、もう一度やり直してください`);
}
/** 画面が見ている版の中身ハッシュと目録の版が違えば REVISION_CONFLICT（409）。手での自動保存は同じ版 ID のまま中身を更新する。 */
export function assertVersionContentHash(entry: VersionEntry, expectedContentHash: string): void {
  if (entry.contentHash !== expectedContentHash) throw new SequenceError('REVISION_CONFLICT', 'この版の中身が更新されました。一覧を読み直してください');
}
/** 戻す・別案として複製する前に、版の素材が案件にそろっているかを確かめる。欠けがあれば REVISION_CONFLICT（409）で、何も変えない。 */
export function assertVersionAssetsPresent(project: string, document: SequenceDocument, current?: SequenceDocument | null,
  present?: VersionAssetPresence): void {
  const missing = missingVersionAssets(project, document, current, present);
  if (!missing.length) return;
  const names = missing.slice(0, 3).map(asset => `「${asset.name}」`).join('') + (missing.length > 3 ? ` ほか ${missing.length - 3} 件` : '');
  throw new SequenceError('REVISION_CONFLICT', `この版で使う${names}が案件にありません。素材のゴミ箱にある時は、ゴミ箱から戻してから、もう一度やり直してください`);
}
