import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';

const REPO = join(import.meta.dirname, '..');
const FIXROOT = join(REPO, 'src/server/__fixtures__');
/** 使い捨てプロジェクト名（ホームのカード検索キーでもある）。 */
const PROJECT_NAME = 'trash-e2e-proj';
const PROJECT = join(FIXROOT, PROJECT_NAME);
const ROOT_TRASH = join(FIXROOT, '.trash');

// このファイルは「untracked ファイルを作って消す」ことそのものを検証する。
// 共有フィクスチャ sample-project は、default project 側の複数 spec（smoke /
// render-button / motion / heavy-job-confirm）が afterEach で
// `git clean -fdx <sample-project>` を掛けており、**別 project の並列 worker が
// 走っている最中に untracked ファイルを消し飛ばす**（実測: フルスイートで
// tmp-restore.mp3 が消え 2 回連続で赤。単体では 4/4 緑）。したがって
// sample-project は使わず、その掃除の射程外にある使い捨てプロジェクトを毎回作る。
// 中身は git HEAD から取り出す — 作業ツリーの sample-project は上記 spec の
// 変換テスト等で一時的に cutData.ts が消えた状態を通過するため、そこからコピーすると
// 壊れた複製を掴む（同じ実測で「カットモデル未確定」バナーを観測）。
function makeDisposableProject(): void {
  rmSync(PROJECT, { recursive: true, force: true });
  const staging = mkdtempSync(join(tmpdir(), 'sme-trash-'));
  try {
    execSync(`git archive HEAD src/server/__fixtures__/sample-project | tar -x -C "${staging}"`, {
      cwd: REPO,
      stdio: 'ignore',
    });
    cpSync(join(staging, 'src/server/__fixtures__/sample-project'), PROJECT, { recursive: true });
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

// 同一の使い捨てプロジェクト名を使い回すため直列実行。
test.describe.configure({ mode: 'serial' });

test.beforeEach(() => {
  makeDisposableProject();
});

test.afterEach(() => {
  rmSync(PROJECT, { recursive: true, force: true });
  rmSync(ROOT_TRASH, { recursive: true, force: true });
});

test('プロジェクト削除: カードメニューからゴミ箱へ移動 → ルートのゴミ箱から復元できる', async ({ page }) => {
  // ゴミ箱カードのサムネイル配信（GET /api/trash/video）が実際に飛ぶことを見る。
  const thumbRequests: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/trash/video')) thumbRequests.push(r.url());
  });
  await page.goto('/');
  const card = page.locator('.home-card', { hasText: PROJECT_NAME });
  await expect(card).toBeVisible({ timeout: 15_000 });

  // バッジメニュー → ゴミ箱へ移動 → 確認（既定キャンセルの検証は素材側で済み。ここは confirm）
  await card.locator('.status-badge').click();
  await card.locator('.home-badge-menu').getByRole('menuitem', { name: 'ゴミ箱へ移動' }).click();
  const confirm = page.getByTestId('trash-confirm-dialog');
  await expect(confirm).toContainText(PROJECT_NAME);
  await confirm.getByTestId('trash-confirm-ok').click();

  // カードが消え、ルートの .trash に tombstone がある
  await expect(page.locator('.home-card', { hasText: PROJECT_NAME })).toHaveCount(0);
  await expect.poll(() => existsSync(join(ROOT_TRASH, 'trash-manifest.json'))).toBe(true);
  expect(existsSync(PROJECT)).toBe(false);

  // ホームのゴミ箱ビュー（全画面）から復元 → 「戻る」でホームへ
  await page.locator('.home-trash-open').click();
  const view = page.getByTestId('trash-view');
  await expect(view).toBeVisible();

  // サムネイル枠がホームカードと同じ実寸（16:9）で出ること。空 div ではなく
  // 実際に箱を持っていることを boundingBox で確かめる。
  const trashCard = view.locator('.trash-card', { hasText: PROJECT_NAME });
  const thumb = trashCard.locator('.home-card-thumb');
  await expect(thumb).toBeVisible();
  const box = await thumb.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(80);
  expect(box!.height).toBeGreaterThan(40);
  // 16:9 枠（誤差 2px）。ホームカードと同じ意匠であることの機械判定。
  expect(Math.abs(box!.width / box!.height - 16 / 9)).toBeLessThan(0.05);
  // 配信は entryId だけで呼ぶ（パスを送らない）。
  await expect.poll(() => thumbRequests.length).toBeGreaterThan(0);
  expect(thumbRequests[0]).toMatch(
    /\/api\/trash\/video\?entryId=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );

  await trashCard.locator('.trash-restore').click();
  await view.getByRole('button', { name: '戻る' }).click();
  await expect(page.locator('.home-card', { hasText: PROJECT_NAME })).toBeVisible({ timeout: 10_000 });
  expect(existsSync(PROJECT)).toBe(true);
});
