/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NativeStatusBar, UPDATE_DISMISSED_KEY, aiPickerItems, keepAwakeSummary, parseSystemStatus, untilReset, usageSummary, formatBytes, type SystemStatus } from './NativeStatusBar';
import { usageLevel } from './UsageChip';
import { requestUpdateCheck } from './statusBarEvents';
import { AI_TOOL_STORAGE_KEY, type ToolInfo } from '../panels/aiToolSwitcher';

let status: SystemStatus;
let tools: ToolInfo[] | null = null;
let fail = false;
const calls: Array<{ url: string; body?: unknown }> = [];

beforeEach(() => {
  status = { keepAwake: { mode: 'auto', active: false, supported: true } };
  fail = false;
  tools = null;
  calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, body });
    if (url === '/api/system/keep-awake') {
      if (fail) return new Response('{}', { status: 500 });
      status = { keepAwake: { ...status.keepAwake, mode: body.mode, active: body.mode === 'on' } };
      return Response.json({ keepAwake: status.keepAwake });
    }
    if (url === '/api/ai/tools') return tools ? Response.json({ tools, current: null, notes: [] }) : new Response('{}', { status: 404 });
    return Response.json(status);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.clear(); });

it('今のモードを帯に出し、押すと 3 つの選択が出る', async () => {
  render(<NativeStatusBar />);
  const button = await screen.findByRole('button', { name: /スリープさせない: 作業中だけ/ });
  fireEvent.click(button);
  const items = screen.getAllByRole('menuitemradio');
  expect(items.map(item => item.querySelector('strong')?.textContent)).toEqual(['作業中だけ', 'ずっと', '切']);
  expect(items[0]!.getAttribute('aria-checked')).toBe('true');
  expect(document.activeElement).toBe(items[0]);
});

