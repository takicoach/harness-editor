import { test, expect, type Page } from '@playwright/test';
import { removeTempProject } from './helpers';
import {
  clipOf, commitField, createNativeProject, expectAutoSaveOff, ffmpegSample, openGroup, openNative, reloadNative, save, seekFrame,
  selectClip, session, settled, storedDocument,
} from './nativeMediaContractHelpers';

/**
 * 新しい編集画面（native）の映像の色補正と、画像の見た目・登場の契約（2026-10-15）。
 * 旧画面の color-grade.spec.ts:66、smoke.spec.ts:1964・2023・2445 は旧プレイヤー待ちで永久に通らず退役した。
 * 既にある検査: 「明るさ」の入力が保存値に入る（scripts/native-inspector-input-audit.ts）、LUT の適用前との画面比較
 * （scripts/native-workspace-audit.ts）、画像の回転の実描画（scripts/native-image-manipulation-audit.ts）、
 * 図形の登場フェード（scripts/native-inspector-audit.ts）。ここではそれらに無い部分だけを確かめる。
 */

const FPS = 30;
/** 4 秒・30fps の色の多い試験映像（色補正で画素が変わるのが分かるように、単色にしない）＋原音。 */
const VIDEO = ffmpegSample('color.mp4', ['-f', 'lavfi', '-i', `testsrc2=size=320x180:rate=${FPS}`,
  '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart']);
/** 不透明な 240×120 の画像。 */
const PICTURE = ffmpegSample('picture.png', ['-f', 'lavfi', '-i', 'testsrc=size=240x120:rate=1', '-frames:v', '1']);

/** プレビューの画面（再生画面の枠の中）の画素。描き終わってから撮る。 */
async function previewPixels(page: Page, id: string): Promise<Buffer> {
  await settled(page, id);
  return page.locator('.native-preview-stage').screenshot();
}

/** 素材タブから画像を取り込み、ダブルクリックで再生位置に置く。置いた画像のクリップ id を返す（置くと選ばれる）。 */
async function placeImage(page: Page, id: string): Promise<string> {
  await page.getByRole('tablist', { name: '左パネル', exact: true }).getByRole('tab', { name: '素材', exact: true }).click();
  await page.locator('input[type=file][accept="video/*,audio/*,image/*,.cube"]').setInputFiles({ name: 'picture.png', mimeType: 'image/png', buffer: PICTURE });
  await expect.poll(async () => (await session(page, id)).document.assets.some(asset => asset.name === 'picture.png'), { timeout: 30_000 }).toBe(true);
  await settled(page, id);
  await page.locator('.native-asset').filter({ hasText: 'picture.png' }).first().dblclick();
  await expect.poll(async () => (await session(page, id)).document.clips.filter(clip => clip.content.kind === 'image').length).toBe(1);
  const image = (await settled(page, id)).document.clips.find(clip => clip.content.kind === 'image')!;
  await expect(page.locator(`[data-native-clip-id="${image.id}"]`).first()).toHaveAttribute('aria-pressed', 'true');
  return image.id;
}

/** 描かれた画像の実効の不透明度（img から画像クリップの描画の根元までの opacity の積）。 */
async function drawnOpacity(page: Page, clipId: string): Promise<number> {
  const image = page.frameLocator('iframe[data-native-preview]').locator(`[data-native-clip="${clipId}"] img`);
  await expect(image).toHaveCount(1);
  return image.evaluate(element => {
    let opacity = 1;
    for (let node: Element | null = element; node; node = node.parentElement) {
      opacity *= Number(getComputedStyle(node).opacity);
      if (node.hasAttribute('data-native-clip')) break;
    }
    return opacity;
  });
}

test('映像の色補正（明るさ・コントラスト・彩度・色温度）を設定欄で動かすとプレビューの色が変わり、すべて 0 に戻すと元の画素に戻る', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const project = await createNativeProject(page, 'native-color-grade', VIDEO);
  try {
    await openNative(page, project.id);
    const video = (await session(page, project.id)).document.clips.find(clip => clip.content.kind === 'video')!;
    expect(video, '映像のクリップがある').toBeDefined();
    await selectClip(page, video.id);
    await openGroup(page, 'look');
    await expect(page.getByRole('heading', { name: 'カラー', exact: true })).toBeVisible();
    const original = await previewPixels(page, project.id);

    const fields = [['明るさ', 'brightness', '40'], ['コントラスト', 'contrast', '50'], ['彩度', 'saturation', '-60'], ['色温度', 'temperature', '45']] as const;
    let previous = original;
    for (const [label, key, value] of fields) {
      await commitField(page, label, value);
      await expect.poll(async () => clipOf((await session(page, project.id)).document, video.id).visual?.colorGrade?.[key]).toBe(Number(value));
      const graded = await previewPixels(page, project.id);
      expect(graded.equals(previous), `「${label}」を ${value} にするとプレビューの画素が変わる`).toBe(false);
      previous = graded;
    }
    for (const [label, key] of fields) {
      await commitField(page, label, '0');
      await expect.poll(async () => clipOf((await session(page, project.id)).document, video.id).visual?.colorGrade?.[key]).toBe(0);
    }
    const restored = await previewPixels(page, project.id);
    expect(restored.equals(original), 'すべて 0 に戻すと補正前と同じ画素になる').toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await page.goto('about:blank').catch(() => undefined);
    removeTempProject(project.dir);
  }
});

