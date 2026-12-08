import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { removeTempProject } from './helpers';
import { aiCli, aiTabShot, fakeAiHook, fakeAiPrompt, restartFakeAi } from './aiTabHelpers';
import { createThumbnailProject, openThumbnailMode, thumbnailCommand } from './thumbnailHelpers';

async function openAiColumn(page: Page) {
  await page.locator('.native-activity-bar').getByRole('button', { name: 'AI に頼む', exact: true }).click(); // 入口は右端の縦タブの AI だけ（O7）
  return restartFakeAi(page);
}

for (const theme of ['light', 'dark'] as const) {
  test(`欄から頼むと、AI の様子が分かるまで待ち、分かったら送信まで届いて作業中、確定で案が増えて完了（${theme}）`, async ({ page, request, baseURL }) => {
    const project = createThumbnailProject(`thumb-ai-${theme}`);
    try {
      await page.addInitScript(value => localStorage.setItem('sme-theme', value), theme);
      await openThumbnailMode(page, project.id);
      const terminal = await openAiColumn(page), cli = aiCli(baseURL!);
      const knobs = page.getByRole('complementary', { name: 'つまみ' });
      const panel = knobs.getByRole('region', { name: 'サムネを AI に頼む' });
      await knobs.getByRole('button', { name: 'サムネを AI に頼む' }).click();
      await knobs.getByRole('radio', { name: '新しい案を作る' }).check();
      await knobs.getByRole('textbox', { name: 'ひとこと' }).fill('飛距離の回');
      // 接続の表示が追い付くまで待つ（端末を開いた直後の試し打ちで使えるになると、ボタン名が「AI タブに入れる」になる）。
      await expect(knobs.getByRole('button', { name: 'AI タブに入れる' })).toBeVisible({ timeout: 15_000 });
      await aiTabShot(page, `t8-thumbnail-ai-form-${theme}`);
      await knobs.getByRole('button', { name: 'AI タブに入れる' }).click();
      // 偽の AI は自分から知らせを出さないので、状態が分からない間は届けずに待つ（設計 3.3。状態が分からない時に Enter を送らない）。
      await expect(panel.getByRole('status')).toContainText('待っています');
      await expect(panel.getByRole('status')).toContainText('AI の様子が分からない');
      await expect(terminal).not.toContainText(/サ\s*ム\s*ネ\s*:\s*新\s*し\s*い\s*案/);
      await aiTabShot(page, `t8-thumbnail-ai-pending-${theme}`);
      // 起動の知らせ（入力待ち）が届くと、番号の付いた文を貼って Enter まで送り、作業中になる（利用者の Enter は要らない）。
      await fakeAiHook(request, baseURL!, 'SessionStart', { source: 'startup' });
      await expect(terminal).toContainText(/サ\s*ム\s*ネ\s*:\s*新\s*し\s*い\s*案/);
      await expect(panel.getByRole('status')).toContainText('作業中');
      await aiTabShot(page, `t8-thumbnail-ai-working-${theme}`);
      const latest = await (await request.get(`/api/ai/thumbnail-requests?id=${project.id}`)).json();
      const read = (await cli.call('thumbnail read', { projectId: project.id, requestId: latest.request.requestId })).json;
      const applied = (await cli.call('thumbnail apply', { projectId: project.id, requestId: latest.request.requestId, operationId: 'e2e-1', baseRevision: read.document.revision,
        ops: [{ type: 'add-layer', pageId: 'new', layer: { id: 'ai-t1', content: { kind: 'text', text: '飛ぶ' } } }] })).json;
      expect(applied.status).toBe('saved');
      await expect(page.getByRole('list', { name: '案' }).getByRole('listitem')).toHaveCount(2);
      await expect(panel.getByRole('status')).toContainText('完了');
      await aiTabShot(page, `t8-thumbnail-ai-done-${theme}`);
    } finally { await page.goto('about:blank'); removeTempProject(project.dir); }
  });
}

