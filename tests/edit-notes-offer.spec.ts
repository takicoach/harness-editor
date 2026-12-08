// 指示の欄の有料版の案内（0.9.0）を、実際の描画で確かめる。単体（jsdom）では並びと重なりが分からないので、低い欄を作って見る。
// 案内は一覧の送りの外（欄の下端）に別の高さで置く。上の操作欄・入力欄・一覧の最後の行と重ならず、キーボードとスクロールで届くこと。
import { expect, test, type Locator, type Page } from '@playwright/test';
import { join } from 'node:path';
import { NOTES_PAID_OFFER_TEXT } from '../src/shared/paidOffer';
import { removeTempProject } from './helpers';
import { createNativeProject, disposeSamples, makeSampleDir, makeVideo, openNative, session } from './native-edit-helpers';

type Box = { x: number; y: number; width: number; height: number };
const boxOf = async (locator: Locator): Promise<Box> => {
  const box = await locator.boundingBox();
  expect(box, 'boundingBox が取れない（見えていない）').not.toBeNull();
  return box!;
};
const overlapY = (a: Box, b: Box) => Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
/** 要素の中心を押した時に当たるのがその要素（か子孫）か。重なった別の要素が前にあれば false。 */
const hitsItself = (locator: Locator) => locator.evaluate(node => {
  const rect = node.getBoundingClientRect();
  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  return !!hit && (hit === node || node.contains(hit));
});

/** 無料版・案内の設定が入（SME_TUTORIAL の既定どおり）・チュートリアルは済みとして開く（案内の判定が取れる状態）。 */
async function asFreeEdition(page: Page): Promise<void> {
  await page.addInitScript(() => localStorage.setItem('harness-native-tutorial-done', 'e2e'));
  await page.route('**/api/config', async route => {
    const reply = await route.fetch();
    await route.fulfill({ response: reply, json: { ...await reply.json(), edition: 'free', tutorialEnabled: true } });
  });
}

for (const height of [620, 460]) {
  test(`高さ ${height}px の窓でも、指示の欄の案内は上の操作欄・入力欄・最後の行と重ならず、キーボードとスクロールで届く`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height });
    await asFreeEdition(page);
    const samples = makeSampleDir();
    const project = await createNativeProject(page, `edit-notes-offer-${height}-tmp`, makeVideo(join(samples, 'main.mp4')));
    try {
      const initial = await session(page, project.id);
      // 欄の高さを超える数の指示（一覧が送りになる）
      const commands = Array.from({ length: 24 }, (_, i) => ({ type: 'add-edit-note', text: `指示 ${i + 1}`, frame: 3 + i * 6, at: `2026-01-01T00:00:${String(i).padStart(2, '0')}.000Z` }));
      const seeded = await page.request.post(`/api/sequence/command?id=${project.id}`, { data: {
        sessionId: initial.sessionId, expectedRevision: initial.document.revision, executionId: `edit-notes-offer-${height}`, command: { type: 'batch', commands },
      } });
      expect(seeded.ok(), await seeded.text()).toBe(true);
      await openNative(page, project.id);
      const tab = page.getByRole('tablist', { name: '右パネル' }).getByRole('tab', { name: /^指示/ });
      if (await tab.getAttribute('aria-selected') !== 'true') await tab.click();

      const host = page.locator('#native-panel-notes');
      const band = host.getByRole('note');
      await expect(band).toContainText(NOTES_PAID_OFFER_TEXT);
      const scroller = host.locator('.native-edit-notes');
      const dock = host.locator('.native-edit-notes-dock');
      const add = host.getByRole('button', { name: '● いま止めた位置に指示（N）' });
      const send = host.getByRole('button', { name: /AI にまとめて依頼/ });

      // 1. 案内は欄の中・一覧の送りの下。上の操作欄と重ならず、操作欄のボタンは前に何も被っていない
      const [hostBox, bandBox, scrollerBox, dockBox] = await Promise.all([boxOf(host), boxOf(band), boxOf(scroller), boxOf(dock)]);
      expect(bandBox.y + bandBox.height).toBeLessThanOrEqual(hostBox.y + hostBox.height + 1);
      expect(scrollerBox.y + scrollerBox.height).toBeLessThanOrEqual(bandBox.y + 1);
      expect(overlapY(dockBox, bandBox)).toBeLessThanOrEqual(0);
      expect(await hitsItself(add)).toBe(true);
      expect(await hitsItself(send)).toBe(true);
      // 一覧は欄に入りきらず送りになっている（試験の前提。送りが無いと重なりの確かめにならない）
      expect(await scroller.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);

      // 2. スクロールで一覧の最後まで届き、最後の行の操作が案内に隠れない
      // ホイールの命令は送りの反映を待たない。送った後に位置が進むまで待ち、末尾に届くまで繰り返す（遅い環境で即時の判定が偽の失敗にならないように）。
      await scroller.hover();
      const position = () => scroller.evaluate(node => ({ top: node.scrollTop, end: node.scrollTop + node.clientHeight >= node.scrollHeight - 1 }));
      for (let i = 0; i < 40 && !(await position()).end; i++) {
        const before = (await position()).top;
        await page.mouse.wheel(0, 400);
        await expect.poll(async () => { const now = await position(); return now.end || now.top > before; }, { timeout: 5_000, message: 'ホイールで送りの位置が進まない' }).toBe(true);
      }
      await expect.poll(async () => (await position()).end, { timeout: 5_000, message: '一覧の末尾に届かない' }).toBe(true);
      const lastRemove = host.getByRole('list', { name: '指示の一覧' }).getByRole('listitem').last().getByRole('button', { name: '削除', exact: true });
      await expect(lastRemove).toBeInViewport();
      expect(overlapY(await boxOf(lastRemove), await boxOf(band))).toBeLessThanOrEqual(0);
      expect(await hitsItself(lastRemove)).toBe(true);

      // 3. キーボード: 最後の行の後ろから Tab で案内のリンク → 閉じるへ進み、Enter で閉じられる
      await lastRemove.focus();
      const link = band.getByRole('link', { name: 'くわしく見る' });
      const close = band.getByRole('button', { name: '有料プラグインの案内を閉じる' });
      let reached = false;
      for (let i = 0; i < 6 && !reached; i++) { await page.keyboard.press('Tab'); reached = await link.evaluate(node => node === document.activeElement); }
      expect(reached, 'Tab で案内のリンクに届かない').toBe(true);
      await page.keyboard.press('Tab');
      await expect(close).toBeFocused();

      // 4. 上へ戻して入力欄を開いても、入力欄は案内と重ならず前に出ている（閉じる前に確かめる）
      await scroller.evaluate(node => { node.scrollTop = 0; });
      await add.click();
      const input = host.getByRole('textbox', { name: /^指示（/ });
      await expect(input).toBeFocused();
      expect(overlapY(await boxOf(input), await boxOf(band))).toBeLessThanOrEqual(0);
      expect(await hitsItself(input)).toBe(true);
      await input.press('Escape');

      await close.focus();
      await page.keyboard.press('Enter');
      await expect(band).toHaveCount(0);
      // 閉じた後は一覧の送りが欄の下端まで伸びる
      const after = await boxOf(scroller);
      expect(Math.abs(after.y + after.height - (hostBox.y + hostBox.height))).toBeLessThanOrEqual(2);
    } finally {
      removeTempProject(project.dir);
      disposeSamples(samples);
    }
  });
}
