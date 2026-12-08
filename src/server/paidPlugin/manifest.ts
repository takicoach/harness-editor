import { verify, type KeyObject } from 'node:crypto';
import { isWindowsPathComponent } from '../../shared/windowsPath';
import { PluginInstallError } from './errors';
import { readZipEntry, type ZipArchive, type ZipEntry } from './zip';

export type PluginId = 'harness.pro' | 'harness.telop';
export interface PluginManifest {
  id: PluginId;
  name: string;
  version: string;
  kind: 'feature' | 'telop';
  requires: { app: { min: string; maxExclusive: string }; pluginApi: number };
  files: ReadonlyArray<{ path: string; sha256: string }>;
}
export interface OccupiedPluginPath {
  /** Relative to the app runtime root, e.g. src/app/file.ts. */
  path: string;
  kind: 'file' | 'directory' | 'symlink';
  pluginId?: PluginId;
}
export interface PluginInventory {
  installedVersions?: Partial<Record<PluginId, string>>;
  occupiedPaths?: readonly OccupiedPluginPath[];
}
export interface SignedPlugin { manifest: PluginManifest; rawManifest: Buffer; rawSignature: Buffer; archive: ZipArchive }
const CONFIG_LIMIT = 4 * 1024 * 1024, SIGNATURE_LIMIT = 4 * 1024;
const METADATA = new Set(['plugin.json', 'plugin.sig']);
const EXTRAS = new Set(['guides', 'skills']);
const OVERLAY_PARTS = new Set(['server', 'app', 'core', 'shared']);
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const invalidManifest = () => new PluginInstallError('manifest', 'プラグインの目録と ZIP のファイル一覧を照合できません');
const invalidSignature = () => new PluginInstallError('signature', 'プラグインの署名を確認できません');
const invalidPath = () => new PluginInstallError('path', 'プラグインに追加できない経路か、名前が衝突するファイルがあります');

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export const isVersion = (value: unknown): value is string =>
  typeof value === 'string' && /^(0|[1-9][0-9]{0,14})\.(0|[1-9][0-9]{0,14})\.(0|[1-9][0-9]{0,14})$/.test(value);
function compareVersions(a: string, b: string): number {
  const right = b.split('.').map(Number);
  for (const [i, left] of a.split('.').map(Number).entries()) if (left !== right[i]) return left - right[i]!;
  return 0;
}

function decodeJson(bytes: Buffer, error: () => PluginInstallError): unknown {
  try { return JSON.parse(utf8.decode(bytes)); } catch { throw error(); }
}

function manifestOf(raw: Buffer): PluginManifest {
  const data = decodeJson(raw, invalidManifest);
  if (!record(data)) throw invalidManifest();
  const { id, name, version, kind: declaredKind, requires, files } = data;
  if ((id !== 'harness.pro' && id !== 'harness.telop')
    || typeof name !== 'string' || !name.trim() || name.length > 200 || /[\u0000-\u001f\u007f]/u.test(name) || !isVersion(version)
    || !record(requires) || !record(requires.app) || !Array.isArray(files)) throw invalidManifest();
  const kind = id === 'harness.pro' ? 'feature' : 'telop';
  if (declaredKind !== kind) throw invalidManifest();
  const { min, maxExclusive } = requires.app, { pluginApi } = requires;
  if (!isVersion(min) || !isVersion(maxExclusive) || compareVersions(min, maxExclusive) >= 0
    || typeof pluginApi !== 'number' || !Number.isSafeInteger(pluginApi) || pluginApi < 0) throw invalidManifest();
  const entries = files.map((entry: unknown) => {
    if (!record(entry) || typeof entry.path !== 'string' || typeof entry.sha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(entry.sha256)) throw invalidManifest();
    return { path: entry.path, sha256: entry.sha256.toLowerCase() };
  });
  return { id, name, kind, version, requires: { app: { min, maxExclusive }, pluginApi }, files: entries };
}

/** Verify the original bytes before parsing the package's manifest or trusting its paths. */
export async function readSignedPlugin(archive: ZipArchive, keys: ReadonlyMap<string, KeyObject>, signal?: AbortSignal): Promise<SignedPlugin> {
  const config = archive.entries.filter(entry => entry.name === 'plugin.json');
  const sig = archive.entries.filter(entry => entry.name === 'plugin.sig');
  if (config.length !== 1 || sig.length !== 1 || config[0]!.kind !== 'file' || sig[0]!.kind !== 'file') throw invalidSignature();
  const rawManifest = await readZipEntry(archive, config[0]!, CONFIG_LIMIT, signal);
  const rawSignature = await readZipEntry(archive, sig[0]!, SIGNATURE_LIMIT, signal);
  return { manifest: verifyPluginManifest(rawManifest, rawSignature, keys), rawManifest, rawSignature, archive };
}

/** The installer and desktop startup use the same signature and manifest checks. */
export function verifyPluginManifest(rawManifest: Buffer, rawSignature: Buffer, keys: ReadonlyMap<string, KeyObject>): PluginManifest {
  if (rawManifest.length > CONFIG_LIMIT || rawSignature.length > SIGNATURE_LIMIT) throw invalidManifest();
  const envelope = decodeJson(rawSignature, invalidSignature);
  if (!record(envelope) || typeof envelope.keyId !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(envelope.keyId)
    || typeof envelope.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(envelope.signature)) throw invalidSignature();
  const key = keys.get(envelope.keyId), signature = Buffer.from(envelope.signature, 'base64');
  if (key?.type !== 'public' || key.asymmetricKeyType !== 'ed25519' || signature.toString('base64') !== envelope.signature
    || !verify(null, rawManifest, key, signature)) throw invalidSignature();
  return manifestOf(rawManifest);
}