it('選ぶとサーバーへ送り、帯の表示が変わる。メニューは閉じて起点へ戻る', async () => {
  render(<NativeStatusBar />);
  fireEvent.click(await screen.findByRole('button', { name: /作業中だけ/ }));
  fireEvent.click(screen.getByRole('menuitemradio', { name: /ずっと/ }));
  const button = await screen.findByRole('button', { name: /スリープさせない: ずっと/ });
  expect(calls.find(call => call.url === '/api/system/keep-awake')?.body).toEqual({ mode: 'on' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(button);
  expect(button.closest('[data-active]')?.getAttribute('data-active')).toBe('true');
});

it('Esc と外側の押下で閉じる。矢印で選択肢を移る', async () => {
  render(<NativeStatusBar />);
  const button = await screen.findByRole('button', { name: /作業中だけ/ });
  fireEvent.click(button);
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowDown' });
  expect(document.activeElement?.textContent).toContain('ずっと');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('menu')).toBeNull();
});

it('切り替えに失敗したら知らせ、表示は前のまま', async () => {
  fail = true;
  render(<NativeStatusBar />);
  fireEvent.click(await screen.findByRole('button', { name: /作業中だけ/ }));
  fireEvent.click(screen.getByRole('menuitemradio', { name: /切/ }));
  expect(await screen.findByRole('status')).toHaveProperty('textContent', '切り替えられませんでした');
  expect(screen.getByRole('button', { name: /作業中だけ/ })).toBeTruthy();
});

it('Mac 以外（使えない）では切替を出さない', async () => {
  status = { keepAwake: { mode: 'auto', active: false, supported: false } };
  render(<NativeStatusBar />);
  await waitFor(() => expect(calls.length).toBeGreaterThan(0));
  expect(screen.queryByRole('button', { name: /スリープさせない/ })).toBeNull();
  expect(screen.getByRole('contentinfo', { name: '状態の帯' })).toBeTruthy();
});

it('数秒ごとに読み直し、外で変わったモードに追従する', async () => {
  vi.useFakeTimers();
  render(<NativeStatusBar pollMs={1000} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  status = { keepAwake: { mode: 'off', active: false, supported: true } };
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(screen.getByRole('button', { name: /スリープさせない: 切/ })).toBeTruthy();
});

it('要約の文言', () => {
  expect(keepAwakeSummary({ mode: 'on', active: true, supported: true })).toBe('スリープさせない: ずっと');
});

const available = { state: 'available' as const, current: '0.8.5', latest: '0.8.6', url: 'https://github.com/owner/editor-download/releases/tag/v0.8.6' };

it('「新しい版を確かめる」の前に送った読み直しが後から戻っても、確かめた結果を古い状態で上書きしない（案内を閉じない）', async () => {
  let release: (() => void) | null = null;
  const stale = { ...status, update: { state: 'none', current: '0.8.5' } as never };
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    if (url === '/api/system/status') return new Promise<Response>(resolve => { release = () => resolve(Response.json(stale)); });
    if (url === '/api/system/update-check') return Promise.resolve(Response.json({ ...status, update: available }));
    return Promise.resolve(new Response('{}', { status: 404 }));
  }));
  render(<NativeStatusBar />);
  await waitFor(() => expect(release).not.toBeNull());
  act(() => requestUpdateCheck());
  expect(await screen.findByRole('dialog', { name: '新しい版' })).toBeTruthy();
  await act(async () => { release?.(); await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(screen.getByRole('dialog', { name: '新しい版' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '新しい版 0.8.6' })).toBeTruthy();
});
it('新しい版があれば帯に出し、押すと配布ページへの案内を開く', async () => {
  status = { ...status, update: available };
  render(<NativeStatusBar />);
  fireEvent.click(await screen.findByRole('button', { name: '新しい版 0.8.6' }));
  const card = screen.getByRole('dialog', { name: '新しい版' });
  expect(card.textContent).toContain('今の版は 0.8.5');
  const link = screen.getByRole('link', { name: '配布ページを開く' });
  expect(link.getAttribute('href')).toBe(available.url);
  expect(link.getAttribute('target')).toBe('_blank');
  expect(document.activeElement).toBe(link);
});

it('「この版は案内しない」で消え、同じ版は読み直しても出さない。次の版は出す', async () => {
  status = { ...status, update: available };
  const first = render(<NativeStatusBar />);
  fireEvent.click(await screen.findByRole('button', { name: '新しい版 0.8.6' }));
  fireEvent.click(screen.getByRole('button', { name: 'この版は案内しない' }));
  expect(screen.queryByRole('button', { name: /新しい版/ })).toBeNull();
  expect(localStorage.getItem(UPDATE_DISMISSED_KEY)).toBe('0.8.6');
  first.unmount();
  render(<NativeStatusBar />);
  await screen.findByRole('button', { name: /スリープさせない/ });
  expect(screen.queryByRole('button', { name: /新しい版/ })).toBeNull();
  cleanup();
  status = { ...status, update: { ...available, latest: '0.8.7', url: 'https://github.com/owner/editor-download/releases/tag/v0.8.7' } };
  render(<NativeStatusBar />);
  expect(await screen.findByRole('button', { name: '新しい版 0.8.7' })).toBeTruthy();
});

it('新しい版が無い・内部の版・配布ページの外の URL では出さない', () => {
  const keep = { mode: 'auto', active: false, supported: true };
  expect(parseSystemStatus({ keepAwake: keep, update: { state: 'none', current: '0.8.5', latest: '0.8.5' } })?.update).toBeUndefined();
  expect(parseSystemStatus({ keepAwake: keep, update: { state: 'internal', current: '0.1.0' } })?.update).toBeUndefined();
  expect(parseSystemStatus({ keepAwake: keep, update: { ...available, url: 'https://example.com/x' } })?.update).toBeUndefined();
  expect(parseSystemStatus({ keepAwake: keep, update: available })?.update).toEqual(available);
});

const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60000).toISOString();

