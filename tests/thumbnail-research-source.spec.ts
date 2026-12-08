import { expect, test, type Page } from '@playwright/test';
import { removeTempProject } from './helpers';
import { aiCli, fakeAiPrompt, restartFakeAi } from './aiTabHelpers';
import { createThumbnailProject, openThumbnailMode } from './thumbnailHelpers';

// 調べ物の提供元の設定と、つながらない時に置き場の画像だけで続けることの e2e。
// 提供元の名前は試験に書かない（id・label は API の一覧 /api/research-sources から取る）。公開版のように提供元が 0 個なら飛ばす。
// つなぎ先は必ずつながらない 127.0.0.1:9（外へは出ない）。合言葉は k- で始まるわざとの値。
const SECRET = 'k-e2e-secret';
const DEAD_URL = 'https://127.0.0.1:9/mcp/sse';

async function openAiColumn(page: Page) {
  await page.locator('.native-activity-bar').getByRole('button', { name: 'AI に頼む', exact: true }).click(); // 入口は右端の縦タブの AI だけ（O7）
  return restartFakeAi(page);
}

test('提供元の設定を保存しても合言葉は返らず、つながらない時も置き場の画像だけで調べ続ける', async ({ page, request, baseURL }) => {
  const listed = await (await request.get('/api/research-sources')).json() as { sources: Array<{ id: string; label: string }> };
  test.skip(listed.sources.length === 0, '調べ物の提供元が無い配布物（公開版の形）');
  const { id, label } = listed.sources[0]!, api = `/api/research-sources/${id}`;
  // 既に動いている編集サーバー（:2109 など）を拾うと、隔離の環境変数が効かず、利用者の本物の接続先と合言葉を上書きして最後に消してしまう。
  // 設定が空でなければ何も書かずに飛ばす（空から始めれば、後片付けで消すことが元の状態に戻すことになる）。
  const before = await (await request.get(`${api}/status`)).json() as { url: string | null; keySaved: boolean; ownChannel: unknown };
  test.skip(before.url !== null || before.keySaved || before.ownChannel !== null, '提供元の設定が空ではない（利用者の本物の設定を壊さないため飛ばす。隔離した編集サーバーで流す）');
  const project = createThumbnailProject('thumb-research-source');
  try {
    await openThumbnailMode(page, project.id);

    // 設定: URL と合言葉を入れて保存すると「保存済み」になる。合言葉は API の返事にも画面にも出ない。
    await page.getByRole('button',{name:'その他',exact:true}).click();await page.getByRole('menuitem',{name:'設定',exact:true}).click();
    const dialog = page.getByRole('dialog', { name: '設定' });
    const section = dialog.locator('section').filter({ has: page.getByRole('heading', { name: label, exact: true }) });
    await expect(section).toBeVisible();
    await section.locator('input[type=url]').fill(DEAD_URL);
    await section.locator('input[type=password]').fill(SECRET);
    await section.getByRole('button', { name: '保存', exact: true }).click();
    await expect(section).toContainText('保存済み');
    await expect(section.locator('input[type=password]')).toHaveValue('');
    const status = await request.get(`${api}/status`);
    expect(status.ok()).toBe(true);
    const statusText = await status.text();
    expect(statusText).not.toContain(SECRET);
    expect(JSON.parse(statusText)).toMatchObject({ keySaved: true, url: DEAD_URL });
    expect(await page.content()).not.toContain(SECRET);
    await dialog.getByRole('button', { name: '閉じる' }).click();
    await expect(dialog).toHaveCount(0);

    // 競合調べ: つながらない（unreachable）。止まらず置き場の画像だけで返り、合言葉は返事に出ない。欄は「競合を調べています」。
    await openAiColumn(page);
    const cli = aiCli(baseURL!);
    const knobs = page.getByRole('complementary', { name: 'つまみ' }), panel = knobs.getByRole('region', { name: 'サムネを AI に頼む' });
    await knobs.getByRole('button', { name: 'サムネを AI に頼む' }).click();
    // 端末に直接頼んだ依頼（送信のフックの代わりに試験が依頼の番号を作る。今の画面はこの案件のサムネ）。
    const begun = await cli.call('thumbnail begin', { projectId: project.id, kind: 'new' }, await fakeAiPrompt(request, baseURL!));
    expect(begun.isError).toBe(false);
    const unreachable = await cli.call('thumbnail research', { projectId: project.id, requestId: begun.json.requestId });
    expect(unreachable.isError).toBe(false);
    expect(unreachable.json.youtube).toMatchObject({ used: false, reason: 'unreachable' });
    expect(unreachable.json.images.every((image: { source: string }) => image.source === 'user')).toBe(true);
    // 置き場が空なら、止まらずに置き場の案内を返す。
    if (unreachable.json.images.length === 0) expect(unreachable.json.message).toContain('参考の画像がありません');
    expect(JSON.stringify(unreachable)).not.toContain(SECRET);
    await expect(panel.getByRole('status')).toContainText('競合を調べています（AI タブで質問していることがあります）');

    // 合言葉を空にして保存すると「保存済み」が消え、未設定（not-configured）になる。
    const cleared = await request.put(`${api}/settings`, { data: { key: '' } });
    expect(cleared.ok(), await cleared.text()).toBe(true);
    expect(await cleared.text()).not.toContain(SECRET);
    expect((await (await request.get(`${api}/status`)).json()).keySaved).toBe(false);
    await page.getByRole('button',{name:'その他',exact:true}).click();await page.getByRole('menuitem',{name:'設定',exact:true}).click();
    await expect(section).toBeVisible();
    await expect(section).not.toContainText('保存済み');
    await dialog.getByRole('button', { name: '閉じる' }).click();
    const notConfigured = await cli.call('thumbnail research', { projectId: project.id, requestId: begun.json.requestId });
    expect(notConfigured.isError).toBe(false);
    expect(notConfigured.json.youtube).toMatchObject({ used: false, reason: 'not-configured' });
    expect(JSON.stringify(notConfigured)).not.toContain(SECRET);
  } finally {
    // 後片付け: 設定と合言葉を消す（url は空文字で消す）。
    await request.put(`${api}/settings`, { data: { url: '', key: '' } }).catch(() => undefined);
    await page.goto('about:blank');
    removeTempProject(project.dir);
  }
});
