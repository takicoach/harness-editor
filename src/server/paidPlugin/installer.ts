import { createHash, type KeyObject } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rename, rm, rmdir, unlink, writeFile, type FileHandle } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { UnresponsiveFileError, volumeOf, volumeStalled, watchedFs } from '../sequence/fsWatch';
import { PluginInstallError } from './errors';
import { checkCompatibility, isVersion, readSignedPlugin, validatePayload, type PluginId, type PluginInventory, type PluginManifest } from './manifest';
import { MAX_PLUGIN_BYTES, MAX_PLUGIN_FILES, readZipEntry, readZipIndex, streamZipEntry, type ZipLimits } from './zip';

export type { PluginInventory } from './manifest';

export interface PluginInstallerOptions {
  pluginsRoot: string;
  trustedKeys: ReadonlyMap<string, KeyObject>;
  appVersion: string;
  pluginApi: number;
  /** Read a fresh inventory when inspecting and again before committing. */
  inventory: () => PluginInventory | Promise<PluginInventory>;
  /** May lower the package limits without permitting larger archives. */
  limits?: Partial<ZipLimits>;
  /** May lower the per-operation deadline for discovery and the confirmation snapshot. */
  fileWaitMs?: number;
}
export interface PluginCandidate {
  readonly id: PluginId;
  readonly name: string;
  readonly version: string;
  readonly kind: PluginManifest['kind'];
  readonly archiveSha256: string;
  readonly manifestSha256: string;
}
interface StageDirectory { path: string; root: string; device: number; inode: number }
interface StagedCandidate extends StageDirectory { wrapped: boolean; digest: string }

const MAX_DISCOVERED = 20;
const SNAPSHOT = 'archive.zip';
const PAYLOAD = 'payload';
const FILE_WAIT_MS = 5_000;
const installing = new Set<string>(); // Electron main owns all commits. No lock file survives a process exit.
const stalledReads = new Map<string, number>();
const digest = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const errno = (error: unknown) => error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
const exists = () => new PluginInstallError('exists', '同じ版のプラグインが格納先にあります');
const wrongFile = () => new PluginInstallError('path', '通常のファイルかフォルダを指定してください');

async function ownDirectory(path: string, recursive = false, limitMs?: number): Promise<void> {
  try { await watchedFs('write', path, () => mkdir(path, { recursive, mode: 0o700 }), { limitMs }); } catch (error) {
    if (errno(error) !== 'EEXIST') throw error;
  }
  if (!(await existingPath(path, limitMs))?.isDirectory()) throw wrongFile();
}

async function existingPath(path: string, limitMs?: number) {
  return watchedFs('lstat', path, () => lstat(path), { limitMs }).catch((error: unknown) => {
    if (errno(error) !== 'ENOENT') throw error;
  });
}

const insideStaging = async (stage: StageDirectory, limitMs?: number): Promise<boolean> =>
  Boolean((await existingPath(stage.root, limitMs))?.isDirectory() && (await existingPath(dirname(stage.path), limitMs))?.isDirectory());

async function checkStage(stage: StageDirectory, limitMs?: number): Promise<void> {
  if (!await insideStaging(stage, limitMs)) throw wrongFile();
  const entry = await existingPath(stage.path, limitMs);
  if (!entry?.isDirectory() || entry.dev !== stage.device || entry.ino !== stage.inode) throw wrongFile();
}

async function removeStage(stage: StageDirectory, limitMs?: number, unlinkReplacedLink = true): Promise<boolean> {
  if (!await insideStaging(stage, limitMs)) return false;
  const entry = await existingPath(stage.path, limitMs);
  if (unlinkReplacedLink && entry?.isSymbolicLink()) await watchedFs('remove', stage.path, () => unlink(stage.path), { limitMs });
  else if (entry?.isDirectory() && entry.dev === stage.device && entry.ino === stage.inode)
    await watchedFs('removeTree', stage.path, () => rm(stage.path, { recursive: true, force: true }), { limitMs });
  else return false;
  return true;
}

