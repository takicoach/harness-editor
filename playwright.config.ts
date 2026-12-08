import { defineConfig } from '@playwright/test';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// リンク取り込み e2e の走査起点。サーバ起動時に存在しないと起点一覧から落ちるため、
// 設定読み込み時に作っておく（中身の動画は spec の beforeAll が用意する）。
const BROWSE_ROOT = resolve(import.meta.dirname, 'tests/.browse-root');
mkdirSync(BROWSE_ROOT, { recursive: true });

// 合言葉の置き場と設定の置き場（調べ物の提供元）。利用者のホームの ~/.harness-editor に書かないよう、一時フォルダにする。
const E2E_STATE_DIR = mkdtempSync(join(tmpdir(), 'harness-e2e-state-'));

// 既定は 2109。SME_PORT を指定すると別ポートで起動する（作業中のエディタを止めずに走らせる用）。
const PORT = Number(process.env.SME_PORT ?? 2109);

/**
 * 初回だけ出す案内を「見た」扱いにした保存状態（各テストは新しいコンテキスト＝localStorage 空なので、そのままだと
 * 編集タブに入るたびに配置の案内の帯が出て並びがずれる）。scripts/native-audit-shared.ts の markFirstRunNoticesSeen と同じ記録。
 * 案内そのものは scripts/native-edit-layout-audit.ts が確かめる。origin ごとの値なので、ポートを替える設定でも作り直す。
 * harness-ai-setup-seen-v1 は初回の「AI の準備」の全画面（計画 B2b）。e2e は SME_TUTORIAL=0 なので出ないが、
 * 設定に頼らず記録でも止める（全画面はホームの操作をすべて遮るため、二重に守る）。
 */
export function firstRunNoticesSeen(baseURL: string) {
  return { cookies: [], origins: [{ origin: new URL(baseURL).origin, localStorage: [
    { name: 'sme-edit-style-intro-v1', value: '{"v":1,"shown":true}' },
    // プロモード（2026-11-29 段 4）: 既存の e2e は編集タブを使うので入れて始める。案内も見た扱い。既定（切）を確かめる試験は自分で記録を消す。
    { name: 'sme-edit-style-v1', value: '{"v":1,"pro":true}' },
    { name: 'sme-pro-mode-intro-v1', value: '{"v":1,"shown":true}' },
    { name: 'harness-ai-setup-seen-v1', value: '{"v":1,"seen":true}' },
    // 初回の案内（Orca の型 O2）。AI の準備の初回と同じ判定で出る。記録でも止める。
    { name: 'harness-onboarding-done-v1', value: '{"v":1,"done":true}' },
  ] }] };
}

