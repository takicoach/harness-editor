/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetupItem, SetupItemId, SetupStatus } from '../../shared/aiSetup';
import { AI_TOOL_STORAGE_KEY } from '../panels/aiToolSwitcher';
import { AiSetupDialog } from './AiSetupDialog';

const LABELS: Record<SetupItemId, string> = { node: 'Node.js', ffmpeg: 'ffmpeg', chrome: 'Chrome（書き出し用）', cli: 'harness-editor コマンド', claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
function status(over: Partial<Record<SetupItemId, Partial<SetupItem>>> = {}): SetupStatus {
  const items = (Object.keys(LABELS) as SetupItemId[]).map((id): SetupItem => {
    const ai = id === 'claude' || id === 'codex' || id === 'antigravity';
    // Antigravity は自動で入れられず、ログインは AI タブに任せる（実際の status.ts と同じ形）。
    return { id, label: LABELS[id], detail: null, state: ai ? 'missing' : 'ok', installable: id === 'chrome' || (ai && id !== 'antigravity'), ...(ai ? { login: 'unknown' as const } : {}), ...(id === 'antigravity' ? { loginInTab: true } : {}), ...over[id] };
  });
  return { items, ready: false };
}
let current: SetupStatus;

beforeEach(() => {
  localStorage.clear();
  current = status();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => current })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('AiSetupDialog', () => {
  it('ダイアログとして開き、状態を読んで最初の場面を出す', async () => {
    render(<AiSetupDialog onClose={vi.fn()} onFinish={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'AI の準備' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(await screen.findAllByText('これから入れます')).toHaveLength(2);
    expect(fetch).toHaveBeenCalledWith('/api/setup/status');
    // 入力の先がダイアログへ移る（裏の端末に文字が入らないように）。
    expect(document.activeElement).toBe(dialog);
  });

  it('「編集を始める」でログインできた方を AI タブの選択に保存して onFinish', async () => {
    current = status({ claude: { state: 'ok', login: 'missing' }, codex: { state: 'ok', login: 'ok' } });
    localStorage.setItem(AI_TOOL_STORAGE_KEY, 'claude');
    const onFinish = vi.fn(), onClose = vi.fn();
    render(<AiSetupDialog onClose={onClose} onFinish={onFinish} />);
    fireEvent.click(await screen.findByRole('button', { name: '編集を始める' }));
    expect(localStorage.getItem(AI_TOOL_STORAGE_KEY)).toBe('codex');
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('両方ログイン済みなら今の選択を残す', async () => {
    current = status({ claude: { state: 'ok', login: 'ok' }, codex: { state: 'ok', login: 'ok' } });
    localStorage.setItem(AI_TOOL_STORAGE_KEY, 'codex');
    const onFinish = vi.fn();
    render(<AiSetupDialog onClose={vi.fn()} onFinish={onFinish} />);
    fireEvent.click(await screen.findByRole('button', { name: '編集を始める' }));
    expect(localStorage.getItem(AI_TOOL_STORAGE_KEY)).toBe('codex');
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it('Esc・「あとでやる」・✕ で onClose', async () => {
    const onClose = vi.fn();
    render(<AiSetupDialog onClose={onClose} onFinish={vi.fn()} />);
    await screen.findByRole('button', { name: 'あとでやる' });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'あとでやる' }));
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('日本語の変換中の Esc では閉じない', async () => {
    const onClose = vi.fn();
    render(<AiSetupDialog onClose={onClose} onFinish={vi.fn()} />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    fireEvent.keyDown(window, { key: 'Escape', isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('閉じた（外した）後は状態を読まない', async () => {
    vi.useFakeTimers();
    try {
      const { unmount } = render(<AiSetupDialog onClose={vi.fn()} onFinish={vi.fn()} />);
      await vi.advanceTimersByTimeAsync(0);
      const before = vi.mocked(fetch).mock.calls.length;
      unmount();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(vi.mocked(fetch).mock.calls.length).toBe(before);
    } finally { vi.useRealTimers(); }
  });

  describe('全画面（初回の自動表示: variant="first-run"）', () => {
    it('見出しの上に「はじめに、AI の準備をします」を出し、✕ は出さない', async () => {
      render(<AiSetupDialog variant="first-run" onClose={vi.fn()} onFinish={vi.fn()} />);
      const dialog = screen.getByRole('dialog', { name: 'AI の準備' });
      expect(dialog.closest('.ai-setup-overlay')?.classList.contains('ai-setup-overlay--first-run')).toBe(true);
      const eyebrow = screen.getByText('はじめに、AI の準備をします');
      expect(eyebrow.nextElementSibling?.textContent).toBe('AI の準備');
      expect(screen.queryByRole('button', { name: '閉じる' })).toBeNull();
      await screen.findByRole('button', { name: 'あとでやる' });
    });
    it('「あとでやる」・Esc で閉じる。後ろ（重ねの面）を押しても閉じない', async () => {
      const onClose = vi.fn();
      render(<AiSetupDialog variant="first-run" onClose={onClose} onFinish={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'あとでやる' }));
      fireEvent.keyDown(window, { key: 'Escape' });
      fireEvent.click(document.querySelector('.ai-setup-overlay')!);
      expect(onClose).toHaveBeenCalledTimes(2);
    });
    it('導入中・ログイン待ちでも「あとでやる」を押せる', async () => {
      for (const over of [
        { claude: { state: 'installing' as const } },
        { claude: { state: 'ok' as const, login: 'missing' as const, loginJob: { phase: 'waiting' as const, url: null } } },
      ]) {
        current = status(over);
        const onClose = vi.fn();
        const { unmount } = render(<AiSetupDialog variant="first-run" onClose={onClose} onFinish={vi.fn()} />);
        await waitFor(() => expect(document.querySelector('.ai-setup')?.getAttribute('data-step')).not.toBe('start'));
        const skip = screen.getByRole('button', { name: 'あとでやる' }) as HTMLButtonElement;
        expect(skip.disabled).toBe(false);
        fireEvent.click(skip);
        expect(onClose).toHaveBeenCalledTimes(1);
        unmount();
      }
    });
    it('普通のダイアログ（既定）には「はじめに」の行を出さない', async () => {
      render(<AiSetupDialog onClose={vi.fn()} onFinish={vi.fn()} />);
      await screen.findByRole('button', { name: 'あとでやる' });
      expect(screen.queryByText('はじめに、AI の準備をします')).toBeNull();
      expect(document.querySelector('.ai-setup-overlay--first-run')).toBeNull();
    });
  });
});
