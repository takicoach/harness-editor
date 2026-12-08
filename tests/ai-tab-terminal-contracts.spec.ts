import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { removeTempProject } from './helpers';
import { aiTabShot, openNativeAi } from './aiTabHelpers';
import { createThumbnailProject } from './thumbnailHelpers';
import { TERMINAL_FONT_FAMILY, terminalOptions } from '../src/app/panels/claudeTerminalOptions';
import { terminalColorsFor } from '../src/shared/terminalColors';
import type { AiPresence } from '../src/shared/aiFocus';

/**
 * AI タブの端末の利用者向けの契約を、今の編集画面（native）で確かめる（2026-10-15）。
 * 旧画面の右ドックを開いていた ai-tool-switch・claude-terminal（176・214 行）・visual-audit-ai は退役した
 * （docs/reports/2026-10-15-legacy-player-spec-coverage.md §3 の【AI 領域】）。ここではそのうち、
 * 実ブラウザで誰も見ていなかった部分（切り替えの確認・断る・前の出力・Codex の案内、別の画面での切断表示と接続し直し、
 * 端末の文字幅・余白・地色）だけを書く。端末が起動して打った文字が届くこと自体は ai-tab-acceptance.spec.ts が見る。
 *
 * 端末（pty）と AI の主画面はサーバー全体で 1 つなので、このファイルは ai-tab-pty project（直列）で走る（名前が ai-tab-*）。
 * Codex へ切り替えたまま終えると、後の spec（「今動いているのは Claude」が前提）が Codex を拾う。前後で Claude に戻す。
 * 戻すのは切り替えの API（/api/pty/switch）で、前の出力（scrollback）も捨てられるので、各 test は空の端末から始まる。
 *
 * 端末の下端・右端の余白: 以前は .clt-term（padding 6px 8px・box-sizing:border-box）に xterm を直接開いていた。FitAddon は
 * 親の height・width（余白込み）から行数・桁数を出し、引くのは .xterm 自身の余白だけなので、最下行（入力の行・カーソル）が
 * 下端で切れていた（実測: 高さ 140px の枠に 10 行＝140px）。2026-10-15 に余白の内側の箱へ開くよう直し、下端と右端も検査する。
 */

test.beforeEach(async ({ request }) => { await switchToolByApi(request, 'claude'); });
test.afterEach(async ({ page, request }) => {
  // 一覧の差し替え（stubTwoToolsInstalled）は画面の定期の問い合わせを本物へ取り次ぐ。試験の終わりに取り次ぎの途中でページが閉じると、
  // route.fetch が「Target page, context or browser has been closed」で落ち、本文が通った試験まで失敗になる（負荷の高い時に実測）。
  // 外す時に、途中の取り次ぎのエラーは捨てる。
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await switchToolByApi(request, 'claude');
});

/** 別の画面からのツール切り替え（画面を開かずに API を直接叩く）。失敗を握り潰さない（後始末が効いた証拠にする）。 */
async function switchToolByApi(request: APIRequestContext, tool: 'claude' | 'codex' | 'antigravity'): Promise<void> {
  const response = await request.post('/api/pty/switch', { data: { tool, theme: 'light' } });
  expect(response.ok(), await response.text()).toBe(true);
}
async function presence(request: APIRequestContext): Promise<AiPresence> {
  const response = await request.get('/api/ai/presence');
  expect(response.ok()).toBe(true);
  return await response.json() as AiPresence;
}
/**
 * 使える AI の一覧（/api/ai/tools）で Claude と Codex を両方「導入済み・版も合格」にする。
 * 一覧はこの機械に codex が入っているか（which）で決まり、SME_CODEX_BIN は効かない。入っていない機械でも
 * 「2 つ使える」画面に届くよう、一覧の応答だけを差し替える。切り替え（/api/pty/switch）と起動は差し替えず、
 * playwright.config.ts の SME_CLAUDE_BIN・SME_CODEX_BIN が指す偽の AI を本当に起動する。page.goto より前に呼ぶ。
 */
