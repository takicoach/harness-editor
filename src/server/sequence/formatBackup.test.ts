import { execFileSync, spawnSync } from 'node:child_process';
import { chmod, lstat, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile, type FileHandle } from 'node:fs/promises';
import { tmpdir, uptime } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { applySequenceCommandDetailed, type SequenceCommand } from '../../core/sequence/commands';
import { labDocument, withMusic, withoutMain } from '../../app/native/trackEditing/__fixtures__/lab';
import { saveLockThread, type SaveLockThreadRequest } from '../saveLockThread';
import { FORMAT3_COPY_NAME, expectedFormat3CopyName, keepCopyBeforeFormat3 } from './formatBackup';
import { watchedFs } from './fsWatch';
import { SequenceStore } from './store';

type FsCall = (...args: unknown[]) => Promise<unknown>;
/** 試験ごとに差し替えるファイル操作（無ければ本物）。actual は本物の口。 */
const fsHooks = vi.hoisted(() => ({ actual: {} as Record<string, FsCall>, replaced: {} as Record<string, FsCall | undefined> }));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  fsHooks.actual = actual as unknown as Record<string, FsCall>;
  const hooked = (name: string) => (...args: unknown[]) => (fsHooks.replaced[name] ?? fsHooks.actual[name]!)(...args);
  return { ...actual, link: hooked('link'), rename: hooked('rename'), writeFile: hooked('writeFile'), readFile: hooked('readFile'), rm: hooked('rm'), open: hooked('open'), realpath: hooked('realpath'), stat: hooked('stat'), utimes: hooked('utimes') };
});
// os.uptime() は固定の値（1 時間）を返す。本物は権限の制限で EPERM を投げる環境があり、起動より前の鍵の試験が製品の判定に入る前に落ちる。
const osControl = vi.hoisted(() => ({ uptimeSeconds: 60 * 60 }));
vi.mock('node:os', async importOriginal => {
  const actual = await importOriginal<typeof import('node:os')>();
  const uptime = () => osControl.uptimeSeconds;
  return { ...actual, uptime, default: { ...actual, uptime } };
});
const failure = (code: string) => Object.assign(new Error(code), { code });

let directory = '';
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'format3-')); });
afterEach(async () => {
  fsHooks.replaced = {};
  vi.restoreAllMocks();
  await chmod(join(directory, '.harness'), 0o700).catch(() => undefined); await rm(directory, { recursive: true, force: true });
});

const version2 = withoutMain(withMusic(labDocument()));
const lockedDelete: SequenceCommand = { type: 'ripple-delete', startFrame: 30, endFrame: 60, preserveTrackIds: ['a2'] };
const version3 = applySequenceCommandDetailed(version2, lockedDelete).document;
const diskFile = () => join(directory, '.harness', 'project.v2.json');
const copyFile = () => join(directory, '.harness', FORMAT3_COPY_NAME);
const saveToDisk = (document: typeof version2, executionId: string, expectedSavedRevision: number | null) =>
  new SequenceStore(directory).save({ expectedSavedRevision, executionId, document });
/** .harness の名前の一覧。exFAT では macOS が属性の控え（._ で始まる名前）を足すので数えない。 */
const harnessNames = async () => (await readdir(join(directory, '.harness'))).filter(name => !name.startsWith('._'));
const leftovers = async () => (await harnessNames()).filter(name => name.endsWith('.tmp'));
const copyExists = () => stat(copyFile()).then(() => true, () => false);

it('版 2 の上に版 3 を保存する前に、ディスクの文書をそのままのバイトで写す', async () => {
  expect(version3.schemaVersion).toBe(3);
  saveToDisk(version2, 'first', null);
  const before = await readFile(diskFile(), 'utf8');
  await keepCopyBeforeFormat3(directory, version3);
  expect(await readFile(copyFile(), 'utf8')).toBe(before);
  saveToDisk(version3, 'second', version2.revision);
  expect(JSON.parse(await readFile(diskFile(), 'utf8')).document.schemaVersion).toBe(3);
  expect(await readFile(copyFile(), 'utf8')).toBe(before);
});
it('写しが既にあれば上書きしない（最初の 1 つを残す）。一時の物は残さない', async () => {
  saveToDisk(version2, 'first', null);
  const before = await readFile(diskFile(), 'utf8');
  await writeFile(copyFile(), 'first copy');
  await keepCopyBeforeFormat3(directory, version3);
  expect(await readFile(copyFile(), 'utf8')).toBe('first copy');
  expect(await leftovers()).toEqual([]);
  expect(before.length).toBeGreaterThan(0);
});
it('版 2 → 版 2、版 3 → 版 3、ディスクに文書が無い時は写しを作らない', async () => {
  await keepCopyBeforeFormat3(directory, version3);
  saveToDisk(version2, 'first', null);
  await keepCopyBeforeFormat3(directory, version2);
  saveToDisk(version3, 'second', version2.revision);
  await keepCopyBeforeFormat3(directory, version3);
  expect((await harnessNames()).filter(name => name.includes('before-format3'))).toEqual([]);
});
it('写しを書けない時は理由を返して止まる。ディスクの文書は版 2 のまま', async () => {
  saveToDisk(version2, 'first', null);
  const before = await readFile(diskFile(), 'utf8');
  await chmod(join(directory, '.harness'), 0o500);
  await expect(keepCopyBeforeFormat3(directory, version3)).rejects.toMatchObject({ status: 500, message: expect.stringContaining('変わる前の写しを残せなかったため、保存を止めました') });
  expect(await readFile(diskFile(), 'utf8')).toBe(before);
  expect(JSON.parse(before).document.schemaVersion).toBe(2);
});

it('ハードリンクが使えない保存先（exFAT の外付けドライブなど）でも写しを作る', async () => {
  saveToDisk(version2, 'first', null);
  const before = await readFile(diskFile(), 'utf8');
  fsHooks.replaced.link = async () => { throw failure('ENOTSUP'); };
  await keepCopyBeforeFormat3(directory, version3);
  expect(await readFile(copyFile(), 'utf8')).toBe(before);
  expect(await leftovers()).toEqual([]);
});
it('名前を付ける所で失敗したら保存を止め、正しい名前に空の写しを残さない', async () => {
  saveToDisk(version2, 'first', null);
  fsHooks.replaced.link = async () => { throw failure('ENOTSUP'); };
  fsHooks.replaced.rename = async () => { throw failure('EIO'); };
  await expect(keepCopyBeforeFormat3(directory, version3)).rejects.toMatchObject({ status: 500 });
  expect(await copyExists()).toBe(false);
  expect(await leftovers()).toEqual([]);
});
it('中身を書く途中で失敗したら保存を止め、書きかけの写しを正しい名前に残さない', async () => {
  saveToDisk(version2, 'first', null);
  fsHooks.replaced.writeFile = async (...args: unknown[]) => {
    const [path, data] = args as [string, string];
    if (!path.endsWith('.tmp')) return fsHooks.actual.writeFile!(...args);
    await fsHooks.actual.writeFile!(path, data.slice(0, 10));
    throw failure('ENOSPC');
  };
  await expect(keepCopyBeforeFormat3(directory, version3)).rejects.toMatchObject({ status: 500 });
  expect(await copyExists()).toBe(false);
  expect(await leftovers()).toEqual([]);
});
it('前回が名前を押さえた所で止まり、空の写しだけが残っていたら、その名前には書かず日時つきの名前に写しを置く（空の予約は元のまま）', async () => {
  saveToDisk(version2, 'first', null);
  const before = await readFile(diskFile(), 'utf8');
  await writeFile(copyFile(), '');
  await keepCopyBeforeFormat3(directory, version3, { now: at('2026-12-08T11:00:00') });
  expect(await readFile(copyFile(), 'utf8')).toBe('');
  expect(await readFile(join(directory, '.harness', 'project.v2.before-format3.20261208-110000.json'), 'utf8')).toBe(before);
  expect(await leftovers()).toEqual([]);
});
it('この回が押さえた名前への付け替えが失敗したら、保存を止め、押さえた予約だけを消す（写しの名前に予約を残さない）', async () => {
  saveToDisk(version2, 'first', null);
  fsHooks.replaced.rename = async (...args: unknown[]) => {
    if (args[1] !== copyFile()) return fsHooks.actual.rename!(...args);
    throw failure('EIO');
  };
  await expect(keepCopyBeforeFormat3(directory, version3)).rejects.toMatchObject({ status: 500 });
  expect(await copyExists()).toBe(false);
  expect(await leftovers()).toEqual([]);
});

