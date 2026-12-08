import { test, expect, type Route } from '@playwright/test';
import { removeTempProject } from './helpers';
import {
  createNativeProject, expectAutoSaveOff, ffmpegSample, openNative, reloadNative, save, session, settled, storedDocument,
} from './nativeMediaContractHelpers';
import type { SequenceDocument } from '../src/core/sequence/model';

/**
 * 新しい編集画面（native）の「音声の補正」（案件全体の設定欄）の契約（2026-10-15）。
 * 旧画面の smoke.spec.ts:2382（ノイズ除去）・:2650（音量正規化）は旧プレイヤー待ちで永久に通らず退役した。
 * scripts/native-inspector-audit.ts の T29 が「失敗時に何も変わらない・別の素材を足して参照を切り替える・元に戻す一回で戻る」を見ている。
 * ここでは、その監査に無い「実行中と分かる」「保存・再読込の後も適用中と分かる」「原本へ戻すで戻る」を確かめる。
 * 補正は実 ffmpeg で行う（e2e の mock では新形式の補正結果が作られない。playwright.config.ts の注記）。
 */

/** 4 秒の映像＋はっきり聞こえる音（440Hz）。音量正規化の測定が無音で失敗しないよう、無音にしない。 */
const VIDEO = ffmpegSample('audio-fix.mp4', ['-f', 'lavfi', '-i', 'color=c=0x204060:size=320x180:rate=30',
  '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart']);

/** 原音（主音声）のクリップが今どの素材を指しているか。 */
function speechAssetId(document: SequenceDocument): string {
  const clip = document.clips.find(item => item.content.kind === 'audio' && item.content.role === 'speech');
  if (clip?.content.kind !== 'audio') throw new Error('原音のクリップがありません');
  return clip.content.assetId;
}

const CASES = [
  { kind: 'denoise', run: 'ノイズ除去を実行', working: 'ノイズを除去しています…', applied: 'ノイズ除去を適用しています。元の音声は残っています。' },
  { kind: 'normalize', run: '音量正規化を実行', working: '音量をそろえています…', applied: '音量正規化を適用しています。元の音声は残っています。' },
] as const;

for (const fix of CASES) {
  test(`「${fix.run}」を押すと実行中と分かり、保存・再読込後も適用中と分かり、「原本へ戻す」で元の音声に戻る`, async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await expectAutoSaveOff(page);
    const project = await createNativeProject(page, `native-audio-${fix.kind}`, VIDEO);
    try {
      await openNative(page, project.id);
      const before = (await session(page, project.id)).document;
      const source = speechAssetId(before);
      const section = page.locator('.native-audio-fix');
      const runButton = page.getByRole('button', { name: fix.run, exact: true });
      await expect(runButton).toBeEnabled();
      await expect(section.getByRole('status')).toHaveCount(0);

      // 補正はサーバーで実際に走らせ、その応答だけを画面へ返すのを止めておく（短い試料だと一瞬で終わり、実行中の表示を確かめられない）。
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      let answered = false, delivered!: () => void;
      const fulfilled = new Promise<void>(resolve => { delivered = resolve; });
      await page.route('**/api/audio-fix?*', async (route: Route) => {
        if (route.request().method() !== 'POST') return route.continue();
        const response = await route.fetch();
        answered = true;
        await held;
        await route.fulfill({ response });
        delivered();
      });
      await runButton.click();
      // 実行中: 進み具合が出て、補正の操作はどちらも押せない。
      await expect(page.getByRole('progressbar', { name: fix.working })).toBeVisible();
      await expect(page.getByRole('button', { name: 'ノイズ除去を実行', exact: true })).toBeDisabled();
      await expect(page.getByRole('button', { name: '音量正規化を実行', exact: true })).toBeDisabled();
      await expect.poll(() => answered, { timeout: 60_000, message: 'サーバーの補正が終わった' }).toBe(true);
      release();
      await fulfilled;
      await page.unroute('**/api/audio-fix?*');

      await expect(page.getByRole('progressbar', { name: fix.working })).toHaveCount(0, { timeout: 30_000 });
      await expect(section.getByRole('status')).toHaveText(fix.applied);
      const fixed = await settled(page, project.id);
      const fixedId = speechAssetId(fixed.document);
      expect(fixedId).not.toBe(source);
      expect(fixed.document.assets.find(asset => asset.id === fixedId)?.origin).toEqual({ kind: 'audio-fix', from: source, fix: fix.kind });
      expect(fixed.document.assets.some(asset => asset.id === source), '原本の素材は残る').toBe(true);

      // 保存して再読込しても、適用中と分かる。
      await save(page);
      expect(speechAssetId(storedDocument(project.dir))).toBe(fixedId);
      await reloadNative(page);
      await expect(section.getByRole('status')).toHaveText(fix.applied);
      await expect(page.getByRole('button', { name: fix.run, exact: true })).toBeDisabled();

      // 「原本へ戻す」で原音が元の素材を指し、適用中の表示が消えて、もう一度補正できる。
      await page.getByRole('button', { name: '原本へ戻す', exact: true }).click();
      await expect(section.getByRole('status')).toHaveCount(0);
      await expect.poll(async () => speechAssetId((await session(page, project.id)).document)).toBe(source);
      await expect(page.getByRole('button', { name: fix.run, exact: true })).toBeEnabled();
      await expect(page.getByRole('button', { name: '原本へ戻す', exact: true })).toHaveCount(0);
      await expect(page.locator('.native-save-state')).toHaveText('未保存の変更');
      expect(errors).toEqual([]);
    } finally {
      await page.goto('about:blank').catch(() => undefined);
      removeTempProject(project.dir);
    }
  });
}