function abandonedStage(name: string): boolean {
  const match = /^package-(?:([1-9][0-9]{0,9})-)?[A-Za-z0-9]{6}$/.exec(name);
  if (!match) return false;
  if (!match[1]) return true; // Stages written before they carried the installer PID.
  try { process.kill(Number(match[1]), 0); return false; }
  catch (error) { return errno(error) === 'ESRCH'; }
}

async function cleanStaging(pluginsRoot: string, limitMs: number): Promise<boolean> {
  const uid = process.getuid?.();
  if (uid === undefined || !(await existingPath(pluginsRoot, limitMs))?.isDirectory()) return false;
  const root = await watchedFs('realpath', pluginsRoot, () => realpath(pluginsRoot), { limitMs });
  if (installing.has(root)) return false;
  const staging = join(root, '.staging'), parent = await existingPath(staging, limitMs);
  if (!parent?.isDirectory() || parent.uid !== uid || (parent.mode & 0o077) !== 0) return false;
  const names = await watchedFs('readdir', staging, () => readdir(staging), { limitMs });
  let cleaned = false;
  for (const name of names) {
    if (installing.has(root)) return cleaned;
    if (!abandonedStage(name)) continue;
    const path = join(staging, name);
    try {
      const entry = await existingPath(path, limitMs);
      if (!entry?.isDirectory() || entry.uid !== uid || entry.dev !== parent.dev || (entry.mode & 0o077) !== 0) continue;
      const files = await watchedFs('readdir', path, () => readdir(path, { withFileTypes: true }), { limitMs });
      if (files.some(file => !(file.name === SNAPSHOT && file.isFile()) && !(file.name === PAYLOAD && file.isDirectory()))) continue;
      if (installing.has(root)) return cleaned;
      cleaned = await removeStage({ path, root, device: entry.dev, inode: entry.ino }, limitMs, false) || cleaned;
    } catch (error) {
      const code = errno(error);
      if (code === 'ENOENT') continue;
      if (!code) throw error;
      console.warn('[sme] プラグインの古い写しを片付けられませんでした:', name, code);
      // Leave the timed-out read in watchedFs and stop adding cleanup work on that volume.
      if (error instanceof UnresponsiveFileError) return cleaned;
    }
  }
  return cleaned;
}

function checkReadVolume(path: string, limitMs: number): void {
  if (stalledReads.has(volumeOf(path)) || volumeStalled(path, limitMs))
    throw new UnresponsiveFileError('read', path, limitMs);
}

/** These are bounded chunks; a stuck one must not let discovery add work for other files on this volume. */
async function readChunk<T>(path: string, read: () => Promise<T>, limitMs: number): Promise<T> {
  checkReadVolume(path, limitMs);
  let work: Promise<T> | undefined;
  try { return await watchedFs('read', path, () => work = read(), { limitMs }); }
  catch (error) {
    if (error instanceof UnresponsiveFileError && work) {
      const volume = volumeOf(path);
      stalledReads.set(volume, (stalledReads.get(volume) ?? 0) + 1);
      const release = () => {
        const count = (stalledReads.get(volume) ?? 1) - 1;
        if (count > 0) stalledReads.set(volume, count); else stalledReads.delete(volume);
      };
      void work.then(release, release);
    }
    throw error;
  }
}

