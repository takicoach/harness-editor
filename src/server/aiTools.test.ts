import { describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AI_TOOLS, DEFAULT_AI_TOOL, aiUsageStatusLineScript, claudeHookSettings, claudeStatusLineSettings, isAiToolId } from './aiTools';
import { CLI_BRIEF } from '../shared/cliGuide';
import { CODEX_CLI_RULES, codexRuntimeDir } from './codexHome';

describe('isAiToolId', () => {
  it('許可リストのみ通す', () => {
    expect(isAiToolId('claude')).toBe(true);
    expect(isAiToolId('codex')).toBe(true);
  });
  it('未知の値・型違いを弾く', () => {
    for (const v of ['gemini', 'CLAUDE', '', 'claude; rm -rf /', null, undefined, 1, {}]) {
      expect(isAiToolId(v)).toBe(false);
    }
  });
});

describe('DEFAULT_AI_TOOL', () => {
  it('claude（受講生の既定を変えない）', () => {
    expect(DEFAULT_AI_TOOL).toBe('claude');
  });
});

describe('claude アダプタ', () => {
  const t = AI_TOOLS.claude;

  it('Claude in Chrome を切って起動する（利用者の設定で既定が ON でも、拡張の導入を求める案内を出さない）', () => {
    expect(t.launchArgs('light').at(-1)).toBe('--no-chrome');
    expect(t.launchArgs('dark', { script: '/tmp/aiHookNotify.mjs' }).at(-1)).toBe('--no-chrome');
  });

  it('hooks を渡すと --settings に 5 つの知らせ（SessionStart・UserPromptSubmit・Stop・Notification・PermissionRequest）が入り、テーマは残る', () => {
    const script = '/Applications/Harness Editor/src/server/aiHookNotify.mjs';
    const settings = JSON.parse(AI_TOOLS.claude.launchArgs('dark', { script })[4]!);
    expect(settings.theme).toBe('dark');
    expect(Object.keys(settings.hooks).sort()).toEqual(['Notification', 'PermissionRequest', 'SessionStart', 'Stop', 'UserPromptSubmit']);
    expect(settings.hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: `node "${script}" Stop`, timeout: 5 }] }]);
    expect(settings.hooks.PermissionRequest).toEqual([{ hooks: [{ type: 'command', command: `node "${script}" PermissionRequest`, timeout: 5 }] }]);
  });
  it('Antigravity のログイン切れは、確かめた文言そのものだけで見分ける', () => {
    const failure = AI_TOOLS.antigravity.authFailure!;
    expect(failure.test('Error: Please sign in to view available models. Launch the CLI without arguments to sign in.')).toBe(true);
    expect(failure.test('Sign in to GitHub to use this MCP server')).toBe(false);
    expect(failure.test('Please sign in to continue')).toBe(false);
  });
  it('hooks を入れる起動では、使用量を帯へ送る状態行も入れる（パスが危ない時は入れない）', () => {
    const settings = JSON.parse(AI_TOOLS.claude.launchArgs('dark', { script: '/Applications/Harness Editor/src/server/aiHookNotify.mjs' })[4]!);
    expect(settings.statusLine).toEqual({ type: 'command', command: `node "${aiUsageStatusLineScript()}"`, padding: 0 });
    expect(aiUsageStatusLineScript()).toMatch(/aiUsageStatusLine\.mjs$/);
    for (const script of ['/tmp/a$b/x.mjs', '/tmp/a"b/x.mjs', 'C:\\Harness\\x.mjs']) expect(claudeStatusLineSettings(script)).toBeNull();
    expect(JSON.parse(AI_TOOLS.claude.launchArgs('light')[4]!).statusLine).toBeUndefined();
  });
  it('パスに $・引用符・\\ がある時は hooks を入れない（シェルで解釈されるため）。渡さなければテーマと実行の許可だけ', () => {
    for (const script of ['/tmp/a$b/x.mjs', '/tmp/a"b/x.mjs', 'C:\\Harness\\x.mjs']) expect(claudeHookSettings(script)).toBeNull();
    const plain = { theme: 'light', permissions: { allow: ['Bash(harness-editor:*)'] } };
    expect(JSON.parse(AI_TOOLS.claude.launchArgs('light', { script: '/tmp/a$b/x.mjs' })[4]!)).toEqual(plain);
    expect(JSON.parse(AI_TOOLS.claude.launchArgs('light')[4]!)).toEqual(plain);
  });

  it('--settings に theme を注入する', () => {
    expect(JSON.parse(AI_TOOLS.claude.launchArgs('light')[4] ?? '').theme).toBe('light');
    expect(JSON.parse(AI_TOOLS.claude.launchArgs('dark')[4] ?? '').theme).toBe('dark');
  });

  it('課金系キーは Anthropic 系 5 件', () => {
    expect([...t.billingEnvKeys].sort()).toEqual([
      'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'AWS_BEARER_TOKEN_BEDROCK',
      'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX',
    ]);
  });

  it('CODEX_ACCESS_TOKEN は除去対象に含めない', () => {
    expect(t.billingEnvKeys).not.toContain('CODEX_ACCESS_TOKEN');
  });

  it('自動導入の対象で、版は固定しない（最新版を入れる）。最低の版は第 0 段で通した 2.1.220', () => {
    expect(t.installPackage).toEqual({ name: '@anthropic-ai/claude-code' });
    expect(t.minVersion).toBe('2.1.220');
  });

  it('起動の確かめで --help に載っているべき引数は、起動で使う引数そのもの', () => {
    expect([...t.requiredHelpFlags]).toEqual(['--append-system-prompt', '--strict-mcp-config', '--settings', '--no-chrome']);
    const args = t.launchArgs('dark', { script: '/tmp/aiHookNotify.mjs' });
    for (const flag of t.requiredHelpFlags) expect(args).toContain(flag);
  });

  it('待機プロンプトは持たない（AI タブは待機せず、最初の依頼を起動の引数で渡す）', () => {
    expect(Object.hasOwn(AI_TOOLS.claude, 'waitingPrompt')).toBe(false);
    expect(Object.hasOwn(AI_TOOLS.codex, 'waitingPrompt')).toBe(false);
  });
});

