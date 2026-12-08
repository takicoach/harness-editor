/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSummary } from '../../shared/types';
import type { ProjectTimelineResponse, TimelineSegment } from '../../shared/projectTimeline';
import { HomeTimeline } from './HomeTimeline';

const NOW = Date.parse('2026-11-29T12:00:00+09:00');
const MIN = 60_000;
const project = (id: string, over: Partial<ProjectSummary> = {}): ProjectSummary => ({
  id, name: `動画${id}`, orientation: 'h', durationLabel: '1:00', sizeLabel: '1 MB', videoFile: null, status: 'cut', ...over,
} as ProjectSummary);
const done = (start: number, minutes: number): TimelineSegment =>
  ({ kind: 'export', start, end: start + minutes * MIN, state: 'done', lastWriteAt: start + minutes * MIN, outputKey: '1920x1080', frames: 1000 });
const data: ProjectTimelineResponse = { schemaVersion: 1, observedAt: NOW, since: NOW - 7 * 24 * 60 * MIN, projects: [
  { id: 'a', segments: [{ kind: 'export', start: NOW - 5 * MIN, end: null, state: 'running', lastWriteAt: NOW, progress: 0.3, outputKey: '1920x1080', frames: 1000 }] },
  { id: 'b', segments: [{ kind: 'export', start: NOW - 60 * MIN, end: NOW - 50 * MIN, state: 'failed', lastWriteAt: NOW - 50 * MIN }] },
  { id: 'c', segments: [done(NOW - 300 * MIN, 10), done(NOW - 200 * MIN, 20)] },
] };
const projects = [project('a'), project('b'), project('c', { status: 'rendered' }), project('d', { lastEditedAt: NOW - 30 * MIN })];

afterEach(() => { cleanup(); });

function renderTimeline(over: Partial<Parameters<typeof HomeTimeline>[0]> = {}) {
  const onPick = vi.fn();
  render(<HomeTimeline projects={projects} data={data} fetchedAt={NOW - 5000} error={null} now={NOW} onPick={onPick} {...over} />);
  return onPick;
}
const rowIds = () => [...document.querySelectorAll('.htl-row')].map((row) => row.getAttribute('data-row-id'));
const selectedId = () => document.querySelector('.htl-row[aria-selected="true"]')?.getAttribute('data-row-id') ?? null;