async function stubTwoToolsInstalled(page: Page, ids: readonly string[] = ['claude', 'codex']): Promise<void> {
  await page.route('**/api/ai/tools*', async route => {
    const response = await route.fetch();
    const body = await response.json() as { tools: Array<{ id: string }> };
    await route.fulfill({ json: { ...body, tools: body.tools.map(tool => ids.includes(tool.id) ? { ...tool, installed: true, versionOk: true, status: 'ready' } : tool) } });
  });
}
/** 端末に打った文字が返ってくる（偽の AI は入力をそのまま返す。exit を含む文字は AI を終わらせるので使わない）。 */
async function typeAndSeeEcho(page: Page, text: string): Promise<void> {
  const term = page.getByTestId('claude-terminal');
  await term.click();
  await page.keyboard.type(text);
  await expect(term).toContainText(text, { timeout: 15_000 });
}
const toolRadio = (page: Page, name: 'Claude' | 'Codex' | 'Antigravity') => page.getByRole('radiogroup', { name: '使う AI' }).getByRole('radio', { name, exact: true });

test('AI を切り替える前に確認が出て、断ると元の AI のまま使い続けられる', async ({ page, request }) => {
  const project = createThumbnailProject('e2e-ai-switch-cancel');
  try {
    await stubTwoToolsInstalled(page);
    const term = await openNativeAi(page, project.id);
    await expect(toolRadio(page, 'Claude')).toHaveAttribute('aria-checked', 'true');
    await expect(toolRadio(page, 'Codex')).toBeEnabled();
    const switches: string[] = [];
    page.on('request', item => { if (item.url().includes('/api/pty/switch')) switches.push(item.url()); });
    const messages: string[] = [];
    page.once('dialog', dialog => { messages.push(dialog.message()); void dialog.dismiss(); });

    await toolRadio(page, 'Codex').click();
    await expect.poll(() => messages.length).toBe(1);
    expect(messages[0]).toContain('今の Claude を終了して Codex に切り替えますか');
    expect(messages[0]).toContain('実行中の編集は中断され');

    // 断ったので切り替えの要求そのものが出ていない。画面もサーバーも Claude のまま。
    await expect(toolRadio(page, 'Claude')).toHaveAttribute('aria-checked', 'true');
    await expect(toolRadio(page, 'Codex')).toHaveAttribute('aria-checked', 'false');
    expect(switches).toEqual([]);
    expect((await presence(request)).tool).toBe('claude');
    await typeAndSeeEcho(page, 'still-claude-mark');
    await expect(term).toContainText('FAKE-CLAUDE READY');
    await expect(term).not.toContainText('FAKE-CODEX');
  } finally { await page.goto('about:blank').catch(() => undefined); removeTempProject(project.dir); }
});

test('AI を切り替えると前の AI の出力が端末に残らず、Codex には日本語の案内が出る', async ({ page, request }) => {
  const project = createThumbnailProject('e2e-ai-switch-accept');
  try {
    await stubTwoToolsInstalled(page);
    const term = await openNativeAi(page, project.id);
    const codexNote = page.locator('.native-ai-panel .clt-note', { hasText: 'Codex が英語で確認を出します' });
    // 存在検査の前提: 切り替える前は Claude の出力と自分の入力が端末にあり、Codex の案内は無い。
    await typeAndSeeEcho(page, 'before-switch-mark');
    await expect(codexNote).toHaveCount(0);
    const messages: string[] = [];
    page.once('dialog', dialog => { messages.push(dialog.message()); void dialog.accept(); });

    await toolRadio(page, 'Codex').click();
    await expect(term).toContainText('FAKE-CODEX READY', { timeout: 15_000 });
    expect(messages).toHaveLength(1);
    await expect(toolRadio(page, 'Codex')).toHaveAttribute('aria-checked', 'true');
    await expect(toolRadio(page, 'Claude')).toHaveAttribute('aria-checked', 'false');
    await expect(term).not.toContainText('FAKE-CLAUDE');
    await expect(term).not.toContainText('before-switch-mark');
    await expect.poll(async () => (await presence(request)).tool).toBe('codex');
    await expect(codexNote).toBeVisible();
    await expect(codexNote).toContainText('Enter を押せば進めます');
    // 切り替えた先の AI に入力が届く。
    await typeAndSeeEcho(page, 'after-switch-mark');
  } finally { await page.goto('about:blank').catch(() => undefined); removeTempProject(project.dir); }
});