it('AI の使用量は印＋棒＋窓ごとの数字の札で出し、全文は読み上げ名とツールチップ。押すと窓ごとの棒・リセットまで・最終更新・更新ボタン（束 A O5）', async () => {
  status = { ...status, usage: { claude: { updatedAt: new Date(2026, 11, 1, 14, 5).toISOString(), windows: [{ label: '5時間', usedPercent: 34.4, resetsAt: inMinutes(130) }, { label: '7日', usedPercent: 12, resetsAt: inMinutes(3 * 1440 + 240) }] } } };
  render(<NativeStatusBar />);
  const button = await screen.findByRole('button', { name: 'Claude の使用量 5時間 34% · 7日 12%' });
  expect(button.getAttribute('data-tooltip')).toBe('Claude の使用量 5時間 34% · 7日 12%');
  expect(button.querySelector('.native-usage-numbers')?.textContent).toBe('34 · 12');
  expect(button.querySelector('.ai-mark')?.getAttribute('data-tool')).toBe('claude');
  expect(button.querySelector('.ai-mark circle')).not.toBeNull();
  expect(button.querySelector('.native-usage-name')?.textContent).toBe('Claude');
  expect((button.querySelector('.native-usage-bar > span') as HTMLElement).style.width).toBe('34.4%');
  expect(button.closest('[data-active]')?.getAttribute('data-active')).toBe('false');
  fireEvent.click(button);
  const card = screen.getByRole('dialog', { name: 'Claude の使用量' });
  const meters = screen.getAllByRole('meter');
  expect(meters.map(m => m.getAttribute('aria-valuenow'))).toEqual(['34', '12']);
  expect(card.textContent).toMatch(/あと 2時間1\d分でリセット/);
  expect(card.textContent).toMatch(/あと 3日4時間でリセット/);
  expect(card.textContent).toContain('最終更新 14:05');
  expect(screen.queryByRole('button', { name: /^Codex/ })).toBeNull();
  // 更新ボタンは読み直しを送り、戻るまで回る印（loader）を出す。
  const before = calls.filter(call => call.url === '/api/system/status').length;
  const refresh = screen.getByRole('button', { name: '更新' });
  fireEvent.click(refresh);
  expect(refresh.querySelector('.ui-icon-spin')).not.toBeNull();
  await waitFor(() => expect(calls.filter(call => call.url === '/api/system/status').length).toBe(before + 1));
  await waitFor(() => expect(screen.getByRole('button', { name: '更新' }).querySelector('.ui-icon-spin')).toBeNull());
});

it('使用率の段: 80% 以上の窓は数字が太字、いちばん使っている窓が 90% 以上なら棒だけ注意の色。形の違う使用量は出さない', async () => {
  expect([0, 79.4, 80, 89.9, 90, 100].map(usageLevel)).toEqual(['normal', 'normal', 'high', 'high', 'warn', 'warn']);
  status = { ...status, usage: { codex: { updatedAt: new Date().toISOString(), windows: [{ label: '5時間', usedPercent: 42, resetsAt: inMinutes(60) }, { label: '7日', usedPercent: 85, resetsAt: inMinutes(600) }] } } };
  const view = render(<NativeStatusBar />);
  const high = await screen.findByRole('button', { name: 'Codex の使用量 5時間 42% · 7日 85%' });
  expect([...high.querySelectorAll('.native-usage-number')].map(node => node.getAttribute('data-bold'))).toEqual([null, 'true']);
  expect(high.querySelector('.native-usage-bar')?.getAttribute('data-level')).toBe('high');
  expect(high.closest('[data-active]')?.getAttribute('data-active')).toBe('true');
  view.unmount();
  status = { ...status, usage: { codex: { updatedAt: new Date().toISOString(), windows: [{ label: '7日', usedPercent: 93, resetsAt: inMinutes(600) }] } } };
  render(<NativeStatusBar />);
  const warn = await screen.findByRole('button', { name: 'Codex の使用量 7日 93%' });
  expect(warn.querySelector('.native-usage-bar')?.getAttribute('data-level')).toBe('warn');
  expect(warn.querySelector('.native-usage-number')?.getAttribute('data-bold')).toBe('true');
  const keep = { mode: 'auto', active: false, supported: true };
  expect(parseSystemStatus({ keepAwake: keep, usage: { claude: { updatedAt: 'x', windows: [{ label: '5時間', usedPercent: 'a', resetsAt: 'b' }] } } })?.usage).toBeUndefined();
});

