import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { removeTempProject } from './helpers';
import {
  clipOf, createNativeProject, disposeSamples, expectAutoSaveOff, ffmpeg, makePng, makeSampleDir, makeVideo, materialTab,
  openNative, reloadNative, save, session, settled, storedDocument, type SessionState,
} from './native-edit-helpers';
import type { SequenceClip } from '../src/core/sequence/model';
import { timelineMetrics } from '../src/app/native/timelineLayout';

/**
 * 素材の配置一式を、今の編集画面（native）の実ブラウザで確かめる（2026-10-15 の作り直し・組 A）。
 * 旧 smoke.spec.ts の 429・1111・1800・1826・1886・993・1081 は旧プレイヤー待ちで退役した
 * （docs/reports/2026-10-15-legacy-player-spec-coverage.md §3）。動画のダブルクリック配置と同じ位置の 2 本目の映像は
 * scripts/native-workspace-audit.ts（nativeWorkspace.e2e）が見ているので重ねない。
 *
 * 「＋ 効果音を追加」「＋ BGM を追加」はブラウザ版ではファイルをリンクで取り込み、選んだファイルと同じ中身を
 * 走査起点（playwright.config.ts の SME_BROWSE_ROOTS = tests/.browse-root）から探す。だからその試験の音声はそこへ置く
 * （名前に pid を混ぜ、終わったら消す）。ほかの試験の効果音は、開く前に API で「効果音として取り込んだ」素材を登録して保存しておく
 * （`/api/sequence/upload?role=effect` → `/register` → `/save`）。映像・画像・その音声の試料は作業ツリーの外に作る。
 */

test.use({ viewport: { width: 1600, height: 1000 }, actionTimeout: 15_000 });

const TAG = `${process.pid}-${process.env['TEST_PARALLEL_INDEX'] ?? '0'}`;
const seName = `native-place-se-${TAG}.wav`;
const BROWSE_ROOT = resolve(import.meta.dirname, '.browse-root');
const LINKED = { se: join(BROWSE_ROOT, `native-add-se-${TAG}.wav`), bgm: join(BROWSE_ROOT, `native-add-bgm-${TAG}.wav`) };
let samples = '', video = '', image = '', effect = '';
test.beforeAll(() => {
  samples = makeSampleDir();
  video = makeVideo(join(samples, 'main.mp4'));
  image = makePng(join(samples, `place-image-${TAG}.png`));
  effect = join(samples, seName);
  ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=0.5', effect]);
  mkdirSync(BROWSE_ROOT, { recursive: true });
  ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=0.5', LINKED.se]);
  ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000:duration=3', LINKED.bgm]);
});
test.afterAll(() => {
  disposeSamples(samples);
  for (const path of Object.values(LINKED)) rmSync(path, { force: true });
});