test('Antigravity に切り替えると、最初の依頼の案内が --prompt-interactive で届き、最初の短い返事の注意が出て、入力も届く', async ({ page, request }) => {
  const project = createThumbnailProject('e2e-ai-switch-agy');
  try {
    // 偽の agy（tests/fixtures/fake-agy.mjs・SME_AGY_BIN）を本当に起動する。本物の agy は起動しない。
    await stubTwoToolsInstalled(page, ['claude', 'codex', 'antigravity']);
    const term = await openNativeAi(page, project.id);
    const agyNote = page.locator('.native-ai-panel .clt-note-warn', { hasText: '1 回だけ短い返事' });
    // 存在検査の前提: 3 つ目のボタンがあり、切り替える前は Claude で、注意は無い。
    await expect(toolRadio(page, 'Antigravity')).toBeEnabled();
    await expect(toolRadio(page, 'Claude')).toHaveAttribute('aria-checked', 'true');
    await expect(agyNote).toHaveCount(0);
    await typeAndSeeEcho(page, 'before-agy-mark');
    const messages: string[] = [];
    page.once('dialog', dialog => { messages.push(dialog.message()); void dialog.accept(); });

    await toolRadio(page, 'Antigravity').click();
    await expect(term).toContainText('FAKE-AGY READY', { timeout: 15_000 });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('今の Claude を終了して Antigravity に切り替えますか');
    // 起動の引数は --prompt-interactive とその値だけ（依頼を位置引数に置かない）。
    await expect(term).toContainText('FAKE-AGY PROMPT-INTERACTIVE (0 other args)');
    await expect(toolRadio(page, 'Antigravity')).toHaveAttribute('aria-checked', 'true');
    await expect(toolRadio(page, 'Claude')).toHaveAttribute('aria-checked', 'false');
    await expect(term).not.toContainText('before-agy-mark');
    await expect.poll(async () => (await presence(request)).tool).toBe('antigravity');
    await expect(agyNote).toBeVisible();
    await typeAndSeeEcho(page, 'after-agy-mark');
    await aiTabShot(page, 'ai-tab-switch-antigravity');
  } finally { await page.goto('about:blank').catch(() => undefined); removeTempProject(project.dir); }
});

test('別の画面で AI を開くと元の画面に「切断された」と出て、「このタブで開き直す」で接続し直せる', async ({ page, context }) => {
  const first = createThumbnailProject('e2e-ai-takeover-a'), other = createThumbnailProject('e2e-ai-takeover-b');
  try {
    const term = await openNativeAi(page, first.id);
    await typeAndSeeEcho(page, 'first-tab-mark');
    const second = await context.newPage();
    await openNativeAi(second, other.id);
    const firstExit = page.locator('.native-ai-panel .clt-exit');
    await expect(firstExit).toContainText('別のタブでターミナルが開かれたため、このタブは切断されました。', { timeout: 15_000 });
    // 奪った側（2 つ目の画面）は使える。
    await typeAndSeeEcho(second, 'second-tab-mark');

    await firstExit.getByRole('button', { name: 'このタブで開き直す', exact: true }).click();
    await expect(firstExit).toHaveCount(0, { timeout: 15_000 });
    await expect(term).toContainText('FAKE-CLAUDE READY', { timeout: 15_000 });
    await typeAndSeeEcho(page, 'reclaimed-mark');
    // 今度は 2 つ目の画面が切断されたと分かる。
    await expect(second.locator('.native-ai-panel .clt-exit')).toContainText('別のタブでターミナルが開かれたため', { timeout: 15_000 });
    await second.close();
  } finally { await page.goto('about:blank').catch(() => undefined); removeTempProject(first.dir); removeTempProject(other.dir); }
});

