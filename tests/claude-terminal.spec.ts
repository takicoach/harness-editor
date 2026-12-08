import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { FIXTURES_ROOT, createTempProject, removeTempProject } from './helpers';

/**
 * このファイルは共有フィクスチャ `sample-project` を開いて AI タブを操作していたが、
 * それは **default project 側の旧 render-button.spec.ts / smoke.spec.ts（2026-10-15 に退役）が同じ
 * sample-project を実書き出しする**のと並列に走る（playwright は project 間を並列実行する）。
 * 書き出しが running → done へ遷移すると、その瞬間に同じプロジェクトを開いている
 * **すべてのタブ**で学習差分レビュー（`.diff-review-overlay`・全画面モーダル）が開くため、
 * AI タブのクリックが overlay に遮られて 60s タイムアウトする
 * （実測: フルスイート 3 回目で `<div class="diff-review-overlay"> intercepts pointer events`）。
 * 待ち時間を伸ばしても overlay は閉じないので、**衝突そのものを無くす**:
 * learning-diff.spec.ts と同じ方式で、テストごとに専用コピーへ隔離する。
 */
let projectId = '';
let projectDir = '';

// 作成・削除はファイルにつき1回だけにする（beforeEach ではなく beforeAll）。
// ホーム一覧のカードは他 spec も見ているため、テストごとに増減させると
// 「列の n 枚目」を掴む検査（project-status-dashboard.spec.ts）の足元を揺らす。
test.beforeAll(() => {
  ({ id: projectId, dir: projectDir } = createTempProject('ai-term-tmp'));
});

test.afterAll(() => {
  removeTempProject(projectDir);
});

// OSS 利用者報告（2026-09-30）: 画像や動画をターミナルへドラッグ&ドロップしても何も起きなかった。
// ブラウザ版は実パスを取れないため、サーバーの一時フォルダへ送った保存先パスが
// ターミナルアプリと同じ逃がし方で入力される（送信はしない）ことを確認する。
/** 0.7 の編集画面（新形式）で AI 端末を開く。旧形式の sample-project は開くと引き継ぎ画面が出るため使わない。 */
async function openNativeAiTerminal(page: Page): Promise<{ term: Locator; cleanup: () => void }> {
  const name = `ai-drop-${process.pid}-${Date.now()}`;
  const created = await page.request.post(`/api/create-project?native=1&name=${name}&video=main.mp4`, {
    data: readFileSync(join(FIXTURES_ROOT, 'sample-project/public/main.mp4')),
    headers: { 'content-type': 'application/octet-stream' },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const nativeId = (await created.json() as { id: string }).id;
  const cleanup = () => rmSync(join(FIXTURES_ROOT, nativeId), { recursive: true, force: true });
  try {
    await page.goto(`/?project=${encodeURIComponent(nativeId)}`);
    await page.getByRole('button', { name: /^AI に頼む$/ }).click();
    const term = page.getByTestId('claude-terminal');
    await expect(term).toContainText('FAKE-CLAUDE READY', { timeout: 15_000 });
    return { term, cleanup };
  } catch (error) { cleanup(); throw error; }
}

async function droppedPng(page: Page, name: string) {
  return page.evaluateHandle((fileName) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['png'], fileName, { type: 'image/png' }));
    return transfer;
  }, name);
}

test('AI タブ: ファイルをターミナルへドロップするとパスが入力される', async ({ page }) => {
  const { term, cleanup } = await openNativeAiTerminal(page);
  try {
    const attachments: string[] = [];
    page.on('request', (req) => { if (req.url().includes('/api/pty/attachment')) attachments.push(req.url()); });
    const dataTransfer = await droppedPng(page, 'swing(1).png');
    await term.dispatchEvent('dragenter', { dataTransfer });
    await term.dispatchEvent('dragover', { dataTransfer });
    await expect(page.locator('.clt-drop-hint')).toBeVisible();
    await term.dispatchEvent('drop', { dataTransfer });

    await expect(term).toContainText('swing\\(1\\).png', { timeout: 15_000 });
    await expect(page.locator('.clt-drop-hint')).toHaveCount(0);
    expect(attachments).toHaveLength(1);
  } finally { cleanup(); }
});

// Codex レビュー A3: 送信中に AI を切り替え・再起動すると、完了時に新しい会話の入力欄へ貼っていた。
test('AI タブ: ファイルの送信中に端末が入れ替わったら、新しい端末には貼らない', async ({ page }) => {
  const { term, cleanup } = await openNativeAiTerminal(page);
  try {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let sent!: () => void;
    const started = new Promise<void>((resolve) => { sent = resolve; });
    await page.route('**/api/pty/attachment**', async (route) => { sent(); await held; await route.continue(); });

    await term.dispatchEvent('drop', { dataTransfer: await droppedPng(page, 'late-drop.png') });
    await started;
    await expect(page.getByText('ファイルを AI に渡しています…')).toBeVisible();

    // 送信を止めたまま、偽 claude を終了させて再起動する（新しい接続・新しい端末になる）。
    await term.click();
    await page.keyboard.type('exit');
    await page.keyboard.press('Enter');
    await page.locator('.clt-exit button', { hasText: '再起動する' }).click();
    await expect(term).toContainText('FAKE-CLAUDE READY', { timeout: 15_000 });

    release();
    await expect(page.locator('.sme-error')).toContainText('切り替わった', { timeout: 15_000 });
    await expect(term).not.toContainText('late-drop');
  } finally { cleanup(); }
});

// I-2 回帰: ホーム画面（プロジェクト未選択）で AiTerminal がマウントされ、
// AI タブを開く前・プロジェクトを選ぶ前から AI の導入確認や pty ensure が
// 走ってしまうバグ。修正前は App.tsx のフォールバック分岐が open.status に関わらず
// 常に <ClaudePanel embedded>（＝AiTerminal を含む）を描画していた。
test('ホーム画面（プロジェクト未選択）では AI の導入確認すら呼ばない（I-2 回帰）', async ({ page }) => {
  const aiOrPtyRequests: string[] = [];
  page.on('request', (req) => {
    const url = req.url();
    // 例外は作業の一覧（束 D1。ホームの縦タブの「作業」が読む依頼の台帳）だけ。導入確認も端末も起こさない読み取りなので除く。
    if (new URL(url).pathname === '/api/ai/work') return;
    if (url.includes('/api/ai/') || url.includes('/api/pty/')) aiOrPtyRequests.push(url);
  });
  await page.goto('/');
  await expect(page.locator('.home-card', { hasText: projectId })).toBeVisible({ timeout: 15_000 });
  // AiTerminal がマウントされていれば mount 直後に /api/ai/tools が飛ぶ。
  // 十分な猶予を置いても一件も飛んでいないことを確認する。
  await page.waitForTimeout(1500);
  expect(aiOrPtyRequests).toEqual([]);
});