describe('時間軸の表示', () => {
  it('区分けして並べ、書き出し済みは畳む', () => {
    renderTimeline();
    const heads = [...document.querySelectorAll('.htl-section-head')].map((head) => head.textContent);
    expect(heads).toEqual(['▾あなたの確認待ち 1', '▾進行中 1', '▾最近動いた 1', '▸書き出し済み 1']);
    expect(rowIds()).toEqual(['b', 'a', 'd']);
    fireEvent.click(screen.getByRole('button', { name: /書き出し済み/ }));
    expect(rowIds()).toContain('c');
  });

  it('上の帯: 動かす物・次に終わる物（見込み）・最近終わった物', () => {
    renderTimeline();
    const top = document.querySelector('.htl-top')!;
    expect(within(top.querySelector('[data-block="needs-you"]') as HTMLElement).getByText('書き出しが失敗したままです')).toBeTruthy();
    // 過去 2 回（10 分・20 分 / 1000 コマ）の中央値 15 分 − 経過 5 分。
    expect(top.querySelector('[data-block="next"]')!.textContent).toContain('あと 10 分で書き出し完了');
    expect(top.querySelector('[data-block="finished"]')!.textContent).toContain('書き出しが失敗');
  });

  it('見込みは帯の中だけ（根拠が無ければ出さない）', () => {
    renderTimeline();
    expect(document.querySelectorAll('.htl-forecast')).toHaveLength(1);
    cleanup();
    renderTimeline({ data: { ...data, projects: data.projects.filter((entry) => entry.id !== 'c') } });
    expect(document.querySelectorAll('.htl-forecast')).toHaveLength(0);
    expect(document.querySelector('[data-block="next"]')!.textContent).toContain('見込みは出せません');
  });

  it('乗せると説明（いつ・どれくらい・普段）', () => {
    renderTimeline();
    fireEvent.click(screen.getByRole('button', { name: /書き出し済み/ }));
    const band = document.querySelector('[data-row-id="c"] .htl-band')!;
    fireEvent.mouseEnter(band, { clientX: 10, clientY: 10 });
    const tip = screen.getByRole('tooltip').textContent!;
    expect(tip).toContain('書き出し・完了');
    expect(tip).toContain('10 分');
    expect(tip).toContain('普段 15 分（過去 2 回の中央値）');
    fireEvent.keyDown(window, { key: 'j' });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('取得が遅れたら薄くして文言で知らせる', () => {
    renderTimeline({ fetchedAt: NOW - 5 * MIN });
    expect(document.querySelector('.home-timeline')!.hasAttribute('data-stale')).toBe(true);
    expect(screen.getByTestId('timeline-freshness').textContent).toContain('更新が遅れています');
    cleanup();
    renderTimeline();
    expect(document.querySelector('.home-timeline')!.hasAttribute('data-stale')).toBe(false);
  });

  it('作業中の行だけ題名が動く印を持つ', () => {
    renderTimeline();
    expect(document.querySelector('[data-row-id="a"]')!.hasAttribute('data-working')).toBe(true);
    expect(document.querySelector('[data-row-id="b"]')!.hasAttribute('data-working')).toBe(false);
  });
});

describe('キー操作と詳細の欄', () => {
  it('j/k で移動・Enter で詳細・Esc で閉じる', () => {
    const onPick = renderTimeline();
    fireEvent.keyDown(window, { key: 'j' });
    expect(selectedId()).toBe('b');
    fireEvent.keyDown(window, { key: 'j' });
    expect(selectedId()).toBe('a');
    fireEvent.keyDown(window, { key: 'k' });
    expect(selectedId()).toBe('b');
    fireEvent.keyDown(window, { key: 'Enter' });
    const detail = screen.getByRole('complementary', { name: '案件の詳細' });
    expect(detail.textContent).toContain('書き出しが失敗したままです');
    expect(detail.textContent).toContain('段階ごとの時間');
    fireEvent.click(within(detail).getByRole('button', { name: '案件を開く' }));
    expect(onPick).toHaveBeenCalledWith('b');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('complementary', { name: '案件の詳細' })).toBeNull();
  });

  it('ボタン・リンクの上の Enter は横取りしない（詳細の「案件を開く」を Enter で押せる）', () => {
    renderTimeline();
    fireEvent.keyDown(window, { key: 'j' });
    fireEvent.keyDown(window, { key: 'Enter' });
    const open = within(screen.getByRole('complementary', { name: '案件の詳細' })).getByRole('button', { name: '案件を開く' });
    open.focus();
    fireEvent.keyDown(open, { key: 'Enter' });
    expect(screen.queryByRole('complementary', { name: '案件の詳細' })).not.toBeNull();
    const link = screen.getByRole('link', { name: '別の窓で開く' });
    fireEvent.keyDown(link, { key: 'Enter' });
    expect(screen.queryByRole('complementary', { name: '案件の詳細' })).not.toBeNull();
  });

  it('開いているダイアログがある間はキーを受けない', () => {
    renderTimeline();
    const dialog = document.createElement('div');
    dialog.className = 'help-overlay';
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);
    fireEvent.keyDown(window, { key: 'j' });
    expect(selectedId()).toBeNull();
    dialog.remove();
  });

  it('+/- で幅を変え、入力欄の中のキーは素通し', () => {
    renderTimeline();
    const label = () => document.querySelector('.htl-zoom-label')!.textContent;
    expect(label()).toBe('12 時間');
    fireEvent.keyDown(window, { key: '+' });
    expect(label()).toBe('3 時間');
    fireEvent.keyDown(window, { key: '-' });
    fireEvent.keyDown(window, { key: '-' });
    expect(label()).toBe('24 時間');
    const input = document.createElement('input'); document.body.appendChild(input);
    fireEvent.keyDown(input, { key: 'j' });
    expect(selectedId()).toBeNull();
    input.remove();
  });

  it('行を押すと詳細が開き、記録が無ければ無いと書く', () => {
    renderTimeline();
    fireEvent.click(document.querySelector('[data-row-id="d"]')!);
    expect(screen.getByRole('complementary', { name: '案件の詳細' }).textContent).toContain('記録がありません');
  });
});
