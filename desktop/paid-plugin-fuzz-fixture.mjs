import assert from 'node:assert/strict';
import {createHash, generateKeyPairSync, sign} from 'node:crypto';
import {mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {crc32, deflateRawSync} from 'node:zlib';
import {PAID_PLUGIN_API} from './paid-plugin-runtime.mjs';

export const repo = fileURLToPath(new URL('..', import.meta.url));
export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const id = 'harness.pro';
export const overlay = 'overlay/src/server/proFeatures/startup.ts';
const keys = generateKeyPairSync('ed25519');
export const keyring = new Map([['fixture', keys.publicKey]]);
export const publicPem = keys.publicKey.export({type: 'spki', format: 'pem'});

export function seededRandom(seed) {
  let state = seed >>> 0;
  return limit => {
    state = (state + 0x9e3779b9) >>> 0;
    let value = Math.imul(state ^ (state >>> 16), 0x85ebca6b);
    value = Math.imul(value ^ (value >>> 13), 0xc2b2ae35);
    return ((value ^ (value >>> 16)) >>> 0) % limit;
  };
}

export function manifestFor(version, payload, pluginId = id) {
  return {id: pluginId, name: '試験パック', version, kind: pluginId === id ? 'feature' : 'telop',
    requires: {app: {min: '1.0.0', maxExclusive: '2.0.0'}, pluginApi: PAID_PLUGIN_API},
    files: payload.map(([path, bytes]) => ({path, sha256: sha(bytes)}))};
}

export const payloadFor = (version, name = overlay) => [[name, `export const version = ${JSON.stringify(version)};\n`]];

function signedFiles(manifest, flip) {
  const raw = Buffer.from(JSON.stringify(manifest)), signature = sign(null, raw, keys.privateKey);
  if (flip !== undefined) signature[flip % signature.length] ^= 1 << (flip % 8);
  return [['plugin.json', raw], ['plugin.sig', JSON.stringify({keyId: 'fixture', signature: signature.toString('base64')})]];
}

/** Small fixture writer with genuine lengths and checksums. */
function zip(entries, deflate) {
  const local = [], central = [];
  let offset = 0;
  for (const [path, data] of entries) {
    const name = Buffer.from(path), bytes = Buffer.from(data);
    const packed = deflate ? deflateRawSync(bytes) : bytes;
    const header = Buffer.alloc(30), entry = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50); entry.writeUInt32LE(0x02014b50);
    for (const [at, value] of [[6, 0x800], [8, deflate ? 8 : 0], [26, name.length]]) {
      header.writeUInt16LE(value, at); entry.writeUInt16LE(value, at + 2);
    }
    for (const [at, value] of [[14, crc32(bytes)], [18, packed.length], [22, bytes.length]]) {
      header.writeUInt32LE(value, at); entry.writeUInt32LE(value, at + 2);
    }
    entry.writeUInt32LE(offset, 42);
    local.push(header, name, packed); central.push(entry, name);
    offset += header.length + name.length + packed.length;
  }
  const table = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(table.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, table, end]);
}

export function pack(manifest, entries, {flip, deflate = false, wrapped = false} = {}) {
  const files = [...signedFiles(manifest, flip), ...entries];
  const archive = zip(files, deflate);
  return wrapped ? zip([['fixture.harnessplugin', archive]], false) : archive;
}

export async function temporary(parent = process.platform === 'darwin' ? '/private/tmp' : tmpdir()) {
  return realpath(await mkdtemp(join(parent, 'paid-plugin-fuzz-')));
}

export async function signedStore(root, version, pluginId = id, name = overlay) {
  const place = join(root, 'store', pluginId, version), payload = payloadFor(version, name);
  for (const [path, bytes] of [...signedFiles(manifestFor(version, payload, pluginId)), ...payload]) {
    const target = join(place, path);
    await mkdir(dirname(target), {recursive: true});
    await writeFile(target, bytes);
  }
}

export async function names(path) {
  return (await readdir(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  })).sort();
}

/** Keep directory names and file contents in the comparison, without following links. */
export async function snapshot(root) {
  const result = [];
  async function walk(path, prefix) {
    const entries = await readdir(path, {withFileTypes: true});
    for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1)) {
      const from = join(path, entry.name), name = prefix + entry.name;
      if (entry.isDirectory()) { result.push([name + '/']); await walk(from, name + '/'); }
      else if (entry.isFile()) result.push([name, sha(await readFile(from))]);
      else result.push([name, 'unexpected file type']);
    }
  }
  await walk(root, '');
  return result;
}

export const ARCHIVE_CASES = [
  'valid', 'unicode', 'wrapped', 'duplicates', 'case collision', 'unicode collision', 'missing file', 'extra file',
  'hash mismatch', 'byte limit', 'truncated', 'signature bit', 'field type', 'leading zero', 'negative version',
  'long version', 'same version', 'long component', 'trailing dot', 'trailing space', 'windows name',
];

