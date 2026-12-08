import { mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SequenceCommand } from '../../core/sequence/commands';
import { labDocument, withMusic, withoutMain } from '../../app/native/trackEditing/__fixtures__/lab';
import { FORMAT3_COPY_NAME, saveWithFormat3Copy } from './formatBackup';
import { SequenceService } from './service';
import { SequenceStore } from './store';

/** node:fs と node:fs/promises の関数の呼び出しを、名前ごとに数える（数えている間だけ）。 */
const counter = vi.hoisted(() => {
  const state = { on: false, calls: new Map<string, number>() };
  const counted = (name: string, call: (...args: unknown[]) => unknown) => Object.assign((...args: unknown[]) => {
    if (state.on) state.calls.set(name, (state.calls.get(name) ?? 0) + 1);
    return call(...args);
  }, call);
  const wrap = (prefix: string, module: Record<string, unknown>) => Object.fromEntries(Object.entries(module).map(([key, value]) =>
    [key, typeof value === 'function' && /^[a-z]/.test(key) ? counted(prefix + key, value as (...args: unknown[]) => unknown) : value]));
  return { state, wrap };
});
vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...counter.wrap('fs.', actual), default: counter.wrap('fs.', actual.default as Record<string, unknown>) };
});
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...counter.wrap('fs/promises.', actual), default: counter.wrap('fs/promises.', actual.default as Record<string, unknown>) };
});
async function countFileCalls(call: () => unknown): Promise<Record<string, number>> {
  counter.state.calls.clear();
  counter.state.on = true;
  try { await call(); } finally { counter.state.on = false; }
  return Object.fromEntries(counter.state.calls);
}

const version2 = withoutMain(withMusic(labDocument()));
const ordinaryDelete: SequenceCommand = { type: 'ripple-delete', startFrame: 30, endFrame: 60 };
const lockedDelete: SequenceCommand = { type: 'ripple-delete', startFrame: 30, endFrame: 60, preserveTrackIds: ['a2'] };
const laterDelete: SequenceCommand = { type: 'ripple-delete', startFrame: 0, endFrame: 10 };
let root = '';
// /save に届く directory は resolveProjectDir が返す実際の場所なので、試験も実際の場所で開く。
beforeEach(async () => { root = await realpath(await mkdtemp(join(tmpdir(), 'format3-save-'))); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function editedProject(service: SequenceService, name: string, command: SequenceCommand) {
  const directory = join(root, name);
  await mkdir(join(directory, '.harness'), { recursive: true });
  new SequenceStore(directory).save({ expectedSavedRevision: null, executionId: 'seed', document: version2 });
  const opened = service.open(directory);
  return { directory, request: edit(service, directory, opened.sessionId, command, 'first') };
}
function edit(service: SequenceService, directory: string, sessionId: string, command: SequenceCommand, executionId: string) {
  const current = service.inspect(directory, sessionId);
  const state = service.execute(directory, { sessionId, executionId, expectedRevision: current.document.revision, command });
  return { sessionId, executionId: `save-${executionId}`, expectedRevision: state.document.revision, expectedSavedRevision: state.savedRevision };
}
// exFAT では macOS が属性の控え（._ で始まる名前）を足すので数えない。
const copyNames = async (directory: string) => (await readdir(join(directory, '.harness'))).filter(name => name.includes('before-format3') && !name.startsWith('._'));

it('版 2 の普段の保存は、写しの確認を通しても、保存だけ（3d の前の /save）と同じ回数のファイル操作で済む', async () => {
  const service = new SequenceService();
  const plain = await editedProject(service, 'plain', ordinaryDelete);
  const guarded = await editedProject(service, 'guarded', ordinaryDelete);
  const saveOnly = await countFileCalls(() => service.save(plain.directory, plain.request));
  const throughGuard = await countFileCalls(() => saveWithFormat3Copy(service, guarded.directory, guarded.request));
  // 数える仕組みが効いている証拠（保存そのものはファイルを読み書きする）。
  expect(Object.keys(saveOnly).length).toBeGreaterThan(0);
  expect(throughGuard).toEqual(saveOnly);
  expect(await copyNames(guarded.directory)).toEqual([]);
});
it('ディスクが既に版 3 なら、写しのためにディスクを読まず、保存だけと同じ回数で済む', async () => {
  const service = new SequenceService();
  const plain = await editedProject(service, 'plain', lockedDelete);
  const guarded = await editedProject(service, 'guarded', lockedDelete);
  service.save(plain.directory, plain.request);
  const transition = await countFileCalls(() => saveWithFormat3Copy(service, guarded.directory, guarded.request));
  expect(await copyNames(guarded.directory)).toEqual([FORMAT3_COPY_NAME]);
  const plainNext = edit(service, plain.directory, plain.request.sessionId, laterDelete, 'second');
  const guardedNext = edit(service, guarded.directory, guarded.request.sessionId, laterDelete, 'second');
  const saveOnly = await countFileCalls(() => service.save(plain.directory, plainNext));
  const throughGuard = await countFileCalls(() => saveWithFormat3Copy(service, guarded.directory, guardedNext));
  expect(throughGuard).toEqual(saveOnly);
  // 版 2 から版 3 へ変わる保存だけは、写しの読み書きが足される（確認が実際に働いている証拠）。
  expect(transition['fs/promises.readFile'] ?? 0).toBeGreaterThan(0);
});