describe('codex アダプタ', () => {
  const t = AI_TOOLS.codex;

  it('theme を渡しても引数は変わらない（tui.theme は構文ハイライト専用で地色を変えられない）', () => {
    expect(t.launchArgs('light')).toEqual(t.launchArgs('dark'));
  });

  it('課金系キーは OpenAI 系 2 件で、サブスク認証は除去しない', () => {
    expect([...t.billingEnvKeys].sort()).toEqual(['CODEX_API_KEY', 'OPENAI_API_KEY']);
    expect(t.billingEnvKeys).not.toContain('CODEX_ACCESS_TOKEN');
  });

  it('自動導入の対象（版は固定しない）', () => {
    expect(t.installPackage).toEqual({ name: '@openai/codex' });
  });

  it('起動の確かめで --help に --config が載っている事を見る（起動の -c の長い形）', () => {
    expect([...t.requiredHelpFlags]).toEqual(['--config']);
  });

  it('最低版が 0.145.0', () => {
    expect(t.minVersion).toBe('0.145.0');
  });

  it('prepare を持つ（隔離 CODEX_HOME を用意する）', () => {
    expect(typeof t.prepare).toBe('function');
  });
});

describe('codex の prepare', () => {
  it('CODEX_HOME を隔離ディレクトリへ向ける（アダプタ経由でも実ホーム非依存）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sme-aitools-prep-'));
    const fakeHome = mkdtempSync(join(tmpdir(), 'sme-aitools-home-'));
    mkdirSync(join(fakeHome, '.codex'), { recursive: true });
    writeFileSync(join(fakeHome, '.codex', 'auth.json'), '{"mode":"chatgpt"}');

    // AI_TOOLS.codex.prepare は deps を注入できない実アダプタ経由の呼び出しのため、
    // 素の呼び出しだと os.homedir() が実ホームを見てしまい環境依存になる。
    // os.homedir() は POSIX で $HOME、Windows で %USERPROFILE% を優先するため、
    // それを偽ホームへ差し替えることで公開シグネチャを変えずに実ホーム依存を断つ。
    const homeKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    const original = process.env[homeKey];
    process.env[homeKey] = fakeHome;
    try {
      const r = AI_TOOLS.codex.prepare?.({ editorDir: dir, env: {} });
      expect(r?.env.CODEX_HOME).toBe(codexRuntimeDir(dir, { homeDir: () => fakeHome }));
      expect(r?.notes).toEqual([]);
    } finally {
      if (original === undefined) {
        delete process.env[homeKey];
      } else {
        process.env[homeKey] = original;
      }
      rmSync(dir, { recursive: true, force: true });
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });
});

