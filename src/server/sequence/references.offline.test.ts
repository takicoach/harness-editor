import { afterEach, expect, it } from 'vitest';
import { mkdtemp, readlink, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rational } from '../../core/sequence/time';
import { registerOfflineSequenceReference, registeredSequenceReferences, sequenceReferenceStatus } from './references';

let dir = '';
afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }); dir = ''; });
const video = [{ index: 0, kind: 'video' as const, duration: rational(60), codec: 'offline', frameRate: rational(30), width: 1920, height: 1080 }];

it('つなげなかった素材は、接続先が切れたリンクとして台帳に載り、状態は missing', async () => {
  dir = await mkdtemp(join(await realpath(tmpdir()), 'offline-ref-'));
  const target = join(dir, 'どこにもない', 'talk.mov');
  const asset = await registerOfflineSequenceReference(dir, { key: 'file-1', name: 'talk.mov', target, kind: 'media', streams: video });
  expect(asset.file).toMatch(/^\.harness\/references\/[a-f0-9]{64}\.mov$/);
  expect(asset.id).toBe(`media-${asset.fingerprint.slice(0, 24)}`);
  expect(await readlink(join(dir, asset.file))).toBe(target);
  expect((await registeredSequenceReferences(dir)).map(item => item.id)).toEqual([asset.id]);
  expect(await sequenceReferenceStatus(dir, asset)).toMatchObject({ state: 'missing' });
});
it('同じ記録パスでも XML の file が違えば別の素材になる', async () => {
  dir = await mkdtemp(join(await realpath(tmpdir()), 'offline-ref-'));
  const target = join(dir, 'talk.mov');
  const one = await registerOfflineSequenceReference(dir, { key: 'file-1', name: 'talk.mov', target, kind: 'media', streams: video });
  const two = await registerOfflineSequenceReference(dir, { key: 'file-2', name: 'talk.mov', target, kind: 'media', streams: video });
  expect(one.id).not.toBe(two.id);
});
it('参照できない形式・絶対パスでない接続先は断る', async () => {
  dir = await mkdtemp(join(await realpath(tmpdir()), 'offline-ref-'));
  await expect(registerOfflineSequenceReference(dir, { key: 'k', name: 'a.txt', target: '/x/a.txt', kind: 'media', streams: [] })).rejects.toThrow('参照できない素材形式');
  await expect(registerOfflineSequenceReference(dir, { key: 'k', name: 'a.mov', target: 'x/a.mov', kind: 'media', streams: [] })).rejects.toThrow('接続先');
});
