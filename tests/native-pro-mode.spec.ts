import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTempProject, removeTempProject } from './helpers';
import { shotDir } from './shotDir';
import { resolveFfmpegBin } from '../src/server/resolveFfmpeg';

/**
 * 編集タブ（旧称プロモード）。0.9.0 から既定で出す（記録が無い人・0.9.0 より前の pro:false の人も出す）。記録の無い案件は仕上げで開く。
 * 初めて編集タブを開くと案内の帯が出る。設定の「編集タブを出す」で明示して切った時だけ隠れ、再読み込みしても隠れたまま。
 * playwright.config の保存状態とは別に、この試験は最初の 1 回だけ記録を消して既定から始める。元に戻すは次に戻す操作の名前を添える。
 */
const DEMO_CLIP = join(import.meta.dirname, '../scripts/guide-assets/demo-golf.mp4');
let project: { id: string; dir: string };
test.use({ viewport: { width: 1280, height: 800 } });
test.beforeEach(async ({ page }) => {
  project = createTempProject('native-pro-mode-tmp');
  cpSync(DEMO_CLIP, join(project.dir, 'public/main.mp4'));
  const ffmpeg = resolveFfmpegBin();
  if (!ffmpeg.ok) throw new Error(ffmpeg.message);
  execFileSync(ffmpeg.bin, ['-hide_banner', '-loglevel', 'error', '-y', '-ss', '1',
    '-i', join(project.dir, 'public/main.mp4'), '-frames:v', '1', '-vf', 'scale=360:-1', join(project.dir, 'public/images/sample.png')]);
  rmSync(join(project.dir, 'cut-baseline.json'), { force: true });
  writeFileSync(join(project.dir, 'project-config.json'), JSON.stringify({ format: 'short', resolution: { width: 1080, height: 1920 }, fps: 60, durationFrames: 1200, sourceVideo: 'main.mp4' }));
  const config = join(project.dir, 'src/videoConfig.ts');
  writeFileSync(config, readFileSync(config, 'utf8').replace('DURATION_FRAMES = 12000', 'DURATION_FRAMES = 1200'));
  writeFileSync(join(project.dir, 'src/cutData.ts'), 'export const cutData = [{id:1,originalStart:0,originalEnd:1200,playbackStart:0,playbackEnd:1200}];');
  await page.addInitScript(() => {
    if (sessionStorage.getItem('pro-mode-spec-reset')) return;
    sessionStorage.setItem('pro-mode-spec-reset', '1');
    localStorage.removeItem('sme-edit-style-v1');
    localStorage.removeItem('sme-pro-mode-intro-v1');
  });
});
test.afterEach(async ({ page }) => { await page.close(); removeTempProject(project.dir); });

async function open(page: Page): Promise<void> {
  await page.goto(`/?project=${project.id}`);
  const migrate = page.getByRole('button', { name: '編集を始める', exact: true });
  await expect(migrate.or(page.locator('.native-timeline-panel'))).toBeVisible({ timeout: 30000 });
  if (await migrate.isVisible()) await migrate.click();
  await expect(page.locator('.native-timeline-panel')).toBeVisible({ timeout: 30000 });
}
const modes = (page: Page) => page.getByRole('navigation', { name: 'ワークスペース' });

test('既定で編集タブが出て案内が出る。設定で明示して切ると仕上げへ戻り、読み込み直しても隠れたまま', async ({ page }) => {
  const shots = shotDir('native-pro-mode');
  await open(page);
  await expect(modes(page).getByRole('button', { name: '仕上げ', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(modes(page).getByRole('button', { name: '編集', exact: true })).toHaveCount(1);
  await page.screenshot({ path: join(shots, 'edit-tab-default-finish.png'), animations: 'disabled' });

  await modes(page).getByRole('button', { name: '編集', exact: true }).click();
  await expect(modes(page).getByRole('button', { name: '編集', exact: true })).toHaveAttribute('aria-current', 'page');
  const intro = page.getByRole('region', { name: '編集タブの案内' });
  await expect(intro).toBeVisible();
  await expect(page.locator('main.native-workspace')).toHaveAttribute('data-panel-layout', 'track');
  await page.screenshot({ path: join(shots, 'edit-tab-intro.png'), animations: 'disabled' });
  await intro.getByRole('button', { name: '案内を閉じる' }).click();
  await expect(intro).toHaveCount(0);

  await page.getByRole('button',{name:'その他',exact:true}).click();await page.getByRole('menuitem',{name:'設定',exact:true}).click();
  const settings = page.getByRole('dialog', { name: '設定', exact: true });
  const shown = settings.getByRole('checkbox', { name: '編集タブを出す', exact: true });
  await expect(shown).toBeChecked();
  await expect(settings.getByRole('checkbox', { name: 'プロモード', exact: true })).toHaveCount(0);
  await settings.getByText('編集タブを出す', { exact: true }).last().scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(shots, 'settings-edit-tab-on.png'), animations: 'disabled' });
  await shown.click({ force: true });
  await expect(shown).not.toBeChecked();
  await settings.getByRole('button', { name: '閉じる', exact: true }).click();
  await expect(modes(page).getByRole('button', { name: '仕上げ', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(modes(page).getByRole('button', { name: '編集', exact: true })).toHaveCount(0);
  expect(JSON.parse(await page.evaluate(() => localStorage.getItem('sme-edit-style-v1') ?? '{}')).editTab).toEqual({ v: 1, shown: false, by: 'user' });

  await page.reload();
  await expect(page.locator('.native-timeline-panel')).toBeVisible({ timeout: 30000 });
  await expect(modes(page).getByRole('button', { name: '編集', exact: true })).toHaveCount(0);
});

test('0.9.0 より前の pro:false（Harness の配置）の人にも編集タブが出る', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('sme-edit-style-v1', '{"v":1,"style":"harness","pro":false}'); });
  await open(page);
  await expect(modes(page).getByRole('button', { name: '編集', exact: true })).toHaveCount(1);
});

test('元に戻すボタンは、次に戻す操作の名前をツールチップに添える', async ({ page }) => {
  await open(page);
  const undo = page.getByRole('button', { name: '元に戻す', exact: true });
  await expect(undo).toHaveAttribute('title', '元に戻す（⌘/Ctrl Z）');
  await page.locator('[data-tutorial="add-telop"]').first().click();
  await expect(undo).toBeEnabled();
  await undo.hover();
  await expect(undo).toHaveAttribute('title', /^元に戻す: .+（⌘\/Ctrl Z）$/);
});