/** 画面を開く前に、効果音として取り込んだ素材を案件に登録して保存する。素材の id を返す。 */
async function registerEffect(page: Page, id: string): Promise<string> {
  const uploaded = await page.request.post(`/api/sequence/upload?${new URLSearchParams({ id, name: seName, role: 'effect' })}`, { data: readFileSync(effect) });
  expect(uploaded.ok(), await uploaded.text()).toBe(true);
  const asset = (await uploaded.json() as { asset: { id: string } }).asset;
  const opened = await session(page, id);
  const registered = await page.request.post(`/api/sequence/register?id=${encodeURIComponent(id)}`, {
    data: { sessionId: opened.sessionId, expectedRevision: opened.document.revision, executionId: randomUUID(), assetIds: [asset.id] },
  });
  expect(registered.ok(), await registered.text()).toBe(true);
  const state = await registered.json() as SessionState;
  const saved = await page.request.post(`/api/sequence/save?id=${encodeURIComponent(id)}`, {
    data: { sessionId: state.sessionId, executionId: randomUUID(), expectedRevision: state.document.revision, expectedSavedRevision: state.savedRevision },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  return asset.id;
}

async function withProject(page: Page, prefix: string, body: (project: { id: string; dir: string; effectId: string }) => Promise<void>, options: { effect?: boolean } = {}): Promise<void> {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await expectAutoSaveOff(page);
  const project = await createNativeProject(page, prefix, video);
  try {
    const effectId = options.effect === false ? '' : await registerEffect(page, project.id);
    await openNative(page, project.id);
    await expect(page.locator('.native-save-state')).toHaveText('保存済み');
    await body({ ...project, effectId });
    expect(errors).toEqual([]);
  } finally {
    // 時間切れでページが閉じていても、案件は必ず消す（残すと後のランのホーム一覧を汚す）。
    await page.goto('about:blank').catch(() => undefined);
    removeTempProject(project.dir);
  }
}
const newClips = (before: SessionState, after: SessionState): SequenceClip[] => after.document.clips.filter(clip => !before.document.clips.some(old => old.id === clip.id));
async function clipTop(page: Page, clipId: string): Promise<number> {
  const box = await page.locator(`[data-native-clip-id="${clipId}"]`).first().boundingBox();
  expect(box, `クリップ ${clipId} がタイムラインに描かれている`).not.toBeNull();
  return box!.y;
}
const playhead = async (page: Page) => Number(await page.locator('iframe[data-native-preview]').getAttribute('data-native-frame'));
const placeButton = (page: Page, name: string) => page.getByRole('button', { name: `${name}を再生位置に置く`, exact: true });
const assetRow = (page: Page, assetId: string) => page.locator(`.native-asset-row[data-native-asset-id="${assetId}"]`);
/** 「再生位置に置く」を押し、入ったクリップ 1 件を返す。 */
async function placeOnce(page: Page, id: string, name: string): Promise<SequenceClip> {
  const before = await settled(page, id);
  // 「再生位置に置く」は行に指を乗せた時（または行を選んだ時）だけ押せる重ね表示。利用者と同じく行に乗せてから押す。
  await page.locator('.native-asset-row', { has: placeButton(page, name) }).hover();
  await placeButton(page, name).click();
  await expect.poll(async () => newClips(before, await session(page, id)).length).toBe(1);
  const after = await settled(page, id);
  expect(after.document.revision, '1 回の操作で入る').toBe(before.document.revision + 1);
  return newClips(before, after)[0]!;
}

/** 「＋ 効果音を追加」「＋ BGM を追加」でファイルを選び、入った音声クリップを返す。 */
async function addAudio(page: Page, id: string, kind: 'se' | 'bgm'): Promise<SequenceClip> {
  await materialTab(page, kind);
  const before = await settled(page, id);
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: kind === 'se' ? '効果音を追加' : 'BGM を追加', exact: true }).click();
  await (await chooser).setFiles(LINKED[kind]);
  await expect.poll(async () => newClips(before, await session(page, id)).length, { timeout: 30_000 }).toBe(1);
  const after = await settled(page, id), [clip] = newClips(before, after);
  expect(clip!.content.kind).toBe('audio');
  const asset = after.document.assets.find(item => clip!.content.kind === 'audio' && item.id === clip!.content.assetId);
  expect(asset?.name).toBe(LINKED[kind].split('/').at(-1));
  return clip!;
}
/** 素材の行（`.native-asset`）を音声トラックの frame 付近へドラッグして落とし、落とす位置の印が示したフレームを返す。 */
async function dragAssetToTrack(page: Page, id: string, assetId: string, trackId: string, frame: number): Promise<number> {
  const lane = page.locator(`[data-native-track="${trackId}"]`), row = assetRow(page, assetId);
  await expect(lane).toBeVisible();
  // 足したトラックはタイムラインの下端の外にあることがある。見える所まで送ってから位置を測る。
  await lane.scrollIntoViewIfNeeded();
  // トラックの箱はタイムラインと一緒に横へ流れるので、箱の左端から frame の位置を出す（ラベル幅 132px の右から）。
  const zoom = Number(await page.getByRole('slider', { name: 'タイムラインのズーム' }).inputValue());
  const box = (await lane.boundingBox())!, target = { x: box.x + timelineMetrics('harness').labelWidth + frame * zoom, y: box.y + box.height / 2 };
  const before = (await session(page, id)).document.revision;
  const handle = (await row.locator('.native-asset').boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x - 4, target.y, { steps: 12 });
  // 入った直後の 1 回目はトラックへの dragenter だけになる。トラックの上でもう少し動かして dragover を届ける（指の揺れと同じ）。
  await page.mouse.move(target.x, target.y, { steps: 2 });
  const marker = lane.locator('.native-asset-drop-marker');
  await expect(marker).toBeVisible();
  const dropFrame = Number(await marker.getAttribute('data-drop-frame'));
  expect(Math.abs(dropFrame - frame), `落とす位置の印が指の位置（${frame} フレーム付近）にある: ${dropFrame}`).toBeLessThanOrEqual(2);
  // 運んでいる間は文書を変えない。
  expect((await session(page, id)).document.revision).toBe(before);
  await page.mouse.up();
  await expect(marker).toHaveCount(0);
  return dropFrame;
}
/** 「＋ 音声トラック」で空の音声トラックを 1 本足し、その id を返す（原音のトラックは 0〜180 を埋めている）。 */
async function addEmptyAudioTrack(page: Page, id: string): Promise<string> {
  const before = await settled(page, id);
  await page.getByRole('button', { name: '音声トラック', exact: true }).click();
  await expect.poll(async () => (await session(page, id)).document.tracks.length).toBe(before.document.tracks.length + 1);
  const after = await settled(page, id);
  return after.document.tracks.find(track => track.kind === 'audio' && !before.document.tracks.some(old => old.id === track.id))!.id;
}
const roleOf = (clip: SequenceClip | undefined) => clip?.content.kind === 'audio' ? { role: clip.content.role, loop: clip.content.loop } : null;

