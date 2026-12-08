import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { createNativeProject, disposeSamples, makeSampleDir, makeVideo, openNative, session, storedDocument } from './native-edit-helpers';
import { removeTempProject } from './helpers';

async function openMaterials(page: Page, id: string) {
  await openNative(page, id);
  await page.getByRole('button', { name: '編集', exact: true }).click();
  await page.getByRole('tab', { name: '素材', exact: true }).click();
}

async function confirmFolder(page: Page, name: string) {
  await page.getByRole('textbox', { name: 'フォルダ名' }).fill(name);
  await page.getByRole('button', { name: '確定', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'フォルダ名' })).toHaveCount(0);
}

for (const check of ['destination', 'columns'] as const) {
  test(`階層表示の回帰 ${check}`, async ({ page }) => {
    const samples = makeSampleDir();
    const project = await createNativeProject(page, 'native-material-folders-tmp', makeVideo(join(samples, 'main.mp4')));
    try {
      await openMaterials(page, project.id);
      const create = page.getByRole('button', { name: 'フォルダを作る', exact: true });
      await create.click();
      await confirmFolder(page, '親 / 素材');
      await create.click();
      await confirmFolder(page, '親');
      await create.click();
      await page.getByRole('combobox', { name: '親フォルダ' }).selectOption({ label: '親' });
      await confirmFolder(page, '素材');
      await page.getByRole('button', { name: 'main.mp4', exact: true }).click();
      const destination = page.getByRole('combobox', { name: '選んだ素材のフォルダ' });
      if (check === 'destination') {
        const labels = await destination.getByRole('option').allTextContents();
        expect(new Set(labels).size).toBe(labels.length);
      } else {
        const child = (await session(page, project.id)).document.materialFolders?.find(folder => folder.name === '素材');
        expect(child).toBeDefined();
        await destination.selectOption(child!.id);
        const row = page.getByRole('group', { name: '素材', exact: true }).locator('[data-native-asset-id]');
        await expect(row).toBeVisible();
        const columns = await page.locator('.native-edit-asset-columns [data-material-column]')
          .evaluateAll(headers => headers.map(header => header.getAttribute('data-material-column')));
        expect(columns.length).toBeGreaterThan(1);
        for (const column of columns) {
          const selector = `[data-material-column="${column}"]`;
          const header = await page.locator(`.native-edit-asset-columns ${selector}`).boundingBox();
          const cell = await row.locator(selector).boundingBox();
          expect(header).not.toBeNull();
          expect(cell).not.toBeNull();
          expect(Math.abs(header!.x - cell!.x), column ?? '').toBeLessThanOrEqual(1);
          expect(Math.abs(header!.width - cell!.width), column ?? '').toBeLessThanOrEqual(1);
        }
      }
    } finally {
      await page.close();
      removeTempProject(project.dir);
      disposeSamples(samples);
    }
  });
}

test('見本の旧案件で素材と直下フォルダの入口を開ける', async ({ page }) => {
  const samples = makeSampleDir();
  const project = await createNativeProject(page, 'native-material-folders-tmp', makeVideo(join(samples, 'main.mp4')));
  try {
    const manifestPath=join(project.dir,'.harness','project.v2.json');
    const manifest=JSON.parse(readFileSync(manifestPath,'utf8'));
    const oldFolder={id:'legacy-folder',name:'旧形式のフォルダ'};
    manifest.document.materialFolders=[oldFolder];
    writeFileSync(manifestPath,JSON.stringify(manifest));
    await openMaterials(page, project.id);
    expect((await session(page, project.id)).document.materialFolders).toEqual([oldFolder]);
    await expect(page.locator('[data-native-asset-id]')).not.toHaveCount(0);
    await page.getByRole('button', { name: '旧形式のフォルダの名前・親フォルダを変更', exact: true }).click();
    await confirmFolder(page, '撮影');
    await expect(page.getByRole('group', { name: '撮影', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.locator('.native-save-state')).toHaveText('保存済み');
    expect(storedDocument(project.dir).materialFolders).toEqual([{id:oldFolder.id,name:'撮影'}]);
  } finally {
    await page.close();
    removeTempProject(project.dir);
    disposeSamples(samples);
  }
});

test('子フォルダへの移動は素材ファイルと既存クリップを変えず再読込後も残る', async ({ page }) => {
  const samples = makeSampleDir();
  const project = await createNativeProject(page, 'native-material-folders-tmp', makeVideo(join(samples, 'main.mp4')));
  try {
    await openMaterials(page, project.id);
    const before = (await session(page, project.id)).document;
    const source = before.assets.find(asset => asset.kind === 'media');
    if (!source || source.kind !== 'media') throw new Error('見本の映像素材がありません。');
    const file = join(project.dir, source.file);
    const original = readFileSync(file);
    const create = page.getByRole('button', { name: 'フォルダを作る', exact: true });
    await create.click();
    await confirmFolder(page, '撮影');
    await create.click();
    await page.getByRole('combobox', { name: '親フォルダ' }).selectOption({ label: '撮影' }, { timeout: 3000 });
    await confirmFolder(page, '採用');
    const parent = page.getByRole('group', { name: '撮影', exact: true });
    const child = parent.getByRole('group', { name: '採用', exact: true });
    await parent.getByRole('button', { name: '撮影の名前・親フォルダを変更', exact: true }).click();
    await expect(page.getByRole('combobox', { name: '親フォルダ' }).getByRole('option')).toHaveText(['一番上に置く']);
    await page.getByRole('button', { name: '取り消す', exact: true }).click();
    const asset = page.locator(`[data-native-asset-id="${source.id}"]`);
    await asset.getByRole('button', { name: source.name, exact: true }).click();
    await page.getByRole('combobox', { name: '選んだ素材のフォルダ' }).selectOption({ label: '撮影 / 採用' });
    await expect(child.locator(`[data-native-asset-id="${source.id}"]`)).toBeVisible();
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.locator('.native-save-state')).toHaveText('保存済み');
    const saved = storedDocument(project.dir);
    const root = saved.materialFolders?.find(folder => folder.name === '撮影');
    const nested = saved.materialFolders?.find(folder => folder.name === '採用');
    expect(root).toBeDefined();
    expect(nested).toMatchObject({ parentId: root?.id });
    expect(saved.clips).toEqual(before.clips);
    expect(saved.assets.find(entry => entry.id === source.id)).toMatchObject({ file: source.file, materialFolderId: nested?.id });
    expect(readFileSync(file)).toEqual(original);
    await openMaterials(page, project.id);
    await expect(child.locator(`[data-native-asset-id="${source.id}"]`)).toBeVisible();
  } finally {
    await page.close();
    removeTempProject(project.dir);
    disposeSamples(samples);
  }
});