test('別の画面で AI が切り替えられると「この接続は無効」と出て、開き直すと切り替え後の AI につながる', async ({ page, request }) => {
  const project = createThumbnailProject('e2e-ai-stale');
  try {
    await stubTwoToolsInstalled(page);
    const term = await openNativeAi(page, project.id);
    await expect(toolRadio(page, 'Claude')).toHaveAttribute('aria-checked', 'true');
    // この画面を書き込みの接続に保ったまま、別の画面からの切り替えを API で起こす（2 つ目の画面を開くと takeover の経路になる）。
    await switchToolByApi(request, 'codex');
    const exit = page.locator('.native-ai-panel .clt-exit');
    await expect(exit).toContainText('別のタブで AI ツールが切り替えられたため、この接続は無効になりました。', { timeout: 15_000 });
    // 原因の取り違えが無い（takeover の文言を出していない）。
    await expect(exit).not.toContainText('ターミナルが開かれた');

    await exit.getByRole('button', { name: 'このタブで開き直す', exact: true }).click();
    await expect(exit).toHaveCount(0, { timeout: 15_000 });
    await expect(term).toContainText('FAKE-CODEX READY', { timeout: 15_000 });
    await expect(toolRadio(page, 'Codex')).toHaveAttribute('aria-checked', 'true');
    await typeAndSeeEcho(page, 'after-stale-mark');
  } finally { await page.goto('about:blank').catch(() => undefined); removeTempProject(project.dir); }
});

const hexToRgb = (hex: string): number[] => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
/** 撮った PNG をページの canvas で読み、指定した点の RGB を返す（CSS px ＝ 画素。viewport の倍率は 1）。 */
async function samplePixels(page: Page, png: Buffer, points: Array<[number, number]>): Promise<number[][]> {
  return page.evaluate(async ({ data, points }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(image, 0, 0);
    return points.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3)));
  }, { data: png.toString('base64'), points });
}
/** 指定した範囲で、地色から大きく離れた（＝文字の）画素の数。 */
async function countInkedPixels(page: Page, png: Buffer, area: { x: number; y: number; width: number; height: number }, background: number[]): Promise<number> {
  return page.evaluate(async ({ data, area, background }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(area.x, area.y, area.width, area.height).data;
    let count = 0;
    for (let at = 0; at < pixels.length; at += 4) if (Math.max(...[0, 1, 2].map(i => Math.abs(pixels[at + i]! - background[i]!))) > 60) count += 1;
    return count;
  }, { data: png.toString('base64'), area, background });
}

