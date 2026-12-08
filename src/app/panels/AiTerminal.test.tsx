/**
 * @vitest-environment jsdom
 *
 * T24 修正ラウンド1のレビュー指摘（I1/I2）の回帰テスト。
 * xterm・実 WebSocket は jsdom で描画/通信できないため、WebSocket はここで
 * 何もしないフェイクに差し替え、'connected' までは進めない（既存の設計注記どおり
 * — 全面的な接続シナリオは e2e に委ねる）。ここで検証したいのは phase 機構から
 * 独立した「再確認」と「導入中」の配線そのもの。
 */
import { StrictMode } from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { AiTerminal } from './AiTerminal';
import { saveVoiceNoteEnabled } from '../layout/voiceNotePref';
import { AI_TOOL_STORAGE_KEY, type ToolInfo } from './aiToolSwitcher';
import { saveAiToolChoice } from './aiToolChoice';

class FakeWebSocket {
  onopen: (() => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) {}
  send(): void {}
  close(): void {}
}

const claudeTool = (over: Partial<ToolInfo> = {}): ToolInfo => ({
  id: 'claude', label: 'Claude', installed: false, versionOk: true, installable: true,
  path: null, source: null, status: 'missing', ...over,
});
const codexTool = (over: Partial<ToolInfo> = {}): ToolInfo => ({
  id: 'codex', label: 'Codex', installed: true, versionOk: true, installable: false,
  path: '/opt/homebrew/bin/codex', source: 'path', status: 'ready', ...over,
});

function jsonRes(body: unknown): Response {
  return { ok: true, json: async () => body } as Response;
}

beforeEach(() => {
  vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('AiTerminal — 再確認ボタン (I1)', () => {
  it('クリックのたびに /api/ai/tools?recheck=1 の GET が1回だけ飛ぶ', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith('/api/ai/login')) return jsonRes({ state: 'ok' });
      if (url === '/api/ai/presence') return jsonRes({ terminal: 'idle', tool: null, called: false, connected: false, focus: { primary: null, request: null, lastRead: null } });
      if (url.startsWith('/api/ai/tools')) {
        return jsonRes({ tools: [claudeTool({ status: 'unverified' }), codexTool()], current: null, notes: [] });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AiTerminal />);
    const btn = await screen.findByRole('button', { name: '再確認' });
    // 通常の初回取得は recheck 無しのまま（誤って常時 bypass にしていない）。
    expect(calls.some((u) => u === '/api/ai/tools')).toBe(true);
    calls.length = 0;
    fireEvent.click(btn);
    await waitFor(() => {
      expect(calls.filter((u) => u.includes('recheck'))).toHaveLength(1);
    });
    expect(calls.filter((u) => u.includes('recheck'))).toEqual(['/api/ai/tools?recheck=1']);
  });
});

describe('AiTerminal — 片方接続中でももう一方を導入できる (I2)', () => {
  it('codex が使える間に claude の「インストール」を押すと進捗が出て、完了で再検出が走る', async () => {
    let toolsCallCount = 0;
    let installPosted = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/ai/install' && init?.method === 'POST') {
        installPosted = true;
        return jsonRes({ ok: true });
      }
      // 道具ごとに導入の仕事が分かれたので、導入中の道具を ?tool= で渡す（計画 B1）。
      if (url === '/api/ai/install/status?tool=claude') {
        return jsonRes({ phase: 'done', log: ['done'] });
      }
      if (url.startsWith('/api/ai/login')) return jsonRes({ state: 'ok' });
      if (url === '/api/ai/presence') return jsonRes({ terminal: 'idle', tool: null, called: false, connected: false, focus: { primary: null, request: null, lastRead: null } });
      if (url.startsWith('/api/ai/tools')) {
        toolsCallCount++;
        return jsonRes({
          tools: [claudeTool(), codexTool()],
          // codex は既にサーバー側で起動中 → phase は 'starting' へ進み、
          // 'need-install'/'install-failed' のどちらでもなくなる（I2 が直す状況の再現）。
          current: 'codex',
          notes: [],
        });
      }
      if (url === '/api/pty/ensure' && init?.method === 'POST') {
        return jsonRes({ actualTool: 'codex', notes: [] });
      }
      if (url === '/api/pty/token') {
        return jsonRes({ token: 'tok' });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AiTerminal />);
    const installBtn = await screen.findByRole('button', { name: 'インストール' });

    fireEvent.click(installBtn);
    await waitFor(() => expect(installPosted).toBe(true));

    // 導入中はツール単位のインライン進捗が出る（全体 phase を占有する
    // 大画面「導入中…」には頼らない——codex 接続を邪魔しないため）。
    await screen.findByText('導入中…');

    const callsBeforePoll = toolsCallCount;
    await waitFor(() => expect(toolsCallCount).toBeGreaterThan(callsBeforePoll), { timeout: 5000 });
  }, 10000);
});