/** 開いたファイルの sync を差し替える（ほかの操作は本物）。 */
const withSync = (handle: FileHandle, sync: () => Promise<void>) => new Proxy(handle, {
  get(target, key) {
    if (key === 'sync') return sync;
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  },
});
const place = (path: unknown) => String(path).endsWith('.tmp') ? '一時の物' : path === join(directory, '.harness') ? 'フォルダ' : path === copyFile() ? '写し' : String(path);
it('写しは、一時の物をディスクへ同期してから名前を付け替え、付け替えた後にフォルダも同期する（本体の保存と同じ強さ）', async () => {
  saveToDisk(version2, 'first', null);
  const before = await readFile(diskFile(), 'utf8');
  const steps: string[] = [];
  fsHooks.replaced.open = async (...args: unknown[]) => {
    const handle = await fsHooks.actual.open!(...args) as FileHandle;
    return withSync(handle, async () => { steps.push(`同期 ${place(args[0])}`); await handle.sync(); });
  };
  fsHooks.replaced.rename = async (...args: unknown[]) => { steps.push(`付け替え ${place(args[0])} → ${place(args[1])}`); return fsHooks.actual.rename!(...args); };
  await keepCopyBeforeFormat3(directory, version3);
  expect(steps).toEqual(['同期 一時の物', '付け替え 一時の物 → 写し', ...(process.platform === 'win32' ? [] : ['同期 フォルダ'])]);
  expect(await readFile(copyFile(), 'utf8')).toBe(before);
  expect(await leftovers()).toEqual([]);
});
it('一時の物の同期に失敗したら保存を止め、写しの名前を押さえない', async () => {
  saveToDisk(version2, 'first', null);
  fsHooks.replaced.open = async (...args: unknown[]) => {
    const handle = await fsHooks.actual.open!(...args) as FileHandle;
    return withSync(handle, async () => { throw failure('EIO'); });
  };
  await expect(keepCopyBeforeFormat3(directory, version3)).rejects.toMatchObject({ status: 500 });
  expect(await copyExists()).toBe(false);
  expect(await leftovers()).toEqual([]);
});
it('付け替えた後のフォルダの同期に失敗したら保存を止めるが、書き終えた写しは消さない（次の保存は同じ中身とみて進む）', async () => {
  saveToDisk(version2, 'first', null);
  const before = await readFile(diskFile(), 'utf8');
  fsHooks.replaced.open = async (...args: unknown[]) => {
    const handle = await fsHooks.actual.open!(...args) as FileHandle;
    return args[0] === join(directory, '.harness') ? withSync(handle, async () => { throw failure('EIO'); }) : handle;
  };
  if (process.platform === 'win32') return;
  await expect(keepCopyBeforeFormat3(directory, version3)).rejects.toMatchObject({ status: 500 });
  expect(await readFile(copyFile(), 'utf8')).toBe(before);
  fsHooks.replaced = {};
  await keepCopyBeforeFormat3(directory, version3);
  expect(await copyNames()).toEqual([FORMAT3_COPY_NAME]);
});

