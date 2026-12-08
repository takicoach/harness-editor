/**
 * AI ツールのアダプタ定義。ツールごとの差分（起動引数・課金系環境変数・
 * 起動前の環境準備）をこの 1 枚に閉じ込め、他のモジュールは AiToolId しか知らない。
 *
 * 安全設計: 起動できるのはこの AI_TOOLS に載っているものだけ（許可リスト）。
 * API 境界では isAiToolId を通し、ユーザー入力の文字列が spawn の引数へ届く経路を作らない。
 */
import { fileURLToPath } from 'node:url';
import { type AiToolId } from '../shared/aiToolId';
import { AI_HOOK_EVENTS } from './aiAgentState';
import { CLI_BRIEF } from '../shared/cliGuide';
import { applyCodexCliFiles, prepareCodexHome } from './codexHome';

// クライアント（aiToolSwitcher.ts）は shared 側を直接読む。サーバー側の
// 呼び出し元の利便のためここからも re-export する。
export { type AiToolId, DEFAULT_AI_TOOL, isAiToolId } from '../shared/aiToolId';

export interface PrepareResult {
  /** pty に追加で渡す環境変数。 */
  env: Record<string, string>;
  /** UI に出す注意書き（無ければ空配列）。 */
  notes: string[];
  /** 起動の引数に足す物（専用の設定フォルダを使えない時の案内など）。 */
  args?: string[];
}

export interface AiToolAdapter {
  id: AiToolId;
  /** UI 表示名。 */
  label: string;
  /** which/where で探す実行ファイル名。 */
  binName: string;
  /** ボタン1つ導入の対象なら npm パッケージ、対象外なら null。版は固定しない（導入の仕事が最新版を調べて入れる）。 */
  installPackage: { name: string } | null;
  /** 起動前に満たすべき最低版（`<bin> --version` と比較）。これより古い候補は、道具を探す時に飛ばす。不要なら null。 */
  minVersion: string | null;
  /** 起動の確かめで `--help` に載っているべき引数（起動で使う引数）。載っていない版は、起動で落ちるので切り替えない。 */
  requiredHelpFlags: readonly string[];
  /** 既定で pty に渡さない課金系環境変数。 */
  billingEnvKeys: readonly string[];
  /** 起動引数。hooks は Claude にだけ効く（編集指示の送り方。Codex は使わない）。接続先は引数ではなく端末の環境変数（HARNESS_EDITOR_URL）で渡す。 */
  launchArgs(theme: 'light' | 'dark', hooks?: { script: string }): string[];
  /**
   * 最初の依頼を起動の引数にする（無い道具は今どおり、依頼をそのまま引数の末尾に足す）。
   * prompt が null の時（AI タブを開いただけの起動）も呼ぶ。案内を起動の引数で渡せない道具が、依頼の頭に案内を付けるため。
   * ログインのための起動（loginArgs）では呼ばない。
   */
  promptArgs?(prompt: string | null): string[];
  /** 起動前の環境準備(副作用があるツールのみ)。 */
  prepare?(ctx: { editorDir: string; env: NodeJS.ProcessEnv }): PrepareResult;
  /** ログインのための起動の引数。null なら作業用と同じ起動（AI の画面がログインを案内する）。 */
  loginArgs: readonly string[] | null;
  /**
   * 端末なしでログインする命令の引数（「AI の準備」の「ログインする」ボタン。設計 6 節・計画 B2a）。
   * 起動するとブラウザが開き、ログインが済むと終わる（2026-11-17 に実物で確かめた）。AI タブの端末用の loginArgs とは別に持つ。
   * null は端末なしのログインの命令が無い道具（Antigravity）。「AI の準備」はログインのボタンを出さず、AI タブで起動した時に道具の画面がログインを案内する。
   */
  browserLoginArgs: readonly string[] | null;
  /** 終了直前の出力がこれに当たれば「ログインが切れた」とみなす。null なら見分けない。 */
  authFailure: RegExp | null;
}

