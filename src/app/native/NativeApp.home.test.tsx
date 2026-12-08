/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NATIVE_TUTORIAL_DONE_KEY, NATIVE_TUTORIAL_RESUME_KEY } from '../tutorial/nativeTutorialStorage';
import { HOME_CREATE_HINT_KEY, NativeHome } from './NativeApp';
import { ProjectImportSection } from './availableNativeParts';

const api = vi.hoisted(() => ({ create: undefined as unknown as ReturnType<typeof vi.fn>, track: true }));
vi.mock('./availableNativeParts', async original => {
  const actual = await original<typeof import('./availableNativeParts')>();
  return {
    get ProjectImportSection() { return api.track ? actual.ProjectImportSection : undefined; },
    get projectImportPrprojUiInstalled() { return api.track && actual.projectImportPrprojUiInstalled; },
  };
});
vi.mock('../panels/HomeDashboard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../panels/HomeDashboard')>();
  return { ...actual, HomeDashboardWithAgentBoard: actual.HomeDashboard };
});
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  createNativeProject: (...args: unknown[]) => api.create(...args),
}));
vi.mock('./useNativeFileReference', () => ({ useNativeFileReference: () => ({
  resolve: async () => ({ path: '/videos/take1.mp4', expectedFingerprint: 'fp' }), picker: null, cancel: () => {},
}) }));
vi.mock('./NativeWorkspace', () => ({ NativeWorkspace: () => null }));
vi.mock('../useProjectsWatch', () => ({ useProjectsWatch: () => {} }));
vi.mock('../layout/useTheme', () => ({ useTheme: () => ({ theme: 'dark', toggle: () => {} }) }));

function stubFetch(tutorialEnabled: boolean, projects: unknown[] = []): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
    ok: true, json: async () => (String(url).startsWith('/api/config') ? { tutorialEnabled } : String(url).startsWith('/api/slides/') ? { projects: [] } : { projects }),
  })));
}
const CARD = { id: 'p-card', name: 'p-card', orientation: 'v', durationLabel: '1:00', sizeLabel: '1 MB', videoFile: null, status: 'telop',
  steps: { transcribe: true, cut: true, telop: 'empty', audio: false, rendered: false } };
function openCreateModal(): void {
  const input = screen.getByTestId('home-create-file') as HTMLInputElement;
  Object.defineProperty(input, 'files', { value: [new File(['x'], 'take1.mp4', { type: 'video/mp4' })], configurable: true });
  fireEvent.change(input);
}
const stepId = (): string | null => document.querySelector('.tut')?.getAttribute('data-step') ?? null;
const pluginCandidate = { candidateId: '00000000-0000-4000-8000-000000000001', id: 'harness.pro', name: '機能パック', version: '1.2.0' };
const pluginList = (candidates: object[] = [], installed: object[] = []) => ({ available: true, installed, candidates });
const jsonResponse = (body: unknown) => ({ ok: true, json: async () => body });

