import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test, expect } from '@playwright/test';
import { PRISTINE_SAMPLE_PROJECT, removeTempProject } from './helpers';

/**
 * フィクスチャプロジェクト（sample-project）の `.sme/status.json` パス。
 * dev サーバーは playwright.config.ts の SME_PROJECT_ROOT で
 * src/server/__fixtures__ を指すため、このパスで直接読み書きできる。
 */
const STATUS_FILE = join(
  import.meta.dirname,
  '..',
  'src/server/__fixtures__/sample-project/.sme/status.json',
);

// このファイル内のテストは共有フィクスチャの .sme/status.json を書き換えるため、
// 並列実行時の衝突を避けて直列に走らせる。
test.describe.configure({ mode: 'serial' });

test.afterEach(() => {
  // コミット禁止のためテスト内で作成した status.json は必ず削除する。
  // fixture のコミットは行わない方式（既知の並列フレーク対策と同じ理由でここも最小限に）。
  if (existsSync(STATUS_FILE)) rmSync(STATUS_FILE);
});


test('ホーム: プロジェクトカードが並び、ステータスバッジが表示される', async ({ page }) => {
  await page.goto('/');

  const card = page.locator('.home-card', { hasText: 'sample-project' });
  await expect(card).toBeVisible({ timeout: 15_000 });

  // バッジが表示され、既知のステータスラベルのいずれかを示す
  const badge = card.locator('.status-badge');
  await expect(badge).toBeVisible();
  await expect(badge.locator('.status-badge-label')).toHaveText(/未着手|文字起こし|カット|テロップ|SE・BGM|書き出し済/);
});

test('ホーム: 保存先の絶対パスは札のメニュー（右クリック）に出る（サーバの dir が実際に届いている。添削 F7 でカードからは外した）', async ({ page }) => {
  await page.goto('/');
  const card = page.locator('.home-card', { hasText: 'sample-project' });
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.click({ button: 'right' });
  const path = card.getByTestId('home-card-path');
  await expect(path).toContainText('保存先');
  // 実プロジェクトルート（フィクスチャ）配下の絶対パスであること。
  await expect(path).toHaveAttribute('title', dirname(dirname(STATUS_FILE)));
});

