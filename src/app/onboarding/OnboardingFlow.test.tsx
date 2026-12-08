/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AI_SETUP_SEEN_KEY } from '../setup/aiSetupFirstRun';
import { AI_TOOL_STORAGE_KEY } from '../panels/aiToolSwitcher';
import { openOnboarding } from '../native/appCommands';
import { OnboardingFlow, OnboardingHost, toolStateText } from './OnboardingFlow';
import { ONBOARDING_DONE_KEY } from './onboardingModel';

const STATUS = { ready: false, items: [
  { id: 'claude', label: 'Claude Code', state: 'ok', detail: null, installable: true, login: 'ok' },
  { id: 'codex', label: 'Codex', state: 'missing', detail: null, installable: true, login: 'unknown' },
] };

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const path = String(url);
    const body = path.startsWith('/api/setup/status') ? STATUS : path.startsWith('/api/config') ? { projectRoot: '/fixture/projects' }
      : path.startsWith('/api/library') ? { ok: true, directory: '/fixture/projects/素材置場', catalog: { version: 2, packs: [], templates: [], media: [] }, missing: [] } : {};
    return { ok: true, status: 200, json: async () => body };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderFlow(extra: Partial<Parameters<typeof OnboardingFlow>[0]> = {}) {
  const props = { themePreference: 'system' as const, onTheme: vi.fn(), onFinish: vi.fn(), onCreateProject: vi.fn(), ...extra };
  return { props, view: render(<OnboardingFlow {...props} />) };
}
const next = () => fireEvent.click(screen.getByRole('button', { name: '次へ' }));

describe('OnboardingFlow', () => {
  it('5 段を次へ・戻るで進み、上に「n / 5」と今の段の棒を出す', () => {
    renderFlow();
    const dialog = screen.getByRole('dialog', { name: '使う AI を選ぶ' });
    expect(dialog.textContent).toContain('1 / 5');
    expect((screen.getByRole('button', { name: '戻る' }) as HTMLButtonElement).disabled).toBe(true);
    expect(dialog.querySelectorAll('.onb-progress-seg[data-current="true"]')).toHaveLength(1);
    next();
    expect(screen.getByRole('heading', { name: '明るさ' })).toBeTruthy();
    expect(dialog.textContent).toContain('2 / 5');
    expect(dialog.querySelectorAll('.onb-progress-seg[data-done="true"]')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '戻る' }));
    expect(screen.getByRole('heading', { name: '使う AI を選ぶ' })).toBeTruthy();
    for (const title of ['明るさ', '案件の保存先', '素材置場', '最初の案件を作る']) { next(); expect(screen.getByRole('heading', { name: title })).toBeTruthy(); }
    expect(screen.getByRole('button', { name: 'はじめる' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'はじめる' }).hasAttribute('data-steel-primary')).toBe(true);
  });

  it('AI のタイルは入っている／いないを出し、選んだ AI を終えた時に保存する。入っていない AI には「入れる」', async () => {
    const { props } = renderFlow();
    expect(await screen.findByText('使えます')).toBeTruthy();
    expect(screen.getAllByText('入っていません')).toHaveLength(2); // Codex と、状態に無い Antigravity
    expect(screen.getByRole('button', { name: 'Codexを入れる' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Claudeを入れる' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: /Codex/ }));
    expect(screen.getByRole('radio', { name: /Codex/ }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'あとで' }));
    expect(localStorage.getItem(AI_TOOL_STORAGE_KEY)).toBe('codex');
    expect(props.onFinish).toHaveBeenCalledTimes(1);
  });

  it('明るさを選ぶとすぐ反映する', () => {
    const { props } = renderFlow();
    next();
    fireEvent.click(screen.getByRole('radio', { name: 'ダーク' }));
    expect(props.onTheme).toHaveBeenCalledWith('dark');
  });

  it('案件の保存先と素材置場の場所を出す', async () => {
    renderFlow();
    next(); next();
    expect(await screen.findByText('/fixture/projects')).toBeTruthy();
    expect(screen.getByText(/「保存先」→「保存先を変える…」/)).toBeTruthy();
    next();
    expect(await screen.findByText('/fixture/projects/素材置場')).toBeTruthy();
  });

  it('最後まで進めると済んだ記録（案内と AI の準備の初回）を立てて閉じる', () => {
    const { props } = renderFlow();
    for (let index = 0; index < 4; index++) next();
    fireEvent.click(screen.getByRole('button', { name: 'はじめる' }));
    expect(localStorage.getItem(ONBOARDING_DONE_KEY)).not.toBeNull();
    expect(localStorage.getItem(AI_SETUP_SEEN_KEY)).not.toBeNull();
    expect(props.onFinish).toHaveBeenCalledTimes(1);
    expect(props.onCreateProject).not.toHaveBeenCalled();
  });

  it('「動画から作る」は記録を立てて閉じてから作る入口を開く。Esc は「あとで」と同じ', () => {
    const { props } = renderFlow();
    for (let index = 0; index < 4; index++) next();
    fireEvent.click(screen.getByRole('button', { name: '動画から作る' }));
    expect(props.onFinish).toHaveBeenCalledTimes(1);
    expect(props.onCreateProject).toHaveBeenCalledTimes(1);
    cleanup(); localStorage.clear();
    const second = renderFlow();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(second.props.onFinish).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(ONBOARDING_DONE_KEY)).not.toBeNull();
  });

  it('作る入口の無い画面（編集画面）は「ホームで作る」を出す', () => {
    const onGoHome = vi.fn();
    renderFlow({ onCreateProject: undefined, onGoHome });
    for (let index = 0; index < 4; index++) next();
    fireEvent.click(screen.getByRole('button', { name: 'ホームで作る' }));
    expect(onGoHome).toHaveBeenCalled();
  });

  it('状態の文字', () => {
    expect(toolStateText(undefined, false)).toBe('確かめています…');
    expect(toolStateText({ id: 'codex', label: '', state: 'ok', detail: null, installable: true, login: 'missing' }, true)).toBe('ログインはまだ');
    expect(toolStateText({ id: 'antigravity', label: '', state: 'ok', detail: null, installable: true, login: 'unknown', loginInTab: true }, true)).toBe('使えます');
  });
});

describe('OnboardingHost', () => {
  it('openOnboarding() の合図で出し、閉じると消える。初回の判定で出した時は判定の記録も閉じる', async () => {
    const onFirstRunClose = vi.fn();
    const view = render(<OnboardingHost themePreference="system" onTheme={vi.fn()} />);
    expect(view.queryByTestId('onboarding')).toBeNull();
    act(() => openOnboarding());
    expect(view.getByTestId('onboarding')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'あとで' }));
    await waitFor(() => expect(view.queryByTestId('onboarding')).toBeNull());
    view.rerender(<OnboardingHost themePreference="system" onTheme={vi.fn()} forceOpen onFirstRunClose={onFirstRunClose} />);
    fireEvent.click(view.getByRole('button', { name: 'あとで' }));
    expect(onFirstRunClose).toHaveBeenCalledTimes(1);
  });
});
