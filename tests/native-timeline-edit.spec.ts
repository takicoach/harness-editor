import { pickTool } from './native-tool-helpers';
import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { removeTempProject } from './helpers';
import {
  addText, clipOf, createNativeProject, disposeSamples, expectAutoSaveOff, makePng, makeSampleDir, makeVideo, materialTab,
  openNative, reloadNative, save, session, setZoom, settled, storedDocument,
} from './native-edit-helpers';

import { timelineMetrics } from '../src/app/native/timelineLayout';
/**
 * タイムラインの編集操作を、今の編集画面（native）の実ブラウザで確かめる（2026-10-15 の作り直し・組 A）。
 * 旧 smoke.spec.ts の該当 test（3243・1433・934・3080・3110・747・71）は旧プレイヤー待ちで退役した
 * （docs/reports/2026-10-15-legacy-player-spec-coverage.md §3）。既存の監査（scripts/native-*-audit.ts）で
 * 実ブラウザの検査がある部分（まとめドラッグ・数値欄での移動・映像と音声のつまみ・「このカットを戻す」）は重ねず、欠けている部分だけを書く。
 */

test.use({ viewport: { width: 1600, height: 1000 }, actionTimeout: 15_000 });

let samples = '', video = '', image = '';
test.beforeAll(() => {
  samples = makeSampleDir();
  video = makeVideo(join(samples, 'main.mp4'));
  image = makePng(join(samples, `trim-image-${process.pid}.png`));
});
test.afterAll(() => disposeSamples(samples));

/** 案件を作って開き、終わったら消す。pageerror は最後にまとめて 0 件を確かめる。 */
async function withProject(page: Page, prefix: string, body: (project: { id: string; dir: string }) => Promise<void>): Promise<void> {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await expectAutoSaveOff(page);
  const project = await createNativeProject(page, prefix, video);
  try {
    await openNative(page, project.id);
    await body(project);
    expect(errors).toEqual([]);
  } finally {
    // 時間切れでページが閉じていても、案件は必ず消す（残すと後のランのホーム一覧を汚す）。
    await page.goto('about:blank').catch(() => undefined);
    removeTempProject(project.dir);
  }
}
const clipBox = async (page: Page, clipId: string) => {
  const box = await page.locator(`[data-native-clip-id="${clipId}"]`).first().boundingBox();
  expect(box, `クリップ ${clipId} がタイムラインに描かれている`).not.toBeNull();
  return box!;
};
// 全体表示のズームは刻み .01 に乗らない（仕上げタブは 6.0666…）。欄の値（inputValue）は刻みへ丸めるので、画面が使う値は value 属性から読む。
const zoomOf = async (page: Page) => {
  const slider = page.getByRole('slider', { name: 'タイムラインのズーム' });
  return Number(await slider.getAttribute('value') ?? await slider.inputValue());
};