/** hooks から呼ぶ知らせのプログラム（設計「送り方」）。合言葉と受け口は起動の環境変数（SME_AI_HOOK_TOKEN・SME_AI_HOOK_URL）で渡す。 */
export function aiHookScript(): string { return fileURLToPath(new URL('./aiHookNotify.mjs', import.meta.url)); }
/** 状態行のプログラム（AI の使用量を下端の帯へ送る。aiUsage.ts）。合言葉と受け口は hooks と同じ起動の環境変数で渡す。 */
export function aiUsageStatusLineScript(): string { return fileURLToPath(new URL('./aiUsageStatusLine.mjs', import.meta.url)); }
/** --settings の statusLine。パスがシェルで解釈される形なら作らない（使用量が帯に出ないだけ）。 */
export function claudeStatusLineSettings(script: string): Record<string, unknown> | null {
  if (/["$`\\\r\n]/.test(script)) return null;
  return { type: 'command', command: `node "${script}"`, padding: 0 };
}
/** --settings の hooks。パスに引用符・$・`・\・改行がある時はシェルで解釈されるので作らない（状態は「分からない」＝貼るだけになる）。 */
export function claudeHookSettings(script: string): Record<string, unknown> | null {
  if (/["$`\\\r\n]/.test(script)) return null;
  return Object.fromEntries(AI_HOOK_EVENTS.map(event => [event, [{ hooks: [{ type: 'command', command: `node "${script}" ${event}`, timeout: 5 }] }]]));
}

const CLAUDE: AiToolAdapter = {
  id: 'claude',
  label: 'Claude',
  binName: 'claude',
  installPackage: { name: '@anthropic-ai/claude-code' },
  // 下の起動引数と harness-editor コマンドは実機で確認済み。
  minVersion: '2.1.220',
  requiredHelpFlags: ['--append-system-prompt', '--strict-mcp-config', '--settings', '--no-chrome'],
  billingEnvKeys: [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'CLAUDE_CODE_USE_BEDROCK',
    'CLAUDE_CODE_USE_VERTEX',
    'AWS_BEARER_TOKEN_BEDROCK',
  ],
  /**
   * 設定は `--settings` で注入し、ユーザーの ~/.claude/settings.json を汚さない。テーマもここで渡す（起動時に固定）。
   * `--no-chrome`: Claude Code 本体の「Claude in Chrome」（ブラウザを操作する連携）を切る。エディタは使わないのに、
   * 利用者の設定で既定が ON だと、AI がブラウザを開こうとして Chrome 拡張の導入を求める案内が出る（2.1.220 に有ることを確認）。
   */
  launchArgs(theme, hooks) {
    const hookSettings = hooks ? claudeHookSettings(hooks.script) : null;
    // 使用量（下端の帯）: hooks と同じく AI タブの通常の起動だけで、Claude Code が状態行に渡す rate_limits を帯へ送る。
    // AI タブの中の状態行だけが置き換わる（利用者の ~/.claude/settings.json は変えない）。
    const statusLine = hookSettings ? claudeStatusLineSettings(aiUsageStatusLineScript()) : null;
    // 案内は画面に見えない追記の指示で渡し、
    // 他の MCP は読ませず（設定なしの --strict-mcp-config）、harness-editor の実行だけを確認なしにする。
    return ['--append-system-prompt', CLI_BRIEF, '--strict-mcp-config',
      '--settings', JSON.stringify({ theme, permissions: { allow: ['Bash(harness-editor:*)'] }, ...(hookSettings ? { hooks: hookSettings } : {}), ...(statusLine ? { statusLine } : {}) }), '--no-chrome'];
  },
  loginArgs: null,
  // --claudeai は契約（有料プラン）のログイン。--console（API の従量課金）は使わない。
  browserLoginArgs: ['auth', 'login', '--claudeai'],
  authFailure: null,
};

const CODEX: AiToolAdapter = {
  id: 'codex',
  label: 'Codex',
  binName: 'codex',
  // 2026-11-17 本人の指示で、Codex も管理フォルダへ最新版を入れる（以前は「入っているものだけ出す」方針で対象外）。
  installPackage: { name: '@openai/codex' },
  minVersion: '0.145.0',
  // 起動の引数 -c の長い形。--help には長い形で載る。
  requiredHelpFlags: ['--config'],
  // CODEX_ACCESS_TOKEN は ChatGPT サブスク認証なので除去しない（除去すると無料経路が壊れる）。
  billingEnvKeys: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
  /**
   * codex には `--strict-mcp-config` 相当が無く、`-c mcp_servers={}` でも既存サーバーは
   * 消えない（実測）。そのため他 MCP の遮断は引数ではなく prepare の隔離 CODEX_HOME で行う。
   * theme は使わない: `tui.theme` は構文ハイライト専用で TUI の地色を変えられないため
   * （実測）。配色は oscColorReply による OSC 10/11 応答で追従させる。引数に theme を
   * 残すのは、将来 codex が地色設定を持ったときに他を触らず足せるようにするため。
   */
  launchArgs() {
    // 更新の確認を切る。古い版は起動時に「Update now」を既定の選択にした画面を出し、最初の Enter で npm install -g が走る（第 0 段で観測）。
    return ['-c', 'check_for_update_on_startup=false'];
  },
  prepare(ctx) {
    // 案内（AGENTS.md）と、harness-editor を確認なしで実行させる規則を、専用の設定フォルダに置く（置けない時の扱いは applyCodexCliFiles）。
    return applyCodexCliFiles(prepareCodexHome(ctx.editorDir), CLI_BRIEF);
  },
  /**
   * Codex のログアウトは OpenAI 側で合鍵を無効にし、隔離 home の auth.json（~/.codex/auth.json へのリンク）
   * だけを消す。再起動で prepare がリンクを張り直すと無効な合鍵を読み、TUI はログイン画面を出さずに
   * `account/read failed during TUI bootstrap: ... unauthorized (401)` で終わる（2026-10-12 実測・0.161）。
   * `codex login status` はファイルの有無しか見ないので、終了時の出力で見分け、ログインは `codex login` で行う。
   */
  loginArgs: ['login'],
  browserLoginArgs: ['login'],
  authFailure: /unauthorized \(401\)|sign in again/i,
};

/** Antigravity の最初の依頼が無い時に、案内の後に付ける 1 文（返事が 1 回だけ出る。notes で知らせる）。 */
export const ANTIGRAVITY_READY_PROMPT = '準備ができたら「準備できました」とだけ返してください。';

/**
 * Antigravity（Google の CLI。実行ファイル名 agy）。2026-11-28 に版 1.5.18 で確かめた事だけに頼る:
 * - 位置引数の依頼は読まれない（本体が「-p/--print, -i/--prompt-interactive, stdin からしか読まない」と出す）。最初の依頼は --prompt-interactive で渡す。
 * - --settings は「その回だけ・保存しない」の settings.json の JSON。許可の規則は command(<前置き>)。利用者の ~/.gemini は書き換えない。
 * - Claude の --append-system-prompt に当たる物は確かめられていない。案内（CLI_BRIEF）は最初の依頼の頭に付ける。
 */
const ANTIGRAVITY: AiToolAdapter = {
  id: 'antigravity',
  label: 'Antigravity',
  binName: 'agy',
  // npm のパッケージではない（Google の導入スクリプトで入れる）。入っている物だけ出す（Codex が以前そうだった扱い）。
  installPackage: null,
  minVersion: '1.5.0',
  requiredHelpFlags: ['--prompt-interactive', '--settings'],
  // 従量課金の合鍵・Vertex AI へ切り替える旗。サブスクのログインでの利用を、利用者の気付かない課金へ変えないため外す。
  billingEnvKeys: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI'],
  /**
   * harness-editor コマンドだけを確認なしにする（全許可の --dangerously-skip-permissions は使わない）。
   * theme は使わない: 環境変数 AGY_CLI_THEME はあるが値の形が分からず、誤った値で起動が落ちるのを避ける（配色は OSC 10/11 の応答に任せる）。
   * hooks も使わない（知らせの仕組みは Claude にだけある。編集指示は Codex と同じ「貼るだけ」になる）。
   */
  launchArgs() {
    return ['--settings', JSON.stringify({ permissions: { allow: ['command(harness-editor)'] } })];
  },
  promptArgs(prompt) {
    return ['--prompt-interactive', `${CLI_BRIEF}\n\n${prompt ?? ANTIGRAVITY_READY_PROMPT}`];
  },
  prepare() {
    // 更新の画面が起動直後の Enter を奪わないように、自動更新を切る。
    return {
      env: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
      notes: ['Antigravity には起動の時に使い方の案内を送るため、最初に 1 回だけ短い返事が出ます。'],
    };
  },
  /**
   * 引数付きで起動すると、未ログインの時は「Launch the CLI without arguments to sign in.」と出て終わる（実機）。
   * ログインのための起動は引数なし（空の配列）にして、本体の案内どおりにする。端末なしで終わるログインの命令は見つかっていない。
   */
  loginArgs: [],
  browserLoginArgs: null,
  // 確かめた文言（未ログインの agy が出す「Launch the CLI without arguments to sign in.」）そのものだけで見分ける。広い言い回しは別の案内（MCP のログインなど）を取り違える。
  authFailure: /Launch the CLI without arguments to sign in/i,
};

export const AI_TOOLS: Record<AiToolId, AiToolAdapter> = { claude: CLAUDE, codex: CODEX, antigravity: ANTIGRAVITY };
