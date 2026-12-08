import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SequenceError } from '../../core/sequence/errors';
import { SaveLock } from '../saveLock';
import type { SequenceAsset, SequenceDocument } from '../../core/sequence/model';
import { canonicalSequenceContentBytes, parseSequence, sequenceContentBytes, serializeSequence } from '../../core/sequence/validate';
import { documentForStorage, readStoredDocument, type StoredSequenceDocument } from './storedFolderHierarchy';

interface SavedReceipt { executionId: string; requestHash: string; savedRevision: number; contentHash: string }
interface StoredSequence {
  format: 'harness-sequence';
  version: 2;
  document: StoredSequenceDocument;
  /** Same atomic file as the document, so acknowledgement cannot precede commit. */
  receipts: SavedReceipt[];
}
export interface SaveSequenceRequest {
  expectedSavedRevision: number | null;
  expectedContentHash?: string;
  executionId: string;
  document: SequenceDocument;
}
export interface SavedSequence {
  document: SequenceDocument;
  contentHash: string;
  savedRevision: number;
}
export interface SaveSequenceResult extends SavedSequence {
  replayed: boolean;
  appliedRevision: number;
}
const hash = (text: string): string => createHash('sha256').update(text).digest('hex');
export const sequenceContentHash = (document: SequenceDocument): string => hash(sequenceContentBytes(document));

// Private snapshots never escape this module. Bound retained projects AND bytes.
interface Snapshot { rawHash: string; stored: StoredSequence; contentHash: string; bytes: number }
const snapshots = new Map<string, Snapshot>();
function remember(file: string, snapshot: Snapshot): void {
  snapshots.delete(file); snapshots.set(file, snapshot);
  let bytes = [...snapshots.values()].reduce((sum, item) => sum + item.bytes, 0);
  while (snapshots.size > 8 || bytes > 64 * 1024 * 1024) {
    const key = snapshots.keys().next().value!;
    bytes -= snapshots.get(key)!.bytes; snapshots.delete(key);
  }
}
// 読むだけの経路専用。保存ファイルの識別情報（dev・ino・size・mtime・ctime）ごとに素材の索引を使い回す（設計 §2-4）。
const assetIndexes = new Map<string, { identity: string; assets: ReadonlyMap<string, SequenceAsset> }>();
function deepFreeze<T>(value: T): T { if (value && typeof value === 'object') { for (const child of Object.values(value)) deepFreeze(child); Object.freeze(value); } return value; }

/** The caller must resolve an allowed project first; this class never accepts a client path. */
export class SequenceStore {
  readonly projectDirectory: string;
  private readonly directory: string;
  readonly file: string;
  private readonly lock: SaveLock;