function stubPluginHome(config: object | Promise<object>, list: () => unknown | Promise<unknown>, projects: unknown[] = []) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/config') return jsonResponse(await config);
    if (url === '/api/projects') return jsonResponse({ projects });
    if (url === '/api/paid-plugins') return jsonResponse(await list());
    if (url === '/api/paid-plugins/confirm' && init?.method === 'POST') return jsonResponse({ requested: true });
    if (url === '/api/paid-plugins/manage' && init?.method === 'POST') return jsonResponse({ requested: true });
    if (url === '/api/paid-plugins/later' && init?.method === 'POST') return jsonResponse({ hidden: true });
    return jsonResponse({ projects: [] });
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  api.create = vi.fn(async () => ({ id: 'new-project' }));
  api.track = false;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('ホームのパックの帯', () => {
  it.each([
    { name: '案件なし', projects: [], children: ['slides-home', 'sme-center'] },
    { name: '案件あり', projects: [CARD], children: ['home-head', 'slides-home', 'home-grid'] },
  ])('$name のホームは判定前と候補なしで DOM と並びを変えない', async ({ projects, children }) => {
    let respond!: (value: unknown) => void;
    const response = new Promise(done => { respond = done; });
    const fetch = stubPluginHome({ tutorialEnabled: false }, () => response, projects);
    localStorage.setItem(HOME_CREATE_HINT_KEY, 'seen'); // 初回だけのヒント（F6）は別の試験で見る。ここは並びの比較なので出さない
    const view = render(<NativeHome />);
    await waitFor(() => expect(fetch.mock.calls.some(([url]) => url === '/api/paid-plugins')).toBe(true));
    const home = view.container.querySelector('.home')!;
    expect(Array.from(home.children).map(node => node.className)).toEqual(children);
    // スライドの一覧の取得（件数の文字）が先に落ち着くのを待つ。待たないと重い時に件数の文字だけが比較の後で変わる。
    await waitFor(() => expect(view.container.querySelector('.slides-home-count')?.textContent).toBe('0 件'));
    const before = view.container.innerHTML;
    await act(async () => respond(pluginList()));
    expect(view.container.innerHTML).toBe(before);
    expect(view.container.querySelector('.paid-offer-band')).toBeNull();
  });

  it('初回の判定前とチュートリアル中は候補の帯を出さない', async () => {
    let decide!: (value: object) => void;
    const config = new Promise<object>(done => { decide = done; });
    const fetch = stubPluginHome(config, () => pluginList([pluginCandidate]));
    render(<NativeHome />);
    await screen.findByText('まだプロジェクトがありません');
    expect(fetch.mock.calls.some(([url]) => url === '/api/paid-plugins')).toBe(false);
    expect(screen.queryByRole('complementary', { name: '見つかったパック' })).toBeNull();
    await act(async () => decide({ tutorialEnabled: true }));
    await waitFor(() => expect(stepId()).toBe('welcome'));
    expect(fetch.mock.calls.some(([url]) => url === '/api/paid-plugins')).toBe(false);
    expect(screen.queryByRole('complementary', { name: '見つかったパック' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'チュートリアルを閉じる' }));
    expect(await screen.findByText('機能パック（版 1.2.0）が見つかりました')).toBeTruthy();
  });

  it('再フォーカスで見つけ、追加の確認と「あとで」を候補番号で依頼する', async () => {
    let catalog = pluginList();
    const fetch = stubPluginHome({ tutorialEnabled: false }, () => catalog);
    render(<NativeHome />);
    await waitFor(() => expect(fetch.mock.calls.some(([url]) => url === '/api/paid-plugins')).toBe(true));
    catalog = pluginList([pluginCandidate]);
    fireEvent(window, new Event('focus'));
    fireEvent.click(await screen.findByRole('button', { name: '追加する' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/paid-plugins/confirm', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ candidateId: pluginCandidate.candidateId }),
    })));
    await waitFor(() => expect((screen.getByRole('button', { name: 'あとで' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'あとで' }));
    await waitFor(() => expect(screen.queryByRole('complementary', { name: '見つかったパック' })).toBeNull());
    expect(fetch).toHaveBeenCalledWith('/api/paid-plugins/later', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ candidateId: pluginCandidate.candidateId }),
    }));
  });

  it('同じパックが入っていれば更新の確認を出す', async () => {
    stubPluginHome({ tutorialEnabled: false }, () => pluginList([pluginCandidate], [{ id: 'harness.pro', name: '機能パック', version: '1.0.0', state: 'active' }]));
    render(<NativeHome />);
    expect(await screen.findByRole('button', { name: '更新する' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '追加する' })).toBeNull();
    expect(screen.getByText(/版 1\.2\.0/)).toBeTruthy();
  });

  it('候補を使い切ってもホームから再起動の確認を頼める', async () => {
    const fetch = stubPluginHome({ tutorialEnabled: false }, () => ({
      ...pluginList(), management: true, restartRequired: true,
    }));
    render(<NativeHome />);
    expect(screen.queryByRole('button', { name: '追加する' })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: '再起動して使い始める' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/paid-plugins/manage', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ action: 'restart' }),
    })));
  });
});

it.skipIf(!ProjectImportSection)('同梱した読み込み欄は初回からあり、サーバーと食い違っても案内と操作を閉じない', async () => {
  api.track = true;
  let respond!: (body: object) => void;
  const config = new Promise<object>(resolve => { respond = resolve; });
  stubPluginHome(config, () => pluginList());
  const view = render(<NativeHome />);
  await screen.findByText('まだプロジェクトがありません');
  const section = view.container.querySelector('[data-tutorial="track-import"]');
  expect(section).not.toBeNull();
  await act(async () => respond({ tutorialEnabled: true, edition: 'paid', projectImport: { xml: false, prproj: false } }));
  await waitFor(() => expect(stepId()).toBe('welcome'));
  expect(screen.getByText('Track から引き継ぐ')).toBeTruthy();
  expect(view.container.querySelector('[data-tutorial="track-import"]')).toBe(section);
  expect(screen.getByTestId('home-create-file')).toBeTruthy();
});