describe('AiTerminal — 声で入力は設定でオンにした時だけ', () => {
  afterEach(() => localStorage.removeItem('sme-voice-note-enabled'));
  it('オフの間は文字化の準備をせず、オンにした時点で準備を始める', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith('/api/ai/login')) return jsonRes({ state: 'ok' });
      if (url === '/api/ai/presence') return jsonRes({ terminal: 'idle', tool: null, called: false, connected: false, focus: { primary: null, request: null, lastRead: null } });
      if (url.startsWith('/api/ai/tools')) return jsonRes({ tools: [claudeTool({ status: 'unverified' }), codexTool()], current: null, notes: [] });
      if (url === '/api/voice-note/warm') return { ok: true, body: null } as Response;
      throw new Error('unexpected fetch: ' + url);
    }));
    render(<AiTerminal />);
    await screen.findByRole('button', { name: '再確認' });
    expect(calls).not.toContain('/api/voice-note/warm');
    saveVoiceNoteEnabled(true);
    await waitFor(() => expect(calls.filter((url) => url === '/api/voice-note/warm')).toHaveLength(1));
  });
});


describe('AiTerminal — 「AI の準備を開く」（計画 B2a）', () => {
  it('導入の案内に入口が 1 つ出て、押すと AI の準備が開く。閉じると道具の一覧を読み直す', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith('/api/ai/login')) return jsonRes({ state: 'unknown' });
      if (url.startsWith('/api/ai/tools')) return jsonRes({ tools: [claudeTool(), codexTool({ installed: false, status: 'missing', path: null, source: null })], current: null, notes: [] });
      if (url === '/api/setup/status') {
        return jsonRes({ ready: false, items: [
          { id: 'node', label: 'Node.js', state: 'ok', detail: null, installable: false },
          { id: 'ffmpeg', label: 'ffmpeg', state: 'ok', detail: null, installable: false },
          { id: 'chrome', label: 'Chrome（書き出し用）', state: 'ok', detail: null, installable: true },
          { id: 'cli', label: 'harness-editor コマンド', state: 'ok', detail: null, installable: false },
          { id: 'claude', label: 'Claude Code', state: 'missing', detail: null, installable: true, login: 'unknown' },
          { id: 'codex', label: 'Codex', state: 'missing', detail: null, installable: true, login: 'unknown' },
        ] });
      }
      throw new Error('unexpected fetch: ' + url);
    }));
    render(<AiTerminal />);
    const open = await screen.findByRole('button', { name: 'AI の準備を開く' });
    expect(screen.getAllByRole('button', { name: 'AI の準備を開く' })).toHaveLength(1);
    // 今のボタン（インストール）は残す。
    expect(screen.getAllByRole('button', { name: 'インストール' }).length).toBeGreaterThan(0);
    fireEvent.click(open);
    expect(await screen.findByRole('dialog', { name: 'AI の準備' })).toBeTruthy();
    await screen.findByRole('button', { name: '準備を始める' });
    const before = calls.filter((url) => url.startsWith('/api/ai/tools')).length;
    fireEvent.click(screen.getByRole('button', { name: 'あとでやる' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(calls.filter((url) => url.startsWith('/api/ai/tools')).length).toBe(before + 1));
  });
});

