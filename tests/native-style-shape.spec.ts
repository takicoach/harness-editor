import { pickAdd } from './native-tool-helpers';
import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { removeTempProject } from './helpers';
import {
  addText, clipOf, createNativeProject, disposeSamples, expectAutoSaveOff, makeSampleDir, makeVideo, openGroup,
  openNative, reloadNative, save, session, settled, storedDocument,
} from './native-edit-helpers';
import { thicknessToPx } from '../src/core/shapeStyle';
import type { SequenceClip } from '../src/core/sequence/model';

/**
 * 字幕のスタイルの一括適用と、矢印の描画・線の設定を、今の編集画面（native）の実ブラウザで確かめる（2026-10-15 の作り直し・組 A）。
 * 旧 smoke.spec.ts の 841・2218 は旧プレイヤー待ちで退役した（docs/reports/2026-10-15-legacy-player-spec-coverage.md §3）。
 * スタイルの導入・1 件の選択・保存再読込は scripts/native-text-style-audit.ts、四角・三角・分度器の描画と正規化座標は
 * scripts/native-shape-draw-audit.ts が見ているので重ねず、「同じトラックへ一括適用」と「矢印＋線の色・太さ」だけを書く。
 */

test.use({ viewport: { width: 1600, height: 1000 }, actionTimeout: 15_000 });

let samples = '', video = '';
test.beforeAll(() => {
  samples = makeSampleDir();
  video = makeVideo(join(samples, 'main.mp4'));
});
test.afterAll(() => disposeSamples(samples));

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
const playhead = async (page: Page) => Number(await page.locator('iframe[data-native-preview]').getAttribute('data-native-frame'));
/** 字幕の見た目の部品指定（スタイル）だけを取り出す。 */
const styleOf = (clip: SequenceClip | undefined) => clip?.content.kind === 'telop'
  ? { textMode: clip.content.textMode, componentAssetId: clip.content.componentAssetId, template: clip.content.data.template }
  : null;

test('字幕のスタイルを「同じトラックに適用」すると同じトラックの字幕だけがそろい、保存・再読込後も残る', async ({ page }) => {
  test.setTimeout(150_000);
  await withProject(page, 'native-style-apply-all', async project => {
    // 同じトラックに字幕を 2 件作る: 1 件足し、再生位置を中ほどへ送って分割する（⌘/Ctrl＋K）。
    const first = await addText(page, project.id);
    const original = clipOf((await settled(page, project.id)).document, first)!;
    await page.locator(`[data-native-clip-id="${first}"]`).click();
    const middle = original.startFrame + Math.floor(original.durationFrames / 2);
    for (let step = 0; step < Math.floor(middle / 10); step++) await page.keyboard.press('Shift+ArrowRight');
    for (let step = 0; step < middle % 10; step++) await page.keyboard.press('ArrowRight');
    await expect.poll(() => playhead(page)).toBe(middle);
    const beforeSplit = await settled(page, project.id);
    await page.keyboard.press('Control+K');
    await expect.poll(async () => (await session(page, project.id)).document.clips.filter(clip => clip.trackId === original.trackId).length).toBe(2);
    const split = await settled(page, project.id);
    const sameTrack = split.document.clips.filter(clip => clip.trackId === original.trackId && clip.content.kind === 'telop');
    expect(sameTrack.map(clip => clip.startFrame).sort((a, b) => a - b)).toEqual([original.startFrame, middle]);
    const second = sameTrack.find(clip => !beforeSplit.document.clips.some(old => old.id === clip.id))!.id;
    // 別のトラックの字幕（一括適用で変わってはいけない）。
    const other = await addText(page, project.id);
    expect(clipOf((await session(page, project.id)).document, other)!.trackId).not.toBe(original.trackId);

    // 1 件目にスタイルを選ぶ（用意 → 「変更…」 → 2 番目の見本）。
    await page.locator(`[data-native-clip-id="${first}"]`).click();
    const list = page.getByRole('region', { name: '文字のスタイル', exact: true });
    await expect(list).toBeVisible();
    const prepare = list.getByRole('button', { name: 'テロップスタイルを用意する', exact: true });
    if (await prepare.count()) { await prepare.click(); await settled(page, project.id); }
    const picker = page.getByRole('dialog', { name: 'スタイルを選ぶ', exact: true });
    await list.getByRole('button', { name: '変更…', exact: true }).click();
    await expect(picker).toBeVisible();
    const cards = picker.locator('.native-style-card');
    await expect.poll(() => cards.count()).toBeGreaterThan(1);
    await cards.nth(1).click();
    await expect(picker).toBeHidden();
    const chosenState = await settled(page, project.id);
    // 選んだスタイルの名前（調整欄の「現在のスタイル」1 行）。再読込後の 2 件目と比べる。
    const currentName = list.locator('.native-style-current-name strong');
    await expect(currentName).not.toHaveText('自由書式（スタイル未使用）');
    const chosenName = (await currentName.innerText()).trim();
    expect(chosenName.length).toBeGreaterThan(0);
    const chosen = styleOf(clipOf(chosenState.document, first))!;
    expect(chosen.textMode).toBe('component');
    expect(chosen.componentAssetId).toBeTruthy();
    expect(styleOf(clipOf(chosenState.document, second)), 'まだ 2 件目には効いていない').not.toEqual(chosen);
    const otherBefore = clipOf(chosenState.document, other);

    // 「このスタイルを同じトラックに適用」→ 確認 →「2件に適用する」。
    await list.getByRole('button', { name: '変更…', exact: true }).click();
    await expect(picker).toBeVisible();
    await picker.getByRole('button', { name: 'このスタイルを同じトラックに適用', exact: true }).click();
    const confirm = page.getByRole('alertdialog', { name: '全体に適用の確認', exact: true });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: '2件に適用する', exact: true }).click();
    await expect.poll(async () => styleOf(clipOf((await session(page, project.id)).document, second))).toEqual(chosen);
    const applied = await settled(page, project.id);
    expect(applied.document.revision, '一括適用は 1 回の操作').toBe(chosenState.document.revision + 1);
    expect(styleOf(clipOf(applied.document, first))).toEqual(chosen);
    expect(clipOf(applied.document, other), '別のトラックの字幕は変わらない').toEqual(otherBefore);
    await expect(page.locator('.native-save-state')).toHaveText('未保存の変更');

    await save(page);
    const stored = storedDocument(project.dir);
    for (const id of [first, second]) expect(styleOf(clipOf(stored, id))).toEqual(chosen);
    expect(styleOf(clipOf(stored, other))).toEqual(styleOf(otherBefore));

    await reloadNative(page);
    const reloaded = (await session(page, project.id)).document;
    for (const id of [first, second]) expect(styleOf(clipOf(reloaded, id))).toEqual(chosen);
    // 画面でも 2 件目が選んだスタイルになっている。
    await page.locator(`[data-native-clip-id="${second}"]`).click();
    await expect(page.getByRole('region', { name: '文字のスタイル', exact: true }).locator('.native-style-current-name strong')).toHaveText(chosenName);
  });
});

