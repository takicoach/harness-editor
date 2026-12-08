import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { removeTempProject } from './helpers';
import { aiTabShot, openNativeAi, restartFakeAi } from './aiTabHelpers';
import { createThumbnailProject } from './thumbnailHelpers';

// 偽のマイクに Mac の読み上げ音声（「選んだ字幕を大きくしてください」・3.5 秒）を流す。
// Chrome は音声ファイルを繰り返し流すので、録音は 3.5 秒より短くする。
// 文字化は e2e の SME_TRANSCRIBE_MOCK=1（遅延 8 秒）で固定文「ゆる素振り」になる。実際の whisper は Task 6 の通し確認で見る。
test.use({
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${resolve(import.meta.dirname, 'fixtures/voice-note-ja.wav')}`],
  },
});

/** 波形の絵が平らでないか（描かれた行の数）。黙っていれば 1〜3 行、声が入れば上下に広がる。 */
async function waveRows(page: Page): Promise<number> {
  return page.getByRole('img', { name: 'マイクの音の波形' }).evaluate((canvas: HTMLCanvasElement) => {
    const { width, height } = canvas, pixels = canvas.getContext('2d')!.getImageData(0, 0, width, height).data;
    let rows = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) if (pixels[(y * width + x) * 4 + 3]! > 0) { rows++; break; }
    }
    return rows;
  });
}

test('「声で入力」は最初は出ず、設定でオンにするとその場で AI の端末の上に出る', async ({ page }) => {
  const project = createThumbnailProject('e2e-ai-voice-setting');
  try {
    const term = await openNativeAi(page, project.id);
    await expect(term).toBeVisible();
    await expect(page.getByRole('button', { name: '声で入力' })).toHaveCount(0);
    await page.getByRole('button',{name:'その他',exact:true}).click();await page.getByRole('menuitem',{name:'設定',exact:true}).click();
    const settings = page.getByRole('dialog', { name: '設定' });
    await settings.getByRole('checkbox', { name: '声で入力（AI の端末・編集指示）' }).check();
    await settings.getByRole('button', { name: '閉じる' }).click();
    await expect(page.getByRole('button', { name: '声で入力' })).toBeEnabled();
  } finally {
    await page.goto('about:blank');
    removeTempProject(project.dir);
  }
});

for (const theme of ['light', 'dark'] as const) {
  test(`声で入力すると、文字にした文が AI の入力欄に貼られる（${theme}）`, async ({ page }) => {
    const project = createThumbnailProject(`e2e-ai-voice-${theme}`);
    try {
      await page.addInitScript(() => localStorage.setItem('sme-voice-note-enabled', '1'));
      await openNativeAi(page, project.id, theme);
      // 端末はサーバーで 1 本を使い回す。前の試験で貼った文が残らないよう起動し直す。
      const term = await restartFakeAi(page);
      await expect(term).not.toContainText('ゆる素振り');
      const mic = page.getByRole('button', { name: '声で入力' });
      await expect(mic).toBeEnabled();
      await mic.click();
      await expect(page.getByRole('button', { name: /録音を止める/ })).toBeVisible();
      // 偽のマイクは読み上げ音声を流すので、波形が上下に揺れる（平らな線ではない）。
      await expect.poll(() => waveRows(page), { timeout: 2000 }).toBeGreaterThan(6);
      await aiTabShot(page, `voice-recording-${theme}`);
      await page.waitForTimeout(1200);
      await page.getByRole('button', { name: /録音を止める/ }).click();
      await expect(page.getByRole('button', { name: '文字にしています…' })).toBeDisabled();
      await expect(page.getByRole('img', { name: 'マイクの音の波形' })).toHaveCount(0);
      await expect(mic).toBeEnabled({ timeout: 30_000 });
      await expect(term).toContainText('ゆる素振り');
      await aiTabShot(page, `voice-pasted-${theme}`);
    } finally {
      await page.goto('about:blank');
      removeTempProject(project.dir);
    }
  });
}