describe('ホームの「？」', () => {
  it('上の帯の「…」の中にあり（テーマも同じメニュー。添削 F3）、押すとヘルプの「もう一度最初から見る」で welcome から始まる', async () => {
    stubFetch(false);
    render(<NativeHome navigate={vi.fn()} />);
    const more = screen.getByRole('button', { name: 'その他' });
    expect(more.getAttribute('data-tutorial')).toBe('help');
    expect(screen.queryByRole('button', { name: 'テーマ切替' })).toBeNull();
    fireEvent.click(more);
    expect(screen.getByRole('menuitemradio', { name: /ダーク/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: '使い方（ヘルプ）' }));
    fireEvent.click(await screen.findByRole('button', { name: /もう一度最初から見る/ }));
    await waitFor(() => expect(stepId()).toBe('welcome'));
    expect(document.querySelector('[data-testid="help-dialog"]')).toBeNull();
  });
});

describe('ホームの初回自動', () => {
  it('設定が有効で空の記録なら welcome が出る', async () => {
    stubFetch(true);
    render(<NativeHome navigate={vi.fn()} />);
    await waitFor(() => expect(stepId()).toBe('welcome'));
  });
  it('完了済み（新キー）なら出ない', async () => {
    stubFetch(true);
    localStorage.setItem(NATIVE_TUTORIAL_DONE_KEY, 'x');
    render(<NativeHome navigate={vi.fn()} />);
    await screen.findByText('まだプロジェクトがありません');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(stepId()).toBeNull();
  });
});

describe('作成手順', () => {
  async function toCreate() {
    stubFetch(false);
    const navigate = vi.fn();
    render(<NativeHome navigate={navigate} />);
    await screen.findByText('まだプロジェクトがありません');
    fireEvent.click(screen.getByRole('button', { name: 'その他' })); fireEvent.click(screen.getByRole('menuitem', { name: '使い方（ヘルプ）' }));
    fireEvent.click(await screen.findByRole('button', { name: /もう一度最初から見る/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'はじめる' })); // → home-intro
    fireEvent.click(await screen.findByRole('button', { name: '次へ' })); // → create（作品0件なので board は出ない）
    await waitFor(() => expect(stepId()).toBe('create'));
    return navigate;
  }
  it('作成に成功したら、遷移の直前に再開情報を保存してから編集画面へ移る', async () => {
    const navigate = await toCreate();
    let saved: string | null = null;
    navigate.mockImplementation(() => { saved = sessionStorage.getItem(NATIVE_TUTORIAL_RESUME_KEY); });
    openCreateModal();
    fireEvent.click(screen.getByRole('button', { name: '作成' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('new-project'));
    expect(api.create).toHaveBeenCalled();
    expect(JSON.parse(saved ?? 'null')).toEqual({ projectId: 'new-project', stepId: 'modes' });
  });
  it('作成に失敗したら遷移せず作成手順に留まる。ダイアログの表示中は案内帯だけを出す', async () => {
    const navigate = await toCreate();
    api.create = vi.fn(async () => { throw new Error('空き容量が足りません'); });
    openCreateModal();
    await waitFor(() => expect(document.querySelector('.tut-band[data-step="create"]')).not.toBeNull());
    expect(document.querySelector('.tut-bubble')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '作成' }));
    expect(await screen.findByText('空き容量が足りません')).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(NATIVE_TUTORIAL_RESUME_KEY)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));
    await waitFor(() => expect(stepId()).toBe('create'));
  });
});

describe('作品カードで編集画面へ移る', () => {
  async function renderWithCard() {
    stubFetch(false, [CARD]);
    let saved: string | null = null;
    const navigate = vi.fn(() => { saved = sessionStorage.getItem(NATIVE_TUTORIAL_RESUME_KEY); });
    render(<NativeHome navigate={navigate} />);
    const card = (await screen.findByText('p-card')).closest('.home-card') as HTMLElement;
    return { navigate, card, saved: () => saved };
  }
  it('案内の表示中なら、遷移の直前に最初の編集画面の手順を残す', async () => {
    const { navigate, card, saved } = await renderWithCard();
    fireEvent.click(screen.getByRole('button', { name: 'その他' })); fireEvent.click(screen.getByRole('menuitem', { name: '使い方（ヘルプ）' }));
    fireEvent.click(await screen.findByRole('button', { name: /もう一度最初から見る/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'はじめる' }));
    await waitFor(() => expect(stepId()).toBe('home-intro'));
    fireEvent.click(card);
    expect(navigate).toHaveBeenCalledWith('p-card');
    expect(JSON.parse(saved() ?? 'null')).toEqual({ projectId: 'p-card', stepId: 'modes' });
  });
  it('案内を出していなければ何も残さない', async () => {
    const { navigate, card, saved } = await renderWithCard();
    fireEvent.click(card);
    expect(navigate).toHaveBeenCalledWith('p-card');
    expect(saved()).toBeNull();
  });
});

