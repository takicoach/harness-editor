import {createHash, randomUUID} from 'node:crypto';
import {constants, createReadStream, existsSync} from 'node:fs';
import {copyFile as copy, lstat, mkdir, mkdtemp, open, readdir, readlink, realpath, rename, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname, isAbsolute, join, relative, resolve, sep, win32} from 'node:path';
import {pathToFileURL} from 'node:url';

const ids = ['harness.pro', 'harness.telop'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const equal = (a, b) => ids.every(id => a[id] === b[id]);
const errorFor = (code, message) => Object.assign(new Error(message), {code});
const unsafe = () => errorFor('path', 'プラグインの保存場所が不正です');
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const buildingName = /^\.building-[A-Za-z0-9]{6}$/;
const temporaryStateName = /^\.state-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/;

export async function loadPaidPluginCore(base) {
  // The packaged runtime ships these four modules prebuilt (desktop/prebuild.mjs): no TypeScript transform at startup.
  const prebuilt = join(base, 'prebuilt', 'server', 'paid-plugin-core.mjs');
  if (existsSync(prebuilt)) return {...await import(pathToFileURL(prebuilt).href)};
  // tsx selects its cache when the API is first imported, including in its loader thread.
  process.env.TSX_DISABLE_CACHE = '1';
  const require = createRequire(join(base, 'package.json'));
  const {tsImport} = await import(pathToFileURL(require.resolve('tsx/esm/api')).href);
  const load = file => tsImport(pathToFileURL(join(base, 'src', file)).href, import.meta.url);
  const [installer, manifest, zip, protocol] = await Promise.all([
    load('server/paidPlugin/installer.ts'), load('server/paidPlugin/manifest.ts'),
    load('server/paidPlugin/zip.ts'), load('shared/paidPluginProtocol.ts'),
  ]);
  return {...installer, ...manifest, ...zip, ...protocol};
}

async function statIfPresent(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function directory(path, create = false) {
  if (create) await mkdir(path, {mode: 0o700}).catch(error => { if (error.code !== 'EEXIST') throw error; });
  if (!(await lstat(path)).isDirectory()) throw unsafe();
  return path;
}

async function readPinned(path, limit) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > limit) throw errorFor('limit', 'プラグインのファイルが大きすぎます');
    const bytes = Buffer.allocUnsafe(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const {bytesRead} = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) throw errorFor('changed', '読み取り中にファイルが変わりました');
    return bytes.subarray(0, offset);
  } finally { await handle.close(); }
}

/** Walk without following links. Both actual names and implicit directory edges matter. */
async function tree(root, limit = Infinity) {
  await directory(root);
  const entries = new Map();
  async function visit(folder, prefix = '', depth = 0) {
    if (depth > 64) throw unsafe();
    for (const entry of await readdir(folder, {withFileTypes: true})) {
      if (entries.size >= limit) throw errorFor('limit', 'プラグインのファイル数が上限を超えています');
      const name = prefix + entry.name, file = join(folder, entry.name);
      const kind = entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : entry.isSymbolicLink() ? 'symlink' : 'special';
      entries.set(name, {kind, file});
      if (kind === 'directory') await visit(file, name + '/', depth + 1);
    }
  }
  await visit(root);
  return entries;
}

async function hashFile(path) {
  const digest = createHash('sha256');
  for await (const bytes of createReadStream(path, {flags: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK})) digest.update(bytes);
  return digest.digest('hex');
}

function within(root, target) {
  const path = relative(root, target);
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}

async function linkTarget(base, file, platform) {
  const target = await readlink(file);
  if (isAbsolute(target) || (platform === 'win32' && win32.parse(target).root) ||
      !within(base, resolve(dirname(file), target))) throw unsafe();
  return target;
}

async function windowsLinkType(file) {
  try { return (await stat(file)).isDirectory() ? 'dir' : 'file'; }
  catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return 'file';
    throw error;
  }
}