it('リセットまでの言葉と帯の要約', () => {
  const now = new Date('2026-11-28T00:00:00Z');
  expect(untilReset('2026-11-28T02:10:00Z', now)).toBe('2時間10分');
  expect(untilReset('2026-11-28T00:05:00Z', now)).toBe('5分');
  expect(untilReset('2026-12-01T04:00:00Z', now)).toBe('3日4時間');
  expect(untilReset('2026-11-27T00:00:00Z', now)).toBe('0分');
  expect(usageSummary('Claude', { updatedAt: '', windows: [{ label: '5時間', usedPercent: 10, resetsAt: '' }, { label: '7日', usedPercent: 40, resetsAt: '' }] })).toBe('Claude 7日 40%');
});

const GB = 1024 ** 3;
it('資源の一覧: 帯は disk の印＋空きだけ、メモリはツールチップ。押すと種類ごとの表と空き容量を出す（束 A O10）', async () => {
  status = { ...status, resources: { supported: true, total: { cpuPercent: 55.5, memoryBytes: 1.5 * GB },
    groups: [{ kind: 'server', label: 'Harness 本体', count: 1, cpuPercent: 12, memoryBytes: GB }, { kind: 'browser', label: '書き出し・撮影のブラウザ', count: 3, cpuPercent: 43.5, memoryBytes: 0.5 * GB }],
    disk: { freeBytes: 50 * GB, totalBytes: 500 * GB } } };
  render(<NativeStatusBar />);
  const button = await screen.findByRole('button', { name: '空き 50.0 GB · メモリ 1.5 GB' });
  expect(button.textContent).toBe('50.0 GB');
  expect(button.querySelector('svg.ui-icon')).not.toBeNull();
  expect(button.getAttribute('data-tooltip')).toBe('空き 50.0 GB · メモリ 1.5 GB');
  expect(button.closest('[data-active]')?.getAttribute('data-active')).toBe('false');
  fireEvent.click(button);
  const rows = screen.getAllByRole('row').map(row => row.textContent);
  expect(rows).toEqual(['種類CPUメモリ', 'Harness 本体12%1.0 GB', '書き出し・撮影のブラウザ ×344%512 MB', '合計56%1.5 GB']);
  expect(screen.getByRole('meter', { name: 'ディスクの使用量' }).getAttribute('aria-valuenow')).toBe('90');
});

it('空きが 10 GB を切ると強めて知らせる。測れない機械では表を出さない', async () => {
  status = { ...status, resources: { supported: false, total: { cpuPercent: 0, memoryBytes: 0 }, groups: [], disk: { freeBytes: 3 * GB, totalBytes: 500 * GB } } };
  render(<NativeStatusBar />);
  const button = await screen.findByRole('button', { name: '空き 3.0 GB' });
  expect(button.closest('[data-active]')?.getAttribute('data-active')).toBe('true');
  fireEvent.click(button);
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.getByRole('dialog', { name: '資源の一覧' }).textContent).toContain('空きが少なくなっています');
});

it('バイト数の言葉', () => {
  expect(formatBytes(340 * 1024 ** 2)).toBe('340 MB');
  expect(formatBytes(1.25 * GB)).toBe('1.3 GB');
  expect(formatBytes(250 * GB)).toBe('250 GB');
});

it('はじめての手順: 帯に数を出し、印の付いた一覧を開く。操作で印が増え、「もう出さない」で消える', async () => {
  const { markMilestone } = await import('./milestones');
  markMilestone('open');
  render(<NativeStatusBar />);
  const button = await screen.findByRole('button', { name: 'はじめての手順 1/5' });
  fireEvent.click(button);
  const items = screen.getAllByRole('listitem');
  expect(items.map(item => item.getAttribute('data-done'))).toEqual(['true', 'false', 'false', 'false', 'false']);
  expect(items[0]!.textContent).toContain('（済み）');
  expect(document.activeElement).toBe(screen.getByRole('dialog', { name: 'はじめての手順' }));
  act(() => { markMilestone('cut'); });
  expect(screen.getByRole('button', { name: 'はじめての手順 2/5' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'もう出さない' }));
  expect(screen.queryByRole('button', { name: /はじめての手順/ })).toBeNull();
});