describe('harness-editor コマンドの起動の引数', () => {
  it('Claude: 見えない案内・他の MCP を読ませない・harness-editor の実行許可・Chrome 連携を切る', () => {
    const script = '/tmp/aiHookNotify.mjs';
    const args = AI_TOOLS.claude.launchArgs('dark', { script });
    expect(args.slice(0, 4)).toEqual(['--append-system-prompt', CLI_BRIEF, '--strict-mcp-config', '--settings']);
    expect(args.at(-1)).toBe('--no-chrome');
    expect(args).toHaveLength(6);
    expect(args).not.toContain('--mcp-config');
    const settings = JSON.parse(args[4]!);
    expect(settings.theme).toBe('dark');
    expect(settings.permissions).toEqual({ allow: ['Bash(harness-editor:*)'] });
    expect(settings.hooks).toEqual(claudeHookSettings(script));
    expect(JSON.parse(AI_TOOLS.claude.launchArgs('light')[4]!)).toEqual({ theme: 'light', permissions: { allow: ['Bash(harness-editor:*)'] } });
  });

  it('Codex: 更新の確認を切るだけ（案内と規則は専用の設定フォルダに置く）', () => {
    expect(AI_TOOLS.codex.launchArgs('light')).toEqual(['-c', 'check_for_update_on_startup=false']);
  });
});

describe('codex の prepare（案内と規則）', () => {
  /** HOME を偽のホームに差し替えて、実物のアダプタの prepare を流す。 */
  function withFakeHome<T>(withAuth: boolean, run: (editorDir: string, fakeHome: string) => T): T {
    const dir = mkdtempSync(join(tmpdir(), 'sme-aitools-cli-')), fakeHome = mkdtempSync(join(tmpdir(), 'sme-aitools-clihome-'));
    if (withAuth) { mkdirSync(join(fakeHome, '.codex'), { recursive: true }); writeFileSync(join(fakeHome, '.codex', 'auth.json'), '{"mode":"chatgpt"}'); }
    const homeKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME', original = process.env[homeKey];
    process.env[homeKey] = fakeHome;
    try { return run(dir, fakeHome); }
    finally {
      if (original === undefined) delete process.env[homeKey]; else process.env[homeKey] = original;
      rmSync(dir, { recursive: true, force: true }); rmSync(fakeHome, { recursive: true, force: true });
    }
  }

  it('専用の設定フォルダに案内と規則を置き、引数は足さない。ログインの合鍵のリンクは残る', () => {
    withFakeHome(true, (dir, fakeHome) => {
      const home = codexRuntimeDir(dir, { homeDir: () => fakeHome });
      const cli = AI_TOOLS.codex.prepare?.({ editorDir: dir, env: {} });
      expect(cli?.env.CODEX_HOME).toBe(home);
      expect(cli?.args).toBeUndefined();
      expect(cli?.notes).toEqual([]);
      expect(readFileSync(join(home, 'AGENTS.md'), 'utf8')).toBe(`${CLI_BRIEF}\n`);
      expect(readFileSync(join(home, 'rules', 'harness-editor.rules'), 'utf8')).toBe(CODEX_CLI_RULES);
      expect(existsSync(join(home, 'config.toml'))).toBe(false);
      expect(existsSync(join(home, 'auth.json'))).toBe(true);
    });
  });
});