/** 応答しないドライブの代わり: 決して戻らない処理。 */
const never = () => new Promise<never>(() => undefined);
const unresponsive = { status: 503, message: expect.stringMatching(/ドライブの接続を確かめてください.*保存を止めました/) };
it('文書の読み込みが応答しない時は、上限で待つのをやめて「ドライブが応答しません」の案内で止まる', async () => {
  saveToDisk(version2, 'first', null);
  fsHooks.replaced.readFile = (...args: unknown[]) => args[0] === diskFile() ? never() : fsHooks.actual.readFile!(...args);
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 50 })).rejects.toMatchObject(unresponsive);
  expect(await copyExists()).toBe(false);
}, 3000);
it('一時の物の書き込みが応答しない時も上限で止まり、写しの名前を押さえない', async () => {
  saveToDisk(version2, 'first', null);
  fsHooks.replaced.writeFile = (...args: unknown[]) => String(args[0]).endsWith('.tmp') ? never() : fsHooks.actual.writeFile!(...args);
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 50 })).rejects.toMatchObject(unresponsive);
  expect(await copyExists()).toBe(false);
}, 3000);
it('一時の物の同期が応答しない時も上限で止まり、写しの名前を押さえない', async () => {
  saveToDisk(version2, 'first', null);
  fsHooks.replaced.open = async (...args: unknown[]) => withSync(await fsHooks.actual.open!(...args) as FileHandle, never);
  const started = Date.now();
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 100 })).rejects.toMatchObject(unresponsive);
  expect(Date.now() - started).toBeLessThan(1000);
  expect(await copyExists()).toBe(false);
}, 3000);
it('名前の付け替えも後片付けの削除も応答しない時、待つのは上限まで（後片付けで保存の応答を止めない）', async () => {
  saveToDisk(version2, 'first', null);
  fsHooks.replaced.rename = never;
  fsHooks.replaced.rm = never;
  const started = Date.now();
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 100 })).rejects.toMatchObject(unresponsive);
  expect(Date.now() - started).toBeLessThan(1000);
}, 3000);
/** .harness の下か。 */
const underHarness = (path: unknown) => String(path).startsWith(join(directory, '.harness'));
const stallUnderHarness = (names: string[]) => {
  for (const name of names) fsHooks.replaced[name] = (...args: unknown[]) => underHarness(args[0]) ? never() : fsHooks.actual[name]!(...args);
};
const later = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** 条件が満たされるまで待つ（timeoutMs を過ぎたら失敗）。決まった時間の待ちを、負荷で揺れない形にする。 */
const waitUntil = async (condition: () => Promise<boolean>, timeoutMs: number) => {
  const started = Date.now();
  while (!(await condition())) {
    if (Date.now() - started > timeoutMs) throw new Error(`${timeoutMs}ms 待っても条件が満たされません`);
    await later(50);
  }
};
/** settle までの時間を測る（固まったら limit で打ち切って 'hung' を返す）。 */
const settleWithin = async (work: Promise<unknown>, limit: number) => {
  const started = Date.now();
  const outcome = await Promise.race([work.then(() => 'resolved', (error: unknown) => error), new Promise(resolve => setTimeout(() => resolve('hung'), limit))]);
  return { outcome, ms: Date.now() - started };
};
it('.harness の下の非同期のファイル操作が全部応答しない時も、上限まで待って 503 で止まり、続く保存も固まらない', async () => {
  saveToDisk(version2, 'first', null);
  stallUnderHarness(['open', 'writeFile', 'readFile', 'rename', 'rm']);
  const first = await settleWithin(keepCopyBeforeFormat3(directory, version3, { limitMs: 100 }), 2000);
  expect(first.outcome).toMatchObject(unresponsive);
  expect(first.ms).toBeLessThan(1000);
  const next = await settleWithin(keepCopyBeforeFormat3(directory, version3, { limitMs: 100 }), 2000);
  expect(next.outcome).toMatchObject(unresponsive);
}, 5000);
// 鍵を外す処理が遅れても、鍵を残したまま戻らない（残すと持ち主の pid が生きている間、この案件の写しを断り続ける）。
it('写しの後、ドライブが遅くても鍵を外し、同じ案件の次の保存を鍵で締め出さない', async () => {
  saveToDisk(version2, 'first', null);
  const lock = join(directory, '.harness', 'format3-copy.lock');
  fsHooks.replaced.readFile = async (...args: unknown[]) => { if (args[0] === lock) await later(300); return fsHooks.actual.readFile!(...args); };
  await keepCopyBeforeFormat3(directory, version3, { limitMs: 100 });
  expect(await harnessNames()).not.toContain('format3-copy.lock');
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 100 })).resolves.toBeUndefined();
}, 5000);
// 名前の付け替えが締め切りを過ぎても、後で届くかもしれない。届いた写しを、遅れて動く後片付けの削除で消さない。
it('名前の付け替えが締め切りを過ぎた時は、押さえた写しの名前を消さない（遅れて届いた写しを後片付けで消さない）', async () => {
  saveToDisk(version2, 'first', null);
  const before = await readFile(diskFile(), 'utf8');
  fsHooks.replaced.rename = async (...args: unknown[]) => { if (args[1] === copyFile()) await later(300); return fsHooks.actual.rename!(...args); };
  fsHooks.replaced.rm = async (...args: unknown[]) => { await later(400); return fsHooks.actual.rm!(...args); };
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 100 })).rejects.toMatchObject(unresponsive);
  await later(600);
  expect(await readFile(copyFile(), 'utf8')).toBe(before);
}, 5000);
// 締め切りを過ぎた書き込み・付け替え・削除は取り消せず、後で届くかもしれない。届くまでは「写しが確かでない」とみて、
// 鍵を持ったまま、この案件の版 3 への保存を 503 で断る（後の回が置いた新しい写しを、遅れて届いた付け替えが上書きしない）。
/** 写しの名前への最初の付け替えだけを ms 遅らせる。後片付けの削除は付け替えより後に届くよう遅らせる。 */
const delayFirstCopyRename = (ms: number) => {
  let delayed = false;
  fsHooks.replaced.rename = async (...args: unknown[]) => {
    if (!delayed && args[1] === copyFile()) { delayed = true; await later(ms); }
    return fsHooks.actual.rename!(...args);
  };
  fsHooks.replaced.rm = async (...args: unknown[]) => { await later(ms + 100); return fsHooks.actual.rm!(...args); };
};
/** 別のアプリがディスクの版 2 を書き換える（中身の違う版 2）。 */
const rewriteVersion2 = async () => {
  const stored = JSON.parse(await readFile(diskFile(), 'utf8')) as { document: { background?: string } };
  stored.document.background = '#010203';
  const text = JSON.stringify(stored);
  await fsHooks.actual.writeFile!(diskFile(), text);
  return text;
};
it('付け替えが締め切りを過ぎた後の回は断り、遅れて届いた付け替えが後の回の新しい写しを上書きしない', async () => {
  saveToDisk(version2, 'first', null);
  const textA = await readFile(diskFile(), 'utf8');
  delayFirstCopyRename(300);
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 100 })).rejects.toMatchObject(unresponsive);
  const textB = await rewriteVersion2();
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 2000 })).rejects.toMatchObject(unresponsive);
  await later(800); // 遅れた付け替えと削除が届く
  await keepCopyBeforeFormat3(directory, version3, { limitMs: 2000, now: at('2026-12-08T10:00:00') });
  const copies = await Promise.all((await copyNames()).map(name => readFile(join(directory, '.harness', name), 'utf8')));
  expect(copies).toEqual(expect.arrayContaining([textA, textB]));
}, 5000);
it('写しのファイル操作が締め切りを過ぎて届いていない間は、この案件の版 3 への保存を何も触らずにすぐ 503 で断り、鍵も持ち続ける', async () => {
  saveToDisk(version2, 'first', null);
  let land!: () => void;
  const landed = new Promise<void>(resolve => { land = resolve; });
  fsHooks.replaced.rename = async (...args: unknown[]) => { if (args[1] === copyFile()) await landed; return fsHooks.actual.rename!(...args); };
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 100 })).rejects.toMatchObject(unresponsive);
  const names = await harnessNames();
  const started = Date.now();
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 2000 })).rejects.toMatchObject(unresponsive);
  expect(Date.now() - started).toBeLessThan(100);
  // 後の回は何も作らない（前の回の一時の物は、締め切りを過ぎた後片付けの削除が遅れて消すことがあるので、増えていないことだけ見る）。
  expect((await harnessNames()).filter(name => !names.includes(name))).toEqual([]);
  expect(await harnessNames()).toContain('format3-copy.lock');
  land();
}, 5000);
it('遅れたファイル操作が届いたら、鍵を外して確かでない状態を解き、次の保存は写しを確かめて進む（前の回の名前は書き換えない）', async () => {
  saveToDisk(version2, 'first', null);
  const textA = await readFile(diskFile(), 'utf8');
  let land!: () => void;
  const landed = new Promise<void>(resolve => { land = resolve; });
  fsHooks.replaced.rename = async (...args: unknown[]) => { if (args[1] === copyFile()) await landed; return fsHooks.actual.rename!(...args); };
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 100 })).rejects.toMatchObject(unresponsive);
  expect(await harnessNames()).toContain('format3-copy.lock');
  land();
  await later(100);
  expect(await harnessNames()).not.toContain('format3-copy.lock');
  // 前の回の名前（届いた写しか、付け替えが届かずに残った予約）は書き換えない。違えば日時つきの名前に置く。
  const left = await readFile(copyFile(), 'utf8');
  await keepCopyBeforeFormat3(directory, version3, { limitMs: 2000 });
  expect(await readFile(copyFile(), 'utf8')).toBe(left);
  const copies = await Promise.all((await copyNames()).map(name => readFile(join(directory, '.harness', name), 'utf8')));
  expect(copies).toContain(textA);
  expect(await leftovers()).toEqual([]);
}, 5000);
// 握りつぶしていた後片付け（一時の物の削除・ハンドルを閉じる）の時間切れも、この回の失敗に数える。成功を返すと、続く本体の保存
// （同期のファイル操作）が応答しないドライブへ進み、サーバー全体が止まる。
it('同じ中身の写しが既にあり、一時の物の削除だけが締め切りを過ぎたら、503 で本体の保存へ進まず、削除が届くまで写しは 503、届いたら鍵を外す', async () => {
  saveToDisk(version2, 'first', null);
  const textA = await readFile(diskFile(), 'utf8');
  await writeFile(copyFile(), textA);
  let land!: () => void;
  const landed = new Promise<void>(resolve => { land = resolve; });
  fsHooks.replaced.rm = async (...args: unknown[]) => { if (String(args[0]).endsWith('.tmp')) await landed; return fsHooks.actual.rm!(...args); };
  // 保存の経路（saveWithFormat3Copy）は写しが終わってから本体を保存するので、写しが 503 なら本体の保存へ進まない。
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 100 })).rejects.toMatchObject(unresponsive);
  expect(await harnessNames()).toContain('format3-copy.lock');
  const started = Date.now();
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 2000 })).rejects.toMatchObject(unresponsive);
  expect(Date.now() - started).toBeLessThan(100);
  land();
  await waitUntil(async () => !(await harnessNames()).includes('format3-copy.lock'), 3000);
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 2000 })).resolves.toBeUndefined();
  expect(await leftovers()).toEqual([]);
}, 5000);
// 写しが締め切りの間際に終わっても、応答するドライブの後片付けを残り数ミリ秒の締め切りで 503 にしない。
it('締め切りの間際に写し終えても、後片付けが普通に終われば成功する', async () => {
  saveToDisk(version2, 'first', null);
  await writeFile(copyFile(), await readFile(diskFile(), 'utf8'));
  const limitMs = 500, started = Date.now();
  // 先にある写しを読み終えるのは締め切りの約 30ms 前。続く一時の物の削除は 150ms かかる（応答するドライブ）。
  fsHooks.replaced.readFile = async (...args: unknown[]) => {
    if (args[0] === copyFile()) await later(Math.max(0, started + limitMs - 30 - Date.now()));
    return fsHooks.actual.readFile!(...args);
  };
  fsHooks.replaced.rm = async (...args: unknown[]) => { if (String(args[0]).endsWith('.tmp')) await later(150); return fsHooks.actual.rm!(...args); };
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs })).resolves.toBeUndefined();
  expect(await leftovers()).toEqual([]);
  expect(await harnessNames()).not.toContain('format3-copy.lock');
}, 5000);
/** 開いたファイルの close を差し替える（ほかの操作は本物）。 */
const withClose = (handle: FileHandle, close: () => Promise<void>) => new Proxy(handle, {
  get(target, key) {
    if (key === 'close') return close;
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  },
});
it('フォルダの同期のハンドルを閉じる処理だけが締め切りを過ぎても 503 で止まる', async () => {
  if (process.platform === 'win32') return;
  saveToDisk(version2, 'first', null);
  const textA = await readFile(diskFile(), 'utf8');
  let land!: () => void;
  const landed = new Promise<void>(resolve => { land = resolve; });
  fsHooks.replaced.open = async (...args: unknown[]) => {
    const handle = await fsHooks.actual.open!(...args) as FileHandle;
    return args[0] === harnessFolder() ? withClose(handle, async () => { await landed; await handle.close(); }) : handle;
  };
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 300 })).rejects.toMatchObject(unresponsive);
  expect(await readFile(copyFile(), 'utf8')).toBe(textA);
  land();
  await waitUntil(async () => !(await harnessNames()).includes('format3-copy.lock'), 3000);
  fsHooks.replaced = {};
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 2000 })).resolves.toBeUndefined();
}, 5000);
/** 写しの鍵（保存ロックと同じ書式）を ago ミリ秒前から pid が持つ形で置く。 */
const placeCopyLock = (pid: number, ago: number, nonce = 'other') => writeFile(join(directory, '.harness', 'format3-copy.lock'),
  JSON.stringify({ pid, startedAt: new Date(Date.now() - ago).toISOString(), nonce }));
