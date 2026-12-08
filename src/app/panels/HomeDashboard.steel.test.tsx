/** @vitest-environment jsdom */
// 鋼のホーム（添削 F6〜F8、2026-11-30）: 作る入口は 1 つのメニュー、同じ形の短いカード、看板の 0 件の列は細く畳む。
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSummary } from '../../shared/types';
import { HomeDashboard } from './HomeDashboard';
import { saveHomeView } from './homeViewPref';

const project = { id: 'video/a', name: '動画A', dir: '/tmp/jobs/video-a', orientation: 'v', durationLabel: '1:00',
  sizeLabel: '1 MB', videoFile: null, status: 'cut', lastEditedAt: Date.parse('2026-09-06T00:00:00Z'),
  steps: { transcribe: true, cut: true, telop: 'empty', audio: false, rendered: false } } as unknown as ProjectSummary;
const noop = () => {}; const noopAsync = async () => {};
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

function renderSteel(extra: Partial<Parameters<typeof HomeDashboard>[0]> = {}) {
  return render(<HomeDashboard steel managedMedia projects={[project]} error={null} onPick={vi.fn()} onSetStage={noop} onCreate={noopAsync}
    onProjectsChanged={noop} now={Date.parse('2026-09-07T00:00:00Z')} {...extra} />);
}

describe('「＋ 新しく作る」（F6）', () => {
  it('作るボタンは 1 つで、メニューに旧画面のボタンと同じ入口と、足された項目が並ぶ', () => {
    const track = vi.fn(), slides = vi.fn();
    renderSteel({ createItems: [{ label: 'Track のファイルを読み込む', run: track }, { label: 'スライドを作る', run: slides }] });
    expect(screen.queryByRole('button', { name: 'フォルダから選ぶ' })).toBeNull();
    const create = screen.getByRole('button', { name: '＋ 新しく作る' });
    expect(create.className).toContain('home-create-btn');
    expect(create.hasAttribute('data-steel-primary')).toBe(true);
    expect(create.getAttribute('data-tutorial')).toBe('home-create');
    fireEvent.click(create);
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['動画から作る', 'フォルダから選ぶ', '空のプロジェクト', '素材フォルダから', 'Track のファイルを読み込む', 'スライドを作る']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'スライドを作る' }));
    expect(slides).toHaveBeenCalledOnce();
  });

  it('時間軸の表示で読み込み・スライドを選ぶと、その欄が見える一覧の表示へ切り替えてから開く（時間軸では欄が隠れるため）', () => {
    saveHomeView('timeline');
    const slides = vi.fn();
    const view = renderSteel({ createItems: [{ label: 'スライドを作る', run: slides }] });
    expect(view.container.querySelector('.home')?.getAttribute('data-home-view')).toBe('timeline');
    fireEvent.click(screen.getByRole('button', { name: '＋ 新しく作る' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'スライドを作る' }));
    expect(slides).toHaveBeenCalledOnce();
    expect(view.container.querySelector('.home')?.getAttribute('data-home-view')).toBe('panel');
  });

  it('「動画から作る」はファイルの選択を開き、「空のプロジェクト」は作成の画面を開く', () => {
    renderSteel();
    const input = screen.getByTestId('home-create-file') as HTMLInputElement;
    const pick = vi.spyOn(input, 'click').mockImplementation(() => {});
    fireEvent.click(screen.getByRole('button', { name: '＋ 新しく作る' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '動画から作る' }));
    expect(pick).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '＋ 新しく作る' }));
    fireEvent.click(screen.getByTestId('home-create-empty'));
    expect(screen.getByText(/1920x1080・30fps/)).toBeTruthy();
  });

  it('処理中のタブの説明の常設行は出さない（旧画面は今までどおり）', () => {
    const board = { status: 'ready' as const, error: null, items: {} };
    const view = renderSteel({ agentBoard: board });
    expect(view.container.querySelector('.home-agent-guide')).toBeNull();
    cleanup();
    render(<HomeDashboard projects={[project]} error={null} onPick={vi.fn()} onSetStage={noop} onCreate={noopAsync} onProjectsChanged={noop} agentBoard={board} />);
    expect(screen.getByText('処理中のタブを開いたまま、別の動画を編集できます。')).toBeTruthy();
  });
});