test('「＋ 効果音を追加」「＋ BGM を追加」で入れると、効果音・BGM として再生位置のトラックに入り、保存・再読込後も残る', async ({ page }) => {
  test.setTimeout(150_000);
  await withProject(page, 'native-add-se-bgm', async project => {
    expect(await playhead(page)).toBe(0);
    const effectClip = await addAudio(page, project.id, 'se');
    expect(effectClip.content).toMatchObject({ kind: 'audio', role: 'effect' });
    expect(effectClip.startFrame).toBe(0);
    const musicClip = await addAudio(page, project.id, 'bgm');
    expect(musicClip.content).toMatchObject({ kind: 'audio', role: 'music' });
    expect(musicClip.startFrame).toBe(0);
    expect(musicClip.trackId, '同じ位置の BGM は効果音と別のトラック').not.toBe(effectClip.trackId);
    const ids = [effectClip, musicClip].map(clip => (clip.content as { assetId: string }).assetId);
    const added = await settled(page, project.id);
    // リンクで取り込み、取り込んだ役割が素材の由来に残る（次に開いた時も同じタブに出る）。
    expect(ids.map(assetId => added.document.assets.find(asset => asset.id === assetId))).toMatchObject([
      { file: expect.stringMatching(/^\.harness\/references\//), origin: { kind: 'import', role: 'effect' } },
      { file: expect.stringMatching(/^\.harness\/references\//), origin: { kind: 'import', role: 'music' } },
    ]);
    for (const clip of [effectClip, musicClip]) await expect(page.locator(`[data-native-clip-id="${clip.id}"]`)).toBeVisible();
    await expect(page.locator('.native-save-state')).toHaveText('未保存の変更');

    await save(page);
    const stored = storedDocument(project.dir);
    expect(clipOf(stored, effectClip.id)?.content).toMatchObject({ kind: 'audio', role: 'effect' });
    expect(clipOf(stored, musicClip.id)?.content).toMatchObject({ kind: 'audio', role: 'music' });

    await reloadNative(page);
    for (const clip of [effectClip, musicClip]) await expect(page.locator(`[data-native-clip-id="${clip.id}"]`)).toBeVisible();
    const reloaded = (await session(page, project.id)).document;
    expect(clipOf(reloaded, effectClip.id)?.content).toMatchObject({ kind: 'audio', role: 'effect' });
    expect(clipOf(reloaded, musicClip.id)?.content).toMatchObject({ kind: 'audio', role: 'music' });
    await materialTab(page, 'se');
    await expect(assetRow(page, ids[0]!)).toBeVisible();
    await materialTab(page, 'bgm');
    await expect(assetRow(page, ids[1]!)).toBeVisible();
  }, { effect: false });
});

test('効果音タブから「再生位置に置く」・ダブルクリック・ドラッグで置くと効果音として入り、保存した後も効果音のまま', async ({ page }) => {
  test.setTimeout(150_000);
  await withProject(page, 'native-place-effect-role', async project => {
    await materialTab(page, 'se');
    const row = assetRow(page, project.effectId);
    await expect(row).toBeVisible();
    const byButton = await placeOnce(page, project.id, seName);

    for (let step = 0; step < 6; step++) await page.keyboard.press('Shift+ArrowRight');
    await expect.poll(() => playhead(page)).toBe(60);
    const beforeDouble = await settled(page, project.id);
    await row.locator('.native-asset').dblclick();
    await expect.poll(async () => newClips(beforeDouble, await session(page, project.id)).length).toBe(1);
    const [byDoubleClick] = newClips(beforeDouble, await settled(page, project.id));
    expect(byDoubleClick!.startFrame).toBe(60);

    const empty = await addEmptyAudioTrack(page, project.id);
    const beforeDrag = await settled(page, project.id);
    const dropFrame = await dragAssetToTrack(page, project.id, project.effectId, empty, 120);
    await expect.poll(async () => newClips(beforeDrag, await session(page, project.id)).length).toBe(1);
    const [byDrag] = newClips(beforeDrag, await settled(page, project.id));
    expect(byDrag!.startFrame).toBe(dropFrame);

    const placed = [byButton, byDoubleClick!, byDrag!];
    const current = (await session(page, project.id)).document;
    for (const clip of placed) {
      expect(clipOf(current, clip.id)?.content).toMatchObject({ kind: 'audio', assetId: project.effectId });
      expect(roleOf(clipOf(current, clip.id)), `${clip.id} は効果音（BGM ではない）`).toEqual({ role: 'effect', loop: false });
    }
    // 効果音タブの「音声を選んで…」の一覧に 3 件とも出る（BGM のタブへ行かない）。
    await expect(page.locator('.native-caption-list button', { hasText: seName })).toHaveCount(3);

    await save(page);
    const stored = storedDocument(project.dir);
    for (const clip of placed) expect(roleOf(clipOf(stored, clip.id)), `${clip.id} は保存データでも効果音`).toEqual({ role: 'effect', loop: false });
  });
});

test('効果音の行を押すと選ぶだけで文書は変わらず、「再生位置に置く」を押すと再生位置に 1 件入る', async ({ page }) => {
  test.setTimeout(150_000);
  await withProject(page, 'native-place-button', async project => {
    await materialTab(page, 'se');
    const row = assetRow(page, project.effectId);
    await expect(row).toBeVisible();
    await expect(row).not.toHaveClass(/is-selected/);
    const before = await settled(page, project.id);

    await row.locator('.native-asset').click();
    await expect(row).toHaveClass(/is-selected/);
    const clicked = await settled(page, project.id);
    expect(clicked.document.revision).toBe(before.document.revision);
    expect(clicked.document.clips).toEqual(before.document.clips);
    expect(clicked.dirty).toBe(false);
    await expect(page.locator('.native-save-state')).toHaveText('保存済み');

    // 再生位置を 30 フレームへ送ってから置く。
    for (let step = 0; step < 3; step++) await page.keyboard.press('Shift+ArrowRight');
    await expect.poll(() => playhead(page)).toBe(30);
    const placed = await placeOnce(page, project.id, seName);
    expect(placed.content).toMatchObject({ kind: 'audio', assetId: project.effectId });
    expect(placed.startFrame).toBe(30);
    await expect(page.locator(`[data-native-clip-id="${placed.id}"]`)).toBeVisible();
    await expect(page.locator('.native-save-state')).toHaveText('未保存の変更');
  });
});

test('同じ再生位置に 2 回置くと、重ならずに別のトラックに入る（画像・効果音）', async ({ page }) => {
  test.setTimeout(150_000);
  await withProject(page, 'native-place-twice', async project => {
    // 画像: 「コピーして追加」で取り込み、同じ位置（0）に 2 回置く。
    await materialTab(page, 'image');
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'コピーして追加', exact: true }).click();
    await (await chooser).setFiles(image);
    const imageName = image.split('/').at(-1)!;
    await expect(placeButton(page, imageName)).toBeEnabled({ timeout: 30_000 });
    const images = [await placeOnce(page, project.id, imageName), await placeOnce(page, project.id, imageName)];
    expect(images.map(clip => clip.content.kind)).toEqual(['image', 'image']);
    expect(images.map(clip => clip.startFrame)).toEqual([0, 0]);
    expect(images[0]!.trackId).not.toBe(images[1]!.trackId);
    expect(await clipTop(page, images[0]!.id)).not.toBe(await clipTop(page, images[1]!.id));

    // 効果音: 同じ位置（0）に 2 回置く。
    await materialTab(page, 'se');
    const effects = [await placeOnce(page, project.id, seName), await placeOnce(page, project.id, seName)];
    for (const clip of effects) expect(clip.content).toMatchObject({ kind: 'audio', assetId: project.effectId });
    expect(effects.map(clip => clip.startFrame)).toEqual([0, 0]);
    expect(effects[0]!.trackId).not.toBe(effects[1]!.trackId);
    expect(await clipTop(page, effects[0]!.id)).not.toBe(await clipTop(page, effects[1]!.id));
    const document = (await session(page, project.id)).document;
    for (const clip of [...images, ...effects]) expect(clipOf(document, clip.id), '先に置いた方も消えずに残る').toBeDefined();
  });
});

test('素材をタイムラインへドラッグすると落とした位置に置かれ、その直後も行の選択と「再生位置に置く」が効く', async ({ page }) => {
  test.setTimeout(150_000);
  await withProject(page, 'native-asset-drag', async project => {
    await materialTab(page, 'se');
    const row = assetRow(page, project.effectId);
    await expect(row).toBeVisible();
    const empty = await addEmptyAudioTrack(page, project.id);
    const withTrack = await settled(page, project.id);
    const dropFrame = await dragAssetToTrack(page, project.id, project.effectId, empty, 90);

    await expect.poll(async () => newClips(withTrack, await session(page, project.id)).length).toBe(1);
    const dropped = await settled(page, project.id), [placed] = newClips(withTrack, dropped);
    expect(placed!.content).toMatchObject({ kind: 'audio', assetId: project.effectId });
    expect(placed!.startFrame).toBe(dropFrame);
    expect(placed!.trackId).toBe(empty);
    expect(dropped.document.revision).toBe(withTrack.document.revision + 1);
    await expect(page.locator(`[data-native-clip-id="${placed!.id}"]`)).toBeVisible();

    // 落とした直後も、行のクリックは選ぶだけで、「再生位置に置く」で 1 件入る。
    await row.locator('.native-asset').click();
    await expect(row).toHaveClass(/is-selected/);
    expect((await settled(page, project.id)).document.revision).toBe(dropped.document.revision);
    const again = await placeOnce(page, project.id, seName);
    expect(again.content).toMatchObject({ kind: 'audio', assetId: project.effectId });
    expect(again.startFrame).toBe(await playhead(page));
  });
});