const copyLockText = () => readFile(join(directory, '.harness', 'format3-copy.lock'), 'utf8');
it('写しの鍵は、持ち主のプロセスが生きている間は保存 1 回の上限（5 分）より古くても 30 分までは回収せず、持ち主が居なければ回収する', async () => {
  saveToDisk(version2, 'first', null);
  // 生きている別のプロセス（親）が 10 分前から持つ鍵: 遅れたファイル操作を待っているかもしれない
  await placeCopyLock(process.ppid, 10 * 60_000);
  await expect(keepCopyBeforeFormat3(directory, version3)).rejects.toMatchObject({ status: 409 });
  expect(await copyExists()).toBe(false);
  await placeCopyLock(99999999, 0);
  await keepCopyBeforeFormat3(directory, version3);
  expect(await copyExists()).toBe(true);
});
// 鍵の取得は別のスレッド（saveLockWorker.mjs）で動き、この試験の vi.mock('node:os') の uptime はそこに届かない。
// そのため 2 つ目の鍵（固定の起動時刻より 1 分前＝61 分前）も、回収の理由は「今回の起動より前」ではなく「30 分より古い」。
// 「今回の起動より前に作られた鍵は、新しくても回収する」の判定は saveLock.test.ts（同じ SaveLockCore）で確かめている。
it('写しの鍵は、持ち主の pid が生きていても 30 分より古ければ回収する', async () => {
  saveToDisk(version2, 'first', null);
  await placeCopyLock(process.ppid, 31 * 60_000);
  await keepCopyBeforeFormat3(directory, version3);
  expect(await copyExists()).toBe(true);
  await rm(copyFile());
  await placeCopyLock(process.ppid, uptime() * 1000 + 60_000);
  await keepCopyBeforeFormat3(directory, version3);
  expect(await copyExists()).toBe(true);
  expect(await harnessNames()).not.toContain('format3-copy.lock');
});
it('案件の実際の場所を確かめる処理が応答しない時も、上限で 503 を返す', async () => {
  saveToDisk(version2, 'first', null);
  fsHooks.replaced.realpath = (...args: unknown[]) => args[0] === directory ? never() : fsHooks.actual.realpath!(...args);
  const first = await settleWithin(keepCopyBeforeFormat3(directory, version3, { limitMs: 100 }), 2000);
  expect(first.outcome).toMatchObject(unresponsive);
  expect(first.ms).toBeLessThan(1000);
}, 5000);
it('失敗の後の一時の物の削除が応答しなくても、上限で理由を返す', async () => {
  saveToDisk(version2, 'first', null);
  fsHooks.replaced.writeFile = async (...args: unknown[]) => { if (String(args[0]).endsWith('.tmp')) throw failure('ENOSPC'); return fsHooks.actual.writeFile!(...args); };
  fsHooks.replaced.rm = never;
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 100 })).rejects.toMatchObject({ status: 500 });
}, 3000);

const datedCopy = (stamp: string) => join(directory, '.harness', `project.v2.before-format3.${stamp}.json`);
const at = (text: string) => () => new Date(text);
const copyNames = async () => (await harnessNames()).filter(name => name.includes('before-format3')).sort();
it('写しが既にあり、いまの版 2 と中身が違う時は、先の写しを残したまま、日時つきの別名でいまの版 2 を残す', async () => {
  saveToDisk(version2, 'first', null);
  const before = await readFile(diskFile(), 'utf8');
  await writeFile(copyFile(), 'older copy');
  await keepCopyBeforeFormat3(directory, version3, { now: at('2026-11-16T09:05:07') });
  expect(await readFile(copyFile(), 'utf8')).toBe('older copy');
  expect(await readFile(datedCopy('20261116-090507'), 'utf8')).toBe(before);
  expect(await leftovers()).toEqual([]);
});
it('写しの中身がいまの版 2 と同じなら、何も足さない', async () => {
  saveToDisk(version2, 'first', null);
  await writeFile(copyFile(), await readFile(diskFile(), 'utf8'));
  await keepCopyBeforeFormat3(directory, version3, { now: at('2026-11-16T09:05:07') });
  expect(await copyNames()).toEqual([FORMAT3_COPY_NAME]);
  expect(await leftovers()).toEqual([]);
});
it('同じ秒の別名に別の中身があれば、番号を足した名前で残す。同じ中身の別名があれば足さない', async () => {
  saveToDisk(version2, 'first', null);
  const before = await readFile(diskFile(), 'utf8');
  await writeFile(copyFile(), 'older copy');
  await writeFile(datedCopy('20261116-090507'), 'another copy');
  await keepCopyBeforeFormat3(directory, version3, { now: at('2026-11-16T09:05:07') });
  expect(await readFile(datedCopy('20261116-090507'), 'utf8')).toBe('another copy');
  expect(await readFile(datedCopy('20261116-090507-2'), 'utf8')).toBe(before);
  await keepCopyBeforeFormat3(directory, version3, { now: at('2026-11-16T09:05:07') });
  expect(await copyNames()).toEqual(['project.v2.before-format3.20261116-090507-2.json', 'project.v2.before-format3.20261116-090507.json', FORMAT3_COPY_NAME]);
});