export function checkCompatibility(manifest: PluginManifest, appVersion: string, pluginApi: number, installed?: string): void {
  if (compareVersions(appVersion, manifest.requires.app.min) < 0 || pluginApi < manifest.requires.pluginApi)
    throw new PluginInstallError('compatibility', 'このプラグインにはアプリの更新が必要です');
  if (compareVersions(appVersion, manifest.requires.app.maxExclusive) >= 0 || pluginApi > manifest.requires.pluginApi)
    throw new PluginInstallError('compatibility', 'このアプリに対応するプラグインへ更新してください');
  if (installed !== undefined && (!isVersion(installed) || compareVersions(installed, manifest.version) >= 0))
    throw new PluginInstallError('version', 'インストール済みの版より新しいプラグインを選んでください');
}

function components(name: string): string[] {
  const parts = name.split('/');
  if (parts.length > 64 || Buffer.byteLength(name) > 1024 || /[\\:\u0000-\u001f\u007f]/u.test(name)
    || parts.some(part => !part || part === '.' || part === '..' || Buffer.byteLength(part) > 255)) throw invalidPath();
  return parts;
}
function folded(name: string): string {
  // Match canonical aliases and full case variants such as σ/ς and ß/ss.
  // Case-insensitive macOS volumes keep the dotless i separate from ASCII I.
  return Array.from(name.normalize('NFD'), char => char === '\u0131' ? char : char.toLowerCase().toUpperCase().toLowerCase()).join('').normalize('NFC');
}
interface PathNode { path: string; kind: OccupiedPluginPath['kind'] }

function prefixes(parts: string[], kind: PathNode['kind']): PathNode[] {
  return parts.map((_, i) => ({ path: parts.slice(0, i + 1).join('/'), kind: i === parts.length - 1 ? kind : 'directory' }));
}

const sharedDirectory = (a: PathNode, b: PathNode): boolean =>
  a.kind === 'directory' && b.kind === 'directory' && a.path === b.path;

function occupiedTree(paths: readonly OccupiedPluginPath[], id: PluginId): Map<string, PathNode> {
  const seen = new Map<string, PathNode>();
  for (const entry of paths) {
    if (entry.pluginId === id) continue;
    for (const node of prefixes(components(entry.path), entry.kind)) {
      const key = folded(node.path), old = seen.get(key);
      if (!old) seen.set(key, node);
      else if (!sharedDirectory(old, node)) seen.set(key, { path: node.path, kind: 'file' });
    }
  }
  return seen;
}

export interface PluginPayload { path: string; entry: ZipEntry; sha256: string }
/** Validate physical names, runtime overlay collisions, and the manifest's exact file set. */
export function validatePayload(packageData: SignedPlugin, occupiedPaths: readonly OccupiedPluginPath[] = []): PluginPayload[] {
  return validatePluginEntries(packageData.manifest, packageData.archive.entries, occupiedPaths);
}

export function validatePluginEntries<Entry extends Pick<ZipEntry, 'name' | 'kind'>>(manifest: PluginManifest, entries: readonly Entry[],
  occupiedPaths: readonly OccupiedPluginPath[] = []): Array<{ path: string; entry: Entry; sha256: string }> {
  const occupied = occupiedTree(occupiedPaths, manifest.id);
  const byName = new Map<string, Entry>(), tree = new Map<string, PathNode>(), explicit = new Set<string>();
  let overlays = 0;
  for (const entry of entries) {
    if (entry.kind === 'special') throw invalidPath();
    const isDirectory = entry.kind === 'directory', name = isDirectory ? entry.name.slice(0, -1) : entry.name;
    const parts = components(name), root = parts[0]!;
    if (parts.some(part => !isWindowsPathComponent(part))) throw invalidPath();
    const key = folded(name);
    if (explicit.has(key)) throw invalidPath();
    explicit.add(key);
    for (const node of prefixes(parts, entry.kind)) {
      const key = folded(node.path), old = tree.get(key);
      if (old && !sharedDirectory(old, node)) throw invalidPath();
      tree.set(key, node);
    }
    if (METADATA.has(name) && !isDirectory) continue;
    if (root === 'overlay') {
      if ((parts.length > 1 && parts[1] !== 'src') || (parts.length > 2 && !OVERLAY_PARTS.has(parts[2]!))
        || (!isDirectory && parts.length < 4)) throw invalidPath();
      for (const node of prefixes(parts.slice(1), entry.kind)) {
        const existing = occupied.get(folded(node.path));
        if (existing && !sharedDirectory(existing, node)) throw invalidPath();
      }
      if (!isDirectory) overlays++;
    } else if (manifest.kind !== 'feature' || !EXTRAS.has(root) || (!isDirectory && parts.length < 2)) {
      throw invalidPath();
    }
    if (!isDirectory) byName.set(name, entry);
  }
  if (!overlays) throw invalidManifest();
  const payload = manifest.files.map(({ path, sha256 }) => {
    const entry = byName.get(path);
    if (!entry) throw invalidManifest();
    byName.delete(path);
    return { path, sha256, entry };
  });
  if (byName.size) throw invalidManifest();
  return payload;
}