  constructor(projectDirectory: string) {
    this.projectDirectory = realpathSync(projectDirectory);
    this.directory = join(this.projectDirectory, '.harness');
    this.file = join(this.directory, 'project.v2.json');
    this.lock = new SaveLock(join(this.directory, 'sequence.save.lock'), '別の保存処理が進行中です。保存状態を再確認してください');
    this.assertDirectory();
  }
  private assertDirectory(): void {
    if (existsSync(this.directory)) {
      const info = lstatSync(this.directory);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('編集データの保存先が通常のフォルダーではありません');
    }
  }
  private readRaw(): { raw: string; rawHash: string } | null {
    this.assertDirectory();
    if (!existsSync(this.file)) { snapshots.delete(this.file); return null; }
    const info = lstatSync(this.file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024 * 1024) throw new Error('編集データの保存ファイルが不正です');
    // Read/hash the small editing JSON even on cache hits: revision/mtime alone
    // miss external in-place changes and atomic replacements with preserved times.
    const raw = readFileSync(this.file, 'utf8');
    return { raw, rawHash: hash(raw) };
  }
  private readSnapshot(): Snapshot | null {
    const read = this.readRaw();
    return read ? this.snapshotOf(read.raw, read.rawHash) : null;
  }
  private snapshotOf(raw: string, rawHash: string): Snapshot {
    const cached = snapshots.get(this.file);
    if (cached?.rawHash === rawHash) { remember(this.file, cached); return cached; }
    snapshots.delete(this.file);
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') throw new Error('編集データの保存形式が不正です');
    const data = value as Partial<StoredSequence>;
    if (data.format !== 'harness-sequence' || data.version !== 2 || !Array.isArray(data.receipts)) throw new Error('編集データの保存形式が不正です');
    // 保存ファイルの JSON は上で 1 回だけ解析する（文書だけを文字列へ戻して読み直さない）。
    if (data.document === undefined) throw new SequenceError('INVALID_DOCUMENT', '編集データのJSONを読み取れません');
    const document = readStoredDocument(data.document);
    if (data.receipts.length > 64 || data.receipts.some(receipt => !receipt || typeof receipt.executionId !== 'string'
      || !/^[a-f0-9]{64}$/.test(receipt.requestHash) || !/^[a-f0-9]{64}$/.test(receipt.contentHash)
      || !Number.isSafeInteger(receipt.savedRevision) || receipt.savedRevision < 0 || receipt.savedRevision > document.revision)
      || new Set(data.receipts.map(r => r.executionId)).size !== data.receipts.length) throw new Error('保存処理の記録が不正です');
    const snapshot: Snapshot = { rawHash, stored: { format: 'harness-sequence', version: 2, document, receipts: data.receipts },
      contentHash: hash(canonicalSequenceContentBytes(document)), bytes: Buffer.byteLength(raw) };
    remember(this.file, snapshot); return snapshot;
  }
  /**
   * 一覧（看板）用。保存ファイルの中身（読んで SHA-256）が前回と同じなら、前回の derive の結果を返して文書を解析し直さない。
   * 中身が変われば（時刻を保った書き換えも）解析し直す。不正なファイルは load() と同じく毎回投げる。
   * derive には控えの文書をそのまま渡すので、書き換えてはいけない。結果は文書を持たない小さな値にする。
   */
  digest<T>(cache: Map<string, { rawHash: string; value: T }>, derive: (saved: SavedSequence) => T): T | null {
    const read = this.readRaw();
    if (!read) { cache.delete(this.file); return null; }
    const hit = cache.get(this.file);
    if (hit?.rawHash === read.rawHash) return hit.value;
    const snapshot = this.snapshotOf(read.raw, read.rawHash);
    const value = derive({ document: snapshot.stored.document, savedRevision: snapshot.stored.document.revision, contentHash: snapshot.contentHash });
    cache.delete(this.file); cache.set(this.file, { rawHash: read.rawHash, value });
    return value;
  }
  load(): SavedSequence | null {
    const snapshot = this.readSnapshot();
    return snapshot ? { document: structuredClone(snapshot.stored.document), savedRevision: snapshot.stored.document.revision, contentHash: snapshot.contentHash } : null;
  }
  /**
   * 確かめ用（完全削除など、無いとみなすと素材を消す判断）。保存ファイルが無い（ENOENT）時だけ null。
   * ほかの読み取りの失敗・通常のファイルでない・中身が不正は投げる（load() の existsSync は失敗も「無い」と読む）。
   */
  loadForCheck(): SavedSequence | null {
    try { lstatSync(this.file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
    const snapshot = this.readSnapshot();
    if (!snapshot) throw Object.assign(new Error('編集データの保存ファイルの有無を確かめられませんでした'), { code: 'EIO' });
    return { document: structuredClone(snapshot.stored.document), savedRevision: snapshot.stored.document.revision, contentHash: snapshot.contentHash };
  }
  /** Revision/hash only. The same read+hash as load() (in-place edits with preserved times stay visible), without cloning the document. */
  peek(): { savedRevision: number; contentHash: string; clipCount: number } | null {
    const snapshot = this.readSnapshot();
    return snapshot ? { savedRevision: snapshot.stored.document.revision, contentHash: snapshot.contentHash, clipCount: snapshot.stored.document.clips.length } : null;
  }
  /**
   * 素材・波形・音声・軽量版・コマ絵の経路だけが使う素材の索引。保存ファイルの識別情報が同じ間は読み直し・SHA-256・複製をしない。
   * 外部変更の検出（peek/load の内容ハッシュ）とは分ける。
   */
  assetIndex(): ReadonlyMap<string, SequenceAsset> | null {
    this.assertDirectory();
    if (!existsSync(this.file)) { assetIndexes.delete(this.file); return null; }
    const info = lstatSync(this.file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024 * 1024) throw new Error('編集データの保存ファイルが不正です');
    const identity = JSON.stringify([info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs]), cached = assetIndexes.get(this.file);
    if (cached?.identity === identity) return cached.assets;
    const snapshot = this.readSnapshot();
    if (!snapshot) { assetIndexes.delete(this.file); return null; }
    const assets: ReadonlyMap<string, SequenceAsset> = new Map(snapshot.stored.document.assets.map(asset => [asset.id, deepFreeze(structuredClone(asset))] as const));
    assetIndexes.delete(this.file); assetIndexes.set(this.file, { identity, assets });
    while (assetIndexes.size > 8) assetIndexes.delete(assetIndexes.keys().next().value!);
    return assets;
  }

  /**
   * 本体の保存の鍵を持ったまま body を行う（同期。鍵の中で await しない）。取れなければ待たずに busy() の誤り。再入はできない。
   * 版の履歴の記録（保存の外から）と素材のゴミ箱の完全削除が、その間に別のサーバーが保存・記録しないようにするために使う。
   * body に渡す stillHeld は、鍵をまだ自分が持っているか（保存 1 回の上限を超えて回収され、他者の鍵になっていれば false）。
   */
  holdSaveLock<T>(body: (stillHeld: () => boolean) => T, busy: () => Error): T {
    this.assertDirectory();
    let lock: ReturnType<SaveLock['acquire']>;
    try { lock = this.lock.acquire(); }
    catch (error) { if (error instanceof SequenceError && error.code === 'REVISION_CONFLICT') throw busy(); throw error; }
    try { return body(() => this.lock.owns(lock.nonce)); }
    finally { try { closeSync(lock.fd); } catch { /* 閉じ済み */ } this.lock.release(lock.nonce); }
  }

  hasReceipt(executionId: string, revision: number, contentHash: string): boolean {
    return this.readSnapshot()?.stored.receipts.some(receipt => receipt.executionId === executionId
      && receipt.savedRevision === revision && receipt.contentHash === contentHash) ?? false;
  }

  /**
   * whileLocked: 新しく書いた保存の後、保存の鍵を外す前に呼ぶ（同じ保存の再送では呼ばない）。版の記録の節目を、完全削除
   * （本体の保存の鍵も持って確かめる）から見える形にするために使う。失敗しても保存は成功のまま（警告だけ）。
   */
  save(request: SaveSequenceRequest, options: { whileLocked?: (saved: SaveSequenceResult) => void } = {}): SaveSequenceResult {
    // Validate/copy before taking the file lock. Never let a malformed request alter saved state.
    const document = parseSequence(serializeSequence(request.document));
    if(Object.hasOwn(document,'materialFolderParents'))throw new SequenceError('INVALID_DOCUMENT','素材フォルダの保存用情報は編集データに指定できません');
    if (typeof request.executionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(request.executionId)
      || (request.expectedSavedRevision !== null && (!Number.isSafeInteger(request.expectedSavedRevision) || request.expectedSavedRevision < 0))) {
      throw new SequenceError('REVISION_CONFLICT', '保存要求の版または実行IDが不正です');
    }
    const contentHash = sequenceContentHash(document);
    const requestHash = hash(JSON.stringify([request.expectedSavedRevision, document.revision, contentHash, ...(request.expectedContentHash === undefined ? [] : [request.expectedContentHash])]));
    this.assertDirectory(); mkdirSync(this.directory, { recursive: true });
    // 落ちたプロセスのロックは saveLock が回収する（スライド・サムネと同じ判定）。
    const lock = this.lock.acquire();
    let temporary: string | undefined;
    try {
      const previousSnapshot = this.readSnapshot(), previous = previousSnapshot?.stored;
      const replay = previous?.receipts.find(receipt => receipt.executionId === request.executionId);
      if (replay) {
        if (replay.requestHash !== requestHash) throw new SequenceError('REVISION_CONFLICT', '同じ保存IDに異なる内容があります');
        return { document: structuredClone(previous!.document), contentHash: previousSnapshot!.contentHash, savedRevision: previous!.document.revision,
          appliedRevision: replay.savedRevision, replayed: true };
      }
      if (request.expectedContentHash !== undefined && request.expectedContentHash !== previousSnapshot?.contentHash)
        throw new SequenceError('REVISION_CONFLICT', '保存済みの内容が外部で変更されています');
      const savedRevision = previous?.document.revision ?? null;
      if (request.expectedSavedRevision !== savedRevision) throw new SequenceError('REVISION_CONFLICT', '保存済みの内容が更新されています。現在の保存版を確認してください');
      if (previous && (document.revision < previous.document.revision
        || (document.revision === previous.document.revision && contentHash !== previousSnapshot!.contentHash))) {
        throw new SequenceError('REVISION_CONFLICT', '編集版を進めずに別の内容を保存することはできません');
      }
      const receipt: SavedReceipt = { executionId: request.executionId, requestHash, savedRevision: document.revision, contentHash };
      const data: StoredSequence = { format: 'harness-sequence', version: 2, document:documentForStorage(document), receipts: [...(previous?.receipts ?? []), receipt].slice(-64) };
      temporary = join(this.directory, `project.v2.${randomUUID()}.tmp`);
      const fd = openSync(temporary, 'wx', 0o600);
      try { writeFileSync(fd, JSON.stringify(data) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
      // 回収されて他者の新しいロックになっていたら、この保存は排他を失っている。
      if (!this.lock.owns(lock.nonce)) throw new SequenceError('REVISION_CONFLICT', '保存の排他が失われました。読み直してから保存してください');
      renameSync(temporary, this.file); temporary = undefined;
      // On POSIX persist the directory entry too. A failure after rename is an unknown result,
      // resolved by the receipt on retry rather than reporting an uncommitted success.
      if (process.platform !== 'win32') {
        const dir = openSync(this.directory, 'r');
        try { fsyncSync(dir); } finally { closeSync(dir); }
      }
      const result: SaveSequenceResult = { document, contentHash, savedRevision: document.revision, appliedRevision: document.revision, replayed: false };
      if (options.whileLocked) {
        try { options.whileLocked(result); }
        catch (error) { console.warn('[sequence] 保存の後の処理に失敗しました（保存は済んでいます）', error); }
      }
      return result;
    } finally {
      if (temporary) { try { unlinkSync(temporary); } catch { /* Original document remains intact. */ } }
      closeSync(lock.fd); this.lock.release(lock.nonce);
    }
  }
}