test('ホーム: バッジメニューでテロップに変更→status.json 書き込み→自動判定に戻す', async ({ page }) => {
  // 共有フィクスチャ sample-project の .sme/status.json を直接ポーリングするテストのため、
  // 専用コピーへ隔離する（詳細は下記「サイドバー: activity」テストと同じ理由）。
  // default project 側の旧 smoke.spec.ts（2026-10-15 に退役）は自身の全テストの afterEach で
  // `git clean -fdx sample-project` を実行する（.sme/ は gitignore 済み＝-x で対象）。
  // これは smoke.spec.ts の実行時間（フルスイート全体とほぼ同じ長さ）にわたって
  // 一つの worker から数百ms間隔で継続的に発火し続けるため、sample-project を直接
  // 触るこのテストの poll と衝突しうる（実測: フルスイート限定 flaky。単体では非再現）。
  const projectId = `status-badge-tmp-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const projectDir = join(import.meta.dirname, '..', 'src/server/__fixtures__', projectId);
  const statusFile = join(projectDir, '.sme', 'status.json');
  cpSync(PRISTINE_SAMPLE_PROJECT, projectDir, { recursive: true });
  rmSync(join(projectDir, '.sme'), { recursive: true, force: true });
  try {
    await page.goto('/');

    const card = page.locator('.home-card', { hasText: projectId });
    await expect(card).toBeVisible({ timeout: 15_000 });

    const badge = card.locator('.status-badge');
    await badge.click();

    const menu = card.locator('.home-badge-menu');
    await expect(menu).toBeVisible();
    await menu.getByRole('menuitem', { name: 'テロップにする' }).click();

    // 楽観更新でバッジ表示がすぐ変わる
    await expect(badge.locator('.status-badge-label')).toHaveText('テロップ');

    // サーバーが .sme/status.json に stage を書き込んでいる
    await expect
      .poll(() => (existsSync(statusFile) ? (JSON.parse(readFileSync(statusFile, 'utf8')) as { stage?: string }).stage : undefined))
      .toBe('telop');

    // 自動判定に戻す
    await badge.click();
    const menu2 = card.locator('.home-badge-menu');
    await expect(menu2).toBeVisible();
    await menu2.getByRole('menuitem', { name: '自動判定に戻す' }).click();

    await expect
      .poll(() => (existsSync(statusFile) ? (JSON.parse(readFileSync(statusFile, 'utf8')) as { stage?: string | null }).stage : undefined))
      .toBe(null);
  } finally {
    removeTempProject(projectDir);
  }
});

test('ホーム: パネル/カンバンのビュー切替が動き、リロード後も保持される', async ({ page }) => {
  await page.goto('/');

  // 既定はパネルビュー（Notion 風ギャラリー）
  await expect(page.locator('.home-grid')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.home-kanban')).toHaveCount(0);
  await expect(page.locator('.home-grid .home-card', { hasText: 'sample-project' })).toBeVisible();

  // カンバンへ切替
  await page.locator('.home-view-btn', { hasText: '進行ボード' }).click();
  await expect(page.locator('.home-kanban')).toBeVisible();
  await expect(page.locator('.home-grid')).toHaveCount(0);
  await expect(page.locator('.home-col')).toHaveCount(6);

  // リロードしてもカンバンのまま（localStorage 永続）
  await page.reload();
  await expect(page.locator('.home-kanban')).toBeVisible({ timeout: 15_000 });

  // パネルへ戻す
  await page.locator('.home-view-btn', { hasText: '一覧' }).click();
  await expect(page.locator('.home-grid')).toBeVisible();
});

test('ホーム: カードに工程ステッパーが出て、fixture の実ファイル状態と一致する', async ({ page }) => {
  await page.goto('/');
  const card = page.locator('.home-card', { hasText: 'sample-project' });
  await expect(card).toBeVisible({ timeout: 15_000 });

  const steps = card.locator('.home-card-steps .home-step');
  await expect(steps).toHaveCount(5);
  // sample-project fixture: transcript.json あり / cutData あり / telopData エントリあり /
  // seData あり / out/video.mp4 なし
  await expect(card.locator('.home-step[data-step="transcribe"]')).toHaveAttribute('data-done', 'true');
  await expect(card.locator('.home-step[data-step="rendered"]')).toHaveAttribute('data-done', 'false');

  // 属性だけでなく実寸で読めることを確かめる（0 幅に潰れた状態でも属性検査は通ってしまうため）。
  // F7（2026-11-30）の短いカードは工程を点で出し、名前は読み上げとツールチップ（title）に残す。
  const compact = await card.evaluate(element => element.classList.contains('compact'));
  for (const key of ['transcribe', 'rendered']) {
    const step = card.locator(`.home-step[data-step="${key}"]`);
    const box = await step.locator(compact ? '.home-step-dot' : '.home-step-label').boundingBox();
    expect(box, `${key} の${compact ? '点' : 'ラベル'}が可視でない`).not.toBeNull();
    expect(box!.width).toBeGreaterThan(compact ? 4 : 8);
    expect(box!.height).toBeGreaterThan(4);
    if (compact) {
      await expect(step.locator('.home-step-label')).not.toHaveText('');
      await expect(step).toHaveAttribute('title', /：(済み|未|判定不能)$/);
    }
  }
});

test('ホーム: 手動 stage 設定で「手動」バッジが出て、自動判定に戻すと消える', async ({ page }) => {
  await page.goto('/');
  const card = page.locator('.home-card', { hasText: 'sample-project' });
  await expect(card).toBeVisible({ timeout: 15_000 });

  await card.locator('.status-badge').click();
  await card.locator('.home-badge-menu').getByRole('menuitem', { name: 'テロップにする' }).click();
  await expect(card.locator('.home-card-manual')).toBeVisible();

  await card.locator('.status-badge').click();
  await card.locator('.home-badge-menu').getByRole('menuitem', { name: '自動判定に戻す' }).click();
  await expect(card.locator('.home-card-manual')).toHaveCount(0);
});