export default defineConfig({
  // 異常終了した worker が残した使い捨てプロジェクトを、実行開始前に掃除する
  // （残骸は後続ランのホーム一覧を汚染する。tests/globalSetup.ts の説明を参照）。
  globalSetup: './tests/globalSetup.ts',
  // ランがリポジトリを汚していないかを実行後に検査する（scripts/check-worktree-dirt.mjs）。
  // npm script だけに結線していると素の `npx playwright test --config ...` で走らないため、
  // 設定側に置いてどの起動経路でも必ず走らせる（E-2）。
  globalTeardown: './tests/globalTeardown.ts',
  testDir: './tests',
  timeout: 60_000,
  // trace は**設定に固定しない**。`retain-on-failure` は全テストで trace を記録して成功時に
  // 捨てるだけで、成功ランにも実コストがかかる（実測: フルスイート 2.2m → 2.6〜3.4m の
  // 20〜50% 増。遅くなったランでのみ間欠赤が出た）。原因を追う時だけ CLI で足す:
  //   npx playwright test --config playwright.isolated.config.ts --trace on
  use: { baseURL: `http://localhost:${PORT}`, storageState: firstRunNoticesSeen(`http://localhost:${PORT}`) },
  webServer: {
    command: 'npm run edit',
    // サーバ側の [sme] ログを playwright の出力へ流す。既定（'ignore'）だと
    // watcher / SSE の挙動が失敗時にまったく読めず、間欠赤の原因究明ができない。
    stdout: 'pipe',
    stderr: 'pipe',
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    env: {
      SME_NO_OPEN: '1',
      SME_PORT: String(PORT),
      // 外部フォルダ走査の起点をテスト用ディレクトリだけに絞る（実ユーザーの Volumes を見せない）。
      SME_BROWSE_ROOTS: BROWSE_ROOT,
      // 初回チュートリアルの自動開始を殺す（各テストは新規コンテキスト＝localStorage 空のため、
      // これが無いと全テストの起動時にオーバーレイが出てしまう）。チュートリアル自体の e2e は
      // ⚙メニュー →「チュートリアル図鑑」→「もう一度最初から見る」経由で起動する（env と無関係に動く）。
      SME_TUTORIAL: '0',
      // アプリが入れた AI の道具の 1 日 1 回の更新の見張りを作らない。e2e の通しは 60 秒を超えるので、
      // 開発機の管理フォルダに道具があると、試験の途中で実物の npm の通信を始めてしまうため。
      HARNESS_AI_AUTO_UPDATE: '0',
      // SSE の projects チャネルが「何を・いつ送ったか」を残す（既定 OFF の診断ログ）。
      // ライブ更新が出ない間欠赤で、サーバ送信側の事実が無いと原因を割れないため。
      SME_DEBUG_EVENTS: '1',
      // 自動保存は既定 ON（4s 静止で発火）だが、既存の保存系 e2e は「保存」ボタン
      // クリックを操作対象にしており、自動保存が横から発火すると `.tb-save.enabled`
      // が消えて click が失敗しフレークする。e2e では既定 OFF にし、専用の
      // autosave e2e だけ localStorage で明示 ON にして検証する。
      SME_AUTO_SAVE: '0',
      // スモークはフィクスチャプロジェクトを使う。
      SME_PROJECT_ROOT: resolve(import.meta.dirname, 'src/server/__fixtures__'),
      SME_TRANSCRIBE_MOCK: '1',
      // 8s: 「実行中にキャンセル」テストが mock 完了前に確実にキャンセルできる窓を確保
      // （3s だと CI 負荷時にセットアップ遅延で完了に追い越されて flaky だった）。
      // 「完了し反映できる」テストは完了待ち timeout を 15s にして余裕を持たせる。
      SME_TRANSCRIBE_MOCK_DELAY_MS: '8000',
      // ノイズ除去・音量正規化の mock（SME_DENOISE_MOCK・SME_NORMALIZE_MOCK）は置かない。mock は ffmpeg を起動せず出力も作らないため、
      // 新形式の音声補正（/api/audio-fix）は補正結果を取り込めず必ず 500（ENOENT）になる（2026-10-15 実測）。mock を使っていた旧画面の spec は退役済みで、
      // tests/native-audio-fix.spec.ts は実 ffmpeg で短い試料を補正する。
      // 学習ループ e2e 用のグローバルストアを一時ディレクトリへ隔離する
      // （未設定だと実ユーザーの ~/.supermovie-learning を汚す）。spec 側が前後で掃除する。
      SUPERMOVIE_LEARNING_HOME: resolve(import.meta.dirname, 'tests/.learning-home'),
      // 保存先の解決は HARNESS_LEARNING_HOME が先。開発者のシェルに設定があっても実際の学習フォルダへ書かないよう同じ場所へ固定する。
      HARNESS_LEARNING_HOME: resolve(import.meta.dirname, 'tests/.learning-home'),
      // 重い処理の枠（heavyJobGate）の既定は CPU・メモリから算出され、機械ごとに 1〜2 本まで下がる。
      // e2e は複数 worker が同じ server へ Chromium を使う書き出し・プレビューを同時に投げるため、
      // 既定のままだと枠が埋まって 429 で書き出しが始まらず、並列度しだいで赤くなる（実測: slides の書き出し系）。
      // 枠の挙動そのものは systemLoad.test.ts が見るので、e2e の server では十分に広げて固定する。
      SME_MAX_HEAVY_JOBS: '8',
      // 旧形式の書き出し（/api/render）の mock。旧画面の spec は 2026-10-15 に退役したが、
      // create-project.spec.ts がまだ旧 API を叩くため残す（進捗は delay/4=1s 刻み）。
      SME_RENDER_MOCK: '1',
      SME_RENDER_MOCK_DELAY_MS: '4000',
      // 埋め込みターミナル: 実 claude / codex / agy の代わりに偽物を spawn する。
      // aiToolBin.ts のゲートにより tests/fixtures/ 配下のパスのみ有効（本番では無効）。
      SME_CLAUDE_BIN: resolve(import.meta.dirname, 'tests/fixtures/fake-claude.mjs'),
      SME_CODEX_BIN: resolve(import.meta.dirname, 'tests/fixtures/fake-codex.mjs'),
      SME_AGY_BIN: resolve(import.meta.dirname, 'tests/fixtures/fake-agy.mjs'),
      // 合言葉の保存（開発用のブラウザ版は 0600 のファイル）と調べ物の提供元の設定を一時フォルダへ隔離する。
      HARNESS_SECRET_DIR: join(E2E_STATE_DIR, 'secrets'),
      HARNESS_USER_DIR: join(E2E_STATE_DIR, 'user'),
      // 下端の帯の AI の使用量: 開発機の本物の Codex の記録（~/.codex）を読まない（機械ごとに帯の中身が変わり、画面の絵が揺れるため）。
      HARNESS_CODEX_SESSIONS: '',
    },
  },
  // pty はエディタ全体で1本の server 側シングルトン。claude-terminal.spec.ts は「今動いて
  // いるのは常に claude」という前提のアサーションを持つ。AI タブを開く spec は
  // 専用 project に切り出し workers:1 で固定し、同じ worker で直列に走らせて衝突を断つ
  // （codex へ切り替える旧 spec と衝突していた。旧画面の spec は 2026-10-15 に退役）。
  //
  // ただし workers:1 が止めるのは ai-tab-pty project 内の並列だけ。default project
  // （testIgnore の対象外＝残り全ファイル）は独立した worker 群でこれと同時に走り続ける。
  // AI タブを開く spec（AiTerminal マウント→/api/pty/ensure→WS 接続）が default project に
  // 残っていると、この pty の writer を奪いうる（ptyApi.ts の「書き込み接続は常に1本」設計
  // により、後から繋いだ方が前の writer を takeover で追い出す）ため、claude-terminal.spec.ts
  // の C-1 回帰テスト（再起動直後のキー入力エコー）がフルスイート時のみフレークする実測が
  // あった（2026-09: AAA G-1）。claude-panel.spec.ts は AI タブを開く小さいファイルなので
  // ai-tab-pty project へ移設して解消した。「AI タブを開く」という行為そのものを
  // default project から無くす方針（旧画面の総合 spec からも除去済み。同 spec は 2026-10-15 に退役）。
  projects: [
    {
      name: 'ai-tab-pty',
      // claude-panel.spec.ts も AI タブ（AiTerminal マウント→pty/ensure→WS 接続）を開くため
      // ここに同居させる。pty/writer は server 側グローバルシングルトンで、default project
      // （複数 worker 並列）に置いたままだと claude-terminal.spec.ts と writer を奪い合い
      // C-1 回帰テストがフルスイート時のみフレークしていた（実測）。
      // AI タブを開く・AI の「主画面」（/api/ai/focus）を見る spec もすべてここで直列にする（2026-10-15）。
      // 主画面は「最後に AI タブを開いた画面」で、端末（pty）も 1 本なので、並列に走ると互いの画面に移って落ちる
      // （実測: この 13 ファイルを並列で 19 件中 6 件赤〔ai-tab-focus・-focusbar・-autostart・-acceptance・-voice・-request〕、
      // --workers=1 では 19 件すべて緑）。旧画面の spec の退役で全体が 37 分→4 分に縮み、重なりが増えて表に出た。
      testMatch: [
        'claude-terminal.spec.ts',
        'claude-panel.spec.ts',
        'ai-tab-*.spec.ts',
        'slides-ai.spec.ts',
        'thumbnail-ai.spec.ts',
        'thumbnail-research-source.spec.ts',
        // [3] が AI タブの端末の中の AI として harness-editor コマンドを打つ（合言葉は端末ごと。端末を開かないと打てない）。
        'thumbnail-acceptance.spec.ts',
      ],
      workers: 1,
    },
    // project-status-dashboard.spec.ts と kanban-dnd.spec.ts は共有フィクスチャ
    // sample-project/.sme/status.json を書いて消す。ファイル内 mode:'serial' が守るのは
    // ファイル内の順序だけで、default project は複数 worker が**ファイル単位で並列**に走るため、
    // 2ファイルが同時に走ると片方の afterEach の削除がもう片方の poll を壊す（実測でフレーク）。
    // 同じ worker に固定して直列化する。
    // trash.spec.ts も同じ理由でここに入れる: フィクスチャ root 直下に使い捨て
    // プロジェクトを作って消す（＝ホーム一覧の件数が動く）ため、カードを数える
    // project-status-dashboard / kanban-dnd と同時に走らせられない。
    // なお sample-project 自体は触らない — 共有 fixture を書き換える spec と並列に走ると壊れた状態を読む
    // （実測: 旧画面の spec の afterEach の `git clean -fdx` でフルスイート時のみ 2 回連続で赤。旧画面の spec は 2026-10-15 に退役）。
    {
      name: 'project-status',
      // home-bulk-trash.spec.ts も同じ理由（使い捨てプロジェクトを作って消す＝件数が動く）。
      testMatch: [
        'project-status-dashboard.spec.ts',
        'kanban-dnd.spec.ts',
        'trash.spec.ts',
        'home-bulk-trash.spec.ts',
      ],
      workers: 1,
    },
    // 新形式の書き出しと文字起こしは、サーバー全体で同時に 1 本だけ（2 本目は 409「別の書き出し／文字起こしが進行中です」）。
    // 書き出す spec が並列に走ると後から押した側が断られ、ジョブが作られないまま 150 秒待って落ちていた
    // （2026-10-15 実測: 3 ファイルを並列で流すと 3 件とも POST /api/sequence/export が 409。負荷の高い回ほど重なる）。
    // 書き出す・文字起こしする spec はここで直列にする。
    {
      name: 'native-export',
      testMatch: [
        'native-media-create.spec.ts',
        'native-learning.spec.ts',
        'native-silence-cut.spec.ts',
        'native-export-busy.spec.ts',
        'native-export-failure.spec.ts',
      ],
      workers: 1,
    },
    {
      name: 'default',
      testIgnore: [
        'claude-terminal.spec.ts',
        'claude-panel.spec.ts',
        'ai-tab-*.spec.ts',
        'slides-ai.spec.ts',
        'thumbnail-ai.spec.ts',
        'thumbnail-research-source.spec.ts',
        'thumbnail-acceptance.spec.ts',
        'project-status-dashboard.spec.ts',
        'kanban-dnd.spec.ts',
        'trash.spec.ts',
        'home-bulk-trash.spec.ts',
        'native-media-create.spec.ts',
        'native-learning.spec.ts',
        'native-silence-cut.spec.ts',
        'native-export-busy.spec.ts',
        'native-export-failure.spec.ts',
      ],
    },
  ],
});
