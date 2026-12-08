import { cpSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from '@playwright/test';

/** dev サーバーの SME_PROJECT_ROOT（playwright.config.ts が指すフィクスチャ root）。 */
export const FIXTURES_ROOT = join(import.meta.dirname, '..', 'src/server/__fixtures__');

/**
 * 一時プロジェクトの複製元。**実行中に誰も書き換えない** pristine スナップショット
 * （tests/globalSetup.ts が HEAD から作る）。
 *
 * 共有フィクスチャ `sample-project` は実行中に書き換わることがある（2026-10-15 に退役した旧 smoke.spec.ts /
 * heavy-job-confirm.spec.ts は afterEach で `git checkout -- ` / `git clean -fdx` を掛けていた。実測: 重なった
 * 複製を開いたエディタが「[telopData.ts] telopData 配列が見つかりません」で止まった）。複製元は今も固定の
 * スナップショットに保つ。
 */
export const PRISTINE_SAMPLE_PROJECT = join(
  import.meta.dirname,
  '.fixture-snapshot/src/server/__fixtures__/sample-project',
);

/**
 * 共有フィクスチャ `sample-project` の専用コピーを作る。
 *
 * 共有フィクスチャを複数の spec が同時に触ると、次のような**他 spec を巻き込む**壊れ方をする
 * （いずれもフルスイート実行で実測済み）:
 * - 片方の afterEach の `git clean -fdx sample-project` が、もう片方が書いた
 *   `.sme/status.json` を消す（poll が undefined を見て赤）。
 * - 同じ projectId の書き出しジョブはサーバ側シングルトンなので、並列テストが
 *   互いの running/done を拾う。
 * - 書き出しの running → done エッジは、同じプロジェクトを開いている全タブで
 *   学習差分レビューの全画面モーダルを開き、他 spec のクリックを遮る。
 * 対象をずらせばこれらは原理的に起こらない。
 */
export function createTempProject(prefix: string): { id: string; dir: string } {
  const id = `${prefix}-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const dir = join(FIXTURES_ROOT, id);
  if (!existsSync(PRISTINE_SAMPLE_PROJECT)) {
    // 黙って共有フィクスチャへフォールバックしない——それが直したかった競合そのもの。
    throw new Error(
      `pristine スナップショットがありません（globalSetup が走っていない）: ${PRISTINE_SAMPLE_PROJECT}`,
    );
  }
  cpSync(PRISTINE_SAMPLE_PROJECT, dir, { recursive: true });
  // sample-project の `.sme/`（他テストが書いた進捗・作業中フラグ）は引き継がない。
  // 引き継ぐと「まだ status.json が無いこと」を見る検査が他テストの残り香で落ちる。
  rmSync(join(dir, '.sme'), { recursive: true, force: true });
  return { id, dir };
}

/**
 * 一時プロジェクトを消し切る（残骸ゼロの保証）。
 *
 * フィクスチャ root は dev サーバーのプロジェクト root そのものなので、消し残しは
 * このランでは表面化せず**後続ランのホーム一覧を汚染する**（実測: 残骸 4 件で
 * 以後のフルスイートが 5 回中 2 回赤）。削除中にサーバーが `out/` や `.sme/` を
 * 作り直すと `ENOTEMPTY` になるため、fs 標準の再試行を使って消し切り、
 * それでも残ったら**その場で**失敗させる（後続へ持ち越さない）。
 */
export function removeTempProject(dir: string): void {
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  if (existsSync(dir)) {
    throw new Error(`一時プロジェクトを消し切れませんでした（残骸が後続ランを汚染します）: ${dir}`);
  }
}

/**
 * 「テストごとに専用コピーを作り、終わったら消し切る」定型を spec ファイルへ登録し、
 * 現在のテストの projectId を返すゲッターを渡す。
 *
 * 共有 `sample-project` を**読むだけ**の spec でも、共有のままでは安全ではない:
 * 共有 fixture を書き換える spec（2026-10-15 に退役した旧 smoke.spec.ts 等）と並列に走ると、
 * 生成物（cutData.ts 等）が一瞬消えた状態を読む（実測: フルスイートで回ごとに別ファイルが赤）。
 * 対象をずらせば原理的に起こらない。
 */
export function useTempProject(prefix: string): () => string {
  let current: { id: string; dir: string } = { id: '', dir: '' };
  test.beforeEach(() => {
    current = createTempProject(prefix);
  });
  test.afterEach(async ({ page }) => {
    // 先にページを閉じる。開いたままだと削除中のプロジェクトへ再取得が飛び、
    // サーバーが out/ を作り直して ENOTEMPTY になる。
    await page.close();
    removeTempProject(current.dir);
  });
  return () => current.id;
}