const cloneUnavailable = new Set(['ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EINVAL', 'ENOSYS']);
async function copyRuntime(base, entries, output, {copyFile, createSymlink, platform}) {
  for (const [name, entry] of entries) {
    const to = join(output, name);
    if (entry.kind === 'directory') await mkdir(to);
    else if (entry.kind === 'symlink') {
      const target = await linkTarget(base, entry.file, platform);
      // On Windows Node defaults to a file link if the destination tree does not yet contain the target.
      const type = platform === 'win32' ? await windowsLinkType(entry.file) : undefined;
      await createSymlink(target, to, type);
    } else if (entry.kind === 'file') {
      try { await copyFile(entry.file, to, constants.COPYFILE_FICLONE_FORCE); }
      catch (error) {
        if (!cloneUnavailable.has(error.code)) throw error;
        await copyFile(entry.file, to, 0);
      }
    } else throw unsafe();
  }
}

function relativeOverlay(path) {
  return path.startsWith('overlay/') ? path.slice('overlay/'.length) : undefined;
}

function expectedTree(base, packages) {
  const expected = new Map(base);
  for (const pack of packages) for (const item of pack.payload) {
    const path = relativeOverlay(item.path);
    if (!path) continue;
    for (let folder = dirname(path); folder !== '.'; folder = dirname(folder))
      if (!expected.has(folder)) expected.set(folder, {kind: 'directory'});
    expected.set(path, {kind: 'file', digest: item.sha256});
  }
  return expected;
}

async function validRuntime(base, output, expected, platform) {
  try {
    const actual = await tree(output, expected.size);
    if (actual.size !== expected.size) return false;
    for (const [name, entry] of actual) {
      const source = expected.get(name);
      if (source?.kind !== entry.kind) return false;
      if (entry.kind === 'symlink') {
        if (await linkTarget(output, entry.file, platform) !== await linkTarget(base, source.file, platform)) return false;
        if (platform === 'win32' && await windowsLinkType(entry.file) !== await windowsLinkType(source.file)) return false;
      }
      if (entry.kind === 'file' && await hashFile(entry.file) !== (source.digest ?? await hashFile(source.file))) return false;
    }
    return true;
  } catch { return false; }
}

function probesFor(packages) {
  return packages.map(({manifest, payload}) => ({
    id: manifest.id,
    files: payload.map(({path}) => relativeOverlay(path)).filter(Boolean),
  }));
}

/** 接続点の版。2: トラック配置（編集タブ）を本体へ移した（2026-11-29）。それより前のパックは本体と同じファイルを持つので重ねない。 */
export const PAID_PLUGIN_API = 2;