for (const theme of ['light', 'dark'] as const) {
  test(`AI の端末は記号まで文字幅がそろい、文字が枠に密着せず、枠の地色が端末と同じ（${theme}）`, async ({ page }) => {
    const project = createThumbnailProject(`e2e-ai-term-look-${theme}`);
    try {
      // xterm が文字幅を測る時（OffscreenCanvas の measureText）のフォントを捕まえる＝アプリが実際に端末へ渡したフォント。
      await page.addInitScript(() => {
        const fonts: string[] = [];
        (window as Window & { __termFonts?: string[] }).__termFonts = fonts;
        const proto = OffscreenCanvasRenderingContext2D.prototype, original = proto.measureText;
        proto.measureText = function (this: OffscreenCanvasRenderingContext2D, text: string) { fonts.push(this.font); return original.call(this, text); };
      });
      const term = await openNativeAi(page, project.id, theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      // 存在検査: 端末が面積を持ち、xterm の描画面がある（空の箱を「崩れなし」と言わない）。
      const box = await term.boundingBox();
      expect(box, '端末に矩形が無い').not.toBeNull();
      expect(box!.width).toBeGreaterThan(200);
      expect(box!.height).toBeGreaterThan(100);
      await expect(term.locator('.xterm-screen')).toBeVisible();

      // 文字幅: 渡したフォントが TERMINAL_FONT_FAMILY で、英数字と罫線・記号の幅が同じ（フォールバックで桁がずれない）。
      const measured = await page.evaluate(() => {
        const font = (window as Window & { __termFonts?: string[] }).__termFonts?.at(-1);
        if (font === undefined) return null;
        const ctx = document.createElement('canvas').getContext('2d')!;
        ctx.font = font;
        return { font, widths: Object.fromEntries(['M', 'l', 'O', '0', '─', '│', '▶', '⚠', '╭'].map(c => [c, ctx.measureText(c).width])) };
      });
      expect(measured, 'xterm が OffscreenCanvas の measureText で文字幅を測っていない').not.toBeNull();
      // ブラウザは空白を含まないフォント名の引用符を落として返すので、引用符を除いて比べる。
      const unquote = (value: string) => value.replace(/"/g, '');
      expect(unquote(measured!.font)).toBe(unquote(`${terminalOptions(theme).fontSize}px ${TERMINAL_FONT_FAMILY}`));
      const widths = Object.values(measured!.widths);
      expect(Math.max(...widths) - Math.min(...widths), JSON.stringify(measured!.widths)).toBeLessThan(0.5);

      // 余白: 文字が枠の角丸に削られない余白が上下左右にある（最下行のカーソルが下端で切れない。ファイル冒頭の注を参照）。
      const frame = await term.evaluate(host => {
        const screen = host.querySelector('.xterm-screen')!.getBoundingClientRect(), outer = host.getBoundingClientRect();
        const dock = document.querySelector('.native-right-dock')!.getBoundingClientRect();
        return { padLeft: screen.left - outer.left, padTop: screen.top - outer.top, padBottom: outer.bottom - screen.bottom, padRight: outer.right - screen.right,
          screenHeight: screen.height, screenLeft: screen.left - outer.left, screenTop: screen.top - outer.top,
          screenWidth: screen.width, right: outer.right, dockRight: dock.right, hostBg: getComputedStyle(host).backgroundColor };
      });
      expect(frame.padLeft, '端末の文字が枠の左に密着している').toBeGreaterThanOrEqual(4);
      expect(frame.padTop, '端末の文字が枠の上に密着している').toBeGreaterThanOrEqual(4);
      // 存在検査: 行の描画面が 1 行より高い（高さ 0 の描画面なら下端の検査は空振りで通ってしまう）。
      expect(frame.screenHeight, '端末の描画面に行が無い').toBeGreaterThan(28);
      expect(frame.padBottom, `端末の最下行が枠の下端で ${-frame.padBottom}px 切れている`).toBeGreaterThanOrEqual(4);
      expect(frame.padRight, '端末の文字が枠の右に密着している').toBeGreaterThanOrEqual(4);
      expect(frame.right, '端末が右パネルの外へはみ出している').toBeLessThanOrEqual(frame.dockRight + 1);

      // 地色: 枠の余白と端末の空いた場所が、画面上で同じ端末の配色に塗られている（額縁が浮かない）。
      // xterm は版ごとに地色を塗る要素が変わる（6.0 は .xterm-viewport が黒のまま、上に重なる別の要素が塗る）ので、要素の色ではなく撮った画素で見る。
      const background = hexToRgb(terminalColorsFor(theme).background);
      expect(frame.hostBg, '枠の地色が端末の配色と違う').toBe(`rgb(${background.join(', ')})`);
      const shot = await term.screenshot({ animations: 'disabled' });
      const width = box!.width, height = box!.height, cellRow = 14;
      const [topPad, leftPad, emptyCell] = await samplePixels(page, shot, [
        [Math.round(width / 2), 2],
        [2, Math.round(height / 2)],
        // 5 行目の右寄り（偽の AI は 2 行しか出さないので空いている）。
        [Math.round(frame.screenLeft + frame.screenWidth * 0.7), Math.round(frame.screenTop + cellRow * 4 + cellRow / 2)],
      ]);
      for (const [name, pixel] of [['上の余白', topPad], ['左の余白', leftPad], ['端末の空いた場所', emptyCell]] as const) {
        expect(Math.max(...pixel!.map((value, index) => Math.abs(value - background[index]!))), `${name}の色 ${pixel!.join(',')}`).toBeLessThanOrEqual(3);
      }
      // 存在検査: 1 行目に文字が描かれている（地色だけの空の箱でも上の検査は通ってしまう）。
      const inked = await countInkedPixels(page, shot, { x: Math.round(frame.screenLeft), y: Math.round(frame.screenTop), width: 120, height: cellRow }, background);
      expect(inked, '端末の 1 行目に文字が描かれていない').toBeGreaterThan(20);

      // プレビュー・タイムラインと並べても横にはみ出さない（並ぶ側の主要素も実在を確かめる）。
      await expect(page.locator('.native-preview-stage')).toBeVisible();
      await expect(page.locator('.native-timeline-panel')).toBeVisible();
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(over, `AI タブ（${theme}）で横に ${over}px はみ出している`).toBeLessThanOrEqual(1);
      await aiTabShot(page, `terminal-look-${theme}`);
    } finally { await page.goto('about:blank').catch(() => undefined); removeTempProject(project.dir); }
  });
}