describe('antigravity アダプタ（agy）', () => {
  const t = AI_TOOLS.antigravity;

  it('許可リストに入り、既定は claude のまま', () => {
    expect(isAiToolId('antigravity')).toBe(true);
    expect(isAiToolId('agy')).toBe(false);
    expect(DEFAULT_AI_TOOL).toBe('claude');
    expect(t).toMatchObject({ id: 'antigravity', label: 'Antigravity', binName: 'agy', minVersion: '1.5.0' });
  });

  it('npm のパッケージではないので自動導入しない（入っている物だけ使う）', () => {
    expect(t.installPackage).toBeNull();
  });

  it('起動の確かめで --help に載っているべき引数は、起動で使う --prompt-interactive と --settings', () => {
    expect([...t.requiredHelpFlags]).toEqual(['--prompt-interactive', '--settings']);
  });

  it('課金系キーは Gemini の合鍵・Google の合鍵・Vertex AI への切り替えの 3 件', () => {
    expect([...t.billingEnvKeys].sort()).toEqual(['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI']);
  });

  it('起動の引数は --settings の 1 組だけ。harness-editor の実行だけを確認なしにし、全許可の旗・テーマ・hooks は渡さない', () => {
    for (const args of [t.launchArgs('light'), t.launchArgs('dark', { script: '/tmp/aiHookNotify.mjs' })]) {
      expect(args).toHaveLength(2);
      expect(args[0]).toBe('--settings');
      expect(JSON.parse(args[1]!)).toEqual({ permissions: { allow: ['command(harness-editor)'] } });
      expect(args.join(' ')).not.toContain('dangerously');
    }
  });

  it('最初の依頼は --prompt-interactive の 1 つの値に、案内・空行・依頼の順で入れる（位置引数の依頼は読まれないため）', () => {
    expect(t.promptArgs?.('冒頭を詰めて')).toEqual(['--prompt-interactive', `${CLI_BRIEF}\n\n冒頭を詰めて`]);
  });

  it('最初の依頼が無い時も、案内と「準備できました」とだけ返す頼みを渡す', () => {
    expect(t.promptArgs?.(null)).toEqual(['--prompt-interactive', `${CLI_BRIEF}\n\n準備ができたら「準備できました」とだけ返してください。`]);
  });

  it('Claude と Codex は最初の依頼の形を持たない（今どおり末尾に足す）', () => {
    expect(AI_TOOLS.claude.promptArgs).toBeUndefined();
    expect(AI_TOOLS.codex.promptArgs).toBeUndefined();
  });

  it('prepare は自動更新を切る環境変数と、最初の短い返事の注意書きを返し、ファイルは作らない', () => {
    const r = t.prepare!({ editorDir: '/nonexistent-editor', env: {} });
    expect(r.env).toEqual({ AGY_CLI_DISABLE_AUTO_UPDATE: 'true' });
    expect(r.notes).toHaveLength(1);
    expect(r.notes[0]).toContain('1 回だけ短い返事');
    expect(r.args).toBeUndefined();
  });

  it('ログインは引数なしの起動（本体の案内どおり）、端末なしのログインの命令は無い', () => {
    expect(t.loginArgs).toEqual([]);
    expect(t.browserLoginArgs).toBeNull();
  });

  it('未ログインで終わった時の文言を「ログインが切れた」と見分ける。普段の出力は拾わない', () => {
    expect(t.authFailure?.test('Launch the CLI without arguments to sign in.')).toBe(true);
    expect(t.authFailure?.test('Please sign in to continue')).toBe(false);
    expect(t.authFailure?.test('準備できました')).toBe(false);
  });
});