async function boundedRead(path: string, limit: number, limitMs: number, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted();
  checkReadVolume(path, limitMs);
  const close = (handle: FileHandle) => watchedFs('close', path, () => handle.close(), { limitMs });
  const handle = await watchedFs('open', path, () => open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK),
    { limitMs, dispose: close }).catch((error: unknown) => {
    if (errno(error) === 'ELOOP') throw wrongFile();
    throw error;
  });
  let stuck = false;
  try {
    const stat = await watchedFs('stat', path, () => handle.stat(), { limitMs });
    if (!stat.isFile()) throw wrongFile();
    if (stat.size > limit) throw new PluginInstallError('limit', 'プラグインのファイルが大きすぎます');
    const bytes = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      signal?.throwIfAborted();
      const result = await readChunk(path, () => handle.read(bytes, offset, Math.min(64 * 1024, bytes.length - offset), offset), limitMs);
      if (result.bytesRead === 0) throw new PluginInstallError('changed', '読み取り中にプラグインが変わりました');
      offset += result.bytesRead;
    }
    if ((await readChunk(path, () => handle.read(Buffer.allocUnsafe(1), 0, 1, offset), limitMs)).bytesRead)
      throw new PluginInstallError('changed', '読み取り中にプラグインが変わりました');
    signal?.throwIfAborted();
    return bytes;
  } catch (error) {
    stuck = error instanceof UnresponsiveFileError;
    throw error;
  } finally {
    if (stuck) void close(handle).catch(() => undefined);
    else await close(handle);
  }
}

async function requireVacant(path: string): Promise<void> {
  if (await existingPath(path)) throw exists();
}

async function writeAll(handle: FileHandle, chunk: Buffer): Promise<void> {
  let offset = 0;
  while (offset < chunk.length) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset, null);
    if (bytesWritten === 0) throw new Error('プラグインのデータを書き込めませんでした');
    offset += bytesWritten;
  }
}

function lowerLimit(value: number | undefined, maximum: number): number {
  if (value === undefined) return maximum;
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new RangeError('プラグインの上限が不正です');
  return value;
}

const isPluginExtension = (name: string): boolean => ['.harnessplugin', '.zip'].includes(extname(name).toLowerCase());

/** Package inspection and staging. Only the future desktop confirmation path is to call install. */
export class PluginInstaller {
  private readonly staged = new WeakMap<PluginCandidate, StagedCandidate>();
  private readonly limits: ZipLimits;
  private readonly root: string;
  private readonly keys: ReadonlyMap<string, KeyObject>;
  private readonly fileWaitMs: number;

  constructor(private readonly options: PluginInstallerOptions) {
    if (!isVersion(options.appVersion) || !Number.isSafeInteger(options.pluginApi) || options.pluginApi < 0)
      throw new RangeError('アプリとプラグイン接続点の版が不正です');
    this.root = resolve(options.pluginsRoot);
    this.keys = new Map(options.trustedKeys);
    this.limits = { maxBytes: lowerLimit(options.limits?.maxBytes, MAX_PLUGIN_BYTES), maxFiles: lowerLimit(options.limits?.maxFiles, MAX_PLUGIN_FILES) };
    this.fileWaitMs = lowerLimit(options.fileWaitMs, FILE_WAIT_MS);
  }

  private async inspect(bytes: Buffer, wrapped: boolean, signal?: AbortSignal) {
    let archive = readZipIndex(bytes, this.limits);
    if (wrapped) {
      const entry = archive.entries[0];
      if (archive.entries.length !== 1 || entry?.kind !== 'file'
        || !/^[^/\\:\u0000-\u001f\u007f]+\.harnessplugin$/iu.test(entry.name))
        throw new PluginInstallError('zip', 'ZIP にプラグインファイルが一つ入っている必要があります');
      archive = readZipIndex(await readZipEntry(archive, entry, this.limits.maxBytes, signal), this.limits);
    }
    const packageData = await readSignedPlugin(archive, this.keys, signal), { manifest } = packageData;
    const inventory = await this.options.inventory();
    const payload = validatePayload(packageData, inventory.occupiedPaths);
    checkCompatibility(manifest, this.options.appVersion, this.options.pluginApi, inventory.installedVersions?.[manifest.id]);
    return { ...packageData, payload };
  }

  async prepare(source: string, signal?: AbortSignal): Promise<PluginCandidate> {
    if (!isPluginExtension(source)) throw new PluginInstallError('zip', 'プラグインファイルを選んでください');
    const wrapped = extname(source).toLowerCase() === '.zip';
    const bytes = await boundedRead(source, this.limits.maxBytes, this.fileWaitMs, signal);
    const checked = await this.inspect(bytes, wrapped, signal);
    signal?.throwIfAborted();
    await cleanStaging(this.root, this.fileWaitMs);
    return this.stageCandidate(bytes, wrapped, checked, signal);
  }