test('複数選択したクリップを Delete でまとめて消すと、保存・再読込後も残らない', async ({ page }) => {
  test.setTimeout(150_000);
  await withProject(page, 'native-multi-delete', async project => {
    const first = await addText(page, project.id), second = await addText(page, project.id);
    const before = await settled(page, project.id);
    const others = before.document.clips.filter(clip => clip.id !== first && clip.id !== second).map(clip => clip.id);
    expect(others.length, '映像と原音のクリップが残る側にある').toBeGreaterThan(0);

    await page.locator(`[data-native-clip-id="${first}"]`).click();
    await page.locator(`[data-native-clip-id="${second}"]`).click({ modifiers: ['Shift'] });
    await expect(page.locator(`[data-native-clip-id="${first}"]`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator(`[data-native-clip-id="${second}"]`)).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Delete');

    await expect.poll(async () => (await session(page, project.id)).document.clips.map(clip => clip.id).sort()).toEqual([...others].sort());
    const deleted = await settled(page, project.id);
    expect(deleted.document.revision, '2 件の削除は 1 回の操作').toBe(before.document.revision + 1);
    await expect(page.locator(`[data-native-clip-id="${first}"], [data-native-clip-id="${second}"]`)).toHaveCount(0);
    await expect(page.locator('.native-save-state')).toHaveText('未保存の変更');

    await save(page);
    const stored = storedDocument(project.dir);
    expect(stored.clips.map(clip => clip.id).sort()).toEqual([...others].sort());

    await reloadNative(page);
    for (const id of others) await expect(page.locator(`[data-native-clip-id="${id}"]`).first()).toBeVisible();
    await expect(page.locator(`[data-native-clip-id="${first}"], [data-native-clip-id="${second}"]`)).toHaveCount(0);
    expect((await session(page, project.id)).document.clips.some(clip => clip.id === first || clip.id === second)).toBe(false);
  });
});

test('クリップ本体をドラッグすると開始位置だけが動き（長さは変わらない）、1 回の元に戻すで戻る', async ({ page }) => {
  test.setTimeout(120_000);
  await withProject(page, 'native-clip-drag', async project => {
    const textId = await addText(page, project.id);
    const before = await settled(page, project.id), original = clipOf(before.document, textId)!;
    const zoom = await zoomOf(page), box = await clipBox(page, textId);
    const from = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    // 吸着（スナップ）は Alt を押している間は効かない。指の移動量そのものを確かめるため Alt を押して運ぶ。
    await page.keyboard.down('Alt');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 60, from.y, { steps: 10 });
    // 運んでいる間は文書を変えない（離して初めて 1 回の操作になる）。
    expect((await session(page, project.id)).document.revision).toBe(before.document.revision);
    await page.mouse.up();
    await page.keyboard.up('Alt');

    await expect.poll(async () => clipOf((await session(page, project.id)).document, textId)?.startFrame).toBe(original.startFrame + Math.round(60 / zoom));
    const moved = await settled(page, project.id);
    const movedClip = clipOf(moved.document, textId)!;
    expect(movedClip.durationFrames).toBe(original.durationFrames);
    expect(movedClip.trackId).toBe(original.trackId);
    expect(moved.document.revision).toBe(before.document.revision + 1);
    // 画面のクリップも同じだけ右へ動いた。
    expect((await clipBox(page, textId)).x - box.x).toBeCloseTo(Math.round(60 / zoom) * zoom, 0);

    await page.getByRole('button', { name: '元に戻す', exact: true }).click();
    await expect.poll(async () => clipOf((await session(page, project.id)).document, textId)?.startFrame).toBe(original.startFrame);
    const undone = clipOf((await settled(page, project.id)).document, textId)!;
    expect(undone.durationFrames).toBe(original.durationFrames);
    expect((await clipBox(page, textId)).x).toBeCloseTo(box.x, 0);
  });
});

test('タイムラインの高さは境目のドラッグで変わって再読込後も残り、ダブルクリックで既定の高さに戻って再読込後も既定のまま', async ({ page }) => {
  test.setTimeout(120_000);
  await withProject(page, 'native-timeline-height', async () => {
    const panel = page.locator('.native-timeline-panel'), separator = page.getByRole('separator', { name: 'タイムラインパネルのサイズ', exact: true });
    await expect(panel).toBeVisible();
    await expect(separator).toBeVisible();
    const initial = (await panel.boundingBox())!.height;
    expect(initial, '既定の高さが測れる').toBeGreaterThan(100);
    // 触る前の既定（自動）の高さは、開き直しても既定のまま。
    await reloadNative(page);
    await expect.poll(async () => Math.round((await panel.boundingBox())!.height)).toBe(Math.round(initial));

    const bar = (await separator.boundingBox())!, x = bar.x + bar.width / 2, y = bar.y + bar.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - 100, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => Math.round((await panel.boundingBox())!.height - initial)).toBe(100);

    await reloadNative(page);
    await expect.poll(async () => Math.round((await panel.boundingBox())!.height - initial)).toBe(100);

    await separator.dblclick();
    await expect.poll(async () => Math.round((await panel.boundingBox())!.height)).toBe(Math.round(initial));
    // 既定に戻した後も、開き直して既定のまま（ドラッグした高さへ戻らない）。
    await reloadNative(page);
    await expect.poll(async () => Math.round((await panel.boundingBox())!.height)).toBe(Math.round(initial));
  });
});

test('画像クリップの右端つまみを実際のマウス操作でドラッグすると、長さが伸びる', async ({ page }) => {
  test.setTimeout(150_000);
  await withProject(page, 'native-image-trim', async project => {
    await materialTab(page, 'image');
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'コピーして追加', exact: true }).click();
    await (await chooser).setFiles(image);
    const name = image.split('/').at(-1)!;
    const place = page.getByRole('button', { name: `${name}を再生位置に置く`, exact: true });
    await expect(place).toBeEnabled({ timeout: 30_000 });
    const before = await settled(page, project.id);
    await place.click();
    await expect.poll(async () => (await session(page, project.id)).document.clips.length).toBe(before.document.clips.length + 1);
    const placed = await settled(page, project.id);
    const imageClip = placed.document.clips.find(clip => clip.content.kind === 'image' && !before.document.clips.some(old => old.id === clip.id));
    expect(imageClip, '画像のクリップが置かれた').toBeDefined();

    const zoom = await zoomOf(page), handle = page.locator(`[data-native-clip-id="${imageClip!.id}"] .native-trim-end`);
    await expect(handle).toBeVisible();
    const grip = (await handle.boundingBox())!, from = { x: Math.round(grip.x + grip.width / 2), y: Math.round(grip.y + grip.height / 2) };
    await page.keyboard.down('Alt');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 45, from.y, { steps: 10 });
    await page.mouse.up();
    await page.keyboard.up('Alt');

    const grown = Math.round(45 / zoom);
    await expect.poll(async () => clipOf((await session(page, project.id)).document, imageClip!.id)?.durationFrames).toBe(imageClip!.durationFrames + grown);
    const after = clipOf((await settled(page, project.id)).document, imageClip!.id)!;
    expect(after.startFrame).toBe(imageClip!.startFrame);
    expect((await clipBox(page, imageClip!.id)).width).toBeCloseTo((imageClip!.durationFrames + grown) * zoom, 0);
  });
});

