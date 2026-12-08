import { test, expect } from '@playwright/test';
import { useTempProject } from './helpers';

// feat/simplified-ai-tab: 在席2段表示・指示履歴・入力欄・送信を検証していた4テスト
// （指示送信の文脈POST・未接続時の入力欄・接続中の案内文・在席2段表示・詰まった
// processing の打ち切り）は、対象 UI ごと撤去したため削除した。
// サーバー側（受け箱・/api/instructions・/api/agent-status・MCP）は
// 無変更・無テスト削除。代わりに「AI タブを開くとターミナルだけが出る」を新設する。

// 共有 sample-project は旧 smoke.spec.ts（2026-10-15 に退役）の afterEach（git checkout / git clean）が
// 実行中ずっと書き換え続けるため、その窓に重なって開くと壊れた状態を読む
// （実測: 「[telopData.ts] telopData 配列が見つかりません」で editor が止まる）。
// 専用コピーへ隔離する（helpers.ts の useTempProject）。
const projectId = useTempProject('claude-panel-tmp');

test('右ドック: 隠すボタンで折りたたみ、再度開ける', async ({ page }) => {
  // This assertion covers the retained legacy RightDock, not NativeWorkspace's panels.
  await page.goto('/?legacy=1');
  await page.locator('.home-card', { hasText: projectId() }).click();
  await expect(page.locator('.pv-stage')).toBeVisible();
  await expect(page.locator('.rightdock-tabs')).toBeVisible();
  // 隠す
  await page.locator('.rightdock-collapse').click();
  await expect(page.locator('html')).toHaveAttribute('data-claude', 'closed');
  await expect(page.locator('.rightdock-tabs')).toHaveCount(0);
  await expect(page.locator('.rightdock-collapsed')).toBeVisible();
  // 開く
  await page.locator('.rightdock-expand').click();
  await expect(page.locator('html')).toHaveAttribute('data-claude', 'open');
  await expect(page.locator('.rightdock-tabs')).toBeVisible();
});