describe('ホームの「受け渡し先の編集ソフトから読み込む」', () => {
  it('有料プラグインが無い時は、読み込みの欄を出さない', async () => {
    const fetched: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = String(url); fetched.push(path);
      return { ok: true, json: async () => (path.startsWith('/api/config') ? { tutorialEnabled: false, edition: 'free' } : { projects: [] }) };
    }));
    render(<NativeHome navigate={vi.fn()} />);
    await waitFor(() => expect(fetched.some(path => path.startsWith('/api/config'))).toBe(true));
    await waitFor(() => expect(document.querySelector('section[aria-label="スライド"]')).not.toBeNull()); // 0 件の欄は畳んで隠す（F6）
    expect(screen.queryByText('Track から読み込む')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '＋ 新しく作る' }));
    expect(screen.queryByRole('menuitem', { name: /Track/ })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'スライドを作る' })).toBeTruthy();
  });
  it.skipIf(!ProjectImportSection)('読み込みが終わると、報告を閉じる前に案件の一覧を読み直す（閉じても作った案件が一覧に出る）', async () => {
    api.track = true;
    const listed: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = String(url);
      if (path.startsWith('/api/projects')) listed.push(path);
      const body = path.startsWith('/api/config') ? { tutorialEnabled: false, edition: 'paid' } : path.startsWith('/api/slides/') ? { projects: [] }
        : path.startsWith('/api/create-project-track?') ? { id: 'track-1', report: { sourceName: 'BASE.xml', sequenceName: 'BASE', fps: { num: 30, den: 1 }, tracks: { video: 1, audio: 0 }, clips: 1, media: [], losses: [] } }
        : path.startsWith('/api/browse') ? { roots: [{ key: 'movies', label: 'ムービー', path: '/m' }], path: '/m', parent: null, dirs: [], files: [{ name: 'BASE.xml', path: '/m/BASE.xml', sizeBytes: 10 }], truncated: false }
        : { projects: listed.length > 1 ? [{ ...CARD, id: 'track-1', name: 'track-1' }] : [] };
      return { ok: true, json: async () => body };
    }));
    render(<NativeHome navigate={vi.fn()} />);
    await waitFor(() => expect(listed.length).toBe(1));
    fireEvent.click(screen.getByRole('button', { name: '＋ 新しく作る' })); // 入口は「＋ 新しく作る」のメニュー（添削 F6）
    fireEvent.click(screen.getByRole('menuitem', { name: /^(Track のファイルを読み込む|Track の XML を読み込む)$/ }));
    fireEvent.click(await screen.findByRole('button', { name: /BASE\.xml/ }));
    fireEvent.click(screen.getByRole('button', { name: '読み込む' }));
    await screen.findByRole('dialog', { name: '読み込み報告' });
    await waitFor(() => expect(listed.length).toBe(2));
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
    expect(await screen.findAllByText('track-1')).not.toHaveLength(0);
  });
});

describe('ホームの初回だけのヒント（添削 F6）', () => {
  it('チュートリアルの判定が済んで出ていない時に 1 度だけ出して記録し、閉じられる。次からは出ない', async () => {
    stubFetch(false, [CARD]);
    const first = render(<NativeHome navigate={vi.fn()} />);
    const hint = await screen.findByTestId('home-create-hint');
    expect(hint.textContent).toContain('「新しく作る」');
    expect(localStorage.getItem(HOME_CREATE_HINT_KEY)).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'ヒントを閉じる' }));
    expect(screen.queryByTestId('home-create-hint')).toBeNull();
    first.unmount();
    render(<NativeHome navigate={vi.fn()} />);
    await screen.findByText('p-card');
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(screen.queryByTestId('home-create-hint')).toBeNull();
  });
  it('チュートリアルが出る時はヒントを出さず、記録もしない（判定前に出て記録だけ残る競合を作らない）', async () => {
    stubFetch(true, [CARD]);
    render(<NativeHome navigate={vi.fn()} />);
    await waitFor(() => expect(stepId()).toBe('welcome'));
    expect(screen.queryByTestId('home-create-hint')).toBeNull();
    expect(localStorage.getItem(HOME_CREATE_HINT_KEY)).toBeNull();
  });
  it('「スライドを作る」でスライドの名前の欄が開く（0 件の時は欄ごと隠れている）', async () => {
    stubFetch(false, [CARD]);
    const view = render(<NativeHome navigate={vi.fn()} />);
    await screen.findByText('p-card');
    const section = view.container.querySelector('section[aria-label="スライド"]') as HTMLElement;
    await waitFor(() => expect(section.hidden).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: '＋ 新しく作る' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'スライドを作る' }));
    expect(section.hidden).toBe(false);
    expect(screen.getByLabelText('スライドの名前')).toBeTruthy();
  });
});

