/** @vitest-environment jsdom */
// ホームでも「AI に頼む」（持ち主の依頼 11/29）。看板を左に残して右に AI の端末を開き、対象の案件をサーバーへ伝える。作業画面のコードは読まない。
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NativeHome } from './NativeApp';

const seen = vi.hoisted(() => ({ workspaceLoaded: 0 }));
vi.mock('../panels/HomeDashboard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../panels/HomeDashboard')>();
  return { ...actual, HomeDashboardWithAgentBoard: actual.HomeDashboard };
});
vi.mock('./NativeWorkspace', () => { seen.workspaceLoaded += 1; return { NativeWorkspace: () => null }; });
vi.mock('./aiTerminalDock', () => ({
  AiTerminalDock: ({ children }: { children: unknown }) => children,
  AiTerminalSlot: () => <div data-testid="ai-terminal-slot" />,
}));
vi.mock('../useProjectsWatch', () => ({ useProjectsWatch: () => {} }));
vi.mock('../layout/useTheme', () => ({ useTheme: () => ({ theme: 'dark', toggle: () => {} }) }));

const card = (id: string, name: string) => ({ id, name, orientation: 'v', durationLabel: '1:00', sizeLabel: '1 MB', videoFile: null, status: 'telop',
  steps: { transcribe: true, cut: true, telop: 'empty', audio: false, rendered: false } });
let focusPosts: Array<{ screen: Record<string, unknown> | null }> = [];
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); focusPosts = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/ai/focus') focusPosts.push(JSON.parse(String(init?.body)));
    const body = String(url).startsWith('/api/config') ? { tutorialEnabled: false }
      : url === '/api/projects' ? { projects: [card('p-a', '講義A'), card('p-b', '講義B')] } : { projects: [] };
    return { ok: true, json: async () => body, body: null };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const lastScreen = () => focusPosts.at(-1)?.screen ?? null;

it('opens the AI terminal on the right of the board, with the whole project folder as the target, without loading the workspace code', async () => {
  render(<NativeHome navigate={vi.fn()} />);
  await screen.findByText('講義A');
  expect(screen.queryByTestId('ai-terminal-slot')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'AI に頼む' }));
  expect(screen.getByTestId('ai-terminal-slot')).toBeTruthy();
  // 看板は左に残る（一覧のカードが消えない）。
  expect(screen.getByTitle('講義A')).toBeTruthy();
  expect(screen.getByTestId('home-ai-target-note').textContent).toContain('案件の保存先全体');
  await waitFor(() => expect(focusPosts.length).toBeGreaterThan(0));
  expect(lastScreen()).toBeNull();
  expect(seen.workspaceLoaded).toBe(0);
  // 閉じれば元どおり。
  fireEvent.click(screen.getByRole('button', { name: 'AI を閉じる', expanded: true }));
  expect(screen.queryByTestId('ai-terminal-slot')).toBeNull();
});

it('tells the server the chosen project as a home screen, and follows the one project picked on the board', async () => {
  render(<NativeHome navigate={vi.fn()} />);
  await screen.findByText('講義A');
  fireEvent.click(screen.getByRole('button', { name: 'AI に頼む' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'AI の対象' }), { target: { value: 'p-b' } });
  expect(screen.getByTestId('home-ai-target-note').textContent).toContain('講義B');
  await waitFor(() => expect(lastScreen()).toMatchObject({ projectId: 'p-b', projectName: '講義B', mode: 'video', target: null, place: 'home' }));
  // 看板の選択で 1 件だけ選ぶと、その案件が対象になる。
  fireEvent.click(screen.getByRole('button', { name: '選択' }));
  fireEvent.click(screen.getByRole('checkbox', { name: '講義A を選択' }));
  await waitFor(() => expect((screen.getByRole('combobox', { name: 'AI の対象' }) as HTMLSelectElement).value).toBe('p-a'));
  await waitFor(() => expect(lastScreen()).toMatchObject({ projectId: 'p-a', place: 'home' }));
});

it('keeps the AI open when a project is opened from home with the AI open (the workspace starts on its AI tab)', async () => {
  const navigate = vi.fn(), aiCarry = { current: { open: false, target: null as string | null } };
  render(<NativeHome navigate={navigate} aiCarry={aiCarry} />);
  await screen.findByText('講義A');
  fireEvent.click(screen.getByRole('button', { name: 'AI に頼む' }));
  fireEvent.click(screen.getByTitle('講義A'));
  expect(navigate).toHaveBeenCalledWith('p-a');
  expect(aiCarry.current.open).toBe(true);
});

it('opens with the AI already open when coming back from a workspace whose AI tab was open', async () => {
  const aiCarry = { current: { open: true, target: null } };
  render(<NativeHome navigate={vi.fn()} aiCarry={aiCarry} />);
  expect(screen.getByTestId('ai-terminal-slot')).toBeTruthy();
  await waitFor(() => expect(aiCarry.current.open).toBe(false));
});

it('changes the AI target from the board selection only while the AI is open and exactly one project is picked', async () => {
  render(<NativeHome navigate={vi.fn()} />);
  await screen.findByTitle('講義A');
  // AI を閉じている間の一括選択は、AI の対象を変えない。
  fireEvent.click(screen.getByRole('button', { name: '選択' }));
  fireEvent.click(screen.getByRole('checkbox', { name: '講義A を選択' }));
  fireEvent.click(screen.getByRole('button', { name: 'AI に頼む' }));
  const select = () => (screen.getByRole('combobox', { name: 'AI の対象' }) as HTMLSelectElement).value;
  expect(select()).toBe('');
  // 開いている時も、2 件選んだら替えない（前の対象のまま）。
  fireEvent.change(screen.getByRole('combobox', { name: 'AI の対象' }), { target: { value: 'p-b' } });
  fireEvent.click(screen.getByRole('checkbox', { name: '講義B を選択' }));
  expect(select()).toBe('p-b');
});

it('takes the project of the workspace it came back from as the AI target', async () => {
  const aiCarry = { current: { open: true, target: 'p-b' } };
  render(<NativeHome navigate={vi.fn()} aiCarry={aiCarry} />);
  await screen.findByTitle('講義A');
  expect((screen.getByRole('combobox', { name: 'AI の対象' }) as HTMLSelectElement).value).toBe('p-b');
  await waitFor(() => expect(aiCarry.current).toEqual({ open: false, target: null }));
});
