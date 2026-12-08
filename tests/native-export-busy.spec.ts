import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { removeTempProject } from './helpers';
import { createNativeProject, openNative } from './nativeMediaContractHelpers';
import type { NativeExportStatus } from '../src/shared/nativeExport';

/**
 * 新しい編集画面（native）で、ほかの重い処理が進行中の時の書き出しの契約（2026-10-15）。
 * 旧画面の heavy-job-confirm.spec.ts:72・101（確認ダイアログ→やめておく／それでも実行）は旧プレイヤー待ちで永久に通らず退役した。
 * native では確認ダイアログは無く、サーバーが 429 で断って理由を返す（src/server/sequence/api.ts の /export。契約の変更）。
 * 成功の流れは scripts/native-export-settings-audit.ts が見ている。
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

test('ほかの重い処理が進行中だと、書き出しは理由を出して始まらず、終わってから押せば始まる', async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  // サーバーは重い処理の枠が埋まっていると 429 と理由を返す（src/server/sequence/api.ts）。
  // e2e のサーバーは枠を広げて固定している（SME_MAX_HEAVY_JOBS=8）ので、断る応答だけを差し替える。
  // 差し替える文言は本物の文言そのもの（偽の窓口が本物と違う値を返して不具合を隠さないよう、ソースから確かめる）。
  const reason = 'ほかの重い処理が進行中です。完了してから書き出してください';
  expect(readFileSync(join(import.meta.dirname, '../src/server/sequence/api.ts'), 'utf8')).toContain(`HttpError(429,'${reason}')`);
  const project = await createNativeProject(page, 'native-export-busy');
  try {
    await openNative(page, project.id);
    let refused = 0;
    await page.route('**/api/sequence/export?*', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      refused++;
      await route.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ error: reason }) });
    });
    await startExport(page);
    await expect(panel(page).getByRole('alert')).toHaveText(reason);
    expect(refused).toBe(1);
    // 始まっていない: 書き出しの記録は無く、「開始状況を再確認」（送った要求の再送）も残らない。
    expect((await exportHistory(page, project.id)).total).toBe(0);
    await expect(page.getByRole('button', { name: '開始状況を再確認', exact: true })).toHaveCount(0);
    expect(await page.evaluate(id => sessionStorage.getItem(`harness.native.export.pending:${id}`), project.id)).toBeNull();
    await expect(panel(page).getByRole('heading', { name: '動画の書き出し', exact: true })).toBeVisible();

    // 重い処理が終わった後（断る応答を外した後）に押すと、書き出しが始まって完了する。
    await page.unroute('**/api/sequence/export?*');
    await page.getByRole('button', { name: '書き出し開始', exact: true }).click();
    await expect(panel(page).getByRole('heading', { name: '書き出しが完了しました', exact: true })).toBeVisible({ timeout: 150_000 });
    await expect(panel(page).getByRole('link', { name: '動画を保存' })).toBeVisible();
    await expect(panel(page).getByRole('alert')).toHaveCount(0);
    const history = await exportHistory(page, project.id);
    expect(history.jobs.map(job => job.phase)).toEqual(['complete']);
    await closeLearningReview(page);
    expect(errors).toEqual([]);
  } finally {
    await page.goto('about:blank').catch(() => undefined);
    removeTempProject(project.dir);
  }
});