it('同じ案件で写しが重なっても、違う中身の写しを両方残す（先の予約を後の要求が上書きしない・締め切りは前の回を待ち終えてから数える）', async () => {
  saveToDisk(version2, 'first', null);
  const textA = await readFile(diskFile(), 'utf8');
  const stored = JSON.parse(textA) as { document: { background?: string } };
  stored.document.background = '#010203';
  const textB = JSON.stringify(stored);
  let reached!: () => void, release!: () => void;
  const atReservation = new Promise<void>(resolve => { reached = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  let paused = false;
  fsHooks.replaced.writeFile = async (...args: unknown[]) => {
    const result = await fsHooks.actual.writeFile!(...args);
    // 先の要求が写しの名前を予約で押さえた直後で止める
    if (!paused && args[0] === copyFile() && String(args[1]).includes('harnessFormat3CopyReservation')) { paused = true; reached(); await held; }
    return result;
  };
  const first = keepCopyBeforeFormat3(directory, version3);
  await atReservation;
  await fsHooks.actual.writeFile!(diskFile(), textB); // 別のアプリが版 2 を書き換えた
  const second = keepCopyBeforeFormat3(directory, version3, { limitMs: 2000 });
  await new Promise(resolve => setTimeout(resolve, 2300)); // 後の要求の待ちが締め切りより長くても、待ちの分は数えない
  release();
  await Promise.all([first, second]);
  const copies = await Promise.all((await copyNames()).map(name => readFile(join(directory, '.harness', name), 'utf8')));
  expect(copies).toEqual(expect.arrayContaining([textA, textB]));
  expect(await leftovers()).toEqual([]);
  expect(await harnessNames()).not.toContain('format3-copy.lock');
}, 10000);
it('別のプロセスが写しの鍵を持つ間は、写しも保存もせず 409 で待ってもらう', async () => {
  saveToDisk(version2, 'first', null);
  // 生きている別のプロセス（親）が持つ鍵
  await placeCopyLock(process.ppid, 0);
  await expect(keepCopyBeforeFormat3(directory, version3)).rejects.toMatchObject({ status: 409, message: '別の保存が変わる前の写しを作っています。少し待ってから、もう一度保存してください。' });
  expect(await copyExists()).toBe(false);
  expect(await copyLockText()).toContain('other');
});
// 自分の pid の鍵も回収しない: 締め切りで打ち切った前の回の遅れたファイル操作が、まだ動いているかもしれない
// （回収して写すと、前の回の遅れた操作が後の回の写しを消す・上書きする）。持ち主が生きている鍵は古くても回収しない。
it('自分のプロセスの pid が書かれた鍵は、保存 1 回の上限より古くても回収せず 409 で待ってもらう', async () => {
  saveToDisk(version2, 'first', null);
  for (const ago of [0, 10 * 60_000]) {
    await placeCopyLock(process.pid, ago, 'left-behind');
    await expect(keepCopyBeforeFormat3(directory, version3)).rejects.toMatchObject({ status: 409 });
    expect(await copyExists()).toBe(false);
    expect(await copyLockText()).toContain('left-behind');
  }
});

// 写しの鍵は同期の保存ロック。応答しないドライブで同期の操作に入ると、サーバー全体が止まる。鍵を取る前・外す前に
// .harness へ締め切りつきの非同期の確認を 1 回して、応答しなければ同期の操作に入らない。
const harnessFolder = () => join(directory, '.harness');
/** 鍵の操作（別のスレッド）の呼び出しを数える。op の種類ごとに見る。 */
const lockOps = () => {
  const run = vi.spyOn(saveLockThread, 'run');
  return (op: SaveLockThreadRequest['op']) => run.mock.calls.filter(([request]) => request.op === op);
};
it('鍵を取る前の .harness の確認が応答しない時は、同期の鍵に入らず 503 で断り、鍵も作らない', async () => {
  saveToDisk(version2, 'first', null);
  fsHooks.replaced.stat = (...args: unknown[]) => args[0] === harnessFolder() ? never() : fsHooks.actual.stat!(...args);
  const calls = lockOps();
  const first = await settleWithin(keepCopyBeforeFormat3(directory, version3, { limitMs: 100 }), 2000);
  expect(first.outcome).toMatchObject(unresponsive);
  expect(first.ms).toBeLessThan(1000);
  expect(calls('acquire')).toEqual([]);
  expect(await harnessNames()).not.toContain('format3-copy.lock');
  expect(await copyExists()).toBe(false);
  // 確かめが戻らない間の次の写しも、同期の鍵に入らずすぐ断る（作業用のスレッドを重ねてふさがない）。
  const next = await settleWithin(keepCopyBeforeFormat3(directory, version3, { limitMs: 100 }), 2000);
  expect(next.outcome).toMatchObject(unresponsive);
  expect(calls('acquire')).toEqual([]);
}, 5000);
it('鍵を外す前の .harness の確認が応答しない時は、鍵を持ったまま 503 で止め、次の写しも 503、確認が届いたら鍵を外す', async () => {
  saveToDisk(version2, 'first', null);
  const textA = await readFile(diskFile(), 'utf8');
  let land!: () => void;
  const landed = new Promise<void>(resolve => { land = resolve; });
  let folderStats = 0;
  // 1 回目（鍵を取る前）は答え、2 回目（外す前）は land() まで戻らない。
  fsHooks.replaced.stat = async (...args: unknown[]) => {
    if (args[0] === harnessFolder() && ++folderStats === 2) await landed;
    return fsHooks.actual.stat!(...args);
  };
  const calls = lockOps();
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 100 })).rejects.toMatchObject(unresponsive);
  expect(calls('release')).toEqual([]);
  expect(await harnessNames()).toContain('format3-copy.lock');
  expect(await readFile(copyFile(), 'utf8')).toBe(textA);
  const started = Date.now();
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 2000 })).rejects.toMatchObject(unresponsive);
  expect(Date.now() - started).toBeLessThan(100);
  land();
  await later(100);
  expect(await harnessNames()).not.toContain('format3-copy.lock');
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 2000 })).resolves.toBeUndefined();
  expect(await readFile(copyFile(), 'utf8')).toBe(textA);
}, 5000);
it('写しが締め切りで止まった時は、外す前の確認を待たずに締め切り 1 回分で 503 を返し、確認が落ち着くまで鍵を持ち続ける', async () => {
  saveToDisk(version2, 'first', null);
  let land!: () => void;
  const landed = new Promise<void>(resolve => { land = resolve; });
  let folderStats = 0;
  fsHooks.replaced.readFile = (...args: unknown[]) => args[0] === diskFile() ? never() : fsHooks.actual.readFile!(...args);
  fsHooks.replaced.stat = async (...args: unknown[]) => {
    if (args[0] === harnessFolder() && ++folderStats === 2) await landed;
    return fsHooks.actual.stat!(...args);
  };
  const calls = lockOps();
  // 締め切り 1 回分は約 1000ms、外す前の確認を待つと約 2000ms。負荷で揺れても分かれるよう、間の 1700ms で見る。
  const first = await settleWithin(keepCopyBeforeFormat3(directory, version3, { limitMs: 1000 }), 5000);
  expect(first.outcome).toMatchObject(unresponsive);
  expect(first.ms).toBeLessThan(1700);
  expect(calls('release')).toEqual([]);
  expect(await harnessNames()).toContain('format3-copy.lock');
  land();
  await waitUntil(async () => !(await harnessNames()).includes('format3-copy.lock'), 3000);
}, 10000);
// 同じ .harness の別の確認（watchedFs の stat）が戻らずにいると、外す前の確認は始められずにすぐ失敗する（作業用のスレッドを重ねない）。
// その時も鍵は持ち続け、間を置いて確かめ直し、別の確認が戻って確かめが通ってから外す。
it('同じ .harness の別の確認が戻らない間に外す前の確認に入ったら、鍵を持ち続け、別の確認が戻った後の確かめ直しで外す', async () => {
  saveToDisk(version2, 'first', null);
  const textA = await readFile(diskFile(), 'utf8');
  let unblock!: () => void;
  const blocked = new Promise<void>(resolve => { unblock = resolve; });
  // 別の処理の確認: 戻らない。watchedFs は、同じフォルダの確認が「こちらの締め切り」より長く戻らずにいると、新しい確認を始めずに失敗させる。
  void watchedFs('stat', harnessFolder(), () => blocked, { limitMs: 100 }).catch(() => undefined);
  // 鍵を取る前の確認（締め切り 3000ms）は、別の確認が 500ms しか待っていない時に入るので始められる（余裕 2500ms）。
  await later(500);
  // 写しに 2000ms かけ、外す前の確認（締め切りの残り約 1000ms）の時には別の確認が約 2500ms 戻っていない（余裕 1500ms）。
  fsHooks.replaced.readFile = async (...args: unknown[]) => { if (args[0] === diskFile()) await later(2000); return fsHooks.actual.readFile!(...args); };
  const calls = lockOps();
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 3000 })).rejects.toMatchObject(unresponsive);
  expect(calls('release')).toEqual([]);
  expect(await harnessNames()).toContain('format3-copy.lock');
  expect(await readFile(copyFile(), 'utf8')).toBe(textA);
  fsHooks.replaced.readFile = undefined;
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 3000 })).rejects.toMatchObject(unresponsive);
  await later(1500); // 確かめ直し（1 秒ごと）が 1 回以上走る
  expect(await harnessNames()).toContain('format3-copy.lock'); // 別の確認が戻らない間は、確かめ直しても外さない
  unblock();
  await waitUntil(async () => !(await harnessNames()).includes('format3-copy.lock'), 5000);
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 3000 })).resolves.toBeUndefined();
}, 20000);
// 締め切りは、鍵を取る前の確認・写し・外す前の確認で 1 つを共有する（それぞれが limitMs まで待つと、最悪で約 3 倍待つ）。
it('鍵を取る前の確認と写しが遅い時、合わせて締め切り（limitMs）までしか待たずに 503 で止まる', async () => {
  saveToDisk(version2, 'first', null);
  let folderStats = 0;
  fsHooks.replaced.stat = async (...args: unknown[]) => {
    if (args[0] === harnessFolder() && ++folderStats === 1) await later(600);
    return fsHooks.actual.stat!(...args);
  };
  fsHooks.replaced.readFile = async (...args: unknown[]) => { if (args[0] === diskFile()) await later(600); return fsHooks.actual.readFile!(...args); };
  // 段ごとに締め切りを数えると、確認 600ms ＋ 読み 600ms（各 1000ms 未満）で写しまで済んでしまう。共有なら読みの途中で締め切りを過ぎて 503。
  const first = await settleWithin(keepCopyBeforeFormat3(directory, version3, { limitMs: 1000 }), 5000);
  expect(first.outcome).toMatchObject(unresponsive);
  expect(first.ms).toBeLessThan(1900); // 締め切り 1 回分（約 1000ms）で返る。各段が上限まで待つ（最悪約 3000ms）ことはない
}, 10000);