test('開始が 0 以外の画像に登場のフェードを付けると、フェードの途中は半透明、区間の中盤は不透明に描かれる', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const project = await createNativeProject(page, 'native-image-fade', VIDEO);
  try {
    await openNative(page, project.id);
    const imageId = await placeImage(page, project.id);
    // 区間を 30〜90 コマ（1〜3 秒）にする。
    await openGroup(page, 'time');
    await commitField(page, '開始（fr）', '30');
    await commitField(page, '長さ（fr）', '60');
    await expect.poll(async () => { const clip = clipOf((await session(page, project.id)).document, imageId); return [clip.startFrame, clip.durationFrames]; }).toEqual([30, 60]);
    await openGroup(page, 'motion');
    await page.getByLabel('登場', { exact: true }).selectOption('fade');
    await commitField(page, '登場の長さ（fr）', '10');
    await expect.poll(async () => clipOf((await session(page, project.id)).document, imageId).visual?.enter).toEqual({ kind: 'fade', frames: 10 });
    await settled(page, project.id);

    // フェードが効いている証拠: 区間の先頭から 5 コマ（フェード 10 コマの半ば）は半透明。
    await seekFrame(page, 35, FPS);
    const fading = await drawnOpacity(page, imageId);
    expect(fading).toBeGreaterThan(0.2);
    expect(fading).toBeLessThan(0.8);
    // 区間の中盤（2 秒）はフェードを終えて不透明（開始のコマを二重に引くと、ここで透明になる回帰）。
    await seekFrame(page, 60, FPS);
    expect(await drawnOpacity(page, imageId)).toBeCloseTo(1, 5);
    expect(errors).toEqual([]);
  } finally {
    await page.goto('about:blank').catch(() => undefined);
    removeTempProject(project.dir);
  }
});

test('画像の不透明度・回転・登場のズームを設定欄で変えると、保存・再読込後も残る', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await expectAutoSaveOff(page);
  const project = await createNativeProject(page, 'native-image-look', VIDEO);
  try {
    await openNative(page, project.id);
    const imageId = await placeImage(page, project.id);
    const before = clipOf((await session(page, project.id)).document, imageId);
    expect(before.visual?.opacity ?? 1).not.toBe(0.5);
    expect(before.visual?.layout.rotation ?? 0).not.toBe(20);
    expect(before.visual?.enter?.kind).not.toBe('zoom');

    await openGroup(page, 'place');
    await commitField(page, '不透明度（%）', '50');
    await commitField(page, '回転（°）', '20');
    await openGroup(page, 'motion');
    await page.getByLabel('登場', { exact: true }).selectOption('zoom');
    const look = async () => { const clip = clipOf((await session(page, project.id)).document, imageId); return { opacity: clip.visual?.opacity, rotation: clip.visual?.layout.rotation, enter: clip.visual?.enter?.kind }; };
    await expect.poll(look).toEqual({ opacity: 0.5, rotation: 20, enter: 'zoom' });
    await expect(page.locator('.native-save-state')).toHaveText('未保存の変更');

    await save(page);
    const stored = clipOf(storedDocument(project.dir), imageId);
    expect({ opacity: stored.visual?.opacity, rotation: stored.visual?.layout.rotation, enter: stored.visual?.enter?.kind }).toEqual({ opacity: 0.5, rotation: 20, enter: 'zoom' });

    await reloadNative(page);
    await selectClip(page, imageId);
    await openGroup(page, 'place');
    await expect(page.getByLabel('不透明度（%）', { exact: true })).toHaveValue('50');
    await expect(page.getByLabel('回転（°）', { exact: true })).toHaveValue('20');
    await openGroup(page, 'motion');
    await expect(page.getByLabel('登場', { exact: true })).toHaveValue('zoom');
    expect(await look()).toEqual({ opacity: 0.5, rotation: 20, enter: 'zoom' });
    expect(errors).toEqual([]);
  } finally {
    await page.goto('about:blank').catch(() => undefined);
    removeTempProject(project.dir);
  }
});
