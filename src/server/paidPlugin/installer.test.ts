import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginInstaller, type PluginInventory } from './installer';

vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, mkdir: vi.fn(fs.mkdir), rename: vi.fn(fs.rename), writeFile: vi.fn(fs.writeFile) };
});

type Entry = { name: string; data?: Buffer | string; mode?: number; size?: number; stored?: boolean };
const keys = generateKeyPairSync('ed25519');
const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Small, deterministic ZIP fixtures built from the local and central headers. */
function zip(entries: Entry[], descriptor = false): Buffer {
  const parts: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name), bytes = Buffer.from(entry.data ?? ''), directory = entry.name.endsWith('/');
    const stored = entry.stored || directory, packed = stored ? bytes : deflateRawSync(bytes), method = stored ? 0 : 8;
    const flags = 0x800 | (descriptor ? 8 : 0), size = entry.size ?? bytes.length, crc = crc32(bytes);
    const header = Buffer.alloc(30), record = Buffer.alloc(46), footer = Buffer.alloc(descriptor ? 16 : 0);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(flags, 6);
    header.writeUInt16LE(method, 8); header.writeUInt16LE(name.length, 26);
    if (descriptor) {
      footer.writeUInt32LE(0x08074b50); footer.writeUInt32LE(crc, 4); footer.writeUInt32LE(packed.length, 8); footer.writeUInt32LE(size, 12);
    } else {
      header.writeUInt32LE(crc, 14); header.writeUInt32LE(packed.length, 18); header.writeUInt32LE(size, 22);
    }
    record.writeUInt32LE(0x02014b50); record.writeUInt16LE(0x314, 4); record.writeUInt16LE(20, 6); record.writeUInt16LE(flags, 8);
    record.writeUInt16LE(method, 10); record.writeUInt32LE(crc, 16); record.writeUInt32LE(packed.length, 20); record.writeUInt32LE(size, 24);
    record.writeUInt16LE(name.length, 28); record.writeUInt32LE(((entry.mode ?? (directory ? 0x41c0 : 0x81a4)) << 16) >>> 0, 38);
    record.writeUInt32LE(offset, 42);
    parts.push(header, name, packed, footer); central.push(record, name);
    offset += header.length + name.length + packed.length + footer.length;
  }
  const index = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(index.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, index, end]);
}

const part = { name: 'overlay/src/app/part.ts', data: 'test data' };
type Overrides = { version?: string; id?: string; kind?: string; min?: string; api?: number; key?: string;
  badSignature?: boolean; unsigned?: boolean; hashes?: Record<string, string>; descriptor?: boolean; crlf?: boolean };
function plugin(entries: Entry[] = [part], options: Overrides = {}): Buffer {
  const json = JSON.stringify({
    id: options.id ?? 'harness.pro', name: '試験パック', kind: options.kind ?? 'feature', version: options.version ?? '1.2.0',
    requires: { app: { min: options.min ?? '1.0.0', maxExclusive: '3.0.0' }, pluginApi: options.api ?? 1 },
    files: (options.hashes ? Object.entries(options.hashes) : entries.filter(entry => !entry.name.endsWith('/')).map(entry => [entry.name, sha256(entry.data ?? '')]))
      .map(([path, sha256]) => ({ path, sha256 })),
  }, null, 2) + '\n';
  const manifest = Buffer.from(options.crlf ? json.replaceAll('\n', '\r\n') : json);
  const signature = sign(null, options.badSignature ? Buffer.from('{}') : manifest, keys.privateKey).toString('base64');
  return zip([{ name: 'plugin.json', data: manifest }, ...(!options.unsigned ? [
    { name: 'plugin.sig', data: JSON.stringify({ keyId: options.key ?? 'test', signature }), stored: true },
  ] : []), ...entries], options.descriptor);
}

let root: string, downloads: string, plugins: string, inventory: PluginInventory;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'paid-plugin-test-'));
  downloads = join(root, 'Downloads'); plugins = join(root, 'plugins');
  await mkdir(downloads); inventory = {};
});
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });
const installer = (limits?: { maxBytes?: number; maxFiles?: number }) => new PluginInstaller({
  pluginsRoot: plugins, trustedKeys: new Map([['test', keys.publicKey]]), appVersion: '2.0.0', pluginApi: 1,
  inventory: () => inventory, limits,
});
async function save(bytes: Buffer, name = 'test.harnessplugin'): Promise<string> {
  const path = join(downloads, name); await writeFile(path, bytes); return path;
}
const staging = () => readdir(join(plugins, '.staging')).catch((error: NodeJS.ErrnoException) => {
  if (error.code !== 'ENOENT') throw error;
  return [];
});
const storeOf = (version: string) => join(plugins, 'store', 'harness.pro', version);