test('矢印を描いて線の色と太さを変えると、保存・再読込後も同じ位置・色・太さで描かれる', async ({ page }) => {
  test.setTimeout(150_000);
  await withProject(page, 'native-arrow', async project => {
    const before = await settled(page, project.id);
    await pickAdd(page,'図形','矢印');
    await expect(page.getByRole('group', { name: '図形を描く' })).toBeVisible();

    const stage = (await page.locator('.native-preview-stage').boundingBox())!;
    const at = (fx: number, fy: number) => ({ x: stage.x + stage.width * fx, y: stage.y + stage.height * fy });
    const start = at(.3, .4), end = at(.7, .6);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 10 });
    await page.mouse.up();
    await expect.poll(async () => (await session(page, project.id)).document.clips.filter(clip => clip.content.kind === 'shape').length).toBe(1);
    const drawn = await settled(page, project.id);
    expect(drawn.document.revision, '描き終えた 1 回だけで入る').toBe(before.document.revision + 1);
    const arrow = drawn.document.clips.find(clip => clip.content.kind === 'shape')!;
    if (arrow.content.kind !== 'shape') throw new Error('図形がありません');
    const data = arrow.content.data;
    expect(data.kind).toBe('arrow');
    for (const [value, expected] of [[data.x1, .3], [data.y1, .4], [data.x2, .7], [data.y2, .6]] as const) expect(Math.abs(value - expected)).toBeLessThan(.02);

    // 線の色（色の欄）と太さを変える。描いた直後は矢印が選ばれている。
    await openGroup(page, 'look');
    const color = page.getByLabel('線の色', { exact: true });
    await color.fill('#12ab34');
    await color.blur();
    await page.getByLabel('線の太さ', { exact: true }).selectOption('thick');
    const shapeData = async () => { const clip = clipOf((await session(page, project.id)).document, arrow.id); return clip?.content.kind === 'shape' ? clip.content.data : null; };
    await expect.poll(async () => { const value = await shapeData(); return value && [value.color.toLowerCase(), value.thickness]; }).toEqual(['#12ab34', 'thick']);
    const styled = await settled(page, project.id);
    expect((await shapeData())).toMatchObject({ kind: 'arrow', x1: data.x1, y1: data.y1, x2: data.x2, y2: data.y2 });

    // プレビューの描画: 線の色・太さ（px）・矢じり。
    const line = page.frameLocator('iframe[data-native-preview]').locator(`[data-native-clip="${arrow.id}"] svg line`);
    await expect(line).toHaveCount(1);
    const drawing = () => line.evaluate(element => ({
      x1: element.getAttribute('x1'), y1: element.getAttribute('y1'), x2: element.getAttribute('x2'), y2: element.getAttribute('y2'),
      stroke: element.getAttribute('stroke'), width: element.getAttribute('stroke-width'), marker: element.getAttribute('marker-end'),
      head: (element as SVGLineElement).ownerSVGElement?.querySelector('marker polygon')?.getAttribute('fill') ?? null,
    }));
    const thick = String(thicknessToPx('thick', styled.document.resolution.height));
    await expect.poll(async () => (await drawing()).width).toBe(thick);
    const shown = await drawing();
    expect(shown.stroke?.toLowerCase()).toBe('#12ab34');
    expect(shown.head?.toLowerCase()).toBe('#12ab34');
    expect(shown.marker).toMatch(/^url\(#/);

    await save(page);
    const stored = clipOf(storedDocument(project.dir), arrow.id);
    expect(stored?.content.kind === 'shape' ? stored.content.data : null).toMatchObject({ kind: 'arrow', thickness: 'thick', x1: data.x1, y1: data.y1, x2: data.x2, y2: data.y2 });

    await reloadNative(page);
    expect(await shapeData()).toMatchObject({ kind: 'arrow', thickness: 'thick', x1: data.x1, y1: data.y1, x2: data.x2, y2: data.y2 });
    await expect(line).toHaveCount(1);
    await expect.poll(drawing).toEqual(shown);
  });
});
