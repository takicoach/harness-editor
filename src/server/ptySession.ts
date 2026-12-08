/**
 * AI ツール共用 pty セッション（エディタ全体で1本）。
 * - 起動対象は AI_TOOLS の許可リストに載っているものだけ（アダプタ駆動。resolveToolForPty /
 *   checkToolVersion に渡す）。
 * - 課金系環境変数を既定除去（SME_ALLOW_API_KEY=1 で無効化。除去キーはアダプタが持つ）
 * - projectRoot の健全性チェック（ホーム直下・ドライブルート拒否）
 * - scrollback リングバッファ（再接続時の再生用）
 * - OSC 10/11（色問い合わせ）への応答（テーマ由来の定数のみ・spawn ごとに作る）
 * 接続制御（トークン・Origin・単一書き込み）は ptyApi 側の責務。
 */
// I-3: node-pty はトップレベルで import しない。node-pty のネイティブモジュールの
// ロードに失敗すると（配布先は非エンジニアの Windows 機を含む）、この import が
// vite.config.ts → aiPlugin.ts → ptySession.ts の連鎖で dev サーバー自体の
// 起動失敗に増幅されてしまう（この製品は dev サーバーがそのまま製品）。
// 値（spawn）は ensure() 内で動的 import する。型は実行時 import を伴わないため
// トップレベルのまま安全。
import type { IPty, IDisposable, spawn as PtySpawnFn } from 'node-pty';
import { chmodSync, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, parse, resolve } from 'node:path';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { resolveToolForPty, checkToolVersion } from './aiToolBin';
import { buildPtyPath } from './ptyPath';
import { stripTerminalControls } from './terminalText';
import { noteAiOutput } from './keepAwake';
import { aiHookScript, AI_TOOLS, DEFAULT_AI_TOOL, claudeHookSettings, type AiToolAdapter, type AiToolId } from './aiTools';
import { createOscColorResponder } from './oscColorReply';
import { terminalColorsFor } from '../shared/terminalColors';

const SCROLLBACK_MAX = 200_000;

export type SpawnHelperRepairResult =
  | { ok: true; repaired: boolean; helperPath: string | null }
  | { ok: false; error: string; helperPath: string };

/**
 * macOS 版 node-pty は AI 本体より先に同梱の spawn-helper を posix_spawnp する。
 * ZIP 展開や一部のパッケージ配布経路でこのファイルの実行ビットが落ちると、AI 本体が
 * 正常でも node-pty は情報量のない `posix_spawnp failed.` だけを返す。spawn の直前に
 * 実際にロード対象となる native ディレクトリを探し、helper の実行ビットだけを復旧する。
 */
