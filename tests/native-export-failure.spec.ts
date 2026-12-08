import { test, expect, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { removeTempProject } from './helpers';
import { createNativeProject, openNative, session } from './nativeMediaContractHelpers';
import type { NativeExportStatus } from '../src/shared/nativeExport';

/**
 * 新しい編集画面（native）で書き出しが失敗した時の契約（2026-10-15）。
 * 旧画面の render-button.spec.ts:209（失敗でエラー表示）は旧プレイヤー待ちで永久に通らず退役した。
 * 受付の直後に失敗した書き出しは、画面が受付時の「素材を確認中」のまま止まり理由が出なかった（9a51fbf4 で修正）。
 * 書き出しはサーバー全体で同時に 1 本なので、この spec は playwright.config.ts の native-export project（直列）で流す。
 */

type History = { jobs: NativeExportStatus[]; total: number };

async function exportHistory(page: Page, id: string): Promise<History> {
  const response = await page.request.get(`/api/sequence/export/list?id=${encodeURIComponent(id)}`);
  expect(response.status()).toBe(200);
  return response.json() as Promise<History>;
}
/** 見出しの「書き出し」から設定を開き、「書き出し開始」を押す。 */
async function startExport(page: Page): Promise<void> {
  await page.getByRole('button', { name: '書き出し', exact: true }).click();
  await page.getByRole('button', { name: '書き出し開始', exact: true }).click();
}
function panel(page: Page) {
  return page.getByRole('region', { name: '動画の書き出し' });
}
/** 書き出し完了で必ず開く「AIとの差分レビュー」を閉じる（候補 0 件でも開く）。 */
async function closeLearningReview(page: Page): Promise<void> {
  const dialog = page.locator('.diff-review-overlay:not([hidden])');
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  await dialog.getByRole('button', { name: /^(閉じる|今回は学習しない)$/ }).click();
  await expect(page.locator('.diff-review-overlay')).toHaveCount(0);
}

test('受付の直後に失敗した書き出しは、失敗と理由が画面に出て「素材を確認中」のまま止まらず、素材を戻せばもう一度書き出せる', async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const project = await createNativeProject(page, 'native-export-failure');
  try {
    await openNative(page, project.id);
    const media = (await session(page, project.id)).document.assets.find(asset => asset.kind === 'media');
    expect(media, '案件に動画の素材がある').toBeDefined();
    const mediaPath = join(project.dir, media!.file), original = readFileSync(mediaPath);
    expect(original.length).toBeGreaterThan(1000);

    // サーバーが書き出しを受け付けた直後に素材の中身を書き換える（大きさは同じ）。書き出しは素材を読む前に
    // 保存時の内容と照合するので失敗する。受付の応答は、サーバー側で失敗が確定するまで画面へ返さない
    // （画面は「受付時は準備中・一覧を取り直すと失敗済み」を受け取る。直す前はここで止まっていた）。
    let jobId = '';
    await page.route('**/api/sequence/export?*', async route => {
      if (route.request().method() !== 'POST' || jobId) return route.continue();
      const response = await route.fetch();
      if (response.ok()) {
        const accepted = await response.json() as NativeExportStatus;
        const changed = Buffer.from(original);
        changed.fill(0, Math.floor(changed.length / 3), Math.floor(changed.length * 2 / 3));
        writeFileSync(mediaPath, changed);
        jobId = accepted.id;
        expect(['queued', 'preparing']).toContain(accepted.phase);
        await expect.poll(async () => (await exportHistory(page, project.id)).jobs.find(job => job.id === accepted.id)?.phase,
          { timeout: 60_000, message: 'サーバー側で書き出しが失敗した' }).toBe('failed');
      }
      await route.fulfill({ response });
    });
    await startExport(page);
    await expect.poll(() => jobId, { message: '書き出しが受け付けられた' }).not.toBe('');

    await expect(panel(page).getByRole('heading', { name: '書き出しできませんでした', exact: true })).toBeVisible({ timeout: 30_000 });
    const failed = (await exportHistory(page, project.id)).jobs[0]!;
    expect(failed.id).toBe(jobId);
    expect(failed.phase).toBe('failed');
    expect(failed.error, '失敗の理由がサーバーに残る').toMatch(/素材/);
    // 画面には原因の要約（素材が変わった）と、サーバーが記録した理由そのもの（エラーの詳細）が出る（eacadad7 で要約を追加）。
    // 実行中の表示（進み具合・中止）は残らない。
    const alert = panel(page).getByRole('alert');
    await expect(alert.locator('strong')).toHaveText('書き出しに使う素材が、保存した時から変わっています。');
    await expect(alert.locator('details > p')).toHaveText(failed.error!);
    await expect(panel(page).getByRole('heading', { name: '素材を確認中', exact: true })).toHaveCount(0);
    await expect(panel(page).getByRole('progressbar')).toHaveCount(0);
    await expect(panel(page).getByRole('button', { name: '中止', exact: true })).toHaveCount(0);
    await expect(panel(page).getByRole('link', { name: '動画を保存' })).toHaveCount(0);
    await page.unroute('**/api/sequence/export?*');

    // 素材を元に戻すと、同じ画面からもう一度書き出せる。
    writeFileSync(mediaPath, original);
    await expect(page.getByRole('button', { name: '書き出し', exact: true })).toBeEnabled();
    await startExport(page);
    await expect(panel(page).getByRole('heading', { name: '書き出しが完了しました', exact: true })).toBeVisible({ timeout: 150_000 });
    await expect(panel(page).getByRole('link', { name: '動画を保存' })).toBeVisible();
    await expect(panel(page).getByRole('alert')).toHaveCount(0);
    expect((await exportHistory(page, project.id)).jobs.map(job => job.phase)).toEqual(['complete', 'failed']);
    await closeLearningReview(page);
    expect(errors).toEqual([]);
  } finally {
    await page.goto('about:blank').catch(() => undefined);
    removeTempProject(project.dir);
  }
});
