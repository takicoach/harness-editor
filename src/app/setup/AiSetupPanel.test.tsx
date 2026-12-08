/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SetupItem, SetupItemId, SetupStatus } from '../../shared/aiSetup';
import { setupView, type SetupFlags } from './aiSetupModel';
import { AiSetupPanel, type AiSetupPanelProps } from './AiSetupPanel';

const LABELS: Record<SetupItemId, string> = { node: 'Node.js', ffmpeg: 'ffmpeg', chrome: 'Chrome（書き出し用）', cli: 'harness-editor コマンド', claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
function status(over: Partial<Record<SetupItemId, Partial<SetupItem>>> = {}): SetupStatus {
  const items = (Object.keys(LABELS) as SetupItemId[]).map((id): SetupItem => {
    const ai = id === 'claude' || id === 'codex' || id === 'antigravity';
    // Antigravity は自動で入れられず、ログインは AI タブに任せる（実際の status.ts と同じ形）。
    return { id, label: LABELS[id], detail: null, state: ai ? 'missing' : 'ok', installable: id === 'chrome' || (ai && id !== 'antigravity'), ...(ai ? { login: 'unknown' as const } : {}), ...(id === 'antigravity' ? { loginInTab: true } : {}), ...over[id] };
  });
  return { items, ready: false };
}
function renderPanel(s: SetupStatus | null, flags: Partial<SetupFlags> = {}, over: Partial<AiSetupPanelProps> = {}) {
  const props: AiSetupPanelProps = {
    view: setupView(s, { started: false, wantsLogin: false, ...flags }), error: null,
    onRun: vi.fn(), onRetry: vi.fn(), onNext: vi.fn(), onFinish: vi.fn(), onLogin: vi.fn(), onCancelLogin: vi.fn(), onSkip: vi.fn(),
    ...over,
  };
  render(<AiSetupPanel {...props} />);
  return props;
}
const row = (name: string) => screen.getByText(name).closest('li')!;

afterEach(() => { cleanup(); });

describe('AiSetupPanel の 5 つの場面', () => {
  it('最初: 見出し・説明・6 行・「準備を始める」「あとでやる」', () => {
    const props = renderPanel(status());
    expect(screen.getByRole('heading', { name: 'AI の準備' })).toBeTruthy();
    expect(screen.getByText('ボタンを押すと、足りない物を自動で入れます。')).toBeTruthy();
    expect(within(row('Node.js')).getByText('入っています')).toBeTruthy();
    expect(within(row('Claude Code')).getByText('これから入れます')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '準備を始める' }));
    expect(props.onRun).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'あとでやる' }));
    expect(props.onSkip).toHaveBeenCalledTimes(1);
  });

  it('入れている途中: 「準備しています…」は押せない。状態の変化を読み上げる場所がある', () => {
    const { container } = render(<AiSetupPanel view={setupView(status({ claude: { state: 'installing' }, codex: { state: 'installing' } }), { started: true, wantsLogin: false })}
      error={null} onRun={vi.fn()} onRetry={vi.fn()} onNext={vi.fn()} onFinish={vi.fn()} onLogin={vi.fn()} onCancelLogin={vi.fn()} onSkip={vi.fn()} />);
    expect(screen.getByText('AI に編集を頼むための部品を入れます。数分かかります。')).toBeTruthy();
    expect((screen.getByRole('button', { name: '準備しています…' }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(row('Codex')).getByText('入れています…')).toBeTruthy();
    expect(container.querySelector('[aria-live="polite"]')).not.toBeNull();
  });

  it('片方が失敗: 失敗した行の「やり直す」と「次へ（ログイン）」', () => {
    const props = renderPanel(status({ claude: { state: 'ok', login: 'missing' }, codex: { state: 'failed', detail: '最新版を調べられませんでした。通信を確かめてください' } }), { started: true, seenInstalling: ['claude', 'codex'] });
    expect(screen.getByText('片方が入らなくても、もう片方で先へ進めます。')).toBeTruthy();
    expect(within(row('Claude Code')).getByText('入りました（最新版）')).toBeTruthy();
    expect(within(row('Claude Code')).queryByRole('button')).toBeNull();
    expect(within(row('Codex')).getByText('最新版を調べられませんでした。通信を確かめてください')).toBeTruthy();
    fireEvent.click(within(row('Codex')).getByRole('button', { name: 'やり直す' }));
    expect(props.onRetry).toHaveBeenCalledWith('codex');
    fireEvent.click(screen.getByRole('button', { name: '次へ（ログイン）' }));
    expect(props.onNext).toHaveBeenCalledTimes(1);
  });

  it('ログイン待ち: 行ごとの「ログインする」、待っている行はリンクと「やめる」、「編集を始める」は押せない', () => {
    const url = 'https://auth.openai.com/oauth/authorize?x=1';
    const props = renderPanel(status({ claude: { state: 'ok', login: 'missing' }, codex: { state: 'ok', login: 'missing', loginJob: { phase: 'waiting', url } } }));
    expect(screen.getByRole('heading', { name: 'ログイン' })).toBeTruthy();
    expect(screen.getByText('契約のある方だけで始められます。もう片方は後からでも足せます。')).toBeTruthy();
    fireEvent.click(within(row('Claude（Claude の有料プラン）')).getByRole('button', { name: 'ログインする' }));
    expect(props.onLogin).toHaveBeenCalledWith('claude');
    const codex = row('Codex（ChatGPT の有料プラン）');
    expect(within(codex).getByText('ブラウザでログインしてください…')).toBeTruthy();
    expect(within(codex).queryByRole('button', { name: 'ログインする' })).toBeNull();
    const link = within(codex).getByRole('link', { name: 'ブラウザが開かない時はこちら' }) as HTMLAnchorElement;
    expect(link.href).toBe(url);
    expect(link.target).toBe('_blank');
    expect(link.rel).toContain('noreferrer');
    fireEvent.click(within(codex).getByRole('button', { name: 'やめる' }));
    expect(props.onCancelLogin).toHaveBeenCalledWith('codex');
    expect((screen.getByRole('button', { name: '編集を始める' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('どちらか 1 つにログインすると押せます')).toBeTruthy();
  });

  it('完了: 見出し・説明・「編集を始める」。「あとでやる」は出さない', () => {
    const props = renderPanel(status({ claude: { state: 'ok', login: 'missing' }, codex: { state: 'ok', login: 'ok' } }));
    expect(screen.getByRole('heading', { name: '準備ができました' })).toBeTruthy();
    expect(screen.getByText('Codex で AI に頼めます。Claude は後からログインできます。')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'あとでやる' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '編集を始める' }));
    expect(props.onFinish).toHaveBeenCalledTimes(1);
  });

  it('印は色だけに頼らない（済み・作業中・失敗で形の違う印を持つ）', () => {
    renderPanel(status({ claude: { state: 'installing' }, codex: { state: 'failed' } }), { started: true });
    expect(row('Node.js').querySelector('.ai-setup-mark[data-tone=ok] svg')).not.toBeNull();
    expect(row('Claude Code').querySelector('.ai-setup-mark[data-tone=run] svg.ui-icon-spin')).not.toBeNull();
    expect(row('Codex').querySelector('.ai-setup-mark[data-tone=fail] svg')).not.toBeNull();
  });

  it('通信の失敗などの知らせを出す', () => {
    renderPanel(status(), {}, { error: '状態を読めませんでした' });
    expect(screen.getByRole('alert').textContent).toBe('状態を読めませんでした');
  });
});

describe('AiSetupPanel: 入っていない道具を後から入れる', () => {
  it('完了の場面で、入っていない方の行に「入れる」が出て、押すとその道具の導入を頼む（ログインのボタンは出ない）', () => {
    const props = renderPanel(status({ claude: { state: 'ok', login: 'ok' } }));
    const codex = row('Codex（ChatGPT の有料プラン）');
    expect(within(codex).getByText('まだ入っていません')).toBeTruthy();
    expect(within(codex).queryByRole('button', { name: 'ログインする' })).toBeNull();
    fireEvent.click(within(codex).getByRole('button', { name: '入れる' }));
    expect(props.onRetry).toHaveBeenCalledWith('codex');
  });
});