export function ensureNodePtySpawnHelperExecutable(
  nodePtyRoot: string,
  runtime: { platform: NodeJS.Platform; arch: string } = {
    platform: process.platform,
    arch: process.arch,
  },
): SpawnHelperRepairResult {
  if (runtime.platform !== 'darwin') return { ok: true, repaired: false, helperPath: null };

  // node-pty の native loader と同じ優先順。pty.node と spawn-helper が揃う最初の
  // ディレクトリだけを対象にし、実際には使われない別 arch の helper を触らない。
  const nativeDirs = [
    join(nodePtyRoot, 'build', 'Release'),
    join(nodePtyRoot, 'build', 'Debug'),
    join(nodePtyRoot, 'prebuilds', `darwin-${runtime.arch}`),
  ];
  for (const nativeDir of nativeDirs) {
    const nativeModule = join(nativeDir, 'pty.node');
    const helperPath = join(nativeDir, 'spawn-helper');
    if (!existsSync(nativeModule) || !existsSync(helperPath)) continue;
    try {
      const mode = statSync(helperPath).mode;
      if ((mode & 0o111) === 0o111) {
        return { ok: true, repaired: false, helperPath };
      }
      chmodSync(helperPath, mode | 0o111);
      return { ok: true, repaired: true, helperPath };
    } catch (err) {
      return {
        ok: false,
        helperPath,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
  // helper が見つからない場合は従来どおり動的 import に任せる。node-pty の構成変更や
  // Windows/Linuxを誤ってこの補正だけで起動不能にしないため、ここでは失敗扱いにしない。
  return { ok: true, repaired: false, helperPath: null };
}

function nodePtyPackageRoot(): string | null {
  try {
    // node-pty@1.1.0 の main は <package>/lib/index.js。pnpm の symlink 配置でも
    // createRequire.resolve は実体側へ解決するため、配布方式に依存せず package root を得られる。
    const entry = createRequire(import.meta.url).resolve('node-pty');
    return resolve(dirname(entry), '..');
  } catch {
    return null;
  }
}

/** ツールごとの課金系環境変数を除去する（キーの一覧はアダプタが持つ）。 */
export function sanitizeEnv(
  env: NodeJS.ProcessEnv,
  billingEnvKeys: readonly string[],
): { env: NodeJS.ProcessEnv; removed: string[] } {
  if (env.SME_ALLOW_API_KEY === '1') return { env: { ...env }, removed: [] };
  const out: NodeJS.ProcessEnv = { ...env };
  const removed: string[] = [];
  for (const k of billingEnvKeys) {
    if (out[k] !== undefined) {
      delete out[k];
      removed.push(k);
    }
  }
  return { env: out, removed };
}

/** プロジェクト置き場として健全か（被害半径の footgun 防止）。 */
export function isSaneProjectRoot(root: string): boolean {
  const r = resolve(root);
  if (r === resolve(homedir())) return false;
  if (r === parse(r).root) return false;
  return true;
}

export interface EnsureOpts {
  editorDir: string;
  projectRoot: string;
  env: NodeJS.ProcessEnv;
  port?: number; // 既定 2109
  /** 起動時テーマ（既定 dark）。TUI の色は起動時に決まる（claude は --settings、codex は OSC 応答）。 */
  theme?: 'light' | 'dark';
  /** 起動する AI ツール（既定 claude）。 */
  tool?: AiToolId;
  /**
   * 起動の引数の最後に渡す最初の依頼（道具に promptArgs があればその形で）。編集指示の依頼が、AI が動いていない時に依頼文をここで渡す。spawn する時だけ使うので、起動 1 回につき 1 回だけ。
   * 起動中の pty への ensure（別ウィンドウ・再読み込み）では渡らない。null・未指定なら渡さない（AI タブを開いただけの起動・ログインのための起動）。
   */
  firstPrompt?: string | null;
  /** login はログインのための起動。ツールに loginArgs があればそれで起動する（Codex は `codex login`、Antigravity は引数なしの agy）。 */
  purpose?: 'work' | 'login';
}

/** 終了の理由。auth はログインが切れていた（ツールの authFailure に当たった）。 */
/** 起動の知らせ（AI の状態の台帳が受ける）。hooks は知らせが届きうるか（Claude に --settings で入れた・試験の偽物）。 */
export interface PtySpawnInfo { sessionId: string; tool: AiToolId; withPrompt: boolean; hooks: boolean }
export type PtyExitReason = 'auth' | null;

export type EnsureResult =
  | { ok: true }
  | {
      ok: false;
      error: string;
      /** クライアントが分岐に使う機械可読なコード。 */
      code?: 'tool-mismatch' | 'not-found' | 'too-old';
      /** tool-mismatch のとき、実際に動いているツール。 */
      actualTool?: AiToolId;
    };

export type SwitchResult =
  | { ok: true; actualTool: AiToolId; sessionId: string; notes: string[] }
  | { ok: false; error: string; code?: 'not-found' | 'too-old' };

/**
 * 道具が見つからない時の文言。以前は `npm i -g` を案内していたが、PC 全体へ入れると管理者の権限を求められる事があり、
 * 入れた版がエディタの起動の引数に合う保証も無い。管理フォルダへ入れて起動を確かめる「インストール」へ案内する（計画 B1）。
 */
export function toolMissingMessage(adapter: AiToolAdapter): string {
  return `${adapter.label} が見つかりません。${adapter.installPackage === null ? '' : 'AI タブの「インストール」から入れられます。'}`;
}

/** 道具が最低の版より古い時の文言（上と同じ理由で「インストール」へ案内する。管理フォルダの新しい版は PC の古い版より優先される）。 */
export function toolTooOldMessage(adapter: AiToolAdapter, found: string | null): string {
  return `${adapter.label} が古すぎます（見つかった版: ${found ?? '不明'} / 必要: ${adapter.minVersion} 以上）。` +
    (adapter.installPackage === null ? '' : 'AI タブの「インストール」から新しい版を入れられます。');
}

export function createPtySessionManager() {
  let pty: IPty | null = null;
  let ring = '';
  let exitCode: number | null = null;
  let exitReason: PtyExitReason = null;
  let removedEnvKeys: string[] = [];
  /** stale ハンドラガード用の世代カウンタ（下記 ensure 内コメント参照）。 */
  let generation = 0;
  /** kill 時に即座に止めたい現行セッションの onData 購読（onExit は確定まで生かす。下記 ensure 内コメント参照）。 */
  let liveDataSub: IDisposable | null = null;
  const dataFns = new Set<(c: string) => void>();
  const exitFns = new Set<(code: number, reason: PtyExitReason) => void>();
  /** 現在動いている（または直近まで動いていた）ツール。単一セッションの正本。 */
  let tool: AiToolId | null = null;
  /** spawn ごとに変わるセッション識別子。 */
  let sid: string | null = null;
  /** prepare が出した注意書き（隔離できなかった等）。UI がそのまま表示する。 */
  let prepareNotes: string[] = [];
  /** 起動時テーマ（OSC 応答等が参照する）。 */
  let theme: 'light' | 'dark' = 'dark';
  /** 切替を直列化する mutex（連打・並行切替で spawn が競合しないように）。 */
  let switchChain: Promise<unknown> = Promise.resolve();
  /** ptyApi が登録する writer 失効関数（循環 import を避けるため注入で受ける）。 */
  let invalidateWriter: (() => void) | null = null;
  /**
   * X-1 対策: 子プロセスが死んで fd が閉じたが、node-pty の onExit（非同期）が
   * まだ発火していない「窓」を表す旗。`pty !== null` は「onExit 未確定」を意味する
   * だけで「生きている」の証明にはならない — resize/write は書き込み時点で
   * 実際に失敗しうる前提で扱う（onExit 確定を待って判定しない）。
   * 新しい世代を spawn するたびに false へ戻す（下記 `pty = ptySpawn(...)` 直後）。
   */
  let ptyDead = false;
  /** 今の起動の開始時刻。この時刻より後に AI が harness-editor コマンドでエディタを呼んだら「呼んだ」とみなす（/api/ai/presence の called）。 */
  let startedAtMs: number | null = null;
  /** 今の起動の hooks の合言葉（64 桁の 16 進）。終了で捨てる。古い世代の知らせは通さない。 */
  let hookSecret: string | null = null;
  /** 今の起動の harness-editor コマンドの合言葉（64 桁の 16 進）。終了で捨てる。hooks の合言葉とは別にする。 */
  let cliSecret: string | null = null;
  /** 今の端末に渡した PATH・接続先・合言葉（端末を開いた直後の試し打ちが、同じ環境で harness-editor を実行するのに使う）。 */
  let cliEnv: { PATH: string; HARNESS_EDITOR_URL: string; HARNESS_EDITOR_TOKEN: string } | null = null;
  const spawnFns = new Set<(info: PtySpawnInfo) => void>();
  /** 入力欄に貼った知らせ（AI の状態の台帳の「入力欄の記録」が受ける）。 */
  const pasteFns = new Set<() => void>();
  /**
   * 「この世代の終了を既に確定・通知した」ラッチ。onExit（本物の終了イベント）と
   * markPtyDead（fd が死んでいると分かった瞬間）のどちらが先に来ても、
   * 終了確定と exitFns の発火は世代あたり1回だけにする。
   */
  let finalizedGen = -1;
  /**
   * 終了を確定して1回だけ通知する。pty/tool/sid を落とし state() を 'exited' にする。
   * 二重発火防止は finalizedGen ラッチが担う（onExit と markPtyDead の競合）。
   */
  function finalizeExit(code: number): void {
    if (finalizedGen === generation) return;
    finalizedGen = generation;
    exitCode = code;
    // 色などの制御文字を除いた終わりの出力で、ログインの切れを見分ける（tool を落とす前に）。
    const tail = ring.slice(-4000).replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '');
    exitReason = tool !== null && AI_TOOLS[tool].authFailure?.test(tail) ? 'auth' : null;
    pty = null;
    tool = null;
    sid = null;
    hookSecret = null;
    cliSecret = null;
    cliEnv = null;
    liveDataSub?.dispose();
    liveDataSub = null;
    for (const fn of exitFns) fn(code, exitReason);
  }
  /**
   * 死んだ pty の fd への resize/write（node-pty の native ioctl/write 呼び出し）は
   * 同期的に `ioctl(2) failed, EBADF` 等を throw しうる（実測: macOS で子プロセスが
   * 自然終了してから onExit が確定するまでの数ミリ秒の窓に resize が飛ぶと再現する）。
   * ここで一度でも捕まえたら以後の呼び出しは無条件で no-op にする（同じ fd へ何度も
   * 突っ込んで同じ例外を繰り返させない）。
   *
   * さらに、no-op にするだけでは **state() が 'running' のまま**になり、
   * 「画面上は動いているのに入力が無言で捨てられる」状態を作ってしまう
   * （前ラウンドのレビュー minor 指摘。実測でも窓を捉えた瞬間の state() は 5 回中 4 回
   * 'running' だった）。fd が死んでいると分かった時点でセッションは終了しているので、
   * ここで終了を確定して UI にも1回だけ通知する（本物の onExit が後から届いても
   * finalizedGen ラッチで二重発火しない）。終了コードは OS から取れないため -1
   * （クライアントの既定と同じ「不明」値）を使う。
   */
  function markPtyDead(op: 'write' | 'resize', err: unknown): void {
    if (ptyDead) return; // 既知の死。二重ログしない。
    ptyDead = true;
    console.error(
      `[sme] pty ${op} が失敗しました（プロセスは既に終了している可能性）。継続します:`,
      err instanceof Error ? err.message : err,
    );
    finalizeExit(-1);
  }

  /** SIGTERM → 猶予 → 強制 kill。編集途中の強制終了を既定にしない。 */
  const GRACEFUL_EXIT_MS = 3000;
  async function stopGracefully(): Promise<void> {
    const target = pty;
    if (target === null) return;
    liveDataSub?.dispose();
    liveDataSub = null;
    const exited = new Promise<void>((resolve) => {
      const off = target.onExit(() => { off.dispose(); resolve(); });
    });
    try {
      target.kill('SIGTERM');
    } catch {
      // 既に死んでいる場合は次の強制 kill も no-op になる。
    }
    const timedOut = await Promise.race([
      exited.then(() => false),
      new Promise<boolean>((res) => setTimeout(() => res(true), GRACEFUL_EXIT_MS)),
    ]);
    if (timedOut) {
      try {
        // SIGTERM で終わらなかった場合の最終手段。node-pty の Unix 実装は kill(signal?) の
        // 既定シグナルが SIGHUP（トラップ可能）のため、引数無し kill() では SIGTERM/SIGHUP
        // を両方トラップするプロセスを終了させられない。SIGKILL は捕捉・無視不可能なので
        // ここでは明示する（Windows では node-pty がシグナル引数自体を無視して強制終了する
        // ため、明示しても既定と同じ挙動のまま安全）。
        target.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
    pty = null;
    tool = null;
    sid = null;
  }

  const api = {
    /**
     * 既存セッションが running 中は「要求ツールが現行ツールと同じか」を確認して
     * 同じなら { ok: true }、違えば tool-mismatch で拒否する
     * （projectRoot が変わっていても既存セッションをそのまま返す — 単一セッション設計。
     * projectRoot を変えて再起動したい場合は先に killAll() すること）。
     */
    async ensure(opts: EnsureOpts): Promise<EnsureResult> {
      const wanted = opts.tool ?? DEFAULT_AI_TOOL;
      // 起動中なら「同じツールか」を必ず確認する。旧実装は opts を見ずに ok を返していたため、
      // 別タブが別ツールを選ぶと「表示は Codex・実体は Claude」になった（外部レビュー P1-1）。
      if (pty !== null) {
        return tool === wanted
          ? { ok: true }
          : {
              ok: false,
              error: `いま動いているのは ${AI_TOOLS[tool ?? DEFAULT_AI_TOOL].label} です。切り替えるには切替操作を使ってください。`,
              code: 'tool-mismatch',
              actualTool: tool ?? DEFAULT_AI_TOOL,
            };
      }
      if (!isSaneProjectRoot(opts.projectRoot)) {
        return {
          ok: false,
          error:
            'プロジェクトの保存先（HARNESS_PROJECT_ROOT）がホームやドライブ直下を指しています。専用フォルダを指定してください。',
        };
      }
      if (!existsSync(opts.projectRoot)) {
        return { ok: false, error: `プロジェクトの保存先が見つかりません: ${opts.projectRoot}` };
      }
      const adapter = AI_TOOLS[wanted];
      const loc = await resolveToolForPty(adapter, opts.editorDir, opts.env);
      if (loc === null) {
        return { ok: false, error: toolMissingMessage(adapter), code: 'not-found' };
      }
      if (loc.source !== 'test-override') {
        const v = await checkToolVersion(adapter, loc);
        if (v.ok === false) {
          return {
            ok: false,
            code: 'too-old',
            error: toolTooOldMessage(adapter, v.found),
          };
        }
      }
      // I-3: node-pty の動的 import。ネイティブモジュールのロード失敗を dev サーバーの
      // 起動失敗に波及させず、ここで { ok: false } に落として AI タブだけがエラーを出す。
      const nodePtyRoot = nodePtyPackageRoot();
      if (nodePtyRoot !== null) {
        const helper = ensureNodePtySpawnHelperExecutable(nodePtyRoot);
        if (!helper.ok) {
          return {
            ok: false,
            error:
              `ターミナル補助プログラムの実行権限を復旧できませんでした（${helper.error}）。` +
              'エディタを読み書き可能なフォルダへ移して、もう一度接続してください。',
          };
        }
      }
      let ptySpawn: typeof PtySpawnFn;
      try {
        ({ spawn: ptySpawn } = await import('node-pty'));
      } catch (err) {
        return {
          ok: false,
          error:
            `ターミナル機能の読み込みに失敗しました（${err instanceof Error ? err.message : String(err)}）。` +
            'AI タブ以外の機能は通常どおり使えます。',
        };
      }
      // await の間に別の ensure() が先に spawn していたら、そちらを尊重して二重 spawn しない。
      // このとき「要求ツールが同じか」も必ず見る（並行 ensure で別ツールを取り違えない）。
      if (pty !== null) {
        return tool === wanted
          ? { ok: true }
          : {
              ok: false,
              error: `いま動いているのは ${AI_TOOLS[tool ?? DEFAULT_AI_TOOL].label} です。`,
              code: 'tool-mismatch',
              actualTool: tool ?? DEFAULT_AI_TOOL,
            };
      }
      // C-1 派生バグ（AAA G-1）: ring はここまで switchTool() だけがクリアしていた。
      // しかし ensure() がここまで到達する経路は「まっさらな初回起動」だけでなく
      // 「pty が自然終了した後の再起動」（AiTerminal.tsx の exited → restart ボタン）
      // も通る。後者でクリアしないと、新セッションの scrollback に旧セッション
      // （直前まで動いていた別の会話）の出力が混ざって再生される。switchTool の
      // 「旧ツールの履歴を新しい端末に再生しない」という設計判断は、そもそも
      // 「新しい pty を spawn するたび」に成立すべき不変条件であり、経路（切替 or
      // 自然終了後の再起動）で区別する理由がない。ここで一元的にクリアする。
      ring = '';
      theme = opts.theme ?? 'dark';
      const prep = adapter.prepare?.({ editorDir: opts.editorDir, env: opts.env });
      prepareNotes = prep?.notes ?? [];
      const { env, removed } = sanitizeEnv(opts.env, adapter.billingEnvKeys);
      removedEnvKeys = removed;
      const port = opts.port ?? 2109;
      const secret = randomBytes(32).toString('hex');
      const cliToken = randomBytes(32).toString('hex');
      // 編集指示の送り方（設計）: hooks は Claude にだけ入れる。パスがシェルで解釈される形なら入れない（状態は「分からない」）。
      const hookScript = wanted === 'claude' && claudeHookSettings(aiHookScript()) !== null ? aiHookScript() : null;
      const spawnEnv = {
        ...env,
        ...(prep?.env ?? {}),
        // src/cli/bin: AI が使う harness-editor コマンドの置き場（tools/ は setup が ffmpeg を置く追跡外のフォルダなので使わない）。接続先と合言葉は、この端末の中の harness-editor だけが使う。
        PATH: buildPtyPath(env.PATH ?? env.Path, loc.file, process.execPath, undefined, [join(opts.editorDir, 'src', 'cli', 'bin')]),
        SME_AI_HOOK_URL: `http://127.0.0.1:${port}/api/ai/hooks`,
        SME_AI_HOOK_TOKEN: secret,
        HARNESS_EDITOR_URL: `http://127.0.0.1:${port}`,
        HARNESS_EDITOR_TOKEN: cliToken,
      };
      // Windows は `Path` と `PATH` が別キーで届くことがある。片方だけ書き戻すと
      // node-pty へ渡る環境が食い違う（実際の子プロセスが見るのは大文字小文字を
      // OS が同一視する片方のみとは限らない）ため、両方を揃える。
      if (process.platform === 'win32') (spawnEnv as Record<string, string>).Path = spawnEnv.PATH;
      // 最初の依頼。道具が引数の形を決める時（Antigravity は位置引数を読まないので --prompt-interactive）はそれに従い、無ければ末尾に足す。
      // 試験の偽物（test-override）にも同じ形で渡す（偽物で引数の形を確かめられるように）。
      const firstPrompt = opts.firstPrompt || null;
      const tail = adapter.promptArgs ? adapter.promptArgs(firstPrompt) : firstPrompt ? [firstPrompt] : [];
      const args =
        opts.purpose === 'login' && adapter.loginArgs !== null
          ? [...loc.args, ...adapter.loginArgs]
          : loc.source === 'test-override'
            ? [...loc.args, ...tail]
            : [...loc.args, ...adapter.launchArgs(theme, hookScript ? { script: hookScript } : undefined), ...(prep?.args ?? []), ...tail];
      ptyDead = false;
      try {
        pty = ptySpawn(loc.file, args, {
          name: 'xterm-256color',
          cols: 80,
          rows: 24,
          cwd: opts.projectRoot,
          env: spawnEnv as { [k: string]: string },
        });
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
      tool = wanted;
      startedAtMs = Date.now();
      sid = randomUUID();
      exitCode = null;
      exitReason = null;
      // stale ハンドラガード: 世代カウンタ方式。spawn 成功直後に自分の世代番号を
      // 確定させ、以後 generation が進んでいたら（＝別の ensure が新世代を spawn
      // した）自分は stale として扱う。
      // 旧方式（`pty !== null && pty !== self`）は pty が一度 null に戻ると
      // （後続世代が exit 済みだと）それより前の世代の遅延 exit まで
      // 「stale ではない」と誤判定してしまうバグがあった
      // （世代A→kill→世代B→Bのexit確定(pty=null)→Aの遅延exitが割り込み、
      // pty===null かつ pty!==selfA が false になるため通ってしまい、
      // exitCode/exitFns を古い値で二重上書きする）。null 状態に依存しない
      // 世代比較にすることでこの穴を塞ぐ。
      const myGen = ++generation;
      const isStale = (): boolean => myGen !== generation;
      const self = pty;
      // OSC 応答器はこのセッション専用に作る。マネージャ単位で使い回すと、跨ぎ検出用に
      // 保持している旧セッションの末尾バイトが新セッションの先頭と連結され、誤応答しうる。
      const respondOsc = createOscColorResponder(() => terminalColorsFor(theme));
      const dataSub = self.onData((chunk) => {
        if (isStale()) return; // 旧インスタンスの遅延 data を新セッションの ring/リスナーに混ぜない
        // 「スリープさせない」: AI の端末が出力している間は、知らせの途絶える長い自走でも作業中とみなす（keepAwake.ts の aiKnownWorking）。
        noteAiOutput();
        // OSC 10/11 の問い合わせに即答する。ring への蓄積・リスナー配布より先に判定する
        // （クライアントの xterm はこの時点でまだ存在しないため間に合わない）。
        for (const reply of respondOsc(chunk)) {
          try {
            // プロセス終了直後に data イベントが届く極小の窓（onExit で dataSub を
            // dispose するまでの間）では、終了済み pty への write になりうる。
            // onData は同期コールバックのため、ここで例外を投げると dev サーバー
            // 自体を落としかねない。配色が一瞬反映されないだけで端末機能自体は
            // 継続できるので、失敗は黙って捨てる。
            if (pty === self) self.write(reply);
          } catch {
            // 上記コメントの通り、握りつぶして dev サーバーを道連れにしない。
          }
        }
        ring = (ring + chunk).slice(-SCROLLBACK_MAX);
        for (const fn of dataFns) fn(chunk);
      });
      const exitSub = self.onExit(({ exitCode: code }) => {
        // 自インスタンスの購読は確定時に必ず後始末する（disposable は二重 dispose 安全）。
        dataSub.dispose();
        exitSub.dispose();
        if (liveDataSub === dataSub) liveDataSub = null;
        if (isStale()) return; // 既に新セッションが立っている → pty/exitCode を触らない
        // markPtyDead が先に終了を確定していれば finalizeExit は no-op（二重発火しない）。
        finalizeExit(code);
      });
      liveDataSub = dataSub;
      hookSecret = secret;
      cliSecret = cliToken;
      cliEnv = { PATH: spawnEnv.PATH, HARNESS_EDITOR_URL: spawnEnv.HARNESS_EDITOR_URL, HARNESS_EDITOR_TOKEN: cliToken };
      const spawnedInfo: PtySpawnInfo = { sessionId: sid!, tool: wanted, withPrompt: firstPrompt !== null, hooks: hookScript !== null || loc.source === 'test-override' };
      for (const fn of spawnFns) fn(spawnedInfo);
      return { ok: true };
    },
    write(data: string): void {
      if (pty === null || ptyDead) return;
      try {
        pty.write(data);
      } catch (err) {
        markPtyDead('write', err);
      }
    },
    resize(cols: number, rows: number): void {
      if (pty === null || ptyDead) return;
      if (!(cols > 0 && rows > 0 && cols <= 500 && rows <= 300)) return;
      try {
        pty.resize(cols, rows);
      } catch (err) {
        markPtyDead('resize', err);
      }
    },
    startedAt(): number | null {
      return pty === null ? null : startedAtMs;
    },
    /** 入力欄に貼るだけ（ESC[200~ … ESC[201~）。Enter は送らない。送るのは利用者（設計書 5）。 */
    paste(text: string): { ok: true } | { ok: false; error: string } {
      if (pty === null || tool === null || ptyDead) return { ok: false, error: 'AI が起動していません' };
      try {
        pty.write('\x1b[200~' + stripTerminalControls(text) + '\x1b[201~');
      } catch (err) {
        markPtyDead('write', err);
        return { ok: false, error: 'AI が起動していません' };
      }
      for (const fn of pasteFns) fn();
      return { ok: true };
    },
    onData(fn: (c: string) => void): () => void {
      dataFns.add(fn);
      return () => dataFns.delete(fn);
    },
    onExit(fn: (code: number, reason: PtyExitReason) => void): () => void {
      exitFns.add(fn);
      return () => exitFns.delete(fn);
    },
    scrollback(): string {
      return ring;
    },
    state(): 'idle' | 'running' | 'exited' {
      if (pty !== null) return 'running';
      return exitCode === null ? 'idle' : 'exited';
    },
    lastExitCode(): number | null {
      return exitCode;
    },
    lastExitReason(): PtyExitReason {
      return exitReason;
    },
    removedEnvKeys(): string[] {
      return [...removedEnvKeys];
    },
    currentTool(): AiToolId | null {
      return tool;
    },
    sessionId(): string | null {
      return sid;
    },
    /** hooks の知らせの合言葉を確かめる。今の起動の合言葉と一致すれば端末のセッション ID、違えば null。 */
    verifyHook(token: string): string | null {
      if (hookSecret === null || sid === null || pty === null) return null;
      const given = Buffer.from(token), expected = Buffer.from(hookSecret);
      return given.length === expected.length && timingSafeEqual(given, expected) ? sid : null;
    },
    /** harness-editor コマンドの合言葉を確かめる。今の起動の合言葉と一致すれば端末のセッション ID、違えば null。 */
    verifyCli(token: string): string | null {
      if (cliSecret === null || sid === null || pty === null) return null;
      const given = Buffer.from(token), expected = Buffer.from(cliSecret);
      return given.length === expected.length && timingSafeEqual(given, expected) ? sid : null;
    },
    /** 今の端末に渡した PATH・接続先・合言葉。端末が無ければ null。 */
    cliCheckEnv(): { PATH: string; HARNESS_EDITOR_URL: string; HARNESS_EDITOR_TOKEN: string } | null {
      return pty === null ? null : cliEnv;
    },
    onSpawn(fn: (info: PtySpawnInfo) => void): () => void {
      spawnFns.add(fn);
      return () => { spawnFns.delete(fn); };
    },
    /** 入力欄に貼れた時に呼ぶ（ボタンの依頼・サーバーの依頼など paste を通るもの全部）。 */
    onPaste(fn: () => void): () => void {
      pasteFns.add(fn);
      return () => { pasteFns.delete(fn); };
    },
    /** prepare が出した注意書き（隔離できなかった等）。UI がそのまま表示する。 */
    notes(): string[] {
      return [...prepareNotes];
    },
    killAll(): void {
      // kill 対象セッションの出力購読は即座に止める（死にゆくプロセスの遅延出力が
      // ring/リスナーへ混ざるのを防ぐ）。onExit は実際の終了確定まで生かす
      // （state() が 'exited' に遷移する契機はこの確定イベントのため）。
      liveDataSub?.dispose();
      liveDataSub = null;
      pty?.kill();
      pty = null;
      tool = null;
      sid = null;
    },
    setInvalidateWriter(fn: (() => void) | null): void {
      invalidateWriter = fn;
    },

    /**
     * ツール切替の原子的操作。停止と起動を別 API に分けるとクライアントが 2 段階で
     * 組み立てることになり、2 タブ操作・連打で「表示は Codex・実体は Claude」や
     * 「旧タブの writer が新 pty に書き込む」が起きる（外部レビュー P1-2）。
     * 手順: writer 失効 → 穏当終了 → scrollback 破棄 → 新 spawn。mutex で直列化する。
     */
    async switchTool(opts: EnsureOpts & { tool: AiToolId }): Promise<SwitchResult> {
      // 契約: switchTool は throw しない（必ず SwitchResult を解決する）。
      // api.ensure() は spawn / node-pty 動的 import の失敗を { ok: false } に正規化しているが、
      // その内部で呼ばれる adapter.prepare?.() と checkToolVersion は素通しで、投げれば
      // ensure() ごと reject し、この run() や switchChain 経由で呼び出し側の promise が
      // reject してしまう（switchChain = next.catch() はチェーンの継続を守るだけで、
      // 呼び出し側に返す next 自体は守らない）。次タスクで HTTP 配線する側が
      // try/catch を書き忘れても未処理 rejection にならないよう、ここで丸ごと正規化する。
      const run = async (): Promise<SwitchResult> => {
        try {
          invalidateWriter?.();
          await stopGracefully();
          // 旧ツールの表示履歴を新しい端末に再生しない（確認文言「会話は残りません」と一致させる）。
          // ensure() 内でも spawn 直前に同じクリアを行うが、ここは ensure() が
          // spawn まで到達せず失敗した場合（tool-not-found 等）にも「会話は残りません」の
          // 約束を守るためのもの。両者は経路が違うため重複ではない。
          ring = '';
          const r = await api.ensure(opts);
          if (!r.ok) return { ok: false, error: r.error, code: r.code === 'tool-mismatch' ? undefined : r.code };
          return {
            ok: true,
            actualTool: opts.tool,
            sessionId: sid ?? '',
            notes: [...prepareNotes],
          };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      };
      const next = switchChain.then(run, run);
      switchChain = next.catch(() => undefined);
      return next;
    },
  };
  return api;
}

export type PtySessionManager = ReturnType<typeof createPtySessionManager>;

export const ptySessions = createPtySessionManager();