/** Only trusted desktop inputs determine the keyring and the executable base runtime. */
export async function createPaidPluginRuntime({base, root, appVersion, buildId, trustedKeys,
  loadCore = () => loadPaidPluginCore(base), copyFile = copy, createSymlink = symlink, platform = process.platform, log = () => {}}) {
  if (!trustedKeys.size) return null;
  const core = await loadCore();
  const pluginApi = PAID_PLUGIN_API;
  if (!core.isVersion(appVersion) || typeof buildId !== 'string' || !buildId) throw new Error('アプリの版を確認できません');
  const keys = new Map(trustedKeys);
  const statePath = join(root, 'state.json'), store = join(root, 'store');
  let running = {}, basePaths, recoveryNotice = false;

  function versions(value) {
    if (!record(value) || Object.keys(value).some(id => !ids.includes(id) || !core.isVersion(value[id]))) throw unsafe();
    return Object.fromEntries(ids.filter(id => Object.hasOwn(value, id)).map(id => [id, value[id]]));
  }

  async function readState() {
    const empty = {selected: {}, previous: {}, lastGood: {}, inactive: {}, trial: null};
    if (!await statIfPresent(root)) return empty;
    await directory(root);
    if (!await statIfPresent(statePath)) return empty;
    const data = JSON.parse(await readPinned(statePath, 16_384));
    if (!record(data) || (data.trial !== null && !/^[a-f0-9]{64}$/.test(data.trial))) throw unsafe();
    return {selected: versions(data.selected), previous: versions(data.previous), lastGood: versions(data.lastGood),
      inactive: versions(data.inactive ?? {}), trial: data.trial};
  }

  async function writeState(state) {
    await directory(root, true);
    const temporary = join(root, `.state-${randomUUID()}.json`);
    try {
      const file = await open(temporary, 'wx', 0o600);
      try { await file.writeFile(JSON.stringify(state)); await file.sync(); }
      finally { await file.close(); }
      await rename(temporary, statePath);
    } finally { await rm(temporary, {force: true}); }
  }

  async function stored(id, version, occupiedPaths = [], {compatible = true, verifyContent = true} = {}) {
    if (!ids.includes(id) || !core.isVersion(version)) throw unsafe();
    await directory(root);
    await directory(store);
    await directory(join(store, id));
    const place = await directory(join(store, id, version));
    const raw = await readPinned(join(place, 'plugin.json'), 4 * 1024 * 1024);
    const sig = await readPinned(join(place, 'plugin.sig'), 4 * 1024);
    const manifest = core.verifyPluginManifest(raw, sig, keys);
    if (manifest.id !== id || manifest.version !== version) throw unsafe();
    if (compatible) core.checkCompatibility(manifest, appVersion, pluginApi);
    const entries = await tree(place, core.MAX_PLUGIN_FILES * 64 + 2);
    const items = [...entries].map(([name, entry]) => ({
      name: entry.kind === 'directory' ? name + '/' : name,
      kind: ['directory', 'file'].includes(entry.kind) ? entry.kind : 'special',
      file: entry.file,
    }));
    const payload = core.validatePluginEntries(manifest, items, occupiedPaths);
    if (payload.length + 2 > core.MAX_PLUGIN_FILES) throw errorFor('limit', 'プラグインのファイル数が上限を超えています');
    if (verifyContent) {
      let remaining = core.MAX_PLUGIN_BYTES - raw.length - sig.length;
      for (const item of payload) remaining -= (await verifiedBytes(item, remaining)).length;
    }
    return {manifest, payload, fingerprint: hash(raw), place};
  }

  async function verifiedBytes(item, limit = core.MAX_PLUGIN_BYTES) {
    const bytes = await readPinned(item.entry.file, limit);
    if (hash(bytes) !== item.sha256) throw errorFor('hash', 'プラグインの中身が検査した物と違います');
    return bytes;
  }

  async function occupiedBase() {
    basePaths ??= [...await tree(join(base, 'src'))].map(([path, entry]) => ({
      path: 'src/' + path, kind: entry.kind === 'special' ? 'symlink' : entry.kind,
    }));
    return [...basePaths];
  }

  function occupy(paths, pack) {
    for (const {path} of pack.payload) {
      const overlay = relativeOverlay(path);
      if (overlay) paths.push({path: overlay, kind: 'file', pluginId: pack.manifest.id});
    }
  }

  async function inspectSelection(selected, paths = []) {
    const packages = [];
    for (const [id, version] of Object.entries(selected)) {
      const pack = await stored(id, version, paths);
      occupy(paths, pack);
      packages.push(pack);
    }
    return packages;
  }

  async function inventory() {
    const {selected, inactive} = await readState(), occupiedPaths = await occupiedBase();
    for (const [id, version] of Object.entries(selected)) {
      try { occupy(occupiedPaths, await stored(id, version, [], {compatible: false, verifyContent: false})); }
      catch (error) {
        if (!['signature', 'hash', 'path', 'manifest', 'limit', 'ENOENT'].includes(error.code)) throw error;
        log(`プラグインの保存版を確認できません: ${id} ${version}`);
      }
    }
    return {occupiedPaths, installedVersions: {...inactive, ...selected}};
  }

  const installer = new core.PluginInstaller({pluginsRoot: root, trustedKeys: keys, appVersion, pluginApi, inventory});

  async function setSelection(selected) {
    const state = await readState();
    await writeState({...state, selected: versions(selected)});
  }

  async function interruptedFiles(parent, pattern, directories = false) {
    if (!(await statIfPresent(parent))?.isDirectory()) return [];
    return (await readdir(parent, {withFileTypes: true}))
      .filter(entry => pattern.test(entry.name) && (directories ? entry.isDirectory() : entry.isFile()))
      .map(entry => join(parent, entry.name));
  }

  async function housekeeping(work, fallback = false) {
    try { return await work(); }
    catch (error) { log(error.message); return fallback; }
  }

  async function removeInterruptedFiles(paths, recursive = false) {
    let removed = false;
    for (const path of paths) removed = await housekeeping(async () => {
      await rm(path, {recursive, force: true});
      return true;
    }) || removed;
    return removed;
  }

  const interruptedBuilds = cache => housekeeping(() => interruptedFiles(cache, buildingName, true), []);

  async function prepareStartup() {
    let state = await readState();
    const builds = await interruptedBuilds(join(root, 'runtime'));
    if ((state.trial || builds.length) && !equal(state.selected, state.lastGood)) {
      // Retry the previous selection after an interrupted change. When the same selection
      // failed to start, leave its trial intact so plan() falls back to the bundled app.
      const inactive = {...state.inactive}, previous = {...state.previous};
      for (const [id, version] of Object.entries(state.selected)) {
        const good = state.lastGood[id];
        if (version === good) continue;
        inactive[id] = version;
        if (good && previous[id] === good) previous[id] = version;
      }
      state = {...state, selected: state.lastGood, previous, inactive, trial: null};
      await writeState(state);
      recoveryNotice = true;
    }
    const clearedBuilds = await removeInterruptedFiles(builds, true);
    const temporaryState = await housekeeping(() => interruptedFiles(root, temporaryStateName), []);
    const clearedState = await removeInterruptedFiles(temporaryState);
    const stages = await housekeeping(() => installer.cleanupAbandoned());
    recoveryNotice ||= stages || clearedState || clearedBuilds;
    for (const id of ids) recoveryNotice = await housekeeping(() => pruneVersions(id, state)) || recoveryNotice;
  }

  async function plan() {
    const state = await readState();
    if (state.trial) throw new Error('前回の起動が完了していません');
    if (equal(state.selected, {})) {
      if (equal(running, {})) await prune().catch(error => log(error.message));
      return {runtime: base};
    }
    const packages = await inspectSelection(state.selected, await occupiedBase());
    const stamp = hash(JSON.stringify([buildId, packages.map(pack => pack.fingerprint)]));
    const cache = await directory(join(root, 'runtime'), true), runtime = join(cache, stamp);
    await removeInterruptedFiles(await interruptedBuilds(cache), true);
    const baseEntries = await tree(base);
    if (!await validRuntime(base, runtime, expectedTree(baseEntries, packages), platform)) {
      const temporary = await mkdtemp(join(cache, '.building-'));
      try {
        await copyRuntime(base, baseEntries, temporary, {copyFile, createSymlink, platform});
        for (const {payload} of packages) for (const item of payload) {
          const path = relativeOverlay(item.path);
          if (!path) continue;
          const destination = join(temporary, path);
          await mkdir(dirname(destination), {recursive: true});
          await writeFile(destination, await verifiedBytes(item), {flag: 'wx', mode: 0o600});
        }
        await rm(runtime, {recursive: true, force: true});
        await rename(temporary, runtime);
      } finally { await rm(temporary, {recursive: true, force: true}); }
    }
    return {runtime, stamp, selection: state.selected, probes: probesFor(packages)};
  }

  async function prune(keep) {
    const cache = join(root, 'runtime');
    if (!(await statIfPresent(cache))?.isDirectory()) return;
    for (const name of await readdir(cache))
      if (name !== keep && /^(?:[a-f0-9]{64}|\.building-[A-Za-z0-9]{6})$/.test(name))
        await rm(join(cache, name), {recursive: true, force: true});
  }

  async function pruneVersions(id, {selected, previous, lastGood, inactive}) {
    const parent = join(store, id);
    if (!(await statIfPresent(store))?.isDirectory() || !(await statIfPresent(parent))?.isDirectory()) return false;
    const keep = new Set([selected[id], previous[id], lastGood[id], inactive[id]]);
    let removed = false;
    for (const entry of await readdir(parent, {withFileTypes: true})) {
      if (!entry.isDirectory() || !core.isVersion(entry.name) || keep.has(entry.name)) continue;
      try {
        await rm(join(parent, entry.name), {recursive: true, force: true});
        removed = true;
      } catch (error) { log(error.message); }
    }
    return removed;
  }

  return {
    setSelection, plan, prepareStartup,
    takeRecoveryNotice() {
      const pending = recoveryNotice;
      recoveryNotice = false;
      return pending;
    },
    async begin(plan) {
      const state = await readState();
      if (!equal(plan.selection, state.selected)) throw errorFor('stale', 'プラグインの版が変わりました');
      await writeState({...state, trial: plan.stamp});
    },
    async healthy(plan) {
      const state = await readState();
      if (state.trial !== plan.stamp || !equal(state.selected, plan.selection)) throw errorFor('stale', '起動中のプラグインの版が変わりました');
      const next = {...state, lastGood: state.selected, trial: null};
      await writeState(next);
      running = plan.selection;
      await prune(plan.stamp).catch(error => log(error.message));
      for (const id of Object.keys(state.lastGood)) {
        if (state.lastGood[id] !== next.lastGood[id]) await pruneVersions(id, next).catch(error => log(error.message));
      }
    },
    async recover() {
      const state = await readState();
      const selected = equal(state.lastGood, state.selected) ? {} : state.lastGood;
      await writeState({...state, selected, inactive: {...state.inactive, ...state.selected}, trial: null, lastGood: selected});
      running = {};
      await prune().catch(error => log(error.message));
    },
    async status() {
      const state = await readState(), installed = [];
      for (const [id, version] of Object.entries({...state.inactive, ...state.selected})) {
        let pack, status = 'inactive';
        try {
          pack = await stored(id, version, [], {compatible: false, verifyContent: false});
          core.checkCompatibility(pack.manifest, appVersion, pluginApi);
          if (running[id] === version) status = 'active';
        } catch (error) {
          if (error.code === 'compatibility') status = 'incompatible';
        }
        const previousVersion = state.previous[id];
        installed.push({id, version, name: pack?.manifest.name ?? (id === 'harness.pro' ? '機能のプラグイン' : 'テロップのプラグイン'),
          state: status, ...(previousVersion && previousVersion !== version ? {previousVersion} : {})});
      }
      return {installed, restartRequired: !equal(state.selected, running)};
    },
    discover: (downloads, signal) => installer.discover(downloads, signal),
    prepare: (source, signal) => installer.prepare(source, signal),
    discard: candidate => installer.discard(candidate),
    async install(candidate) {
      const state = await readState(), prior = state.selected[candidate.id];
      const place = await installer.install(candidate).catch(async error => {
        if (error.code !== 'exists') throw error;
        // A previously used version can already be present after rolling back.
        const {occupiedPaths} = await inventory();
        const existing = await stored(candidate.id, candidate.version, occupiedPaths);
        if (existing.fingerprint !== candidate.manifestSha256) throw error;
      });
      const inactive = {...state.inactive}; delete inactive[candidate.id];
      const next = {...state, inactive, selected: {...state.selected, [candidate.id]: candidate.version},
        previous: {...state.previous, ...(prior ? {[candidate.id]: prior} : {})}};
      try {
        await writeState(next);
      } catch (error) {
        if (place) await rm(place, {recursive: true, force: true}).catch(cleanup => log(cleanup.message));
        throw error;
      }
      await pruneVersions(candidate.id, next).catch(error => log(error.message));
    },
    async remove(id, version) {
      const state = await readState();
      if (!ids.includes(id) || (state.selected[id] ?? state.inactive[id]) !== version) throw errorFor('stale', 'プラグインの版が変わりました');
      for (const group of [state.selected, state.previous, state.lastGood, state.inactive]) delete group[id];
      await writeState(state);
      await pruneVersions(id, state).catch(error => log(error.message));
    },
    async rollback(id, version, previousVersion) {
      const state = await readState();
      if (!ids.includes(id) || (state.selected[id] ?? state.inactive[id]) !== version || state.previous[id] !== previousVersion)
        throw errorFor('stale', 'プラグインの版が変わりました');
      const selected = {...state.selected, [id]: previousVersion};
      await inspectSelection(selected, await occupiedBase());
      delete state.inactive[id];
      await writeState({...state, selected, previous: {...state.previous, [id]: version}});
    },
    protocol: core.paidPluginManagement,
  };
}