test('仕上げのカット帯を押して Delete を押すと、そのカットが戻る', async ({ page }) => {
  test.setTimeout(150_000);
  await withProject(page, 'native-finish-cut-restore', async project => {
    const original = await settled(page, project.id);
    const fullEnd = original.document.sequenceEndFrame;
    expect(fullEnd).toBe(180);

    // 編集で 30〜60 フレームをなぞってカットする（カットの作り方そのものは workspace 監査が見ている）。
    await pickTool(page,'split','なぞってカット');
    const row = (await page.locator('[data-native-track]').first().boundingBox())!, zoom = await zoomOf(page);
    await page.mouse.move(row.x + timelineMetrics('harness').labelWidth + 30 * zoom, row.y + row.height / 2);
    await page.mouse.down();
    await page.mouse.move(row.x + timelineMetrics('harness').labelWidth + 60 * zoom, row.y + row.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.locator('.native-range-cut').click();
    await expect.poll(async () => (await session(page, project.id)).document.sequenceEndFrame).toBeLessThan(fullEnd);
    const cut = await settled(page, project.id);
    expect(cut.document.cutArchive?.entries.length).toBe(1);
    await pickTool(page,'selection','選択');

    await page.getByRole('navigation', { name: 'ワークスペース' }).getByRole('button', { name: '仕上げ', exact: true }).click();
    const band = page.locator('.native-finish-cut-track .tl-cut');
    await expect(band).toHaveCount(1);
    // クリップを選んだままだと Delete はクリップの削除になる。選択を外してから帯を押す。
    await page.keyboard.press('Escape');
    await band.click();
    await expect(page.getByLabel('戻すカット範囲', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '選択範囲を戻す', exact: true })).toBeVisible();
    await page.keyboard.press('Delete');

    await expect.poll(async () => (await session(page, project.id)).document.sequenceEndFrame).toBe(fullEnd);
    const restored = await settled(page, project.id);
    expect(restored.document.cutArchive?.entries.length ?? 0).toBe(0);
    expect(restored.document.revision).toBe(cut.document.revision + 1);
    await expect(band).toHaveCount(0);
    // 戻した区間は元の映像・原音のトラックに隙間なく埋まり、各トラックが元の 0〜180 を覆う（今は戻した分が別のクリップとして入る）。
    for (const clip of original.document.clips) {
      const pieces = restored.document.clips.filter(item => item.trackId === clip.trackId).sort((a, b) => a.startFrame - b.startFrame);
      expect(pieces.length, `${clip.trackId} にクリップがある`).toBeGreaterThan(0);
      expect(pieces[0]!.startFrame).toBe(clip.startFrame);
      pieces.slice(1).forEach((piece, index) => expect(piece.startFrame).toBe(pieces[index]!.startFrame + pieces[index]!.durationFrames));
      expect(pieces.at(-1)!.startFrame + pieces.at(-1)!.durationFrames).toBe(clip.startFrame + clip.durationFrames);
    }
  });
});