it('はじめての手順: 全部済むと帯から消える', async () => {
  const { markMilestone, MILESTONES } = await import('./milestones');
  for (const item of MILESTONES) markMilestone(item.id);
  render(<NativeStatusBar />);
  await screen.findByRole('button', { name: /スリープさせない/ });
  expect(screen.queryByRole('button', { name: /はじめての手順/ })).toBeNull();
});

it('前の問い合わせが戻るまで次を送らない（応答しないサーバーへ積み重ねない）', async () => {
  vi.useFakeTimers();
  let release: (() => void) | null = null;
  const fetchMock = vi.fn((url: string) => url === '/api/system/status'
    ? new Promise<Response>(resolve => { release = () => resolve(Response.json(status)); })
    : Promise.resolve(Response.json(status)));
  vi.stubGlobal('fetch', fetchMock);
  render(<NativeStatusBar pollMs={1000} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(3500); });
  expect(fetchMock.mock.calls.filter(([url]) => url === '/api/system/status')).toHaveLength(1);
  await act(async () => { release?.(); await vi.advanceTimersByTimeAsync(1000); });
  expect(fetchMock.mock.calls.filter(([url]) => url === '/api/system/status')).toHaveLength(2);
});

const tool = (id: ToolInfo['id'], ready: boolean): ToolInfo => ({ id, label: id === 'claude' ? 'Claude' : id === 'codex' ? 'Codex' : 'Antigravity', installed: ready, versionOk: true,
  installable: !ready, path: ready ? `/bin/${id}` : null, source: ready ? 'path' : null, status: ready ? 'ready' : 'missing' });

it('スリープさせない は coffee の印だけ（全文は読み上げ名とツールチップ）。入は文字色、切は補助色（束 A O10）', async () => {
  render(<NativeStatusBar />);
  const button = await screen.findByRole('button', { name: 'スリープさせない: 作業中だけ' });
  expect(button.textContent).toBe('');
  expect(button.querySelector('svg.ui-icon')).not.toBeNull();
  expect(button.getAttribute('data-tooltip')).toBe('スリープさせない: 作業中だけ');
  expect(button.closest('.native-status-keep-awake')?.classList.contains('is-off')).toBe(false);
  fireEvent.click(button);
  fireEvent.click(screen.getByRole('menuitemradio', { name: /切/ }));
  const off = await screen.findByRole('button', { name: 'スリープさせない: 切' });
  expect(off.closest('.native-status-keep-awake')?.classList.contains('is-off')).toBe(true);
});

it('新しい版は download の印＋版の札（高さ 18px・角 3px は CSS）', async () => {
  status = { ...status, update: available };
  render(<NativeStatusBar />);
  const button = await screen.findByRole('button', { name: '新しい版 0.8.6' });
  expect(button.querySelector('.native-status-badge')?.textContent).toBe('0.8.6');
  expect(button.querySelector('.native-status-badge svg')).not.toBeNull();
});

it('はじめての手順は丸い進み具合の印＋「1/5」', async () => {
  const { markMilestone } = await import('./milestones');
  markMilestone('open');
  render(<NativeStatusBar />);
  const button = await screen.findByRole('button', { name: 'はじめての手順 1/5' });
  expect(button.textContent).toBe('1/5');
  expect(button.querySelector('.native-status-ring')).not.toBeNull();
});

it('設定の歯車: 渡した時だけ左端に出し、押すと開く。ツールチップは「設定 ⌘,」（束 A O1）', async () => {
  const onSettings = vi.fn();
  const view = render(<NativeStatusBar onSettings={onSettings} />);
  const gear = await screen.findByRole('button', { name: '設定' });
  expect(gear.getAttribute('data-tooltip')).toBe('設定');
  expect(gear.getAttribute('data-shortcut')).toBe('⌘ ,');
  const left = view.container.querySelector('.native-status-left')!;
  expect(left.firstElementChild).toBe(gear);
  fireEvent.click(gear);
  expect(onSettings).toHaveBeenCalledOnce();
  view.unmount();
  render(<NativeStatusBar />);
  await screen.findByRole('button', { name: /次に頼む AI/ });
  expect(screen.queryByRole('button', { name: '設定' })).toBeNull();
});