for (const theme of ['light', 'dark'] as const) test(`案が 3 つで新しい案は、入れ替える案を選ぶまで貼れない（${theme}）`, async ({ page, request }) => {
  const project = createThumbnailProject(`thumb-ai-full-${theme}`);
  try {
    await page.addInitScript(value => localStorage.setItem('sme-theme', value), theme);
    await openThumbnailMode(page, project.id);
    await thumbnailCommand(request, project.id, { type: 'add-page', pageId: 'page-b', name: '案B' });
    await thumbnailCommand(request, project.id, { type: 'add-page', pageId: 'page-c', name: '案C' });
    await openAiColumn(page);
    const knobs = page.getByRole('complementary', { name: 'つまみ' });
    await knobs.getByRole('button', { name: 'サムネを AI に頼む' }).click();
    await knobs.getByRole('radio', { name: '新しい案を作る' }).check();
    await expect(knobs.getByRole('combobox', { name: '入れ替える案' })).toBeVisible();
    await expect(knobs.getByRole('button', { name: /^AI タブ(に入れる|を開く)$/ })).toBeDisabled();
    await aiTabShot(page, `t8-thumbnail-ai-replace-needed-${theme}`);
    await knobs.getByRole('combobox', { name: '入れ替える案' }).selectOption({ label: '案C' });
    await expect(knobs.getByRole('button', { name: 'AI タブに入れる' })).toBeEnabled({ timeout: 15_000 });
  } finally { await page.goto('about:blank'); removeTempProject(project.dir); }
});

test('選んでいる案を直す依頼は、その案の名前で AI に届く', async ({ page, request, baseURL }) => {
  const project = createThumbnailProject('thumb-ai-edit');
  try {
    await openThumbnailMode(page, project.id);
    const terminal = await openAiColumn(page);
    await fakeAiHook(request, baseURL!, 'SessionStart', { source: 'startup' });
    const knobs = page.getByRole('complementary', { name: 'つまみ' });
    await knobs.getByRole('button', { name: 'サムネを AI に頼む' }).click();
    await knobs.getByRole('radio', { name: /選んでいる案を直す/ }).check();
    await expect(knobs.getByRole('button', { name: 'AI タブに入れる' })).toBeEnabled({ timeout: 15_000 });
    await knobs.getByRole('button', { name: 'AI タブに入れる' }).click();
    await expect(terminal).toContainText(/案\s*A\s*を\s*直\s*し\s*て/);
    await expect(knobs.getByRole('region', { name: 'サムネを AI に頼む' }).getByRole('status')).toContainText('作業中');
  } finally { await page.goto('about:blank'); removeTempProject(project.dir); }
});

test('端末に直接頼んだ依頼（thumbnail begin）も、ボタンを押さなくても欄の状態に出て、確定で完了になる', async ({ page, request, baseURL }) => {
  const project = createThumbnailProject('thumb-ai-direct');
  try {
    await openThumbnailMode(page, project.id);
    const terminal = await openAiColumn(page), cli = aiCli(baseURL!);
    const panel = page.getByRole('complementary', { name: 'つまみ' }).getByRole('region', { name: 'サムネを AI に頼む' });
    await expect(panel.getByRole('status')).toHaveCount(0);
    // 利用者が端末に直接打って頼む。本物の Claude では送信のフックが依頼の番号を作って AI に渡す（偽の AI の代わりに試験が送る）。
    await terminal.click(); await page.keyboard.type('サムネの新しい案を作って'); await page.keyboard.press('Enter');
    const asked = await fakeAiPrompt(request, baseURL!);
    const begun = await cli.call('thumbnail begin', { projectId: project.id, kind: 'new' }, asked);
    expect(begun.isError).toBe(false);
    await expect(panel.getByRole('status')).toContainText('作業中', { timeout: 15_000 });
    await aiTabShot(page, 't8-thumbnail-ai-direct-working-light');
    const read = (await cli.call('thumbnail read', { projectId: project.id, requestId: begun.json.requestId })).json;
    const applied = (await cli.call('thumbnail apply', { projectId: project.id, requestId: begun.json.requestId, operationId: 'e2e-direct-1', baseRevision: read.document.revision,
      ops: [{ type: 'add-layer', pageId: 'new', layer: { id: 'ai-t1', content: { kind: 'text', text: '飛ぶ' } } }] })).json;
    expect(applied.status).toBe('saved');
    await expect(panel.getByRole('status')).toContainText('完了', { timeout: 15_000 });
    await aiTabShot(page, 't8-thumbnail-ai-direct-done-light');
  } finally { await page.goto('about:blank'); removeTempProject(project.dir); }
});