describe('AiTerminal — 「AI の準備」の後の読み直し（計画 B2c）', () => {
  type Row = { state: 'ok' | 'missing'; login: 'ok' | 'missing' | 'unknown' };
  const setupStatus = (claude: Row, codex: Row) => ({ ready: claude.login === 'ok' || codex.login === 'ok', items: [
    { id: 'node', label: 'Node.js', state: 'ok', detail: null, installable: false },
    { id: 'ffmpeg', label: 'ffmpeg', state: 'ok', detail: null, installable: false },
    { id: 'chrome', label: 'Chrome（書き出し用）', state: 'ok', detail: null, installable: true },
    { id: 'cli', label: 'harness-editor コマンド', state: 'ok', detail: null, installable: false },
    { id: 'claude', label: 'Claude Code', state: claude.state, detail: null, installable: true, login: claude.login },
    { id: 'codex', label: 'Codex', state: codex.state, detail: null, installable: true, login: codex.login },
  ] });
  const presence = { terminal: 'idle', tool: null, called: false, connected: false, focus: { primary: null, request: null, lastRead: null } };
  const readyClaude = claudeTool({ installed: true, status: 'ready', path: '/m/claude', source: 'managed' as ToolInfo['source'] });
  const missingCodex = codexTool({ installed: false, status: 'missing', path: null, source: null });

  /** サーバーの偽物。world を書き換えると、次に読んだ時から変わる（ダイアログの中で準備を終えた事にする）。 */
  function serve(world: { tools: ToolInfo[]; current: 'claude' | 'codex' | null; login: Record<string, string>; setup: unknown; toolsDown?: boolean; toolsGate?: Promise<void> }) {
    const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') posts.push({ url, body: JSON.parse(String(init.body ?? '{}')) as Record<string, unknown> });
      if (url.startsWith('/api/ai/login?tool=')) return jsonRes({ state: world.login[url.slice('/api/ai/login?tool='.length)] ?? 'unknown' });
      if (url === '/api/ai/presence') return jsonRes(presence);
      if (url.startsWith('/api/ai/tools')) {
        if (world.toolsGate) await world.toolsGate;
        if (world.toolsDown) return { ok: false, status: 500, json: async () => ({ error: '読めませんでした' }) } as Response;
        return jsonRes({ tools: world.tools, current: world.current, notes: [] });
      }
      if (url === '/api/setup/status') return jsonRes(world.setup);
      if (url === '/api/pty/ensure') return jsonRes({ actualTool: world.current ?? 'claude', notes: [] });
      if (url === '/api/pty/switch') {
        // 本物のサーバーと同じく、切り替えた後は切り替え先が動いている AI になる。
        world.current = (posts.at(-1)?.body.tool as 'claude' | 'codex' | undefined) ?? 'claude';
        return jsonRes({ actualTool: world.current, notes: [] });
      }
      if (url === '/api/pty/token') return jsonRes({ token: 'tok' });
      throw new Error('unexpected fetch: ' + url);
    }));
    return posts;
  }

  async function openSetup(): Promise<void> {
    fireEvent.click(await screen.findByRole('button', { name: 'AI の準備を開く' }));
    await screen.findByRole('dialog', { name: 'AI の準備' });
  }

  afterEach(() => localStorage.removeItem(AI_TOOL_STORAGE_KEY));

  it('導入の案内のまま残らない: 準備の中で入れた後に閉じると、確かめ直して起動へ進む', async () => {
    const world = { tools: [claudeTool(), missingCodex], current: null, login: {} as Record<string, string>,
      setup: setupStatus({ state: 'missing', login: 'unknown' }, { state: 'missing', login: 'unknown' }) };
    const posts = serve(world);
    render(<AiTerminal />);
    await openSetup();
    // ダイアログの中で Claude Code が入り、ログインもできた。
    world.tools = [readyClaude, missingCodex];
    world.login = { claude: 'ok' };
    world.setup = setupStatus({ state: 'ok', login: 'ok' }, { state: 'missing', login: 'unknown' });
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
    await waitFor(() => expect(posts.some((p) => p.url === '/api/pty/ensure')).toBe(true));
    expect(posts.find((p) => p.url === '/api/pty/ensure')?.body).toMatchObject({ tool: 'claude', purpose: 'work' });
  });

  it('「ログインする」のまま残らない: 準備の中でログインした後に閉じると、確かめ直して起動へ進む', async () => {
    const world = { tools: [readyClaude, missingCodex], current: null, login: { claude: 'missing' } as Record<string, string>,
      setup: setupStatus({ state: 'ok', login: 'missing' }, { state: 'missing', login: 'unknown' }) };
    const posts = serve(world);
    render(<AiTerminal />);
    await screen.findByRole('button', { name: 'ログインする' });
    // AI タブが「ログインする」を出した後に、ログインが済んだ（AI の準備は開いた時に読むので、その前に変える）。
    world.login = { claude: 'ok' };
    world.setup = setupStatus({ state: 'ok', login: 'ok' }, { state: 'missing', login: 'unknown' });
    await openSetup();
    fireEvent.click(await screen.findByRole('button', { name: '編集を始める' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(posts.some((p) => p.url === '/api/pty/ensure')).toBe(true));
    expect(screen.queryByRole('button', { name: 'ログインする' })).toBeNull();
    expect(posts.find((p) => p.url === '/api/pty/ensure')?.body).toMatchObject({ tool: 'claude', purpose: 'work' });
    // 選んだ AI が今の選択と同じなら、切り替えない。
    expect(posts.some((p) => p.url === '/api/pty/switch')).toBe(false);
  });

  it('まだ準備が終わっていなければ、確かめ直した上で同じ案内に戻る', async () => {
    const world = { tools: [readyClaude, missingCodex], current: null, login: { claude: 'missing' } as Record<string, string>,
      setup: setupStatus({ state: 'ok', login: 'missing' }, { state: 'missing', login: 'unknown' }) };
    const posts = serve(world);
    render(<AiTerminal />);
    await openSetup();
    fireEvent.click(screen.getByRole('button', { name: 'あとでやる' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByRole('button', { name: 'ログインする' })).toBeTruthy();
    expect(posts.some((p) => p.url === '/api/pty/ensure')).toBe(false);
  });

  it('閉じた後の読み直しに失敗しても、案内（「ログインする」）を消したまま止めない', async () => {
    const world = { tools: [readyClaude, missingCodex], current: null, login: { claude: 'missing' } as Record<string, string>,
      setup: setupStatus({ state: 'ok', login: 'missing' }, { state: 'missing', login: 'unknown' }), toolsDown: false };
    serve(world);
    render(<AiTerminal />);
    await openSetup();
    world.toolsDown = true;
    fireEvent.click(screen.getByRole('button', { name: 'あとでやる' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(screen.getByText(/読めませんでした/)).toBeTruthy());
    expect(screen.getByRole('button', { name: 'ログインする' })).toBeTruthy();
  });

  it('動いている端末は止めない: 閉じても起動・切り替えをやり直さず、接続も閉じない', async () => {
    const closes = vi.spyOn(FakeWebSocket.prototype, 'close');
    const codexReady = codexTool();
    const world = { tools: [claudeTool(), codexReady], current: 'codex' as const, login: { codex: 'ok' } as Record<string, string>,
      setup: setupStatus({ state: 'missing', login: 'unknown' }, { state: 'ok', login: 'ok' }) };
    const posts = serve(world);
    render(<AiTerminal />);
    await waitFor(() => expect(posts.filter((p) => p.url === '/api/pty/ensure')).toHaveLength(1));
    await openSetup();
    const closesBefore = closes.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // 読み直しが終わるのを待ってから、何もやり直していない事を見る。
    await waitFor(() => expect(screen.getAllByRole('radio').length).toBe(2));
    await new Promise((r) => setTimeout(r, 50));
    expect(posts.filter((p) => p.url === '/api/pty/ensure')).toHaveLength(1);
    expect(posts.some((p) => p.url === '/api/pty/switch')).toBe(false);
    expect(closes.mock.calls.length).toBe(closesBefore);
  });

  it('下端の帯で「次に頼む AI」を変えると、確認を出して切り替える。取り消すと選択を今の AI へ戻す（束 A O6）', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    const world = { tools: [readyClaude, codexTool()], current: 'codex' as 'claude' | 'codex' | null, login: { codex: 'ok', claude: 'ok' } as Record<string, string>,
      setup: setupStatus({ state: 'ok', login: 'ok' }, { state: 'ok', login: 'ok' }) };
    const posts = serve(world);
    render(<AiTerminal />);
    await waitFor(() => expect(posts.filter((p) => p.url === '/api/pty/ensure')).toHaveLength(1));
    // 動いている AI（codex）が選択に入る（帯の表示を実体とそろえる）。
    expect(localStorage.getItem(AI_TOOL_STORAGE_KEY)).toBe('codex');
    expect(screen.getByRole('radio', { name: 'Codex' }).getAttribute('aria-checked')).toBe('true');
    // 1 回目は取り消し: 切り替えず、選択は codex へ戻る。
    saveAiToolChoice('claude');
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(localStorage.getItem(AI_TOOL_STORAGE_KEY)).toBe('codex'));
    expect(posts.some((p) => p.url === '/api/pty/switch')).toBe(false);
    // 2 回目は切り替える。
    saveAiToolChoice('claude');
    await waitFor(() => expect(posts.find((p) => p.url === '/api/pty/switch')?.body).toMatchObject({ tool: 'claude' }));
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('AI タブを閉じている間に帯で選んだ AI は、開き直した時に確認を出して切り替える（動いている AI で上書きしない）', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const world = { tools: [readyClaude, codexTool()], current: 'codex' as 'claude' | 'codex' | null, login: { codex: 'ok', claude: 'ok' } as Record<string, string>,
      setup: setupStatus({ state: 'ok', login: 'ok' }, { state: 'ok', login: 'ok' }) };
    const posts = serve(world);
    saveAiToolChoice('claude');
    render(<AiTerminal />);
    await waitFor(() => expect(posts.find((p) => p.url === '/api/pty/switch')?.body).toMatchObject({ tool: 'claude' }));
    expect(confirm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Claude' }).getAttribute('aria-checked')).toBe('true'));
    expect(localStorage.getItem(AI_TOOL_STORAGE_KEY)).toBe('claude');
    await waitFor(() => expect(posts.filter((p) => p.url === '/api/pty/ensure').at(-1)?.body).toMatchObject({ tool: 'claude' }));
  });

  it('開き直した時の確認を取り消すと、動いている AI のまま選択もそろえる', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const world = { tools: [readyClaude, codexTool()], current: 'codex' as 'claude' | 'codex' | null, login: { codex: 'ok', claude: 'ok' } as Record<string, string>,
      setup: setupStatus({ state: 'ok', login: 'ok' }, { state: 'ok', login: 'ok' }) };
    const posts = serve(world);
    saveAiToolChoice('claude');
    render(<AiTerminal />);
    await waitFor(() => expect(posts.filter((p) => p.url === '/api/pty/ensure')).toHaveLength(1));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(posts.some((p) => p.url === '/api/pty/switch')).toBe(false);
    expect(localStorage.getItem(AI_TOOL_STORAGE_KEY)).toBe('codex');
  });

  it('AI タブの中で切り替えた後、自分の知らせで前の AI を選択へ書き戻さない（開き直しても確認を出さない）', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const world = { tools: [readyClaude, codexTool()], current: 'codex' as 'claude' | 'codex' | null, login: { codex: 'ok', claude: 'ok' } as Record<string, string>,
      setup: setupStatus({ state: 'ok', login: 'ok' }, { state: 'ok', login: 'ok' }) };
    const posts = serve(world);
    const view = render(<AiTerminal />);
    await waitFor(() => expect(posts.filter((p) => p.url === '/api/pty/ensure')).toHaveLength(1));
    fireEvent.click(screen.getByRole('radio', { name: 'Claude' }));
    await waitFor(() => expect(posts.find((p) => p.url === '/api/pty/switch')?.body).toMatchObject({ tool: 'claude' }));
    await new Promise((r) => setTimeout(r, 30));
    expect(localStorage.getItem(AI_TOOL_STORAGE_KEY)).toBe('claude');
    expect(confirm).toHaveBeenCalledTimes(1);
    // 開き直しても、選択（claude）と動いている AI（claude）が同じなので確認も切り替えも起きない。
    const ensures = posts.filter((p) => p.url === '/api/pty/ensure').length;
    view.unmount();
    render(<AiTerminal />);
    await waitFor(() => expect(posts.filter((p) => p.url === '/api/pty/ensure')).toHaveLength(ensures + 1));
    await new Promise((r) => setTimeout(r, 30));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(posts.filter((p) => p.url === '/api/pty/switch')).toHaveLength(1);
  });

  it('一覧が届く前に AI タブを閉じたら、開き直しの確認も切り替えもしない', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    let open!: () => void;
    const world = { tools: [readyClaude, codexTool()], current: 'codex' as 'claude' | 'codex' | null, login: { codex: 'ok', claude: 'ok' } as Record<string, string>,
      setup: setupStatus({ state: 'ok', login: 'ok' }, { state: 'ok', login: 'ok' }), toolsGate: new Promise<void>((r) => { open = r; }) };
    const posts = serve(world);
    saveAiToolChoice('claude');
    const view = render(<AiTerminal />);
    view.unmount();
    open();
    await new Promise((r) => setTimeout(r, 50));
    expect(confirm).not.toHaveBeenCalled();
    expect(posts.some((p) => p.url === '/api/pty/switch')).toBe(false);
    expect(localStorage.getItem(AI_TOOL_STORAGE_KEY)).toBe('claude');
  });

  it('Strict Mode の二重実行でも、開き直しの確認は 1 回だけ', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    let open!: () => void;
    const world = { tools: [readyClaude, codexTool()], current: 'codex' as 'claude' | 'codex' | null, login: { codex: 'ok', claude: 'ok' } as Record<string, string>,
      setup: setupStatus({ state: 'ok', login: 'ok' }, { state: 'ok', login: 'ok' }), toolsGate: new Promise<void>((r) => { open = r; }) };
    const posts = serve(world);
    saveAiToolChoice('claude');
    render(<StrictMode><AiTerminal /></StrictMode>);
    open();
    await waitFor(() => expect(posts.find((p) => p.url === '/api/pty/switch')?.body).toMatchObject({ tool: 'claude' }));
    await new Promise((r) => setTimeout(r, 50));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(posts.filter((p) => p.url === '/api/pty/switch')).toHaveLength(1);
  });

  it('「編集を始める」で選んだ AI が今の選択と違えば、今ある切り替えで切り替える', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const world = { tools: [readyClaude, codexTool()], current: 'codex' as 'claude' | 'codex' | null, login: { codex: 'ok', claude: 'ok' } as Record<string, string>,
      setup: setupStatus({ state: 'ok', login: 'ok' }, { state: 'ok', login: 'missing' }) };
    const posts = serve(world);
    render(<AiTerminal />);
    await waitFor(() => expect(posts.filter((p) => p.url === '/api/pty/ensure')).toHaveLength(1));
    await openSetup();
    fireEvent.click(await screen.findByRole('button', { name: '編集を始める' }));
    await waitFor(() => expect(posts.some((p) => p.url === '/api/pty/switch')).toBe(true));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(posts.find((p) => p.url === '/api/pty/switch')?.body).toMatchObject({ tool: 'claude' });
  });
});