describe('短いカード（F7）', () => {
  it('表紙・名前・状態と工程の点・日付と長さと向き・AI の作業の行（空でも出す）で、枠と保存先のフルパスは出さない', () => {
    const view = renderSteel({ agentBoard: { status: 'ready', error: null, items: {} } });
    const card = screen.getByTestId('project-card-video/a');
    expect(card.className).toContain('compact');
    expect(within(card).queryByTestId('home-card-agent')).toBeNull();
    expect(within(card).queryByTestId('home-card-path')).toBeNull();
    expect(card.querySelector('.home-card-state .home-card-steps')).not.toBeNull();
    expect(card.querySelector('.home-card-meta')?.textContent).toContain('1:00');
    expect(card.querySelector('.home-card-meta')?.textContent).toContain('縦');
    expect(within(card).getByTestId('home-card-ai').textContent).toBe('');
    expect(view.container.querySelector('.home-card-body > .home-card-name')).not.toBeNull();
  });

  it('AI の作業がある時は最後の行に状態を出し、別タブ・変更の確認・保存先は札のメニュー（右クリックでも開く）にある', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    renderSteel({ agentBoard: { status: 'ready', error: null, items: { [project.id]: { projectId: project.id, editor: { connected: false, ready: false, dirty: false, failed: false },
      operation: { phase: 'cancelled', updatedAt: 1, applied: false, saved: false, reconciled: false }, humanReview: 'pending' } } } });
    const card = screen.getByTestId('project-card-video/a');
    expect(within(card).getByTestId('home-card-ai').textContent).toContain('AI の作業: ');
    expect(within(card).getByTestId('home-card-ai').textContent).toContain('人の確認 未確認');
    fireEvent.contextMenu(card);
    const menu = within(card).getByRole('menu');
    expect(within(menu).getByTestId('home-card-path').textContent).toBe('保存先: /tmp/jobs/video-a');
    fireEvent.click(within(menu).getByRole('menuitem', { name: '別タブで開く' }));
    expect(open).toHaveBeenCalledWith(expect.stringContaining('project=video%2Fa'), '_blank', 'noopener');
    fireEvent.contextMenu(card);
    fireEvent.click(within(card).getByRole('menuitem', { name: 'AI の変更を確認（別タブ）' }));
    expect(open).toHaveBeenLastCalledWith(expect.stringContaining('agentActivity=review'), '_blank', 'noopener');
  });

  it('表紙を読めない動画は「動画」の文字を出さない', () => {
    renderSteel({ projects: [{ ...project, videoFile: 'main.mp4' }] });
    const video = screen.getByTestId('project-card-video/a').querySelector('video')!;
    fireEvent.error(video);
    expect(screen.getByTestId('project-card-video/a').textContent).not.toContain('動画A動画');
    expect(screen.getByTestId('project-card-video/a').querySelector('.home-card-thumb .home-card-thumb-empty')).not.toBeNull();
  });
});

describe('看板（F8）', () => {
  it('0 件の列は細く畳み（ドロップ先は残る）、カードのある列はそのまま', () => {
    localStorage.setItem('sme-home-view', 'kanban');
    const view = renderSteel();
    const columns = [...view.container.querySelectorAll('.home-col')];
    const empty = columns.filter(column => column.classList.contains('empty'));
    expect(empty.length).toBeGreaterThan(0);
    expect(empty.every(column => column.classList.contains('narrow'))).toBe(true);
    expect(columns.find(column => column.getAttribute('data-status') === 'cut')?.classList.contains('narrow')).toBe(false);
    expect(empty[0]!.querySelector('.home-col-label')?.textContent).toBeTruthy();
    expect(empty[0]!.querySelector('.home-col-count')?.textContent).toBe('0');
  });
});