// 2 つのサーバーが同じ案件を扱う。先のサーバー（A）の写しの名前への付け替えがドライブの障害で 30 分以上止まると、後のサーバー（B）は
// 年齢で鍵を回収して写しに進む。B が A の押さえた名前に写しを置くと、止まっていた A の付け替えが届いた時に B の写しを古い中身で上書きする。
// B は、生きている別のサーバーが押さえた名前は使わず、日時つきの名前に置く。
it('生きている別のサーバーが押さえた写しの名前には置かず、止まっていたその付け替えが後で届いても、こちらの写しは上書きされない', async () => {
  saveToDisk(version2, 'first', null);
  const textA = await readFile(diskFile(), 'utf8');
  let land!: () => void, landedAt = false;
  const landed = new Promise<void>(resolve => { land = () => { landedAt = true; resolve(); }; });
  let delayed = false;
  fsHooks.replaced.rename = async (...args: unknown[]) => {
    if (!delayed && args[1] === copyFile()) { delayed = true; await landed; }
    return fsHooks.actual.rename!(...args);
  };
  // A の一時の物の後片付けも、付け替えが届くまで遅れる（同じ止まったドライブ）。
  fsHooks.replaced.rm = async (...args: unknown[]) => { if (!landedAt && String(args[0]).endsWith('.tmp')) { await landed; await later(50); } return fsHooks.actual.rm!(...args); };
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 100 })).rejects.toMatchObject(unresponsive);
  // 30 分が過ぎた（A は生きているが、鍵は年齢で回収できる）。その間に版 2 が書き換わった。
  const held = JSON.parse(await copyLockText()) as { pid: number; nonce: string };
  await placeCopyLock(held.pid, 31 * 60_000, held.nonce);
  const textB = await rewriteVersion2();
  // B は別のサーバー（同じ部品を読み直した別の実体）。
  vi.resetModules();
  const other = await import('./formatBackup');
  await other.keepCopyBeforeFormat3(directory, version3, { limitMs: 2000, now: at('2026-12-08T11:00:00') });
  land(); // 止まっていた A の付け替えが届く
  await waitUntil(async () => (await leftovers()).length === 0, 3000);
  const copies = await Promise.all((await copyNames()).map(name => readFile(join(directory, '.harness', name), 'utf8')));
  expect(copies).toEqual(expect.arrayContaining([textA, textB]));
}, 10000);
// 印の無い予約（古い版のアプリ・印を書く前に止まった跡）が残る名前も使わない。付け替えが止まった回（A）は自分が 'wx' で押さえた
// 日時つきの名前へ付け替え、鍵が年齢で回収された後の回（B）は、空の予約にも A の押さえた名前にも書かず、次の名前に置く。
it('印の無い予約が残る名前には、付け替えが止まった回も後の回も書かず、届いた付け替えも後の回の写しを上書きしない', async () => {
  saveToDisk(version2, 'first', null);
  await writeFile(copyFile(), ''); // 印の無い予約
  const textA = await readFile(diskFile(), 'utf8');
  const dated = join(directory, '.harness', 'project.v2.before-format3.20261208-110000.json');
  let land!: () => void, landedAt = false;
  const landed = new Promise<void>(resolve => { land = () => { landedAt = true; resolve(); }; });
  let delayed = false;
  fsHooks.replaced.rename = async (...args: unknown[]) => {
    if (!delayed && args[1] === dated) { delayed = true; await landed; }
    return fsHooks.actual.rename!(...args);
  };
  fsHooks.replaced.rm = async (...args: unknown[]) => { if (!landedAt && String(args[0]).endsWith('.tmp')) { await landed; await later(50); } return fsHooks.actual.rm!(...args); };
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 100, now: at('2026-12-08T11:00:00') })).rejects.toMatchObject(unresponsive);
  const held = JSON.parse(await copyLockText()) as { pid: number; nonce: string };
  await placeCopyLock(held.pid, 31 * 60_000, held.nonce);
  const textB = await rewriteVersion2();
  vi.resetModules();
  const other = await import('./formatBackup');
  await other.keepCopyBeforeFormat3(directory, version3, { limitMs: 2000, now: at('2026-12-08T11:00:00') });
  land();
  await waitUntil(async () => (await leftovers()).length === 0, 3000);
  expect(await readFile(copyFile(), 'utf8')).toBe('');
  expect(await readFile(join(directory, '.harness', 'project.v2.before-format3.20261208-110000-2.json'), 'utf8')).toBe(textB);
  expect(await readFile(dated, 'utf8')).toBe(textA); // 届いた A の付け替えは A が押さえた名前にだけ着く
}, 10000);
// 決まった名前に中断跡の予約が残ると、保存を試すたびに日時つきの写しが増えていた。同じ中身の写しが既にあれば作らない。
it('決まった名前に予約が残り、日時つきの名前に今の版 2 と同じ中身の写しが既にあれば、新しい写しを作らない', async () => {
  saveToDisk(version2, 'first', null);
  const before = await readFile(diskFile(), 'utf8');
  await writeFile(copyFile(), JSON.stringify({ harnessFormat3CopyReservation: { pid: 1, instance: 'other', startedAt: new Date().toISOString() } }));
  await writeFile(join(directory, '.harness', 'project.v2.before-format3.20261208-110000.json'), before);
  const names = await copyNames();
  await keepCopyBeforeFormat3(directory, version3, { now: at('2026-12-08T12:00:00') });
  expect(await copyNames()).toEqual(names);
  expect(await leftovers()).toEqual([]);
});
// 過去の写しが 1 つ読めない（権限など。応答しないのとは別）だけで保存を止めていた。読めない写しは同じ中身かの確かめから外し、
// 書き換えずに別の名前へ新しい写しを置く。外したことは記録に残す。
it('日時つきの写しの 1 つが読めない時は、それを確かめから外して書き換えず、別の名前に新しい写しを置き、外したことを記録する', async () => {
  saveToDisk(version2, 'first', null);
  const before = await readFile(diskFile(), 'utf8');
  await writeFile(copyFile(), JSON.stringify({ harnessFormat3CopyReservation: { pid: 1, instance: 'other', startedAt: new Date().toISOString() } }));
  const unreadable = join(directory, '.harness', 'project.v2.before-format3.20261208-110000.json');
  await writeFile(unreadable, before);
  fsHooks.replaced.readFile = async (...args: unknown[]) => { if (args[0] === unreadable) throw failure('EACCES'); return fsHooks.actual.readFile!(...args); };
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  await keepCopyBeforeFormat3(directory, version3, { now: at('2026-12-08T11:00:00') });
  fsHooks.replaced = {};
  expect(await copyNames()).toEqual(['project.v2.before-format3.20261208-110000-2.json', 'project.v2.before-format3.20261208-110000.json', FORMAT3_COPY_NAME]);
  expect(await readFile(join(directory, '.harness', 'project.v2.before-format3.20261208-110000-2.json'), 'utf8')).toBe(before);
  expect(await readFile(unreadable, 'utf8')).toBe(before); // 読めない写しは書き換えない
  const skipped = warn.mock.calls.map(call => call.join(' ')).filter(line => line.includes('project.v2.before-format3.20261208-110000.json'));
  expect(skipped).toHaveLength(1); // 1 つの写しにつき 1 行
  expect(skipped[0]).toContain('このMacのディスク');
  expect(skipped[0]).not.toContain(directory); // パス全体は出さない
  expect(await leftovers()).toEqual([]);
});
// 写しの置き場では、既にある名前の中身を書き換えない（この回が 'wx' で押さえた名前へ付け替えるだけ）。予約の持ち主が居ないように
// 見えても、止まっていた付け替えが後で届くことがあり、使い回すと上書きの競合が残るため。
it('先にある写しの名前が中断跡の予約でも、その名前には書かず、日時つきの名前に写しを置く（予約は元のまま）', async () => {
  saveToDisk(version2, 'first', null);
  const before = await readFile(diskFile(), 'utf8');
  const gone = spawnSync(process.execPath, ['-e', '']).pid!;
  const reservation = JSON.stringify({ harnessFormat3CopyReservation: { pid: gone, instance: 'other', startedAt: new Date().toISOString() } });
  await writeFile(copyFile(), reservation);
  await keepCopyBeforeFormat3(directory, version3, { now: at('2026-12-08T11:00:00') });
  expect(await copyNames()).toEqual(['project.v2.before-format3.20261208-110000.json', FORMAT3_COPY_NAME]);
  expect(await readFile(copyFile(), 'utf8')).toBe(reservation);
  expect(await readFile(join(directory, '.harness', 'project.v2.before-format3.20261208-110000.json'), 'utf8')).toBe(before);
  expect(await leftovers()).toEqual([]);
});