it('次に頼む AI: 帯の左に AI の印＋名前のチップ。押すと上に一覧（小見出し・選んでいる物に check・入っていない物は「入れる」・AI の設定）', async () => {
  tools = [tool('claude', true), tool('codex', true), tool('antigravity', false)];
  status = { ...status, usage: { claude: { updatedAt: new Date().toISOString(), windows: [{ label: '5時間', usedPercent: 40, resetsAt: inMinutes(60) }] } } };
  render(<NativeStatusBar />);
  const chip = await screen.findByRole('button', { name: '次に頼む AI: Claude' });
  expect(chip.querySelector('.ai-mark')?.getAttribute('data-tool')).toBe('claude');
  expect(chip.querySelector('.ai-mark circle')).not.toBeNull();
  expect(chip.querySelector('.native-ai-chip-name')?.textContent).toBe('Claude');
  fireEvent.click(chip);
  const menu = screen.getByRole('menu', { name: '次に頼む AI: Claude' });
  expect(menu.getAttribute('data-side')).toBe('top');
  expect(menu.querySelector('.native-menu-group')?.textContent).toBe('次に頼む AI');
  await waitFor(() => expect(screen.getByRole('menuitem', { name: 'Antigravity を入れる' })).toBeTruthy());
  const claude = screen.getByRole('menuitemradio', { name: 'Claude' });
  expect(claude.getAttribute('aria-checked')).toBe('true');
  expect(claude.querySelector('.native-menu-check svg')).not.toBeNull();
  expect(claude.querySelector('.native-usage-bar')).not.toBeNull();
  expect(screen.getByRole('menuitemradio', { name: 'Codex' }).getAttribute('aria-checked')).toBe('false');
  expect(screen.getByRole('menuitem', { name: 'Antigravity を入れる' }).textContent).toContain('入れる');
  expect(screen.getByRole('menuitem', { name: 'AI の設定' })).toBeTruthy();
});

it('次に頼む AI: 導入確認（/api/ai/tools）はチップを押して一覧を開くまで呼ばない（ホームでは AI の導入確認すら呼ばない・I-2）', async () => {
  tools = [tool('claude', true), tool('codex', false), tool('antigravity', true)];
  render(<NativeStatusBar />);
  const chip = await screen.findByRole('button', { name: '次に頼む AI: Claude' });
  await waitFor(() => expect(calls.some(call => call.url !== '/api/ai/tools')).toBe(true));
  expect(calls.filter(call => call.url.startsWith('/api/ai/tools'))).toEqual([]);
  fireEvent.click(chip);
  await waitFor(() => expect(screen.getByRole('menuitem', { name: 'Codex を入れる' })).toBeTruthy());
  expect(calls.filter(call => call.url.startsWith('/api/ai/tools'))).toHaveLength(1);
});

it('次に頼む AI: 選ぶと sme.aiTool に保存してチップが変わり、外（AI タブ）で変わった値にも追従する（束 A O6）', async () => {
  tools = [tool('claude', true), tool('codex', true), tool('antigravity', true)];
  render(<NativeStatusBar />);
  fireEvent.click(await screen.findByRole('button', { name: '次に頼む AI: Claude' }));
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Codex' }));
  expect(localStorage.getItem(AI_TOOL_STORAGE_KEY)).toBe('codex');
  expect(await screen.findByRole('button', { name: '次に頼む AI: Codex' })).toBeTruthy();
  const { saveAiToolChoice } = await import('../panels/aiToolChoice');
  act(() => saveAiToolChoice('antigravity'));
  expect(screen.getByRole('button', { name: '次に頼む AI: Antigravity' })).toBeTruthy();
});

