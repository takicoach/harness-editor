import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SequenceError } from '../../core/sequence/errors';
import { SaveLock } from '../saveLock';
import type { ThumbnailDocument } from '../../core/thumbnail/model';
import { parseThumbnail, serializeThumbnail, thumbnailContentBytes } from '../../core/thumbnail/validate';

// 保存先の .harness だけを作る。案件フォルダそのものは作らない（消えた案件の名前で中身の無いフォルダを残さない・2026-10-15）。
function ensureHarnessDirectory(directory: string): void {
  try { mkdirSync(directory); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
}

export const THUMBNAIL_FILE = 'thumbnail.v1.json';
export const THUMBNAIL_BACKUP_FILE = 'thumbnail.v1.bak.json';
export const THUMBNAIL_LOCK_FILE = 'thumbnail.save.lock';
interface SavedReceipt { executionId: string; requestHash: string; savedRevision: number; contentHash: string }
interface StoredThumbnail { format: 'harness-thumbnail'; version: 1; document: ThumbnailDocument; receipts: SavedReceipt[] }
export interface SaveThumbnailRequest { expectedSavedRevision: number | null; executionId: string; document: ThumbnailDocument }
export interface SavedThumbnail { document: ThumbnailDocument; contentHash: string; savedRevision: number }
export interface SaveThumbnailResult extends SavedThumbnail { replayed: boolean; appliedRevision: number }
export type ThumbnailLoad = { kind: 'missing' } | { kind: 'ok'; saved: SavedThumbnail } | { kind: 'broken'; preservedFile: string };
type RawRead = { kind: 'missing' } | { kind: 'ok'; stored: StoredThumbnail; raw: string } | { kind: 'broken'; preservedFile: string };

const hash = (text: string): string => createHash('sha256').update(text).digest('hex');
export const thumbnailContentHash = (document: ThumbnailDocument): string => hash(thumbnailContentBytes(document));
const stamp = (): string => new Date().toISOString().replace(/[:.]/g, '-');
function conflict(message: string): never { throw new SequenceError('REVISION_CONFLICT', message); }
/** ロックの持ち主判定は共通部品（saveLock）へ移した。既存の import 先として名前を残す。 */
export { saveProcessAlive as processAlive } from '../saveLock';
function parseStored(raw: string): StoredThumbnail {
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('サムネの保存形式が不正です');
  const data = value as Partial<StoredThumbnail>;
  if (data.format !== 'harness-thumbnail' || data.version !== 1 || !Array.isArray(data.receipts)) throw new Error('サムネの保存形式が不正です');
  const document = parseThumbnail(JSON.stringify(data.document));
  if (data.receipts.length > 64 || data.receipts.some(receipt => !receipt || typeof receipt !== 'object' || typeof receipt.executionId !== 'string'
    || !/^[a-f0-9]{64}$/.test(String(receipt.requestHash)) || !/^[a-f0-9]{64}$/.test(String(receipt.contentHash))
    || !Number.isSafeInteger(receipt.savedRevision) || receipt.savedRevision < 0 || receipt.savedRevision > document.revision)
    || new Set(data.receipts.map(receipt => receipt.executionId)).size !== data.receipts.length) throw new Error('保存処理の記録が不正です');
  return { format: 'harness-thumbnail', version: 1, document, receipts: data.receipts };
}

/** 呼び出し側が許可済みの案件フォルダーを渡す。クライアントのパスは受け取らない。 */
export class ThumbnailStore {
  readonly projectDirectory: string;
  readonly directory: string;
  readonly file: string;
  readonly backupFile: string;
  readonly lockFile: string;
  private readonly lock: SaveLock;
  constructor(projectDirectory: string) {
    this.projectDirectory = realpathSync(projectDirectory);
    this.directory = join(this.projectDirectory, '.harness');
    this.file = join(this.directory, THUMBNAIL_FILE);
    this.backupFile = join(this.directory, THUMBNAIL_BACKUP_FILE);
    this.lockFile = join(this.directory, THUMBNAIL_LOCK_FILE);
    this.lock = new SaveLock(this.lockFile);
    this.assertDirectory();
  }
  private assertDirectory(): void {
    if (!existsSync(this.directory)) return;
    const info = lstatSync(this.directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('サムネの保存先が通常のフォルダーではありません');
  }
  /** 壊れていたら thumbnail.v1.broken-<日時>.json に改名して保全する（消さない・上書きしない）。 */
  private read(): RawRead {
    this.assertDirectory();
    if (!existsSync(this.file)) return { kind: 'missing' };
    const info = lstatSync(this.file);
    if (info.isFile() && !info.isSymbolicLink() && info.size <= 16 * 1024 * 1024) {
      const raw = readFileSync(this.file, 'utf8');
      try { return { kind: 'ok', stored: parseStored(raw), raw }; } catch { /* 下で保全する */ }
    }
    const preservedFile = `thumbnail.v1.broken-${stamp()}.json`;
    renameSync(this.file, join(this.directory, preservedFile));
    return { kind: 'broken', preservedFile };
  }
  load(): ThumbnailLoad {
    const current = this.read();
    if (current.kind !== 'ok') return current;
    const document = current.stored.document;
    return { kind: 'ok', saved: { document, savedRevision: document.revision, contentHash: thumbnailContentHash(document) } };
  }
  brokenFiles(): string[] {
    if (!existsSync(this.directory)) return [];
    return readdirSync(this.directory).filter(name => /^thumbnail\.v1\.broken-.+\.json$/.test(name)).sort();
  }
  hasBackup(): boolean {
    try { parseStored(readFileSync(this.backupFile, 'utf8')); return true; } catch { return false; }
  }
  save(request: SaveThumbnailRequest): SaveThumbnailResult {
    // ロックを取る前に検証・複製する。不正な要求で保存済みの状態を変えない。
    const document = parseThumbnail(serializeThumbnail(request.document));
    if (typeof request.executionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(request.executionId)
      || (request.expectedSavedRevision !== null && (!Number.isSafeInteger(request.expectedSavedRevision) || request.expectedSavedRevision < 0))) conflict('保存要求の版または実行IDが不正です');
    const contentHash = thumbnailContentHash(document), requestHash = hash(JSON.stringify([request.expectedSavedRevision, document.revision, contentHash]));
    this.assertDirectory(); ensureHarnessDirectory(this.directory);
    const lock = this.lock.acquire();
    let temporary: string | undefined;
    try {
      const previous = this.read();
      if (previous.kind === 'broken') conflict(`保存済みのサムネが壊れていたため ${previous.preservedFile} として保全しました。読み直してください`);
      const stored = previous.kind === 'ok' ? previous.stored : null;
      const replay = stored?.receipts.find(receipt => receipt.executionId === request.executionId);
      if (replay) {
        if (replay.requestHash !== requestHash) conflict('同じ保存IDに異なる内容があります');
        return { document: structuredClone(stored!.document), contentHash: thumbnailContentHash(stored!.document), savedRevision: stored!.document.revision,
          appliedRevision: replay.savedRevision, replayed: true };
      }
      if (request.expectedSavedRevision !== (stored?.document.revision ?? null)) conflict('保存済みのサムネが更新されています。読み直してください');
      if (stored && (document.revision < stored.document.revision
        || (document.revision === stored.document.revision && contentHash !== thumbnailContentHash(stored.document)))) conflict('編集版を進めずに別の内容を保存することはできません');
      const data: StoredThumbnail = { format: 'harness-thumbnail', version: 1, document,
        receipts: [...(stored?.receipts ?? []), { executionId: request.executionId, requestHash, savedRevision: document.revision, contentHash }].slice(-64) };
      if (previous.kind === 'ok') this.writeAtomic(this.backupFile, previous.raw);
      temporary = this.writeTemporary(JSON.stringify(data) + '\n');
      if (!this.lock.owns(lock.nonce)) conflict('保存の排他が失われました。読み直してから保存してください');
      renameSync(temporary, this.file); temporary = undefined;
      // rename の後の失敗は「結果不明」。再送は受領記録で照合する。
      this.syncDirectory();
      return { document, contentHash, savedRevision: document.revision, appliedRevision: document.revision, replayed: false };
    } finally {
      if (temporary) { try { unlinkSync(temporary); } catch { /* 元の文書は無傷 */ } }
      closeSync(lock.fd);
      this.lock.release(lock.nonce);
    }
  }
  recoverFromBackup(executionId: string): SaveThumbnailResult {
    let backup: StoredThumbnail;
    try { backup = parseStored(readFileSync(this.backupFile, 'utf8')); }
    catch { throw new SequenceError('MISSING_TARGET', '使える控えがありません'); }
    return this.save({ expectedSavedRevision: null, executionId, document: backup.document });
  }
  /** 衝突時に未保存の内容を退避する。既存のファイルは上書きしない。 */
  evacuate(document: ThumbnailDocument): string {
    ensureHarnessDirectory(this.directory);
    const name = `thumbnail.v1.unsaved-${stamp()}-${randomUUID().slice(0, 8)}.json`, fd = openSync(join(this.directory, name), 'wx', 0o600);
    try { writeFileSync(fd, JSON.stringify({ format: 'harness-thumbnail', version: 1, document, receipts: [] }) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
    return name;
  }
  private writeTemporary(content: string): string {
    const temporary = join(this.directory, `thumbnail.v1.${randomUUID()}.tmp`), fd = openSync(temporary, 'wx', 0o600);
    try { writeFileSync(fd, content); fsyncSync(fd); } finally { closeSync(fd); }
    return temporary;
  }
  private writeAtomic(target: string, content: string): void {
    const temporary = this.writeTemporary(content);
    try { renameSync(temporary, target); }
    catch (error) { try { unlinkSync(temporary); } catch { /* 無視 */ } throw error; }
  }
  private syncDirectory(): void {
    if (process.platform === 'win32') return;
    const directory = openSync(this.directory, 'r');
    try { fsyncSync(directory); } finally { closeSync(directory); }
  }
}