test('タイムラインの上で縦ホイールを回すと縦に動いて横には動かず、Shift を押しながらだと横に動く', async ({ page }) => {
  test.setTimeout(120_000);
  await withProject(page, 'native-timeline-wheel', async project => {
    // 縦にも横にもはみ出させる（字幕のトラックを足し、ズームを上げる）。
    for (let index = 0; index < 4; index++) await addText(page, project.id);
    await setZoom(page, 12);
    const timeline = page.getByLabel('タイムライン', { exact: true });
    const metrics = () => timeline.evaluate(element => ({ left: element.scrollLeft, top: element.scrollTop, overflowX: element.scrollWidth - element.clientWidth, overflowY: element.scrollHeight - element.clientHeight }));
    await expect.poll(async () => (await metrics()).overflowX).toBeGreaterThan(300);
    await expect.poll(async () => (await metrics()).overflowY).toBeGreaterThan(20);
    await timeline.evaluate(element => { element.scrollLeft = 0; element.scrollTop = 0; });
    const box = (await timeline.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

    await page.mouse.wheel(0, 200);
    await expect.poll(async () => (await metrics()).top).toBeGreaterThan(0);
    // 縦の移動が済んだ後も横は 0 のまま（同じ wheel で横へ流れていない）。
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect((await metrics()).left).toBe(0);

    const top = (await metrics()).top;
    await page.keyboard.down('Shift');
    await page.mouse.wheel(0, 200);
    await page.keyboard.up('Shift');
    await expect.poll(async () => (await metrics()).left).toBeGreaterThan(0);
    expect((await metrics()).top).toBe(top);
  });
});

test('クリップの端のつまみをドラッグしている間は時刻と移動量の吹き出しが出て、離すと消える', async ({ page }) => {
  test.setTimeout(120_000);
  await withProject(page, 'native-drag-tooltip', async project => {
    const textId = await addText(page, project.id);
    const before = clipOf((await settled(page, project.id)).document, textId)!;
    const fps = (await session(page, project.id)).document.fps, rate = fps.num / fps.den;
    const zoom = await zoomOf(page), handle = page.locator(`[data-native-clip-id="${textId}"] .native-trim-end`);
    await expect(handle).toBeVisible();
    const grip = (await handle.boundingBox())!, from = { x: Math.round(grip.x + grip.width / 2), y: Math.round(grip.y + grip.height / 2) };
    const tooltip = page.locator('.native-drag-tooltip');
    await expect(tooltip).toHaveCount(0);
    const frames = Math.round(30 / zoom);
    await page.keyboard.down('Alt');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 30, from.y, { steps: 10 });
    await expect(tooltip).toBeVisible();
    const end = before.startFrame + before.durationFrames + frames;
    await expect(tooltip).toContainText(`${Math.floor(end / rate / 60)}:${((end / rate) % 60).toFixed(2).padStart(5, '0')}`);
    await expect(tooltip.locator('.native-drag-tooltip-delta')).toHaveText(`+${frames}f（+${(frames / rate).toFixed(2)}秒）`);
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await expect(tooltip).toHaveCount(0);
    await expect.poll(async () => clipOf((await session(page, project.id)).document, textId)?.durationFrames).toBe(before.durationFrames + frames);
  });
});

test('ピンチで伸び縮みさせて指を止めた後、目盛とクリップを押すと見えている位置のコマに当たる', async ({ page }) => {
  test.setTimeout(150_000);
  await withProject(page, 'native-pinch-then-press', async project => {
    const telop = await addText(page, project.id);
    await page.getByRole('navigation', { name: 'ワークスペース' }).getByRole('button', { name: '仕上げ', exact: true }).click();
    const clip = (await settled(page, project.id)).document.clips.find(item => item.id === telop)!;
    const timeline = page.getByLabel('タイムライン', { exact: true });
    const playhead = async () => Number(await page.locator('iframe[data-native-preview]').getAttribute('data-native-frame'));
    const stretched = () => timeline.evaluate(element => element.hasAttribute('data-native-zoom-stretch'));
    const before = await zoomOf(page);

    // トラックパッドのピンチ（Ctrl＋ホイール）を字幕の上で 2 回。指を動かしている間は伸び縮みだけで、止まると確定する。
    const box = await clipBox(page, telop);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -40);
    await page.mouse.wheel(0, -40);
    await page.keyboard.up('Control');
    await expect.poll(stretched).toBe(false);
    await expect.poll(() => zoomOf(page)).toBeGreaterThan(before * 1.2);

    // 目盛: 押した所のコマ（確定後のズームと送り量で数える）へ移る。字幕より後ろを押して、再生位置を字幕の外へ出す。
    const zoom = await zoomOf(page), view = (await timeline.boundingBox())!, gutter = timelineMetrics('harness').labelWidth;
    const ruler = (await page.locator('.native-ruler').first().boundingBox())!;
    const scrollLeft = await timeline.evaluate(element => element.scrollLeft);
    const target = clip.startFrame + clip.durationFrames + 20;
    const x = view.x + gutter + target * zoom - scrollLeft;
    expect(x, '押す位置が見えている').toBeLessThan(view.x + view.width);
    await page.mouse.click(x, ruler.y + ruler.height / 2);
    await expect.poll(playhead).toBe(target);

    // クリップ: 見えている字幕の上を押すと、その字幕が選ばれ、字幕の中ほどへ移る。
    const shown = await clipBox(page, telop);
    await page.mouse.click(shown.x + shown.width / 2, shown.y + shown.height / 2);
    await expect(page.locator(`[data-native-clip-id="${telop}"]`).first()).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(playhead).toBe(clip.startFrame + Math.floor(clip.durationFrames / 2));
  });
});