  private async stageCandidate(bytes: Buffer, wrapped: boolean, checked: { manifest: PluginManifest; rawManifest: Buffer }, signal?: AbortSignal): Promise<PluginCandidate> {
    const { manifest, rawManifest } = checked;
    const limitMs = this.fileWaitMs, { id, name, version, kind } = manifest;
    signal?.throwIfAborted();
    await ownDirectory(this.root, true, limitMs);
    const root = await watchedFs('realpath', this.root, () => realpath(this.root), { limitMs }), staging = join(root, '.staging');
    await ownDirectory(staging, false, limitMs);
    const prefix = join(staging, `package-${process.pid}-`);
    const path = await watchedFs('write', prefix, () => mkdtemp(prefix), {
      limitMs, dispose: late => watchedFs('remove', late, () => rmdir(late), { limitMs }),
    });
    const { dev: device, ino: inode } = await watchedFs('lstat', path, () => lstat(path), {
      limitMs, dispose: () => watchedFs('remove', path, () => rmdir(path), { limitMs }),
    });
    const stage = { path, root, device, inode };
    try {
      const snapshot = join(path, SNAPSHOT);
      await watchedFs('writeData', snapshot, () => writeFile(snapshot, bytes, { flag: 'wx', mode: 0o600, signal }), { limitMs });
      signal?.throwIfAborted();
      const archiveSha256 = digest(bytes), candidate = Object.freeze({ id, name, version, kind, archiveSha256, manifestSha256: digest(rawManifest) });
      this.staged.set(candidate, { ...stage, wrapped, digest: archiveSha256 });
      return candidate;
    } catch (error) {
      await removeStage(stage, limitMs).catch((cleanup: unknown) => { throw new AggregateError([error, cleanup], '作業用の写しを片付けられませんでした'); });
      throw error;
    }
  }

  cleanupAbandoned(): Promise<boolean> {
    return cleanStaging(this.root, this.fileWaitMs);
  }

