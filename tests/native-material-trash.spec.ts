import { test, expect, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createTempProject, removeTempProject } from './helpers';
import {
  createNativeProject, disposeSamples, expectAutoSaveOff, ffmpeg, makeSampleDir, makeVideo, materialTab,
  openNative, reloadNative, save, session, settled, storedDocument, type SessionState,
} from './native-edit-helpers';
import { sequenceAssetReferences } from '../src/core/sequence/assetReferences';
import type { SequenceAsset } from '../src/core/sequence/model';

/**
 * 素材のゴミ箱を、今の編集画面（native）の実ブラウザで確かめる。
 * 素材欄の行の「ゴミ箱へ移す」（確認つき・既定はキャンセル）→ 素材欄上部の「ゴミ箱」から「復元」「完全削除」。
 * ディスクでは案件の .trash（tombstone と trash-manifest.json）へ、素材の本体と台帳が組で移る。
 *
 * 管理素材の効果音は開く前に API で取り込んで保存しておく（`/api/sequence/upload?role=effect` → `/register` → `/save`）。
 * リンク素材は走査起点（playwright.config.ts の SME_BROWSE_ROOTS = tests/.browse-root）に置いたファイルを `/api/sequence/reference` で登録する
 * （「＋ 効果音を追加」は再生位置へ置くまで行うため、使っていない素材にならない）。映像の試料は作業ツリーの外に作る。
 *
 * 旧形式から移行した文書は旧素材の名前の対応表（rendering.staticFiles）にすべての旧素材を載せる。「案件から外す」は、旧テロップ・画像の部品が
 * その名前を読んでいなければ対応表の項目も一緒に外す（以前は文書の検証が「描画部品の素材参照が不正です」で落ち、移行素材を外せなかった）。
 */

test.use({ viewport: { width: 1600, height: 1000 }, actionTimeout: 15_000 });

const TAG = `${process.pid}-${process.env['TEST_PARALLEL_INDEX'] ?? '0'}`;
const seName = `native-trash-se-${TAG}.wav`;
const BROWSE_ROOT = resolve(import.meta.dirname, '.browse-root');
const LINKED = join(BROWSE_ROOT, `native-trash-linked-${TAG}.wav`);
const TRASHED = '素材をゴミ箱へ移しました。素材欄の「ゴミ箱」から戻せます。';
let samples = '', video = '', effect = '', linkedBytes = Buffer.alloc(0);
test.beforeAll(() => {
  samples = makeSampleDir();
  video = makeVideo(join(samples, 'main.mp4'));
  effect = join(samples, seName);
  ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=0.5', effect]);
  mkdirSync(BROWSE_ROOT, { recursive: true });
  ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=550:sample_rate=48000:duration=0.4', LINKED]);
  linkedBytes = readFileSync(LINKED);
});
test.afterAll(() => {
  disposeSamples(samples);
  rmSync(LINKED, { force: true });
});

interface TrashRecord { id: string; kind: string; name: string; originalPath: string; companions?: string[]; assetId?: string; link?: boolean }
/** ディスクのゴミ箱の記録（.trash/trash-manifest.json）。 */
function manifest(dir: string): TrashRecord[] {
  const path = join(dir, '.trash', 'trash-manifest.json');
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as { entries: TrashRecord[] }).entries : [];
}
/** .trash の中の tombstone（記録以外）。 */
function tombstones(dir: string): string[] {
  const path = join(dir, '.trash');
  return existsSync(path) ? readdirSync(path).filter(name => name !== 'trash-manifest.json') : [];
}