function archiveCase(seed) {
  const variant = ARCHIVE_CASES[seed % ARCHIVE_CASES.length], generation = Math.floor(seed / ARCHIVE_CASES.length);
  const random = seededRandom(seed), turn = random(3), file = 'guides/sample-' + generation + '.md';
  const version = variant === 'same version' ? '1.0.0' : '1.1.' + generation;
  const payload = payloadFor(version);
  switch (variant) {
    case 'unicode': payload.push([('guides/café-' + generation + '.md').normalize(turn === 0 ? 'NFD' : 'NFC'), '案内']); break;
    case 'duplicates': case 'case collision': case 'unicode collision': {
      const a = variant === 'unicode collision' ? 'guides/café.md' : 'guides/Readme.md';
      const b = variant === 'case collision' ? a.toLowerCase() : variant === 'unicode collision' ? a.normalize('NFD') : a;
      payload.push([a, 'a'], [b, 'b']); break;
    }
    case 'byte limit': payload.push([file, Buffer.alloc(9000 + random(3000), random(127))]); break;
    case 'long component': payload.push(['guides/' + 'a'.repeat(256 + random(33)) + '.md', 'guide']); break;
    case 'trailing dot': payload.push([file + '.', 'guide']); break;
    case 'trailing space': payload.push([file + ' ', 'guide']); break;
    case 'windows name': payload.push(['guides/' + ['AUX', 'NUL', 'COM1'][turn] + '.md', 'guide']); break;
    default: payload.push([file, '案内 ' + generation + ' ' + 'a'.repeat(random(100))]);
  }
  if (['valid', 'unicode', 'wrapped'].includes(variant)) {
    const appendices = random(4);
    for (let i = 0; i < appendices; i++) payload.push(['guides/appendix-' + i + '.md', '付記 ' + random(1000)]);
  }
  const manifest = manifestFor(version, payload);
  let entries = payload, expected;
  switch (variant) {
    case 'duplicates': case 'case collision': case 'unicode collision': case 'long component':
    case 'trailing dot': case 'trailing space': case 'windows name': expected = 'path'; break;
    case 'missing file': entries = payload.slice(0, 1); expected = 'manifest'; break;
    case 'extra file': entries = [...payload, ['guides/appendix.md', 'appendix']]; expected = 'manifest'; break;
    case 'hash mismatch': entries = [payload[0], [file, 'different']]; expected = 'hash'; break;
    case 'byte limit': expected = 'limit'; break;
    case 'truncated': expected = 'zip'; break;
    case 'signature bit': expected = 'signature'; break;
    case 'field type':
      if (turn === 0) manifest.files[0].sha256 = [];
      else if (turn === 1) manifest.requires.pluginApi = '1';
      else manifest.name = 1;
      expected = 'manifest'; break;
    case 'leading zero': manifest.version = '01.' + turn + '.0'; expected = 'manifest'; break;
    case 'negative version': manifest.version = '1.-' + (turn + 1) + '.0'; expected = 'manifest'; break;
    case 'long version': manifest.version = '1.0.' + '9'.repeat(16 + random(30)); expected = 'manifest'; break;
    case 'same version': expected = 'version'; break;
  }
  const wrapped = variant === 'wrapped';
  const ordered = random(2) ? entries : entries.slice().reverse();
  let bytes = pack(manifest, ordered, {deflate: turn !== 1, wrapped, flip: variant === 'signature bit' ? random(64) : undefined});
  if (variant === 'truncated') bytes = bytes.subarray(0, bytes.length - 1 - random(19));
  return {bytes, payload, manifest, expected, wrapped, variant};
}

async function archiveAttempt(core, directory, input) {
  const root = join(directory, 'plugins'), source = join(directory, input.wrapped ? 'fixture.zip' : 'fixture.harnessplugin');
  const old = '1.0.0';
  await signedStore(root, old);
  await writeFile(join(root, 'state.json'), JSON.stringify({
    selected: {[id]: old}, previous: {}, lastGood: {[id]: old}, inactive: {}, trial: null,
  }));
  await writeFile(source, input.bytes);
  const before = await snapshot(directory), installer = new core.PluginInstaller({
    pluginsRoot: root, trustedKeys: keyring, appVersion: '1.0.0', pluginApi: PAID_PLUGIN_API,
    limits: {maxBytes: 8192, maxFiles: 32}, inventory: () => ({installedVersions: {[id]: old}}),
  });
  let candidate, destination, result = 'accepted';
  try { candidate = await installer.prepare(source); destination = await installer.install(candidate); }
  catch (error) {
    if (error.name !== 'PluginInstallError') throw error;
    result = error.code;
  } finally {
    if (candidate) await installer.discard(candidate);
  }
  const after = (await snapshot(directory)).filter(([name]) => name !== 'plugins/.staging/');
  assert.equal(result, input.expected ?? 'accepted');
  if (result !== 'accepted') assert.deepEqual(after, before);
  else {
    const prefix = 'plugins/store/' + id + '/' + input.manifest.version + '/';
    assert.deepEqual(after.filter(([name]) => !name.startsWith(prefix)), before);
    assert.equal(destination, join(root, 'store', id, input.manifest.version));
    const raw = await readFile(join(destination, 'plugin.json'));
    const verified = core.verifyPluginManifest(raw, await readFile(join(destination, 'plugin.sig')), keyring);
    assert.deepEqual(verified, input.manifest);
    const written = (await snapshot(destination)).filter(entry => entry.length === 2);
    const namesOnDisk = ['plugin.json', 'plugin.sig', ...input.payload.map(([path]) => path)].map(path => path.normalize('NFC')).sort();
    assert.deepEqual(written.map(([path]) => path.normalize('NFC')).sort(), namesOnDisk);
    for (const {path, sha256} of verified.files) assert.equal(sha(await readFile(join(destination, path))), sha256, path);
  }
  assert.deepEqual(await names(join(root, '.staging')), []);
  return {result, after};
}

export async function runArchiveSeed(core, seed, parent) {
  const directory = await temporary(parent), input = archiveCase(seed);
  try {
    const one = await archiveAttempt(core, join(directory, 'one'), input);
    const two = await archiveAttempt(core, join(directory, 'two'), input);
    assert.deepEqual(one, two);
    return {variant: input.variant, result: one.result};
  } catch (error) {
    throw new Error(input.variant + ': ' + error.message, {cause: error});
  } finally { await rm(directory, {recursive: true, force: true}); }
}
