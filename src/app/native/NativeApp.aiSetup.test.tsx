/** @vitest-environment jsdom */
/**
 * ホームの初回の「AI の準備」（計画 B2b Task 2。2026-12-01 から中身は初回の案内 OnboardingFlow）。出す条件・記録・チュートリアルとの順番・ホームの入口を、
 * NativeHome を描いて確かめる（判定そのものの組み合わせは aiSetupFirstRun.test.ts）。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AI_SETUP_SEEN_KEY } from '../setup/aiSetupFirstRun';
import { NATIVE_TUTORIAL_DONE_KEY } from '../tutorial/nativeTutorialStorage';
import { NativeHome } from './NativeApp';
import { ONBOARDING_DONE_KEY } from '../onboarding/onboardingModel';

vi.mock('../panels/HomeDashboard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../panels/HomeDashboard')>();
  return { ...actual, HomeDashboardWithAgentBoard: actual.HomeDashboard };
});
vi.mock('./useNativeFileReference', () => ({ useNativeFileReference: () => ({ resolve: async () => null, picker: null, cancel: () => {} }) }));
vi.mock('./NativeWorkspace', () => ({ NativeWorkspace: () => null }));
vi.mock('../useProjectsWatch', () => ({ useProjectsWatch: () => {} }));
vi.mock('../layout/useTheme', () => ({ useTheme: () => ({ theme: 'dark', toggle: () => {} }) }));

const NOT_READY = {
  items: [
    { id: 'claude', label: 'Claude Code', state: 'missing', detail: null, installable: true, login: 'unknown' },
    { id: 'codex', label: 'Codex', state: 'missing', detail: null, installable: true, login: 'unknown' },
  ],
  ready: false,
};
const READY = { items: [{ id: 'claude', label: 'Claude Code', state: 'ok', detail: null, installable: true, login: 'ok' }], ready: true };

let config: Record<string, unknown>;
let setupStatus: unknown;

const stepId = (): string | null => document.querySelector('.tut')?.getAttribute('data-step') ?? null;
const firstRun = (): Element | null => document.querySelector('.ai-setup-overlay--first-run');
const statusReads = (): number => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith('/api/setup/status')).length;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  config = { tutorialEnabled: true, aiSetupEnabled: true };
  setupStatus = NOT_READY;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const path = String(url);
    if (path.startsWith('/api/setup/status')) {
      return setupStatus === 'fail' ? { ok: false, status: 500, json: async () => ({ error: 'x' }) } : { ok: true, status: 200, json: async () => setupStatus };
    }
    return { ok: true, status: 200, json: async () => (path.startsWith('/api/config') ? config : { projects: [] }) };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('ホームの初回の「AI の準備」', () => {
  it('初回・使えない: 初回の案内（5 段の全画面）が出て、その間チュートリアルは始まらない。「あとで」で記録が付き、チュートリアルが始まる', async () => {
    render(<NativeHome navigate={vi.fn()} />);
    await waitFor(() => expect(firstRun()).not.toBeNull());
    expect(screen.getByTestId('onboarding').getAttribute('data-step')).toBe('ai');
    await wait(500);
    expect(stepId()).toBeNull();
    expect(localStorage.getItem(NATIVE_TUTORIAL_DONE_KEY)).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'あとで' }));
    expect(firstRun()).toBeNull();
    expect(localStorage.getItem(AI_SETUP_SEEN_KEY)).not.toBeNull();
    expect(localStorage.getItem(ONBOARDING_DONE_KEY)).not.toBeNull();
    await waitFor(() => expect(stepId()).toBe('welcome'));
  });
  it('もう使える: 出ず、記録が付き、チュートリアルは今までどおり始まる', async () => {
    setupStatus = READY;
    render(<NativeHome navigate={vi.fn()} />);
    await waitFor(() => expect(stepId()).toBe('welcome'));
    expect(firstRun()).toBeNull();
    expect(localStorage.getItem(AI_SETUP_SEEN_KEY)).not.toBeNull();
  });
  it('記録済み: 出ない・状態を読まない', async () => {
    localStorage.setItem(AI_SETUP_SEEN_KEY, '{"v":1,"seen":true}');
    render(<NativeHome navigate={vi.fn()} />);
    await waitFor(() => expect(stepId()).toBe('welcome'));
    expect(firstRun()).toBeNull();
    expect(statusReads()).toBe(0);
  });
  it('aiSetupEnabled が false: 出ない・記録なし・チュートリアルの動きは今までどおり', async () => {
    config = { tutorialEnabled: true, aiSetupEnabled: false };
    render(<NativeHome navigate={vi.fn()} />);
    await waitFor(() => expect(stepId()).toBe('welcome'));
    expect(firstRun()).toBeNull();
    expect(localStorage.getItem(AI_SETUP_SEEN_KEY)).toBeNull();
  });
  it('試験と同じ設定（どちらも false）: 出ない・チュートリアルも始まらない', async () => {
    config = { tutorialEnabled: false };
    render(<NativeHome navigate={vi.fn()} />);
    await screen.findByText('まだプロジェクトがありません');
    await wait(400);
    expect(firstRun()).toBeNull();
    expect(stepId()).toBeNull();
    expect(statusReads()).toBe(0);
  });
  it('状態を読めない: 出ない・記録なし・チュートリアルは始まる', async () => {
    setupStatus = 'fail';
    render(<NativeHome navigate={vi.fn()} />);
    await waitFor(() => expect(stepId()).toBe('welcome'));
    expect(firstRun()).toBeNull();
    expect(localStorage.getItem(AI_SETUP_SEEN_KEY)).toBeNull();
  });
});

describe('ホームの入口「AI の準備」', () => {
  it('上の帯の「…」の中（使い方・はじめの案内の次）にあり、押すと普通のダイアログで開く。閉じても記録は変えない', async () => {
    config = { tutorialEnabled: false };
    render(<NativeHome navigate={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'その他' }));
    const open = screen.getByRole('menuitem', { name: 'AI の準備' });
    expect(open.parentElement?.previousElementSibling?.textContent).toBe('はじめの案内');
    fireEvent.click(open);
    expect(screen.getByRole('dialog', { name: 'AI の準備' })).toBeTruthy();
    expect(firstRun()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
    expect(screen.queryByRole('dialog', { name: 'AI の準備' })).toBeNull();
    expect(localStorage.getItem(AI_SETUP_SEEN_KEY)).toBeNull();
  });
});
