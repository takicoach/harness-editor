import { test, expect } from '@playwright/test';
import { cpSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { PRISTINE_SAMPLE_PROJECT } from './helpers';
// 旧画面（?legacy=1）のチュートリアル。新画面のチュートリアルは tests/native-tutorial.spec.ts。

const FIXTURES_ROOT = resolve(import.meta.dirname, '../src/server/__fixtures__');

// エディタ操作テストはテロップ追加＋保存で fixture を書き換えるため、sample-project を
// 他 spec と取り合わないよう専用コピーへ隔離する（learning-diff.spec と同じ作法・
// フルラン並列時の保存衝突フレーク対策）。prefix tutorial-tmp は .gitignore 済み。
let projectId = '';
let projectDir = '';

test.beforeEach(() => {
  projectId = `tutorial-tmp-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  projectDir = resolve(FIXTURES_ROOT, projectId);
  // 複製元は pristine スナップショット（helpers.ts の PRISTINE_SAMPLE_PROJECT）。
  // 共有 sample-project から複製すると、他 spec の git checkout/clean と重なった回に
  // 壊れたコピーができる（実測: 開いたエディタが telopData.ts の読み込みで停止）。
  cpSync(PRISTINE_SAMPLE_PROJECT, projectDir, { recursive: true });
});

test.afterEach(() => {
  rmSync(projectDir, { recursive: true, force: true });
});

test('チュートリアル: e2e 環境（SME_TUTORIAL=0）では自動開始しない', async ({ page }) => {
  await page.goto('/?legacy=1');
  await expect(page.locator('.home-card', { hasText: 'sample-project' })).toBeVisible({ timeout: 15_000 });
  // 新規コンテキスト（localStorage 空）でもオーバーレイは出ない。
  await page.waitForTimeout(800);
  await expect(page.locator('.tut')).toHaveCount(0);
});

test('チュートリアル: ホームの？から開始し、ホーム系ステップを進んで finish まで到達できる', async ({ page }) => {
  // MCP の手順は「AI が使えるか」（/api/ai/presence）で文が替わる。在席はサーバーに 1 つで、通しの試験では ai-tab-pty の
  // spec が偽の AI を同じサーバーで起動したまま走る（終わった後も起動し直した AI を残す）。その回に当たると「接続済み」の文になり、
  // 未接続の案内を確かめられない（2026-12-01 実測）。この試験は未接続の案内を見るので、在席の答えだけ未接続にそろえる。
  await page.route('**/api/ai/presence', async route => {
    const response = await route.fetch();
    const presence = await response.json() as Record<string, unknown>;
    await route.fulfill({ response, json: { ...presence, terminal: 'idle', tool: null, called: false, connected: false, cliCheck: null } });
  });
  await page.goto('/?legacy=1');
  await expect(page.locator('.home-card', { hasText: 'sample-project' })).toBeVisible({ timeout: 15_000 });

  await page.locator('.tb-tutorial-btn').click();
  await expect(page.locator('[data-testid="help-dialog"]')).toBeVisible();
  await page.locator('.help-replay-btn').click();
  await expect(page.locator('.tut[data-step="welcome"]')).toBeVisible();

  // はじめる → ホーム紹介
  await page.locator('.tut-next').click();
  await expect(page.locator('.tut[data-step="home-intro"]')).toBeVisible();
  await expect(page.locator('.tut-text')).toContainText('ホーム画面');

  // 次へ → MCP 接続案内（未接続なので接続手順の案内文が出る・埋め込みターミナル導線）
  await page.locator('.tut-next').click();
  await expect(page.locator('.tut[data-step="mcp"]')).toBeVisible();
  // 2026-08-26: 旧文言「ボタンを押すだけで」は、導入済みの環境では接続ボタン自体が出ないため
  // 撤去した（AI タブを開くと埋め込みターミナルがそのまま立ち上がる）。
  await expect(page.locator('.tut-text')).toContainText('「AI」タブを開くと');
  await expect(page.locator('.tut-mcp')).toContainText('AI と接続する（Claude Code を導入）');

  // 次へ → 進行ボード → 次へ → 動画を作成（実操作待ち・次へボタン無し）
  await page.locator('.tut-next').click();
  await expect(page.locator('.tut[data-step="board"]')).toBeVisible();
  // 新機能ステップなので、初めて見たこの回だけ NEW バッジが出る（見た時点で既読）。
  await expect(page.locator('.tut[data-step="board"] .tut-new-badge')).toBeVisible();
  await page.locator('.tut-next').click();
  await expect(page.locator('.tut[data-step="create"]')).toBeVisible();
  await expect(page.locator('.tut-next')).toHaveCount(0);

  // 動画が無い人の逃げ道: スキップ → エディタ系を飛ばして finish（⚙案内の文言）
  await page.locator('.tut-skip').click();
  await expect(page.locator('.tut[data-step="finish"]')).toBeVisible();
  await expect(page.locator('.tut-text')).toContainText('チュートリアル図鑑');

  // おわる → 消える＋完了フラグ
  await page.locator('.tut-next').click();
  await expect(page.locator('.tut')).toHaveCount(0);
  const done = await page.evaluate(() => localStorage.getItem('sme-tutorial-done'));
  expect(done).not.toBeNull();

  // リロードして同じステップまで戻っても、一度見た NEW バッジは復活しない（既読は localStorage 永続）。
  await page.reload();
  await expect(page.locator('.home-card', { hasText: 'sample-project' })).toBeVisible({ timeout: 15_000 });
  await page.locator('.tb-tutorial-btn').click();
  await page.locator('.help-replay-btn').click();
  await expect(page.locator('.tut[data-step="welcome"]')).toBeVisible();
  await page.locator('.tut-next').click();
  await expect(page.locator('.tut[data-step="home-intro"]')).toBeVisible();
  await page.locator('.tut-next').click();
  await expect(page.locator('.tut[data-step="mcp"]')).toBeVisible();
  await page.locator('.tut-next').click();
  await expect(page.locator('.tut[data-step="board"]')).toBeVisible();
  await expect(page.locator('.tut[data-step="board"] .tut-new-badge')).toHaveCount(0);
});