// 鍵の操作は同期のファイル操作。確認の stat がカーネルの覚えた属性で通り抜けると、応答しないドライブで鍵の操作そのものが止まる。
// 鍵は操作ごとの別のスレッドで取る・外し、メインのスレッドは締め切りまでしか待たない（サーバー全体を止めない）。
// FIFO は書き手が来るまで読みの同期の操作が戻らないので、止まったドライブの代わりにする（スレッドの中の本物の同期の操作が止まる）。
const copyLock = () => join(directory, '.harness', 'format3-copy.lock');
const makeFifo = (path: string) => execFileSync('mkfifo', [path]);
/** FIFO へ text を書く（読み手が開くまで待つ）。 */
const feedFifo = async (path: string, text: string) => {
  const handle = await fsHooks.actual.open!(path, 'w') as FileHandle;
  try { await handle.writeFile(text); } finally { await handle.close(); }
};
const isFifo = (path: string) => lstat(path).then(info => info.isFIFO(), () => false);
/** 持ち主の居ない（pid が死んだ）鍵の中身。 */
const deadLockText = () => JSON.stringify({ pid: spawnSync(process.execPath, ['-e', '']).pid, startedAt: new Date().toISOString(), nonce: 'gone' });
it('鍵を取る同期の操作が戻らない時も締め切りで 503 を返し、その間もサーバーは応答して別の案件の写しは進む。遅れて取れた鍵は届いた時に外す', async () => {
  saveToDisk(version2, 'first', null);
  const textA = await readFile(diskFile(), 'utf8');
  const otherProject = await mkdtemp(join(tmpdir(), 'format3-other-'));
  try {
    new SequenceStore(otherProject).save({ expectedSavedRevision: null, executionId: 'other', document: version2 });
    makeFifo(copyLock()); // 鍵の中身を読む同期の操作が、書き手が来るまで戻らない
    const run = vi.spyOn(saveLockThread, 'run');
    let ticks = 0;
    const ticker = setInterval(() => { ticks++; }, 10);
    const first = settleWithin(keepCopyBeforeFormat3(directory, version3, { limitMs: 300 }), 5000);
    await later(200);
    // 止まっている間も、別の案件の写しは進む（鍵の操作は操作ごとの別のスレッドなので、止まった 1 件の後ろに並ばない）。
    await keepCopyBeforeFormat3(otherProject, version3, { limitMs: 3000 });
    expect(await readFile(join(otherProject, '.harness', FORMAT3_COPY_NAME), 'utf8')).toBe(await readFile(join(otherProject, '.harness', 'project.v2.json'), 'utf8'));
    const outcome = await first;
    clearInterval(ticker);
    expect(outcome.outcome).toMatchObject(unresponsive);
    expect(outcome.ms).toBeLessThan(2500); // 締め切り（鍵の操作は最低 1 秒）で返る
    expect(ticks).toBeGreaterThan(20); // 待つ間もメインのスレッドのタイマーが進む
    // 遅れた鍵の操作が届くまで、この案件の写しはすぐ 503。
    const started = Date.now();
    await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 3000 })).rejects.toMatchObject(unresponsive);
    expect(Date.now() - started).toBeLessThan(100);
    // ドライブが応答した: 鍵は持ち主の居ない物だったので回収され（退避の名前でもう一度読む）、遅れて取れた鍵は届いた時に外す。
    const dead = deadLockText();
    await feedFifo(copyLock(), dead);
    let stale = '';
    await waitUntil(async () => { stale = (await harnessNames()).find(name => name.startsWith('format3-copy.lock.stale-')) ?? ''; return stale !== ''; }, 3000);
    await feedFifo(join(directory, '.harness', stale), dead);
    await waitUntil(async () => run.mock.calls.some(([request]) => request.op === 'release' && request.file === copyLock()), 3000);
    const releaseAt = run.mock.calls.findIndex(([request]) => request.op === 'release' && request.file === copyLock());
    await expect(run.mock.results[releaseAt]!.value).resolves.toEqual({ ok: true });
    expect(await harnessNames()).not.toContain('format3-copy.lock');
    await keepCopyBeforeFormat3(directory, version3, { limitMs: 3000 });
    expect(await readFile(copyFile(), 'utf8')).toBe(textA);
  } finally { await rm(otherProject, { recursive: true, force: true }); }
}, 20000);
it('鍵を外す同期の操作が戻らない時も締め切りで 503 を返し、外し終わるまで写しを断る。外す時は他者の鍵を消さない', async () => {
  saveToDisk(version2, 'first', null);
  const textA = await readFile(diskFile(), 'utf8');
  // 写しの途中（鍵を持つ間）で、鍵の場所が戻らない物に替わる（外す時に中身を読む同期の操作が止まる）。
  fsHooks.replaced.readFile = async (...args: unknown[]) => {
    if (args[0] === diskFile() && !(await isFifo(copyLock()))) { await fsHooks.actual.rm!(copyLock()); makeFifo(copyLock()); }
    return fsHooks.actual.readFile!(...args);
  };
  const run = vi.spyOn(saveLockThread, 'run');
  let ticks = 0;
  const ticker = setInterval(() => { ticks++; }, 10);
  const first = await settleWithin(keepCopyBeforeFormat3(directory, version3, { limitMs: 300 }), 5000);
  clearInterval(ticker);
  expect(first.outcome).toMatchObject(unresponsive);
  expect(first.ms).toBeLessThan(2500);
  expect(ticks).toBeGreaterThan(20);
  expect(await readFile(copyFile(), 'utf8')).toBe(textA);
  fsHooks.replaced.readFile = undefined;
  const started = Date.now();
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 3000 })).rejects.toMatchObject(unresponsive);
  expect(Date.now() - started).toBeLessThan(100);
  // ドライブが応答した: 鍵の場所にあったのは別の持ち主の鍵。外す操作は持ち主を確かめて消さない。
  await feedFifo(copyLock(), JSON.stringify({ pid: process.ppid, startedAt: new Date().toISOString(), nonce: 'other' }));
  const releaseAt = run.mock.calls.findIndex(([request]) => request.op === 'release');
  await expect(run.mock.results[releaseAt]!.value).resolves.toEqual({ ok: true });
  expect(await isFifo(copyLock())).toBe(true);
  // 外し終わったので確かでない状態は解け、別の持ち主の鍵（生きている親の pid）には 409 で待ってもらう。
  await fsHooks.actual.rm!(copyLock());
  await placeCopyLock(process.ppid, 0);
  await expect(keepCopyBeforeFormat3(directory, version3, { limitMs: 3000 })).rejects.toMatchObject({ status: 409 });
}, 20000);