it('次に頼む AI: 「入れる」と「AI の設定」は AI の準備を開く', async () => {
  tools = [tool('claude', true), tool('codex', false), tool('antigravity', false)];
  const picked: string[] = [];
  const items = aiPickerItems('claude', tools, undefined, id => picked.push(id), () => picked.push('install'), () => picked.push('settings'));
  expect(items.map(item => item.ariaLabel ?? item.label)).toEqual(['Claude', 'Codex を入れる', 'Antigravity を入れる', 'AI の設定']);
  items[1]!.run!(); items[3]!.run!(); items[0]!.run!();
  expect(picked).toEqual(['install', 'settings', 'claude']);
  // 導入状況が読めない間は、全部を選べるものとして出す。
  expect(aiPickerItems('codex', null, undefined, vi.fn(), vi.fn(), vi.fn()).slice(0, 3).map(item => item.checked)).toEqual([false, true, false]);
});

it('窓が狭い時は右から順に「+N」にまとめ、押すと隠れた項目を全部出す（束 A O10）', async () => {
  const { markMilestone } = await import('./milestones');
  markMilestone('open');
  status = { ...status, update: available, resources: { supported: true, total: { cpuPercent: 1, memoryBytes: GB }, groups: [], disk: { freeBytes: 80 * GB, totalBytes: 500 * GB } } };
  // 項目は 60px、右側は 150px、札は 32px（jsdom は並べないので幅を差し替える）。
  const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.matches('[data-status-item]') ? 60 : this.matches('.native-status-overflow-host') ? 32 : 0;
  });
  const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('native-status-right') ? 150 : 0;
  });
  try {
    const view = render(<NativeStatusBar />);
    // 並び: 空き → 新しい版 → スリープさせない → はじめての手順。150px に 60+2+60+2+32 = 156 は入らず、60+2+32 は入る → 1 つ見せて +3。
    const chip = await screen.findByRole('button', { name: 'ほか 3 件' });
    expect(chip.getAttribute('data-tooltip')).toBe('新しい版 0.8.6 / スリープさせない: 作業中だけ / はじめての手順 1/5');
    const hidden = [...view.container.querySelectorAll('[data-status-item][data-overflow=true]')].map(node => node.getAttribute('data-status-item'));
    expect(hidden).toEqual(['update', 'keep-awake', 'milestones']);
    expect(screen.getByRole('button', { name: '空き 80.0 GB · メモリ 1.0 GB' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '新しい版 0.8.6' })).toBeNull(); // 隠れた物は読み上げにも出さない
    fireEvent.click(chip);
    const panel = screen.getByRole('dialog', { name: '帯のほかの項目' });
    expect([...panel.querySelectorAll('h4')].map(node => node.textContent)).toEqual(['新しい版', 'スリープさせない', 'はじめての手順']);
    expect(panel.querySelectorAll('[role=menuitemradio]').length).toBe(3);
    expect(panel.querySelector('a[href]')?.getAttribute('href')).toBe(available.url);
  } finally { width.mockRestore(); client.mockRestore(); }
});

it('「新しい版を確かめる」: 今すぐ読み直し、出ていれば案内を開く（案内しないにした版でも）。無ければ帯に一言', async () => {
  localStorage.setItem(UPDATE_DISMISSED_KEY, '0.8.6');
  status = { ...status, update: { state: 'none', current: '0.8.5' } as never };
  render(<NativeStatusBar />);
  await screen.findByRole('button', { name: /スリープさせない/ });
  const before = calls.length;
  act(() => requestUpdateCheck());
  expect(await screen.findByRole('status')).toHaveProperty('textContent', '新しい版はありません（今の版 0.8.5）');
  // 押した確かめは配布を読み直させる（覚えている結果を読むだけの /api/system/status では済ませない）。
  expect(calls.slice(before).map(call => call.url)).toContain('/api/system/update-check');
  status = { ...status, update: available };
  act(() => requestUpdateCheck());
  expect(await screen.findByRole('dialog', { name: '新しい版' })).toBeTruthy();
  expect(screen.getByRole('status').textContent).toBe('新しい版 0.8.6 が出ています');
});