describe('ホームの縦タブ（O8）', () => {
  it('案件が最初に選ばれ、スライド・サムネ・素材置場へ切り替えて案件へ戻れる。作業も出す（束 D1）', async () => {
    stubFetch(false, [CARD]);
    render(<NativeHome navigate={vi.fn()} />);
    const rail = await screen.findByRole('navigation', { name: 'ホームの行き先' });
    expect(screen.getByRole('button', { name: '作業' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '案件' }).getAttribute('aria-current')).toBe('page');
    expect(rail.parentElement?.getAttribute('data-home-view')).toBe('projects');
    fireEvent.click(screen.getByRole('button', { name: 'スライド' }));
    expect(screen.getByRole('region', { name: 'スライドの一覧' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'スライド' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(screen.getByRole('button', { name: '素材置場' }));
    expect(screen.getByRole('region', { name: '素材置場' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'サムネ' }));
    expect(await screen.findByRole('button', { name: 'p-cardのサムネを開く' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '案件' }));
    expect(screen.queryByRole('region', { name: 'サムネ' })).toBeNull();
  });

  it('作業: AI に頼んでいる案件を出し、終わった作業はベルの点で知らせ、開いたら点を消す（束 D1）', async () => {
    localStorage.removeItem('harness.home.work.seenAt');
    const work = { tool: 'claude', items: [{ projectId: 'p-card', projectName: 'p-card', mode: 'video', requestId: 'inst-1', state: 'done', detail: '3 か所詰めました', runs: 1, updatedAt: 50 }] };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: true, json: async () => (String(url).startsWith('/api/config') ? { tutorialEnabled: false }
      : String(url) === '/api/ai/work' ? work : String(url).startsWith('/api/slides/') ? { projects: [] } : { projects: [CARD] }) })));
    const navigate = vi.fn();
    render(<NativeHome navigate={navigate} />);
    const bell = await screen.findByRole('button', { name: '作業' });
    await waitFor(() => expect(bell.querySelector('.home-rail-dot')).not.toBeNull());
    fireEvent.click(bell);
    const page = screen.getByRole('region', { name: '作業' });
    expect(await within(page).findByText('3 か所詰めました')).toBeTruthy();
    expect(bell.querySelector('.home-rail-dot')).toBeNull();
    expect(localStorage.getItem('harness.home.work.seenAt')).toBe('50');
    fireEvent.click(within(page).getByRole('button', { name: 'p-card' }));
    expect(navigate).toHaveBeenCalledWith('p-card');
  });

  it('サムネの一覧から押すと、サムネの画面で開く頼みを残して案件を開く', async () => {
    stubFetch(false, [CARD]);
    sessionStorage.clear();
    const navigate = vi.fn();
    render(<NativeHome navigate={navigate} />);
    fireEvent.click(await screen.findByRole('button', { name: 'サムネ' }));
    fireEvent.click(await screen.findByRole('button', { name: 'p-cardのサムネを開く' }));
    expect(navigate).toHaveBeenCalledWith('p-card');
    expect(sessionStorage.getItem('harness-open-thumbnail')).toBe('p-card');
    sessionStorage.clear();
  });

  it('下の「設定」で設定の全画面を「ホームに戻る」付きで開き、閉じると案件に戻る', async () => {
    stubFetch(false);
    render(<NativeHome navigate={vi.fn()} />);
    fireEvent.click(within(await screen.findByRole('navigation', { name: 'ホームの行き先' })).getByRole('button', { name: '設定' }));
    const dialog = await screen.findByRole('dialog', { name: '設定' });
    expect(dialog.querySelector('.nsp-back')?.textContent).toBe('ホームに戻る');
    fireEvent.click(screen.getByRole('button', { name: 'ホームに戻る' }));
    expect(screen.queryByRole('dialog', { name: '設定' })).toBeNull();
  });
});