test('つまみを畳むと、依頼が無い間は札を出さず、動いている依頼だけを札で知らせる。押すとつまみが開いて欄が出る', async ({ page, request, baseURL }) => {
  const project = createThumbnailProject('thumb-ai-collapsed');
  try {
    await openThumbnailMode(page, project.id);
    const terminal = await openAiColumn(page), cli = aiCli(baseURL!);
    const knobs = page.getByRole('complementary', { name: 'つまみ' });
    await knobs.getByRole('button', { name: 'つまみを畳む' }).click();
    // 入口は右端の縦タブの AI だけ（O7）。畳んだ列の札は依頼が進行中・失敗の時だけ出る。
    const shortcut = knobs.getByRole('button', { name: /^サムネの AI 依頼/ });
    await expect(shortcut).toHaveCount(0);
    // 畳んだまま端末から直接頼むと、照会が止まらず札に状態が出る。
    await terminal.click(); await page.keyboard.type('サムネの新しい案を作って'); await page.keyboard.press('Enter');
    const begun = await cli.call('thumbnail begin', { projectId: project.id, kind: 'new' }, await fakeAiPrompt(request, baseURL!));
    expect(begun.isError).toBe(false);
    await expect(shortcut).toHaveAttribute('aria-label', /作業中/, { timeout: 15_000 });
    await expect(shortcut).toHaveAttribute('data-state', 'working');
    const box = await shortcut.boundingBox(), column = await knobs.boundingBox();
    expect(box && column && box.x >= column.x && box.x + box.width <= column.x + column.width).toBe(true);
    await aiTabShot(page, 't8-thumbnail-ai-collapsed-light');
    await shortcut.click();
    await expect(knobs.getByRole('button', { name: 'つまみを畳む' })).toBeVisible();
    await expect(knobs.getByRole('region', { name: 'サムネを AI に頼む' }).getByRole('textbox', { name: 'ひとこと' })).toBeVisible();
    await expect(knobs.getByRole('region', { name: 'サムネを AI に頼む' }).getByRole('status')).toContainText('作業中');
  } finally { await page.goto('about:blank'); removeTempProject(project.dir); }
});

test('参考画像を欄から入れると枚数が出て、偽の AI が調べると「競合を調べています」になり、分析を保存できる', async ({ page, request, baseURL }) => {
  const project = createThumbnailProject('thumb-ai-refs'), stamp = Date.now(), made: string[] = [];
  try {
    await openThumbnailMode(page, project.id);
    await openAiColumn(page);
    const cli = aiCli(baseURL!);
    const knobs = page.getByRole('complementary', { name: 'つまみ' }), panel = knobs.getByRole('region', { name: 'サムネを AI に頼む' });
    await knobs.getByRole('button', { name: 'サムネを AI に頼む' }).click();
    const before = await (await request.get(`/api/ai/thumbnail-references?id=${project.id}`)).json();
    await expect(panel.getByText(`横型の保存先: ${before.count} 枚`, { exact: false })).toBeVisible();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    await panel.getByLabel('参考画像を選ぶ').setInputFiles({ name: `競合-${stamp}.png`, mimeType: 'image/png', buffer: png });
    await expect(panel.getByText('1 枚入れました')).toBeVisible();
    await expect(panel.getByText(`横型の保存先: ${before.count + 1} 枚`, { exact: false })).toBeVisible();
    await panel.getByLabel('参考画像を選ぶ').setInputFiles({ name: `偽物-${stamp}.png`, mimeType: 'image/png', buffer: Buffer.from('<svg/>') });
    await expect(panel.getByText(`偽物-${stamp}.png: 画像（JPEG・PNG・WebP）だけ入れられます`)).toBeVisible();
    // 端末に直接頼んだ依頼（送信のフックの代わりに試験が依頼の番号を作る。今の画面はこの案件のサムネ）。
    const begun = (await cli.call('thumbnail begin', { projectId: project.id, kind: 'new' }, await fakeAiPrompt(request, baseURL!))).json;
    const research = (await cli.call('thumbnail research', { projectId: project.id, requestId: begun.requestId })).json;
    expect(research.images.some((image: { name: string }) => image.name === `競合-${stamp}.png`)).toBe(true);
    await expect(panel.getByRole('status')).toContainText('競合を調べています（AI タブで質問していることがあります）');
    const saved = (await cli.call('thumbnail research-save', { projectId: project.id, requestId: begun.requestId, theme: `e2e-${stamp}`, analysis: '## 型 1\n人物は右' })).json;
    made.push(saved.path);
    const read = (await cli.call('thumbnail read', { projectId: project.id, requestId: begun.requestId })).json;
    expect(read.references.analyses.some((item: { path: string }) => item.path === saved.path)).toBe(true);
  } finally {
    await page.goto('about:blank');
    for (const file of made) rmSync(file, { force: true });
    rmSync(join(dirname(project.dir), '.harness', 'thumbnail-references', '横型', `競合-${stamp}.png`), { force: true });
    removeTempProject(project.dir);
  }
});