describe('署名つきプラグインの中核', () => {
  it('ZIP の包装・明示ディレクトリ・UTF-8・Deflate・データ記述子を読み、確認した写しから格納する', async () => {
    const outer = zip([{ name: 'pack.harnessplugin', data: plugin([{ name: 'overlay/' }, part,
      { name: 'guides/手順.md', data: 'guide' }], { descriptor: true }) }]);
    const source = await save(outer, 'package.zip'), service = installer();
    const candidate = await service.prepare(source);
    expect(candidate).toMatchObject({ id: 'harness.pro', version: '1.2.0', archiveSha256: sha256(outer) });
    await writeFile(source, '差し替え');
    expect(await service.install(candidate)).toBe(await realpath(storeOf('1.2.0')));
    expect(await readFile(join(storeOf('1.2.0'), part.name), 'utf8')).toBe(part.data);
    expect(await readFile(join(storeOf('1.2.0'), 'guides/手順.md'), 'utf8')).toBe('guide');
    expect(await staging()).toEqual([]);
  });

  it('直下の対象拡張子を新しい順に20件だけ確認し、読めない物とリンクは飛ばす', async () => {
    const service = installer();
    for (let i = 0; i < 22; i++) {
      const file = await save(i === 19 ? Buffer.from('broken') : plugin([part], { version: `1.0.${i}` }), `${i}.harnessplugin`);
      await utimes(file, i + 100, i + 100);
    }
    await mkdir(join(downloads, 'sub'));
    await writeFile(join(downloads, 'sub', 'new.harnessplugin'), plugin());
    await symlink(join(downloads, '21.harnessplugin'), join(downloads, 'link.harnessplugin'));
    const found = await service.discover(downloads);
    expect(found.map(candidate => candidate.version)).toEqual(Array.from({ length: 20 }, (_, i) => 21 - i).filter(i => i !== 19).map(i => `1.0.${i}`));
    await Promise.all(found.map(candidate => service.discard(candidate)));
    expect(await staging()).toEqual([]);
  });

  it('通常の ZIP は発見の候補にせず確認用の写しも書かない', async () => {
    await save(zip([{ name: 'notes.txt', data: 'ordinary ZIP' }]), 'ordinary.zip');
    vi.mocked(writeFile).mockClear();
    expect(await installer().discover(downloads)).toEqual([]);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it.each(['ENOSPC', 'EROFS'] as const)('有効な候補を見つけても作業用の保存先の %s を発見エラーとして返す', async code => {
    await save(plugin());
    await save(plugin([part], { version: '1.3.0' }), 'other.harnessplugin');
    const failure = Object.assign(new Error('作業用の保存先に書けない'), { code });
    const failedCall = code === 'ENOSPC' ? vi.mocked(writeFile) : vi.mocked(mkdir);
    failedCall.mockClear().mockRejectedValueOnce(failure);
    await expect(installer().discover(downloads)).rejects.toBe(failure);
    expect(failedCall).toHaveBeenCalledOnce();
    expect(await staging()).toEqual([]);
  });

  it.skipIf(typeof process.getuid !== 'function')('起動後の発見で持ち主のいない写しを片付け、既存の格納版と同時に確認中の写しを残す', async () => {
    const stagingRoot = join(plugins, '.staging');
    const previous = join(stagingRoot, 'package-Ab123z'), dead = join(stagingRoot, 'package-2147483647-XY123z');
    const liveName = `package-${process.pid}-CD123z`, live = join(stagingRoot, liveName);
    await mkdir(previous, { recursive: true, mode: 0o700 });
    await mkdir(dead, { mode: 0o700 });
    await mkdir(live, { mode: 0o700 });
    await mkdir(storeOf('1.1.0'), { recursive: true });
    await writeFile(join(previous, 'archive.zip'), plugin(), { mode: 0o600 });
    await writeFile(join(dead, 'archive.zip'), plugin(), { mode: 0o600 });
    await writeFile(join(live, 'archive.zip'), plugin(), { mode: 0o600 });
    await symlink(storeOf('1.1.0'), join(stagingRoot, 'package-Sy123z'));
    const unrecognized = join(stagingRoot, 'package-Fg123z');
    await mkdir(unrecognized, { mode: 0o700 });
    await writeFile(join(unrecognized, 'keep.txt'), '保持');
    const service = installer();
    expect(await service.discover(downloads)).toEqual([]);
    expect((await staging()).sort()).toEqual([liveName, 'package-Fg123z', 'package-Sy123z'].sort());
    expect((await lstat(storeOf('1.1.0'))).isDirectory()).toBe(true);
    expect(await readFile(join(unrecognized, 'keep.txt'), 'utf8')).toBe('保持');
  });

  it('持ち主を検査できない環境では古い写しを残す', async () => {
    const name = 'package-Ab123z', previous = join(plugins, '.staging', name);
    await mkdir(previous, { recursive: true, mode: 0o700 });
    await writeFile(join(previous, 'archive.zip'), plugin(), { mode: 0o600 });
    const getuid = Object.getOwnPropertyDescriptor(process, 'getuid');
    Object.defineProperty(process, 'getuid', { value: undefined, configurable: true });
    try {
      expect(await installer().discover(downloads)).toEqual([]);
      expect(await staging()).toEqual([name]);
    } finally {
      if (getuid) Object.defineProperty(process, 'getuid', getuid);
      else Reflect.deleteProperty(process, 'getuid');
    }
  });

  it.skipIf(!process.getuid || process.getuid() === 0)('読めない放棄フォルダを残して発見と手動選択を続け、片付けの失敗を別に記録する', async () => {
    const source = await save(plugin()), service = installer();
    const abandoned = join(plugins, '.staging', 'package-No123z');
    await mkdir(abandoned, { recursive: true, mode: 0o700 });
    await chmod(abandoned, 0o000);
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await expect(readdir(abandoned)).rejects.toMatchObject({ code: 'EACCES' });
      const [discovered] = await service.discover(downloads);
      expect(discovered?.version).toBe('1.2.0');
      await service.discard(discovered!);
      const selected = await service.prepare(source);
      expect(selected.version).toBe('1.2.0');
      await service.discard(selected);
      expect(await staging()).toEqual(['package-No123z']);
      expect(warning).toHaveBeenCalledTimes(2);
    } finally { await chmod(abandoned, 0o700); }
  });

  it.each([
    ['知らない鍵', { key: 'other' }, 'signature'], ['署名が違う', { badSignature: true }, 'signature'],
    ['署名がない', { unsigned: true }, 'signature'], ['アプリが古い', { min: '2.1.0' }, 'compatibility'],
    ['接続点が違う', { api: 2 }, 'compatibility'], ['不正な ID', { id: 'harness.extra' }, 'manifest'],
    ['ID と種別が不一致', { id: 'harness.telop' }, 'manifest'], ['不正な版', { version: '1.0.0/2' }, 'manifest'],
  ] as const)('%s パックを断る', async (_name, options, code) => {
    await expect(installer().prepare(await save(plugin([part], options)))).rejects.toMatchObject({ code });
  });

  it('一覧の上限、署名、経路の順に断る', async () => {
    const bad = { name: '../outside', data: Buffer.alloc(1000) };
    await expect(installer({ maxFiles: 2 }).prepare(await save(plugin([bad], { badSignature: true })))).rejects.toMatchObject({ code: 'limit' });
    await expect(installer().prepare(await save(plugin([bad], { badSignature: true })))).rejects.toMatchObject({ code: 'signature' });
    await expect(installer().prepare(await save(plugin([bad])))).rejects.toMatchObject({ code: 'path' });
    await expect(lstat(join(root, 'outside'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([
    [{ name: '/outside' }], [{ name: 'C:/outside' }], [{ name: 'overlay/src/app/../../outside' }],
    [{ name: 'overlay/src/app\\outside' }], [{ name: 'overlay/src/app/link', mode: 0xa1ff }],
    [{ name: 'overlay/src/app/fifo', mode: 0x11a4 }], [{ name: 'overlay/src/server//part.ts' }],
    [{ name: 'overlay/package.json' }], [{ name: 'overlay/src/other/index.ts' }],
    [part, part], [part, { name: 'overlay/src/app/PART.ts' }],
    [{ name: 'overlay/src/app/Caf\u00e9/a' }, { name: 'overlay/src/app/Cafe\u0301/b' }],
    [part, { name: 'overlay/src/app/part.ts/child' }], [part, { name: 'overlay/src/app/part.ts/' }],
  ].map(entries => [entries] as const))('不正・衝突のある経路 %j を展開しない', async entries => {
    await expect(installer().prepare(await save(plugin(entries)))).rejects.toMatchObject({ code: 'path' });
    expect(await staging()).toEqual([]);
  });

  it.each(['CON.txt', 'nul .ts', 'lPt¹', 'COM9.ts', 'CONOUT$.ts', 'hidden.', 'alias ', 'a?.ts'])(
    'Windows で別の名前になる ZIP の経路 %s は保存庫へ入れない', async name => {
      const path = win32.join('overlay', 'src', 'app', name, 'index.ts').split(win32.sep).join('/');
      await expect(installer().prepare(await save(plugin([{ name: path }])))).rejects.toMatchObject({ code: 'path' });
      expect(await staging()).toEqual([]);
    },
  );

  it('CRLF の署名済み目録とファイルを元のバイトのまま保存する', async () => {
    const entry = { name: 'overlay/src/app/COM10.ts', data: 'line 1\r\nline 2\r\n' };
    const service = installer(), candidate = await service.prepare(await save(plugin([entry], { crlf: true })));
    await service.install(candidate);
    expect(await readFile(join(storeOf('1.2.0'), entry.name), 'utf8')).toBe(entry.data);
    expect(await readFile(join(storeOf('1.2.0'), 'plugin.json'), 'utf8')).toContain('\r\n');
  });

  it('別の処理がフォルダを開いて移動できない時は既存の版を残し、確認からやり直せる', async () => {
    const service = installer(), current = await save(plugin([part], { version: '1.1.0' }));
    await service.install(await service.prepare(current));
    const source = await save(plugin(), 'new.harnessplugin'), candidate = await service.prepare(source);
    vi.mocked(rename).mockRejectedValueOnce(Object.assign(new Error('sharing violation'), { code: 'EPERM' }));
    await expect(service.install(candidate)).rejects.toMatchObject({ code: 'EPERM' });
    expect(await staging()).toEqual([]);
    await expect(lstat(storeOf('1.2.0'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(storeOf('1.1.0'), part.name), 'utf8')).toBe(part.data);
    expect(await service.install(await service.prepare(source))).toBe(await realpath(storeOf('1.2.0')));
  });

  it('別パックと本体のファイル、既存のリンクの配下を拒否し、同じパックの更新は許す', async () => {
    const path = await save(plugin()), service = installer();
    inventory = { occupiedPaths: [{ path: 'src/app/part.ts', kind: 'file' }] };
    await expect(service.prepare(path)).rejects.toMatchObject({ code: 'path' });
    inventory = { occupiedPaths: [{ path: 'src/app/Part.ts', kind: 'file', pluginId: 'harness.telop' }] };
    await expect(service.prepare(path)).rejects.toMatchObject({ code: 'path' });
    inventory = { occupiedPaths: [{ path: 'src/app', kind: 'symlink' }] };
    await expect(service.prepare(path)).rejects.toMatchObject({ code: 'path' });
    inventory = { installedVersions: { 'harness.pro': '1.1.0' }, occupiedPaths: [{ path: 'src/app/part.ts', kind: 'file', pluginId: 'harness.pro' }] };
    const candidate = await service.prepare(path);
    inventory = { installedVersions: { 'harness.pro': '1.2.0' } };
    await expect(service.install(candidate)).rejects.toMatchObject({ code: 'version' });
    expect(await staging()).toEqual([]);
  });

  it.each([['σ', 'ς'], ['ß', 'SS'], ['ẞ', 'ß']])('macOS で同じファイルになる %s と %s をパックの中で重複させない', async (first, second) => {
    const source = await save(plugin([{ name: `overlay/src/app/${first}.ts` }, { name: `overlay/src/app/${second}.ts` }]));
    await expect(installer().prepare(source)).rejects.toMatchObject({ code: 'path' });
  });

  it('macOS で同じファイルになる既存名への上書きを拒否する', async () => {
    inventory = { occupiedPaths: [{ path: 'src/app/σ.ts', kind: 'file' }] };
    const source = await save(plugin([{ name: 'overlay/src/app/ς.ts' }]));
    await expect(installer().prepare(source)).rejects.toMatchObject({ code: 'path' });
  });

  it('macOS で別名の I と点なし ı は同じファイルとして拒否しない', async () => {
    inventory = { occupiedPaths: [{ path: 'src/app/I.ts', kind: 'file' }] };
    const service = installer();
    const candidate = await service.prepare(await save(plugin([{ name: 'overlay/src/app/ı.ts' }])));
    await service.discard(candidate);
  });

  it('目録にないファイル、形の違う包装、テロップパックの専用外の手順書を拒否する', async () => {
    const service = installer(), packaged = plugin();
    await expect(service.prepare(await save(plugin([part], { hashes: {} })))).rejects.toMatchObject({ code: 'manifest' });
    await expect(service.prepare(await save(zip([{ name: 'one.harnessplugin', data: packaged }, { name: 'extra' }]), 'test.zip'))).rejects.toMatchObject({ code: 'zip' });
    await expect(service.prepare(await save(zip([{ name: 'sub/one.harnessplugin', data: packaged }]), 'test.zip'))).rejects.toMatchObject({ code: 'zip' });
    await expect(service.prepare(await save(plugin([part, { name: 'guides/one.md' }], { id: 'harness.telop', kind: 'telop' })))).rejects.toMatchObject({ code: 'path' });
  });

  it('内側・外側の上限と、申告より膨らむデータを拒否して巻き戻す', async () => {
    const service = installer({ maxBytes: 4096 });
    await expect(service.prepare(await save(plugin([{ ...part, data: Buffer.alloc(8192) }])))).rejects.toMatchObject({ code: 'limit' });
    await expect(service.prepare(await save(zip([{ name: 'pack.harnessplugin', data: Buffer.alloc(8192) }]), 'test.zip'))).rejects.toMatchObject({ code: 'limit' });
    await expect(service.prepare(await save(Buffer.alloc(4097)))).rejects.toMatchObject({ code: 'limit' });
    const candidate = await service.prepare(await save(plugin([{ ...part, data: Buffer.alloc(8192), size: 20 }])));
    await expect(service.install(candidate)).rejects.toMatchObject({ code: 'limit' });
    expect(await staging()).toEqual([]);
    await expect(lstat(storeOf('1.2.0'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('同じ格納先を上書きせず、試験で作った空ディレクトリも残す', async () => {
    const service = installer(), candidate = await service.prepare(await save(plugin()));
    await mkdir(storeOf('1.2.0'), { recursive: true });
    await expect(service.install(candidate)).rejects.toMatchObject({ code: 'exists' });
    expect(await readdir(storeOf('1.2.0'))).toEqual([]);
    expect(await staging()).toEqual([]);
  });

  it('異なる候補を同時に確定しても格納するのは一方だけ', async () => {
    const service = installer(), source = await save(plugin());
    const a = await service.prepare(source), b = await service.prepare(source);
    const results = await Promise.allSettled([service.install(a), service.install(b)]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(await readFile(join(storeOf('1.2.0'), part.name), 'utf8')).toBe(part.data);
    expect(await staging()).toEqual([]);
  });

  it('ハッシュ不一致と中止は半端な格納を残さず、前の版を保つ', async () => {
    const service = installer(), old = await service.prepare(await save(plugin([part], { version: '1.0.0' })));
    await service.install(old);
    const second = { name: 'overlay/src/core/b.ts', data: 'new' };
    const bad = await service.prepare(await save(plugin([part, second], { hashes: { [part.name]: sha256(part.data), [second.name]: '0'.repeat(64) } })));
    await expect(service.install(bad)).rejects.toMatchObject({ code: 'hash' });
    const canceled = await service.prepare(await save(plugin())), stop = new AbortController();
    stop.abort(new Error('中止'));
    await expect(service.install(canceled, stop.signal)).rejects.toThrow('中止');
    expect(await readFile(join(storeOf('1.0.0'), part.name), 'utf8')).toBe(part.data);
    await expect(lstat(storeOf('1.2.0'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await staging()).toEqual([]);
  });

  it('確認用の写しが入れ替わった時は、別の有効な署名でも格納しない', async () => {
    const service = installer(), candidate = await service.prepare(await save(plugin()));
    const dirs = await staging();
    await writeFile(join(plugins, '.staging', dirs[0]!, 'archive.zip'), plugin([part], { version: '1.3.0' }));
    await expect(service.install(candidate)).rejects.toMatchObject({ code: 'changed' });
    expect(await staging()).toEqual([]);
  });

  it('写しのディレクトリや格納先のリンクをたどらず、リンク先のファイルを保持する', async () => {
    const service = installer(), source = await save(plugin());
    const outside = join(root, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'keep.txt'), '保持');

    const candidate = await service.prepare(source), [name] = await staging();
    const staged = join(plugins, '.staging', name!);
    await rename(staged, join(outside, 'saved'));
    await symlink(join(outside, 'saved'), staged);
    await expect(service.install(candidate)).rejects.toMatchObject({ code: 'path' });
    expect(await readdir(join(outside, 'saved'))).toEqual(['archive.zip']);

    const another = await service.prepare(source);
    await symlink(outside, join(plugins, 'store'));
    await expect(service.install(another)).rejects.toMatchObject({ code: 'path' });
    expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('保持');
    expect(await staging()).toEqual([]);
  });
});