// 確認の窓の戻し方は「project.v2.before-format3 で始まる写しのうち、変更日が一番新しい物」。同じ中身の写しを使い回す時に
// 変更日が古いままだと、後から置いた別の中身の写しが「一番新しい」になり、移行の直前と違う中身を開かせる（写し A → 写し B → A からやり直し）。
const newestCopyText = async () => {
  const entries = await Promise.all((await copyNames()).map(async name => {
    const path = join(directory, '.harness', name);
    return { path, time: (await fsHooks.actual.stat!(path) as { mtimeMs: number }).mtimeMs };
  }));
  return readFile(entries.sort((a, b) => b.time - a.time)[0]!.path, 'utf8');
};
it('同じ中身の写し（決まった名前）を使い回す時は、その変更日を今にして、後から置いた別の中身の写しより新しくする（中身は変えない）', async () => {
  saveToDisk(version2, 'first', null);
  const current = await readFile(diskFile(), 'utf8');
  await writeFile(copyFile(), current);
  await writeFile(datedCopy('20261201-090000'), 'another content B');
  await utimes(copyFile(), new Date('2026-11-30T00:00:00Z'), new Date('2026-11-30T00:00:00Z'));
  await utimes(datedCopy('20261201-090000'), new Date('2026-12-01T00:00:00Z'), new Date('2026-12-01T00:00:00Z'));
  const names = await copyNames();
  await keepCopyBeforeFormat3(directory, version3, { now: at('2026-12-08T12:00:00') });
  expect(await copyNames()).toEqual(names);
  expect(await readFile(copyFile(), 'utf8')).toBe(current);
  expect(await newestCopyText()).toBe(current);
});
it('同じ中身の日時つきの写しを使い回す時も、その変更日を今にして一番新しくする', async () => {
  saveToDisk(version2, 'first', null);
  const current = await readFile(diskFile(), 'utf8');
  await writeFile(copyFile(), 'older copy');
  await writeFile(datedCopy('20261201-090000'), current);
  await writeFile(datedCopy('20261202-090000'), 'another content B');
  await utimes(datedCopy('20261201-090000'), new Date('2026-12-01T00:00:00Z'), new Date('2026-12-01T00:00:00Z'));
  await utimes(datedCopy('20261202-090000'), new Date('2026-12-02T00:00:00Z'), new Date('2026-12-02T00:00:00Z'));
  const names = await copyNames();
  await keepCopyBeforeFormat3(directory, version3, { now: at('2026-12-08T12:00:00') });
  expect(await copyNames()).toEqual(names);
  expect(await newestCopyText()).toBe(current);
});
it('使い回す写しの変更日を今にできない時（権限など）は、日時つきの名前に新しい写しを置く（一番新しい写しが移行の直前の中身になる）', async () => {
  saveToDisk(version2, 'first', null);
  const current = await readFile(diskFile(), 'utf8');
  await writeFile(copyFile(), current);
  await writeFile(datedCopy('20261201-090000'), 'another content B');
  await utimes(copyFile(), new Date('2026-11-30T00:00:00Z'), new Date('2026-11-30T00:00:00Z'));
  await utimes(datedCopy('20261201-090000'), new Date('2026-12-01T00:00:00Z'), new Date('2026-12-01T00:00:00Z'));
  fsHooks.replaced.utimes = async () => { throw failure('EPERM'); };
  await keepCopyBeforeFormat3(directory, version3, { now: at('2026-12-08T12:00:00') });
  fsHooks.replaced.utimes = undefined;
  expect(await readFile(datedCopy('20261208-120000'), 'utf8')).toBe(current);
  expect(await newestCopyText()).toBe(current);
  expect(await leftovers()).toEqual([]);
});
it('確認の窓に見せる写しの名前: 写しがまだ無ければ決まった名前、同じ中身の写しがあればその名前を返す（何も書かない）', async () => {
  saveToDisk(version2, 'first', null);
  const current = await readFile(diskFile(), 'utf8');
  const before = await harnessNames();
  expect(await expectedFormat3CopyName(directory)).toBe(FORMAT3_COPY_NAME);
  await writeFile(copyFile(), current);
  expect(await expectedFormat3CopyName(directory)).toBe(FORMAT3_COPY_NAME);
  await writeFile(copyFile(), 'older copy');
  await writeFile(datedCopy('20261201-090000'), 'another content B');
  await writeFile(datedCopy('20261202-090000'), current);
  expect(await expectedFormat3CopyName(directory)).toBe('project.v2.before-format3.20261202-090000.json');
  expect((await harnessNames()).filter(name => !name.includes('before-format3'))).toEqual(before);
});
it('確認の窓に見せる写しの名前: 名前がまだ決まらない時（別の中身の写し・中断跡の予約だけがある）と、版 2 の文書が無い・読めない時は null', async () => {
  expect(await expectedFormat3CopyName(directory)).toBeNull();
  saveToDisk(version2, 'first', null);
  await writeFile(copyFile(), '');
  expect(await expectedFormat3CopyName(directory)).toBeNull();
  await writeFile(datedCopy('20261201-090000'), 'another content B');
  expect(await expectedFormat3CopyName(directory)).toBeNull();
  fsHooks.replaced.readFile = never;
  expect(await expectedFormat3CopyName(directory, { limitMs: 30 })).toBeNull();
  fsHooks.replaced.readFile = undefined;
  saveToDisk(version3, 'second', version2.revision);
  expect(await expectedFormat3CopyName(directory)).toBeNull();
});
it('確認の窓に見せる写しの名前: 日時つきの写しの読み取りが応答しない時は、次の写しを読み始めずに null（読み取りを重ねてサーバーをふさがない）', async () => {
  saveToDisk(version2, 'first', null);
  await writeFile(copyFile(), 'older copy');
  for (const day of ['01', '02', '03', '04', '05']) await writeFile(datedCopy(`202612${day}-090000`), 'another content');
  let dated = 0;
  fsHooks.replaced.readFile = (...args) => /before-format3\.\d{8}/.test(String(args[0])) ? (dated++, never()) : fsHooks.actual.readFile!(...args);
  expect(await expectedFormat3CopyName(directory, { limitMs: 60 })).toBeNull();
  fsHooks.replaced.readFile = undefined;
  expect(dated).toBe(1);
});
