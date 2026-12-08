import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { projectImportPartsAt } from './optionalNativeParts';
import { partFailure } from './startupPart';

it('読み込み能力は作った時に同期で確定し、その後のファイルの変更で変わらない', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'native-parts-fixed-'));
  try {
    const file = join(dir, 'api.mjs');
    const absent = projectImportPartsAt(file);
    await writeFile(file, 'export default {};');
    const parts = projectImportPartsAt(file);
    expect(absent.xmlInstalled).toBe(false);
    await unlink(file);
    expect(parts.xmlInstalled).toBe(true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it('読み込みの API をファイルの有無で判別し、本体は起動時に読み込む', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'native-parts-'));
  try {
    const file = join(dir, 'api.mjs');
    const absent = projectImportPartsAt(file);
    expect(absent.xmlInstalled).toBe(false);
    expect(await absent.start()).toEqual({ state: 'missing' });
    await writeFile(file, 'export default { create() {}, sequences() {}, prprojImportAvailable() { return true; } };');
    const xml = projectImportPartsAt(file);
    expect(xml.xmlInstalled).toBe(true);
    expect(await xml.start()).toMatchObject({ state: 'ready', module: { default: { create: expect.any(Function) } } });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it('評価できても入口の無い部品は起動時に使えないことが確定する', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'part-no-exports-'));
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const file = join(dir, 'api.mjs');
    await writeFile(file, 'export default {};');
    expect(await projectImportPartsAt(file).start()).toMatchObject({ state: 'broken' });
  } finally { log.mockRestore(); await rm(dir, { recursive: true, force: true }); }
});

it('存在するが読み込めない部品は、未同梱と同じコードを持つ 503 にできる', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'broken-part-'));
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const file = join(dir, 'api.mjs');
    await writeFile(file, 'throw new Error("broken");');
    const boot = await projectImportPartsAt(file).start();
    expect(boot.state).toBe('broken');
    if (boot.state === 'ready') throw new Error('expected a broken part');
    expect(partFailure(boot, 'この版では使えません', 'UNAVAILABLE')).toMatchObject({ status: 503, reason: 'UNAVAILABLE' });
  } finally { log.mockRestore(); await rm(dir, { recursive: true, force: true }); }
});
