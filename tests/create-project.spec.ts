import { test, expect, type Locator, type Page } from '@playwright/test';
import { execSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { writeLegacyLinkedProjectFixture } from './fixtures/legacyLinkedProject';

function expectManagedSource(directory:string,source:string):void {
  const saved=JSON.parse(readFileSync(resolve(directory,'.harness/project.v2.json'),'utf8'));
  const document=saved.document??saved;
  // 作った時点でテロップスタイルの部品が入る。利用者の素材だけを数える。
  const assets=document.assets.filter((asset:{kind:string})=>asset.kind!=='component');
  expect(document.schemaVersion).toBe(2);expect(assets).toHaveLength(1);
  const managed=resolve(directory,assets[0].file);
  expect(lstatSync(managed).isSymbolicLink()).toBe(false);
  expect(readFileSync(managed)).toEqual(readFileSync(source));
  expect(existsSync(resolve(directory,'package.json'))).toBe(false);
  expect(existsSync(resolve(directory,'node_modules'))).toBe(false);
}
/** コピーせずリンクで取り込んだ（参照素材）。.harness/references/ のリンクが元の動画そのものを指す。 */
function expectReferencedSource(directory:string,source:string):void {
  const saved=JSON.parse(readFileSync(resolve(directory,'.harness/project.v2.json'),'utf8'));
  const document=saved.document??saved;
  // 作った時点でテロップスタイルの部品が入る。利用者の素材だけを数える。
  const assets=document.assets.filter((asset:{kind:string})=>asset.kind!=='component');
  expect(document.schemaVersion).toBe(2);expect(assets).toHaveLength(1);
  expect(assets[0].file).toMatch(/^\.harness\/references\//);
  const linked=resolve(directory,assets[0].file);
  expect(lstatSync(linked).isSymbolicLink()).toBe(true);
  expect(realpathSync(linked)).toBe(realpathSync(source));
}

// ホーム「動画を作成する」の e2e。プロジェクトルート＝__fixtures__ に新規フォルダを
// 作るため、専用名で作成し前後で必ず削除する（他 spec と共有 fixture を汚さない）。
// 取り込みの契約（22674a1b・2026-09-14〜）: 既定は元の動画をコピーせずリンクで使う。ブラウザで選んだファイルは
// 実パスが分からないので、登録済みフォルダ（SME_BROWSE_ROOTS）から同じ中身を探し、無ければ保存場所を選ぶ画面を出す。
// 「コピーして取り込む」にチェックした時だけ管理用コピーを作る。（この spec は 2026-10-15 にこの契約へ書き直した。
// それまでは 09-13 の「新規作成は常に管理用コピー」の期待のままで、5 件が落ち続けていた。）
const FIXTURES_ROOT = resolve(import.meta.dirname, '../src/server/__fixtures__');

/**
 * 素材・プロジェクト名に混ぜる **worker 番号**。
 *
 * playwright は 1 ファイルの中のテストを**複数 worker に分けて並列実行**し、
 * `beforeAll` / `afterAll` は **worker ごとに** 走る。だから素材やプロジェクト名を
 * worker 間で共有すると、片方の `afterAll` が**もう片方の実行中の素材を消す**。
 * 実測（本ブランチ・フルスイート 6 ラン目）: `リンク取り込み` の 1 本目が
 * ファイラで `external-source.mp4` を 60s 待って落ちた＝もう一方の worker の
 * `afterAll` が共有素材を消していた。名前に worker 番号を混ぜて所有者を分ける。
 */
const W = process.env['TEST_PARALLEL_INDEX'] ?? '0';
const PROJECT_NAME = `e2e-create-project-tmp-${W}`;
const PROJECT_DIR = resolve(FIXTURES_ROOT, PROJECT_NAME);
const TMP_DIR = resolve(import.meta.dirname, `.create-project-tmp-${W}`);
const SRC_VIDEO = resolve(TMP_DIR, 'source.mp4');

test.beforeAll(() => {
  // ffprobe が実際に読める 1 秒のテスト動画を生成する（60fps・320x240 横型）。
  mkdirSync(TMP_DIR, { recursive: true });
  execSync(
    `ffmpeg -y -f lavfi -i testsrc=duration=1:size=320x240:rate=60 -pix_fmt yuv420p "${SRC_VIDEO}"`,
    { stdio: 'ignore' },
  );
});

test.beforeEach(() => {
  rmSync(PROJECT_DIR, { recursive: true, force: true });
});

test.afterEach(async ({ page }) => {
  // 編集画面を開いたまま消すと、画面が裏で続ける下準備（音声・波形など）が消している最中のフォルダへ書き込み、
  // rmSync が ENOTEMPTY で落ちる（全件を流した負荷の高い時に実測）。先にページを離れてから消す。
  await page.goto('about:blank').catch(() => undefined);
  rmSync(PROJECT_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test.afterAll(() => {
  rmSync(TMP_DIR, { recursive: true, force: true });
});

test('ホームから動画を選び「コピーして取り込む」で新規プロジェクトを作成し、エディタで開く', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.home-create-btn').first()).toBeVisible();

  // Finder ダイアログの代わりに hidden input へ直接ファイルを渡す。
  await page.locator('[data-testid=home-create-file]').setInputFiles(SRC_VIDEO);

  // 名前確認モーダル: 日付-ファイル名の初期値が入っている → 専用名へ書き換え。
  const nameInput = page.locator('.home-create-name');
  await expect(nameInput).toBeVisible();
  await expect(nameInput).toHaveValue(/^\d{4}-\d{2}-\d{2}-source$/);
  await nameInput.fill(PROJECT_NAME);
  await page.getByTestId('home-create-copy').check();
  await expect(page.locator('.home-create-link-note')).toContainText('編集用のコピー');
  await page.locator('.export-start').click();

  await expect(page.locator('.native-timeline-panel')).toBeVisible({ timeout: 30_000 });
  expectManagedSource(PROJECT_DIR,SRC_VIDEO);
});

test('同名プロジェクトがあるとモーダル内にエラーを表示する', async ({ page }) => {
  mkdirSync(PROJECT_DIR, { recursive: true });
  await page.goto('/');
  await page.locator('[data-testid=home-create-file]').setInputFiles(SRC_VIDEO);
  await page.locator('.home-create-name').fill(PROJECT_NAME);
  // リンク（既定）だと名前の確認より先に元の保存場所を探すので、コピーで作って名前の重なりを確かめる。
  await page.getByTestId('home-create-copy').check();
  await page.locator('.export-start').click();
  await expect(page.locator('.home-create-error')).toContainText('すでにあります');
  // モーダルは開いたまま（名前を直してリトライできる）。
  await expect(page.locator('.home-create-name')).toBeEnabled();
});


// ---------------------------------------------------------------------------
// フォルダ選択も新規作成は管理用コピー。既存の旧リンク案件は別に回帰確認する。
// 走査起点は playwright.config.ts が SME_BROWSE_ROOTS で tests/.browse-root に絞る。
// プロジェクト作成系はこのファイルに集約する（別ファイルで並列に作ると
// fixtures ルートを取り合って他 spec を巻き込む）。
// ---------------------------------------------------------------------------
// 並列テストの作成・削除が別ケースへ影響しないよう名前を分ける。
const LINK_PROJECT_NAMES = [`e2e-link-import-a-${W}`, `e2e-link-import-b-${W}`, `e2e-link-import-keyboard-${W}`] as const;
const BROWSE_ROOT = resolve(import.meta.dirname, '.browse-root');
const EXTERNAL_VIDEO_NAME = `external-source-${W}.mp4`;
const EXTERNAL_VIDEO = resolve(BROWSE_ROOT, EXTERNAL_VIDEO_NAME);
/**
 * 「接続先が消える」テスト専用の素材。同 describe 内のテストは**並列に走る**ため、
 * 外付けを外す側が共有素材を消すと、ファイラから選ぶ側が
 * `.mp-file external-source.mp4` を見つけられずタイムアウトする（実測: フルスイート 17 回目）。
 * 消す側には消してよい自前の素材を渡し、共有素材には触らせない。
 */
const BROKEN_LINK_VIDEO = resolve(BROWSE_ROOT, `link-broken-source-${W}.mp4`);

function makeExternalVideo(): void {
  mkdirSync(BROWSE_ROOT, { recursive: true });
  for (const out of [EXTERNAL_VIDEO, BROKEN_LINK_VIDEO]) {
    execSync(
      `ffmpeg -y -f lavfi -i testsrc=duration=1:size=320x240:rate=60 -pix_fmt yuv420p "${out}"`,
      { stdio: 'ignore' },
    );
  }
}

async function verifyPickerKeyboard(page: Page, opener: Locator, dialog: Locator, open: () => Promise<void> = () => opener.click()): Promise<void> {
  await open();
  await expect(dialog).toBeFocused();
  const first=dialog.getByRole('group',{name:'場所'}).getByRole('button').first();
  await expect(first).toBeVisible();
  const last=dialog.getByRole('button',{name:'キャンセル',exact:true});
  await page.keyboard.press('Tab');
  await expect(first).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(last).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(first).toBeFocused();

  await first.dispatchEvent('keydown',{key:'Escape',isComposing:true,bubbles:true,cancelable:true});
  await expect(dialog).toBeVisible();
  await expect(first).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
}

test.describe('リンク取り込み', () => {
  const cleanup = (): void => {
    for (const n of LINK_PROJECT_NAMES) rmSync(resolve(FIXTURES_ROOT, n), { recursive: true, force: true });
  };
  test.beforeAll(() => { cleanup(); makeExternalVideo(); });
  test.afterAll(() => {
    cleanup();
    rmSync(EXTERNAL_VIDEO, { force: true });
    rmSync(BROKEN_LINK_VIDEO, { force: true });
  });

  test('ホームの素材選択はTabを閉じ込め、日本語入力中のEscapeを受け流す',async({page})=>{
    await page.goto('/');
    // 作る入口は「＋ 新しく作る」のメニュー（添削 F6）。メニューの「フォルダから選ぶ」で開き、閉じると焦点は「＋ 新しく作る」へ戻る。
    const opener=page.getByRole('button',{name:'＋ 新しく作る',exact:true});
    const open=async()=>{await opener.click();await page.getByRole('menuitem',{name:'フォルダから選ぶ',exact:true}).click();};
    await verifyPickerKeyboard(page,opener,page.getByRole('dialog',{name:/^素材を選ぶ/}),open);
    await open();
    const picker=page.getByRole('dialog',{name:/^素材を選ぶ/});
    await picker.getByRole('group',{name:'場所'}).getByRole('button').first().click();
    await picker.getByRole('button',{name:new RegExp(EXTERNAL_VIDEO_NAME.replaceAll('.','\\.'))}).click();
    await expect(page.getByRole('textbox',{name:'プロジェクト名'})).toBeFocused();
  });

  test('旧いHarness配置の記録で開いた仕上げの素材選択をEscapeで閉じても背後のコピー先画面を維持する',async({page})=>{
    await page.addInitScript(()=>localStorage.setItem('sme-edit-style-v1','{"v":1,"style":"harness"}'));
    await page.goto('/');
    await page.getByRole('button',{name:'＋ 新しく作る',exact:true}).click();await page.getByRole('menuitem',{name:'フォルダから選ぶ',exact:true}).click();
    const homePicker=page.getByRole('dialog',{name:/^素材を選ぶ/});
    await homePicker.getByRole('group',{name:'場所'}).getByRole('button').first().click();
    await homePicker.getByRole('button',{name:new RegExp(EXTERNAL_VIDEO_NAME.replaceAll('.','\\.'))}).click();
    await page.getByRole('textbox',{name:'プロジェクト名'}).fill(LINK_PROJECT_NAMES[2]);
    await page.getByRole('button',{name:'作成',exact:true}).click();
    const timeline=page.locator('.native-timeline-panel');
    await expect(timeline).toBeVisible();
    await expect(page.locator('main.native-workspace')).not.toHaveAttribute('data-panel-layout','track');
    await page.getByRole('tab',{name:'素材',exact:true}).click();
    await verifyPickerKeyboard(page,page.getByRole('button',{name:'素材を追加',exact:true}),
      page.getByRole('dialog',{name:'素材を参照して追加',exact:true}));
    await expect(timeline).toBeVisible();

    // O11: 「速いドライブへコピー」は素材の行の「…」のメニュー。
    const more=page.getByRole('button',{name:`${EXTERNAL_VIDEO_NAME}のその他の操作`});
    await more.focus();await more.click();
    await page.getByRole('menuitem',{name:'速いドライブへコピー',exact:true}).click();
    const parent=page.getByRole('dialog',{name:'コピー先を選ぶ',exact:true});
    await verifyPickerKeyboard(page,parent.getByRole('button',{name:'場所を指定…',exact:true}),
      page.getByRole('dialog',{name:'コピー先のフォルダーを選ぶ',exact:true}));
    await expect(parent).toBeVisible();
  });

  test('フォルダから選んだ動画は、案内どおりコピーせずリンクで取り込む', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button',{name:'＋ 新しく作る',exact:true}).click();await page.getByRole('menuitem',{name:'フォルダから選ぶ',exact:true}).click();

    // ファイラ: 起点 → 動画を選ぶ。
    await expect(page.locator('.mp-dialog')).toBeVisible();
    await page.locator('.mp-root').first().click();
    await page.locator('.mp-file', { hasText: EXTERNAL_VIDEO_NAME }).click();

    // コピーしないこと（と、どの動画を使うか）を、作成前に明示する。
    const nameInput = page.locator('.home-create-name');
    await expect(nameInput).toBeVisible();
    await expect(page.locator('.home-create-link-note')).toContainText('リンクで取り込みます（コピーしません）');
    await expect(page.locator('.home-create-link-note')).toContainText(EXTERNAL_VIDEO_NAME);
    await nameInput.fill(LINK_PROJECT_NAMES[0]);
    await page.locator('.export-start').click();

    await expect(page.locator('.native-timeline-panel')).toBeVisible({ timeout: 30_000 });
    const dir = resolve(FIXTURES_ROOT, LINK_PROJECT_NAMES[0]);
    expectReferencedSource(dir,EXTERNAL_VIDEO);
  });

  test('リンクが切れると警告バナーが出て、音量調整と書き出しは止まる', async ({ page }) => {
    const name = LINK_PROJECT_NAMES[1];
    // Historical fixture construction only: the retired HTTP API must not create
    // new legacy projects. Existing linked-project recovery remains covered.
    writeLegacyLinkedProjectFixture(resolve(FIXTURES_ROOT, name), BROKEN_LINK_VIDEO);

    // 音量調整は原本をプロジェクト内へ複製するためリンク型では拒否される。
    const normalize = await page.request.post(`/api/normalize?id=${encodeURIComponent(name)}`, {
      data: { target: 'standard' },
    });
    expect(normalize.status()).toBe(409);

    // 接続先を消す＝外付けを外した状態（消すのは自分専用の素材のみ）。
    rmSync(BROKEN_LINK_VIDEO, { force: true });

    await page.goto('/?legacy=1');
    await page.locator('.home-card', { hasText: name }).click();
    await expect(page.locator('.vl-banner')).toContainText('元動画が見つかりません', { timeout: 20_000 });

    // 書き出しは開始前に止まる。
    const render = await page.request.post(`/api/render?id=${encodeURIComponent(name)}`, {
      data: { resolution: 'full', quality: 'high' },
    });
    expect(render.status()).toBe(409);

  });
});

// ---------------------------------------------------------------------------
// アップロード（ブラウザで選んだファイル）: 登録済みフォルダに同じ中身があればリンク、無ければ保存場所を選ぶ。
// 「コピーして取り込む」にチェックすれば所在によらず管理用コピー。
// ---------------------------------------------------------------------------
const AUTO_LINK_NAMES = [`e2e-auto-link-hit-${W}`, `e2e-auto-link-miss-${W}`] as const;
const AUTO_LINK_VIDEO = resolve(BROWSE_ROOT, `auto-link-source-${W}.mp4`);
// 起点の外に置いた素材（＝リンク化されない対照）。
const OUTSIDE_VIDEO = resolve(TMP_DIR, 'outside-source.mp4');

test.describe('アップロードの取り込み方', () => {
  const cleanup = (): void => {
    for (const n of AUTO_LINK_NAMES) rmSync(resolve(FIXTURES_ROOT, n), { recursive: true, force: true });
  };
  test.beforeAll(() => {
    cleanup();
    mkdirSync(BROWSE_ROOT, { recursive: true });
    mkdirSync(TMP_DIR, { recursive: true });
    // 内容が違う 2 本（testsrc と smptebars）。同名同サイズの偶然一致を作らない。
    execSync(
      `ffmpeg -y -f lavfi -i testsrc=duration=2:size=320x240:rate=30 -pix_fmt yuv420p "${AUTO_LINK_VIDEO}"`,
      { stdio: 'ignore' },
    );
    execSync(
      `ffmpeg -y -f lavfi -i smptebars=duration=3:size=320x240:rate=30 -pix_fmt yuv420p "${OUTSIDE_VIDEO}"`,
      { stdio: 'ignore' },
    );
  });
  test.afterAll(() => {
    cleanup();
    rmSync(AUTO_LINK_VIDEO, { force: true });
    rmSync(OUTSIDE_VIDEO, { force: true });
  });

  test('登録済みフォルダに同じ中身があれば、コピーせずリンクで取り込む', async ({ page }) => {
    const name = AUTO_LINK_NAMES[0];
    await page.goto('/');
    // ファイル選択は「ブラウザが元パスを渡さない」経路そのもの。中身は外付けの実体と同一。
    await page.locator('[data-testid=home-create-file]').setInputFiles(AUTO_LINK_VIDEO);
    await page.locator('.home-create-name').fill(name);
    await page.locator('.export-start').click();
    await expect(page.locator('.native-timeline-panel')).toBeVisible({ timeout: 30_000 });

    const dir = resolve(FIXTURES_ROOT, name);
    expectReferencedSource(dir,AUTO_LINK_VIDEO);
  });

  test('登録済みフォルダに無ければ保存場所を選ぶ画面が出て、やめてから「コピーして取り込む」で作るとコピーになる', async ({ page }) => {
    const name = AUTO_LINK_NAMES[1];
    await page.goto('/');
    await page.locator('[data-testid=home-create-file]').setInputFiles(OUTSIDE_VIDEO);
    await page.locator('.home-create-name').fill(name);
    await page.locator('.export-start').click();
    // 同じ中身が見つからないので、元の保存場所を選ぶ画面が出る（勝手にコピーしない）。
    const picker = page.locator('.mp-dialog');
    await expect(picker).toBeVisible({ timeout: 30_000 });
    await expect(picker.locator('.mp-note')).toContainText('outside-source.mp4');
    await picker.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(page.locator('.home-create-error')).toContainText('中止');
    await expect(page.locator('.home-create-name')).toBeEnabled();
    expect(existsSync(resolve(FIXTURES_ROOT, name))).toBe(false);
    // 利用者がコピーを選び直して作る。
    await page.getByTestId('home-create-copy').check();
    await page.locator('.export-start').click();
    await expect(page.locator('.native-timeline-panel')).toBeVisible({ timeout: 30_000 });

    const dir = resolve(FIXTURES_ROOT, name);
    expectManagedSource(dir,OUTSIDE_VIDEO);
    // リンク化していないプロジェクトには sidecar を生やさない。
    expect(existsSync(resolve(dir, '.sme', 'videoLink.json'))).toBe(false);
  });
});