/** 取り込み済みの素材を文書へ入れて保存する。 */
async function registerAndSave(page: Page, id: string, assetId: string): Promise<void> {
  const opened = await session(page, id);
  const registered = await page.request.post(`/api/sequence/register?id=${encodeURIComponent(id)}`, {
    data: { sessionId: opened.sessionId, expectedRevision: opened.document.revision, executionId: randomUUID(), assetIds: [assetId] },
  });
  expect(registered.ok(), await registered.text()).toBe(true);
  const state = await registered.json() as SessionState;
  const saved = await page.request.post(`/api/sequence/save?id=${encodeURIComponent(id)}`, {
    data: { sessionId: state.sessionId, executionId: randomUUID(), expectedRevision: state.document.revision, expectedSavedRevision: state.savedRevision },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
}
/** 効果音として取り込んだ管理素材（.harness/assets）を案件に入れて保存する。 */
async function managedEffect(page: Page, id: string): Promise<SequenceAsset> {
  const uploaded = await page.request.post(`/api/sequence/upload?${new URLSearchParams({ id, name: seName, role: 'effect' })}`, { data: readFileSync(effect) });
  expect(uploaded.ok(), await uploaded.text()).toBe(true);
  const asset = (await uploaded.json() as { asset: SequenceAsset }).asset;
  expect(asset.file).toMatch(/^\.harness\/assets\//);
  await registerAndSave(page, id, asset.id);
  return asset;
}
/** 走査起点のファイルをリンクで取り込んだ素材（.harness/references）を案件に入れて保存する。 */
async function linkedEffect(page: Page, id: string): Promise<SequenceAsset> {
  const referenced = await page.request.post(`/api/sequence/reference?id=${encodeURIComponent(id)}`, { data: { path: LINKED, role: 'effect' } });
  expect(referenced.ok(), await referenced.text()).toBe(true);
  const asset = (await referenced.json() as { asset: SequenceAsset }).asset;
  expect(asset.file).toMatch(/^\.harness\/references\//);
  await registerAndSave(page, id, asset.id);
  return asset;
}

async function withProject(page: Page, prefix: string, setup: (id: string) => Promise<SequenceAsset | null>,
  body: (project: { id: string; dir: string; asset: SequenceAsset | null }) => Promise<void>): Promise<void> {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await expectAutoSaveOff(page);
  const project = await createNativeProject(page, prefix, video);
  try {
    const asset = await setup(project.id);
    await openNative(page, project.id);
    await expect(page.locator('.native-save-state')).toHaveText('保存済み');
    await body({ ...project, asset });
    expect(errors).toEqual([]);
  } finally {
    // 時間切れでページが閉じていても、案件は必ず消す（残すと後のランのホーム一覧を汚す）。
    await page.goto('about:blank').catch(() => undefined);
    removeTempProject(project.dir);
  }
}

const row = (page: Page, assetId: string) => page.locator(`.native-asset-row[data-native-asset-id="${assetId}"]`);
const toast = (page: Page, message: string) => page.locator('.native-toast').filter({ hasText: message });
/** 素材の行の「…」のメニューの項目を押す（O11: 行の文字ボタンはメニューへ移した）。 */
async function rowMenu(page: Page, name: string, item: string): Promise<void> {
  // 行の右のアイコンは乗せた時・選んだ時・キーボードで移った時だけ押せる（見えない間は押されない）。焦点を移してから押す。
  const more = page.getByRole('button', { name: `${name}のその他の操作`, exact: true });
  await more.focus();
  await more.click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}
/** 行の「…」の「ゴミ箱へ移す」→ 確認（既定はキャンセル）→「ゴミ箱へ移動」。確認文を返す。 */
async function trashFromRow(page: Page, name: string): Promise<string> {
  await rowMenu(page, name, 'ゴミ箱へ移す');
  const dialog = page.getByRole('dialog', { name: '削除確認' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'キャンセル', exact: true })).toBeFocused();
  const text = await dialog.locator('.hjc-text').innerText();
  await dialog.getByRole('button', { name: 'ゴミ箱へ移動', exact: true }).click();
  await expect(toast(page, TRASHED)).toBeVisible();
  await expect(dialog).toHaveCount(0);
  return text;
}
/** 素材欄上部の「ゴミ箱（N件）」から一覧を開く。 */
async function openTrash(page: Page, count: number): Promise<Locator> {
  await page.getByRole('button', { name: `ゴミ箱（${count}件）`, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '素材のゴミ箱' });
  await expect(dialog).toBeVisible();
  // 素材名は省略せず全部見える（「確認用の…」のように切れると、どの素材か見分けられない）。名前の要素が実在してから幅を比べる。
  const names = dialog.locator('.trash-name');
  await expect(names).toHaveCount(count);
  for (const name of await names.all()) {
    const size = await name.evaluate(element => ({ text: element.textContent ?? '', scroll: element.scrollWidth, client: element.clientWidth }));
    expect(size.text.length, '素材名が空').toBeGreaterThan(0);
    expect(size.scroll, `素材名「${size.text}」が切れている`).toBeLessThanOrEqual(size.client + 1);
  }
  return dialog;
}
async function restore(page: Page, trash: Locator, name: string): Promise<void> {
  const item = trash.getByRole('listitem', { name, exact: true });
  await expect(item).toBeVisible();
  await item.getByRole('button', { name: '復元', exact: true }).click();
  await expect(toast(page, '素材を戻しました。')).toBeVisible();
  await expect(item).toHaveCount(0);
}
/** 一覧の「完全削除」→ 確認（既定はキャンセル）→「完全に削除」。 */
async function purge(page: Page, trash: Locator, name: string): Promise<void> {
  await trash.getByRole('listitem', { name, exact: true }).getByRole('button', { name: '完全削除', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: '削除確認' });
  await expect(confirm).toContainText(`「${name}」を完全に削除します。元に戻せません。`);
  await expect(confirm.getByRole('button', { name: 'キャンセル', exact: true })).toBeFocused();
  await confirm.getByRole('button', { name: '完全に削除', exact: true }).click();
  await expect(trash.getByText('ゴミ箱は空です', { exact: true })).toBeVisible();
}
async function closeTrash(trash: Locator): Promise<void> {
  await trash.getByRole('button', { name: '閉じる', exact: true }).click();
  await expect(trash).toHaveCount(0);
}

test('効果音をゴミ箱へ移すと本体と台帳が .trash へ移って行が消え、「ゴミ箱」から戻すと行が戻って保存・再読込後も残り、もう一度捨てて完全削除すると消える', async ({ page }) => {
  test.setTimeout(150_000);
  await withProject(page, 'native-trash', id => managedEffect(page, id), async ({ id, dir, asset }) => {
    const leaf = asset!.file.split('/').at(-1)!;
    await materialTab(page, 'se');
    await expect(row(page, asset!.id)).toBeVisible();
    expect(await trashFromRow(page, asset!.name)).toBe(`${asset!.name} をゴミ箱へ移します。素材欄の「ゴミ箱」から戻せます。`);
    await expect(row(page, asset!.id)).toHaveCount(0);
    // ディスク: 本体と台帳が 1 つの tombstone へ組で移り、記録が残る。
    await expect.poll(() => manifest(dir).length).toBe(1);
    const [entry] = manifest(dir);
    expect(entry).toMatchObject({ kind: 'asset', assetId: asset!.id, originalPath: asset!.file, companions: [`${leaf}.json`], link: false });
    expect(readdirSync(join(dir, '.trash', entry!.id)).sort()).toEqual([leaf, `${leaf}.json`]);
    expect(existsSync(join(dir, asset!.file))).toBe(false);
    expect(existsSync(join(dir, asset!.file) + '.json')).toBe(false);
    expect((await session(page, id)).document.assets.some(item => item.id === asset!.id)).toBe(false);

    const trash = await openTrash(page, 1);
    await expect(trash.getByRole('listitem', { name: asset!.name, exact: true })).toContainText('効果音');
    await restore(page, trash, asset!.name);
    await expect(trash.getByText('ゴミ箱は空です', { exact: true })).toBeVisible();
    await closeTrash(trash);
    // 戻した素材は元の効果音のタブに戻り、選ばれて見える。ディスクは元の場所へ戻り、記録と tombstone は消える。
    await expect(row(page, asset!.id)).toHaveClass(/is-selected/);
    expect(readFileSync(join(dir, asset!.file))).toEqual(readFileSync(effect));
    expect(existsSync(join(dir, asset!.file) + '.json')).toBe(true);
    expect(manifest(dir)).toEqual([]);
    expect(tombstones(dir)).toEqual([]);
    expect((await session(page, id)).document.assets.some(item => item.id === asset!.id)).toBe(true);

    await settled(page, id);
    await save(page);
    expect(storedDocument(dir).assets.some(item => item.id === asset!.id)).toBe(true);
    await reloadNative(page);
    await materialTab(page, 'se');
    await expect(row(page, asset!.id)).toBeVisible();

    await trashFromRow(page, asset!.name);
    await expect.poll(() => manifest(dir).length).toBe(1);
    const [again] = manifest(dir);
    expect(existsSync(join(dir, '.trash', again!.id, leaf))).toBe(true);
    const trashAgain = await openTrash(page, 1);
    await purge(page, trashAgain, asset!.name);
    expect(existsSync(join(dir, '.trash', again!.id))).toBe(false);
    expect(manifest(dir)).toEqual([]);
    expect(existsSync(join(dir, asset!.file))).toBe(false);
    await closeTrash(trashAgain);
    await expect(page.getByRole('button', { name: 'ゴミ箱（0件）', exact: true })).toBeVisible();
  });
});

test('復元の要求が古い版だと文書へ入らずゴミ箱に残って理由が出て、もう一度押せば戻る（ファイルだけ戻った途中の状態を作らない）', async ({ page }) => {
  test.setTimeout(150_000);
  await withProject(page, 'native-trash-stale', id => managedEffect(page, id), async ({ id, dir, asset }) => {
    const leaf = asset!.file.split('/').at(-1)!;
    await materialTab(page, 'se');
    await expect(row(page, asset!.id)).toBeVisible();
    await trashFromRow(page, asset!.name);
    await expect.poll(() => manifest(dir).length).toBe(1);
    const before = await settled(page, id);
    expect(before.document.revision, '古い版（1 つ前）を作れる').toBeGreaterThan(0);
    // 1 回目の復元の要求だけ、版を 1 つ古くして送る（その間に別の編集が入ったのと同じ）。
    let requests = 0;
    await page.route('**/api/sequence/asset-trash/restore**', async route => {
      requests++;
      const body = route.request().postDataJSON() as { expectedRevision: number };
      await route.continue(requests === 1 ? { postData: JSON.stringify({ ...body, expectedRevision: body.expectedRevision - 1 }) } : undefined);
    });
    const trash = await openTrash(page, 1);
    await trash.getByRole('listitem', { name: asset!.name, exact: true }).getByRole('button', { name: '復元', exact: true }).click();
    await expect(trash.getByRole('alert')).toContainText(`「${asset!.name}」を文書へ入れられなかったため、ゴミ箱に戻しました`);
    // 項目はゴミ箱に残り（ファイルも記録も）、文書は変わらない。
    await expect(trash.getByRole('listitem', { name: asset!.name, exact: true })).toBeVisible();
    const [kept] = manifest(dir);
    expect(manifest(dir)).toHaveLength(1);
    expect(kept).toMatchObject({ kind: 'asset', assetId: asset!.id, originalPath: asset!.file });
    expect(readdirSync(join(dir, '.trash', kept!.id)).sort()).toEqual([leaf, `${leaf}.json`]);
    expect(existsSync(join(dir, asset!.file))).toBe(false);
    const after = await session(page, id);
    expect(after.document.revision).toBe(before.document.revision);
    expect(after.document.assets.some(item => item.id === asset!.id)).toBe(false);
    await expect(toast(page, '素材を戻しました。')).toHaveCount(0);

    // もう一度押すと、いまの版で戻り文書に入る。
    await restore(page, trash, asset!.name);
    expect(requests).toBe(2);
    await expect(trash.getByRole('alert')).toHaveCount(0);
    await closeTrash(trash);
    await expect(row(page, asset!.id)).toHaveClass(/is-selected/);
    expect(existsSync(join(dir, asset!.file))).toBe(true);
    expect(manifest(dir)).toEqual([]);
    expect(tombstones(dir)).toEqual([]);
    expect((await session(page, id)).document.assets.some(item => item.id === asset!.id)).toBe(true);
  });
});

test('案件から外した素材は開き直しても「外した素材」の枠に残り、そこからゴミ箱へ移せる', async ({ page }) => {
  test.setTimeout(150_000);
  await withProject(page, 'native-trash-tray', id => managedEffect(page, id), async ({ id, dir, asset }) => {
    await materialTab(page, 'se');
    await expect(row(page, asset!.id)).toBeVisible();
    await rowMenu(page, asset!.name, '案件から外す');
    const tray = page.getByRole('button', { name: `${asset!.name}のファイルをゴミ箱へ移す`, exact: true });
    await expect(tray).toBeVisible();
    await expect(row(page, asset!.id)).toHaveCount(0);
    await settled(page, id);
    await save(page);
    expect(storedDocument(dir).assets.some(item => item.id === asset!.id)).toBe(false);
    // 開き直す（画面の中の覚えは消える）。枠はサーバーの登録済みの素材のうち文書に無い物から作るので、また出る。
    await reloadNative(page);
    await materialTab(page, 'se');
    await expect(tray).toBeVisible();
    expect(existsSync(join(dir, asset!.file))).toBe(true);
    await tray.click();
    await expect(toast(page, TRASHED)).toBeVisible();
    await expect(tray).toHaveCount(0);
    await expect.poll(() => manifest(dir).length).toBe(1);
    expect(manifest(dir)[0]).toMatchObject({ kind: 'asset', assetId: asset!.id, originalPath: asset!.file });
    expect(existsSync(join(dir, asset!.file))).toBe(false);
    await expect(page.getByRole('button', { name: 'ゴミ箱（1件）', exact: true })).toBeVisible();
  });
});

test('リンク素材はゴミ箱へ移しても戻しても完全削除しても、元のファイルは中身も場所もそのまま（動かすのはリンクだけ）', async ({ page }) => {
  test.setTimeout(150_000);
  await withProject(page, 'native-trash-link', id => linkedEffect(page, id), async ({ dir, asset }) => {
    const leaf = asset!.file.split('/').at(-1)!;
    await materialTab(page, 'se');
    await expect(row(page, asset!.id)).toBeVisible();
    expect(await trashFromRow(page, asset!.name)).toBe(`${asset!.name} をゴミ箱へ移します。素材欄の「ゴミ箱」から戻せます。元の動画・音声ファイルは消えません（リンクを外すだけです）。`);
    await expect.poll(() => manifest(dir).length).toBe(1);
    const [entry] = manifest(dir);
    expect(entry).toMatchObject({ kind: 'asset', assetId: asset!.id, link: true });
    // ゴミ箱に入ったのはリンク（たどると元のファイルの中身）。元のファイルは同じ場所に同じ中身で残る。
    expect(lstatSync(join(dir, '.trash', entry!.id, leaf)).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(dir, '.trash', entry!.id, leaf))).toEqual(linkedBytes);
    expect(readFileSync(LINKED)).toEqual(linkedBytes);

    const trash = await openTrash(page, 1);
    await expect(trash.getByRole('listitem', { name: asset!.name, exact: true })).toContainText('（リンク）');
    await restore(page, trash, asset!.name);
    await closeTrash(trash);
    await expect(row(page, asset!.id)).toHaveClass(/is-selected/);
    expect(lstatSync(join(dir, asset!.file)).isSymbolicLink()).toBe(true);
    expect(readFileSync(LINKED)).toEqual(linkedBytes);

    await trashFromRow(page, asset!.name);
    await expect.poll(() => manifest(dir).length).toBe(1);
    const trashAgain = await openTrash(page, 1);
    await purge(page, trashAgain, asset!.name);
    expect(tombstones(dir)).toEqual([]);
    expect(existsSync(join(dir, asset!.file))).toBe(false);
    // 完全削除で消えたのはリンクだけ。元のファイルは中身も場所もそのまま。
    expect(readFileSync(LINKED)).toEqual(linkedBytes);
  });
});

test('使用中の素材はゴミ箱へ移せず、使用箇所と外し方を案内して止まる（確認も開かず、ファイルも動かない）', async ({ page }) => {
  await withProject(page, 'native-trash-used', async () => null, async ({ id, dir }) => {
    const before = await settled(page, id);
    const used = before.document.assets.find(asset => sequenceAssetReferences(before.document, asset.id).length > 0 && asset.streams.some(stream => stream.kind === 'video'));
    expect(used, 'タイムラインで使っている動画の素材がある').toBeDefined();
    await materialTab(page, 'video');
    await expect(row(page, used!.id)).toBeVisible();
    await rowMenu(page, used!.name, 'ゴミ箱へ移す');
    await expect(page.getByRole('alert').filter({ hasText: /この素材は \d+ 箇所で使われています（.+）。先にタイムラインから外してください。/ })).toBeVisible();
    await expect(page.getByRole('dialog', { name: '削除確認' })).toHaveCount(0);
    await expect(row(page, used!.id)).toBeVisible();
    expect((await session(page, id)).document.revision).toBe(before.document.revision);
    expect(existsSync(join(dir, used!.file))).toBe(true);
    expect(manifest(dir)).toEqual([]);
  });
});

test('旧形式から移行した案件の素材も、タイムラインから消した後ならゴミ箱へ移して戻せ、保存・再読込後も残る（旧形式のファイルは残る）', async ({ page }) => {
  test.setTimeout(150_000);
  const project = createTempProject('native-trash-legacy');
  // sample-project の cutData と DURATION_FRAMES は 12000 フレーム分あるが、同梱の main.mp4 は 1 秒しかない（tests/native-legacy-migration.spec.ts と同じ直し）。
  writeFileSync(join(project.dir, 'src', 'cutData.ts'), 'export const cutData = [{ id: 1, originalStart: 0, originalEnd: 60, playbackStart: 0, playbackEnd: 60 }];\n');
  const config = join(project.dir, 'src', 'videoConfig.ts');
  writeFileSync(config, readFileSync(config, 'utf8').replace('DURATION_FRAMES = 12000', 'DURATION_FRAMES = 60'));
  const legacySe = join(project.dir, 'public', 'se', 'beep.mp3'), legacyBytes = readFileSync(legacySe);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await expectAutoSaveOff(page);
    await page.goto(`/?project=${encodeURIComponent(project.id)}`);
    await page.getByRole('button', { name: '編集を始める', exact: true }).click();
    await expect(page.getByRole('button', { name: '再生', exact: true })).toBeVisible({ timeout: 60_000 });
    // 移行で外した画像（sample.png は 16 バイトの文字列）の知らせが開く。閉じてから操作する。
    const notices = page.getByRole('dialog', { name: '通知・エラー履歴' });
    await expect(notices).toBeVisible();
    await notices.getByRole('button', { name: '通知を閉じる', exact: true }).click();
    await expect(notices).toHaveCount(0);

    // 移行した効果音（seData の beep.mp3）は効果音のクリップで使われ、旧素材の名前の対応表にも載っている。
    // クリップを消して保存する（API・画面と同じ編集セッション）。
    const migrated = await settled(page, project.id);
    const beep = migrated.document.assets.find(asset => asset.name === 'beep.mp3');
    expect(beep, '移行した効果音の素材がある').toBeDefined();
    expect(beep!.file).toMatch(/^\.harness\/assets\//);
    expect(migrated.document.rendering?.staticFiles?.['se/beep.mp3'], '旧素材の名前の対応表に載っている').toBe(beep!.id);
    const clipIds = migrated.document.clips.filter(clip => clip.content.kind === 'audio' && clip.content.assetId === beep!.id).map(clip => clip.id);
    expect(clipIds.length, '効果音のクリップがある').toBeGreaterThan(0);
    const deleted = await page.request.post(`/api/sequence/command?id=${encodeURIComponent(project.id)}`, {
      data: { sessionId: migrated.sessionId, expectedRevision: migrated.document.revision, executionId: randomUUID(), command: { type: 'delete', clipIds } },
    });
    expect(deleted.ok(), await deleted.text()).toBe(true);
    const afterDelete = await deleted.json() as SessionState;
    expect(sequenceAssetReferences(afterDelete.document, beep!.id)).toEqual([]);
    const saved = await page.request.post(`/api/sequence/save?id=${encodeURIComponent(project.id)}`, {
      data: { sessionId: afterDelete.sessionId, executionId: randomUUID(), expectedRevision: afterDelete.document.revision, expectedSavedRevision: afterDelete.savedRevision },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
    // 画面が保存後の版を受け取るまで待つ。
    await expect(page.locator('iframe[data-native-preview]')).toHaveAttribute('data-native-revision', String(afterDelete.document.revision), { timeout: 15_000 });
    await expect(page.locator('.native-save-state')).toHaveText('保存済み');

    // 使われなくなった効果音の行（取り込んだ役割の記録が無いので、使われていなければ BGM のタブに並ぶ）。
    let tab: 'se' | 'bgm' | null = null;
    for (const kind of ['se', 'bgm'] as const) {
      await materialTab(page, kind);
      if (await row(page, beep!.id).count()) { tab = kind; break; }
    }
    expect(tab, '効果音の行が素材欄にある').not.toBeNull();
    await expect(row(page, beep!.id).locator('.native-asset-uses')).toHaveCount(0);

    await trashFromRow(page, 'beep.mp3');
    await expect(row(page, beep!.id)).toHaveCount(0);
    await expect.poll(() => manifest(project.dir).length).toBe(1);
    const [entry] = manifest(project.dir), leaf = beep!.file.split('/').at(-1)!;
    expect(entry).toMatchObject({ kind: 'asset', assetId: beep!.id, originalPath: beep!.file });
    expect(readdirSync(join(project.dir, '.trash', entry!.id)).sort()).toEqual([leaf, `${leaf}.json`]);
    expect(existsSync(join(project.dir, beep!.file))).toBe(false);
    // 案件から外すと対応表の項目も外れる（旧テロップ・画像の部品はこの名前を読んでいない）。
    expect((await session(page, project.id)).document.rendering?.staticFiles?.['se/beep.mp3']).toBeUndefined();

    const trash = await openTrash(page, 1);
    await restore(page, trash, 'beep.mp3');
    await closeTrash(trash);
    await expect(row(page, beep!.id)).toHaveClass(/is-selected/);
    expect(existsSync(join(project.dir, beep!.file))).toBe(true);
    expect(manifest(project.dir)).toEqual([]);
    expect(tombstones(project.dir)).toEqual([]);

    await settled(page, project.id);
    await save(page);
    expect(storedDocument(project.dir).assets.some(asset => asset.id === beep!.id)).toBe(true);
    await reloadNative(page);
    await materialTab(page, tab!);
    await expect(row(page, beep!.id)).toBeVisible();
    // 旧形式の効果音のファイルは触らない。
    expect(readFileSync(legacySe)).toEqual(legacyBytes);
    expect(errors).toEqual([]);
  } finally {
    await page.goto('about:blank').catch(() => undefined);
    removeTempProject(project.dir);
  }
});