  async discover(downloads: string, signal?: AbortSignal): Promise<PluginCandidate[]> {
    signal?.throwIfAborted();
    const limitMs = this.fileWaitMs;
    checkReadVolume(downloads, limitMs);
    await this.cleanupAbandoned();
    signal?.throwIfAborted();
    const directory = await watchedFs('realpath', downloads, () => realpath(downloads), { limitMs }).catch((error: unknown) => {
      if (errno(error) === 'ENOENT' || errno(error) === 'EACCES' || errno(error) === 'EPERM') return;
      throw error;
    });
    if (!directory) return [];
    checkReadVolume(directory, limitMs);
    const dir = await watchedFs('readdir', directory, () => readdir(directory, { withFileTypes: true }), { limitMs }).catch((error: unknown) => {
      if (errno(error) === 'ENOENT' || errno(error) === 'EACCES' || errno(error) === 'EPERM') return [];
      throw error;
    });
    const files: Array<{ path: string; mtime: number }> = [];
    for (const entry of dir) {
      signal?.throwIfAborted();
      if (!entry.isFile() || !isPluginExtension(entry.name)) continue;
      const path = join(directory, entry.name);
      const stat = await watchedFs('lstat', path, () => lstat(path), { limitMs }).catch((error: unknown) => {
        if (error instanceof UnresponsiveFileError || !errno(error)) throw error;
      });
      if (stat?.isFile()) files.push({ path, mtime: stat.mtimeMs });
    }
    files.sort((a, b) => b.mtime - a.mtime || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const candidates: PluginCandidate[] = [];
    try {
      for (const { path } of files.slice(0, MAX_DISCOVERED)) {
        signal?.throwIfAborted();
        const bytes = await boundedRead(path, this.limits.maxBytes, limitMs, signal).catch((error: unknown) => {
          signal?.throwIfAborted();
          if (error instanceof UnresponsiveFileError || (!(error instanceof PluginInstallError) && !errno(error))) throw error;
        });
        if (!bytes) continue;
        const wrapped = extname(path).toLowerCase() === '.zip';
        const checked = await this.inspect(bytes, wrapped, signal).catch((error: unknown) => {
          signal?.throwIfAborted();
          if (!(error instanceof PluginInstallError)) throw error;
        });
        if (checked) candidates.push(await this.stageCandidate(bytes, wrapped, checked, signal));
      }
      return candidates;
    } catch (error) {
      await Promise.all(candidates.map(candidate => this.discard(candidate))).catch((cleanup: unknown) => {
        throw new AggregateError([error, cleanup], '作業用の写しを片付けられませんでした');
      });
      throw error;
    }
  }

  async discard(candidate: PluginCandidate): Promise<void> {
    const stage = this.staged.get(candidate);
    if (!stage) return;
    this.staged.delete(candidate);
    await removeStage(stage, this.fileWaitMs);
  }

  async install(candidate: PluginCandidate, signal?: AbortSignal): Promise<string> {
    const stage = this.staged.get(candidate);
    if (!stage) throw new PluginInstallError('candidate', 'もう一度プラグインのファイルを確認してください');
    this.staged.delete(candidate);
    let ownsLock = false, committed = false;
    let failure: unknown;
    try {
      signal?.throwIfAborted();
      if (installing.has(stage.root)) throw new PluginInstallError('busy', '別のプラグインを取り込み中です');
      installing.add(stage.root);
      ownsLock = true;
      await checkStage(stage);
      const bytes = await boundedRead(join(stage.path, SNAPSHOT), this.limits.maxBytes, this.fileWaitMs, signal);
      if (digest(bytes) !== stage.digest) throw new PluginInstallError('changed', '確認したプラグインのファイルが変わりました');
      const { archive, manifest, payload, rawManifest, rawSignature } = await this.inspect(bytes, stage.wrapped, signal);
      const installRoot = join(stage.root, 'store'), parent = join(installRoot, manifest.id), destination = join(parent, manifest.version);
      await ownDirectory(installRoot);
      await ownDirectory(parent);
      await requireVacant(destination);
      const output = join(stage.path, PAYLOAD);
      await mkdir(output, { mode: 0o700 });
      await writeFile(join(output, 'plugin.json'), rawManifest, { flag: 'wx', mode: 0o600, signal });
      await writeFile(join(output, 'plugin.sig'), rawSignature, { flag: 'wx', mode: 0o600, signal });
      for (const { path, entry, sha256 } of payload) {
        signal?.throwIfAborted();
        const file = join(output, ...path.split('/'));
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        const handle = await open(file, 'wx', 0o600), hash = createHash('sha256');
        try {
          await streamZipEntry(archive, entry, async chunk => { await writeAll(handle, chunk); hash.update(chunk); }, signal);
        } finally {
          await handle.close();
        }
        if (hash.digest('hex') !== sha256) throw new PluginInstallError('hash', 'プラグインのデータが署名済みの目録と一致しません');
      }
      // Remove the confirmed snapshot before committing. The staging directory is empty after the rename.
      await checkStage(stage);
      await unlink(join(stage.path, SNAPSHOT));
      await requireVacant(destination);
      signal?.throwIfAborted();
      await rename(output, destination).catch((error: unknown) => {
        if (errno(error) === 'ENOTEMPTY' || errno(error) === 'EEXIST') throw exists();
        throw error;
      });
      committed = true;
      return destination;
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      try {
        await removeStage(stage);
      } catch (cleanup) {
        // A successful rename is the commit point, even if removing the empty work directory fails.
        if (!committed) throw new AggregateError([failure, cleanup], '展開の途中でできたファイルを片付けられませんでした');
      } finally {
        if (ownsLock) installing.delete(stage.root);
      }
    }
  }
}
