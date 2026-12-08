import { test, expect } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTempProject, removeTempProject } from './helpers';

/**
 * 旧形式の案件を新しい編集画面へ移す時、読めない画像が 1 枚あっても移行を止めない。
 * - 読めない画像は外して移行を続け、外したファイル名を通知の一覧で見せる。
 * - 元の旧形式のファイル（画像そのものと旧案件のデータ）は消さず、書き換えない。
 * sample-project の public/images/sample.png は 16 バイトの文字列（stub-image-file）で、insertImageData.ts から参照されている。
 * 以前はこれで移行全体が「画像を読み取れません」で止まり、どのファイルかも分からなかった。
 */
test('読めない画像は外して移行を続け、外したファイル名を知らせ、元のファイルは残す', async ({ page }) => {
  test.setTimeout(120_000);
  const project = createTempProject('native-legacy-migrate');
  // sample-project の cutData と DURATION_FRAMES は 12000 フレーム分あるが、同梱の main.mp4 は 1 秒（60 フレーム）しかない。
  // 移行は区間が素材の終端を越えると止まる（正しい検査）ので、この一時コピーだけ長さを素材に合わせる。
  writeFileSync(join(project.dir, 'src', 'cutData.ts'), 'export const cutData = [{ id: 1, originalStart: 0, originalEnd: 60, playbackStart: 0, playbackEnd: 60 }];\n');
  const config = join(project.dir, 'src', 'videoConfig.ts');
  writeFileSync(config, readFileSync(config, 'utf8').replace('DURATION_FRAMES = 12000', 'DURATION_FRAMES = 60'));
  const stub = join(project.dir, 'public', 'images', 'sample.png'), data = join(project.dir, 'src', 'InsertImage', 'insertImageData.ts');
  const before = { stub: readFileSync(stub), data: readFileSync(data) };
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(`/?project=${encodeURIComponent(project.id)}`);
    await page.getByRole('button', { name: '編集を始める', exact: true }).click();
    // 移行は止まらずに編集画面が開く。
    await expect(page.getByRole('button', { name: '再生', exact: true })).toBeVisible({ timeout: 60_000 });
    // 外した画像を、通知の一覧を開いて見せる（どのファイルかが分かる）。
    const panel = page.getByRole('dialog', { name: '通知・エラー履歴' });
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('images/sample.png');
    await expect(panel).toContainText('外して移行しました');
    // 移行した文書には、その画像の表示が無い。保存は済んでいる。
    const saved = JSON.parse(readFileSync(join(project.dir, '.harness', 'project.v2.json'), 'utf8')).document;
    expect(saved.rendering?.staticFiles?.['images/sample.png']).toBeUndefined();
    // 元の旧形式のファイルは消さず、書き換えない。
    expect(readFileSync(stub)).toEqual(before.stub);
    expect(readFileSync(data)).toEqual(before.data);
    expect(errors).toEqual([]);
  } finally {
    await page.goto('about:blank');
    removeTempProject(project.dir);
  }
});
