/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiWorkItem } from '../../../shared/aiWork';
import type { ProjectSummary } from '../../../shared/types';
import { HomeWorkPage } from './HomeWorkPage';

afterEach(() => { cleanup(); localStorage.clear(); });

const project = (id: string): ProjectSummary => ({ id, name: `案件 ${id}`, orientation: 'h', durationLabel: '1:00', sizeLabel: '1 MB', videoFile: null, status: 'cut' });
const item = (projectId: string, state: AiWorkItem['state'], detail: string): AiWorkItem =>
  ({ projectId, projectName: projectId, mode: 'video', requestId: `r-${projectId}`, state, detail, runs: 0, updatedAt: 1 });

describe('HomeWorkPage（ホームの縦タブ「作業」）', () => {
  it('作業中・確認待ち・終わったの見出しで案件の行を出し、2 行目は AI の印と、していること。押すと案件を開く', () => {
    const onOpen = vi.fn();
    render(<HomeWorkPage work={{ tool: 'codex', items: [item('a', 'working', '冒頭を詰めています'), item('b', 'review', 'AI が確認を待っています'), item('c', 'done', '3 か所詰めました')] }}
      projects={[project('a'), project('b'), project('c')]} board={{}} loading={false} now={1} onOpen={onOpen} />);
    const page = screen.getByRole('region', { name: '作業' });
    expect([...page.querySelectorAll('.native-project-group-label')].map(node => node.textContent)).toEqual(['作業中', '確認待ち', '終わった']);
    const row = screen.getByRole('button', { name: '案件 a' });
    expect(row.querySelector('.native-project-row-status')?.getAttribute('data-status')).toBe('working');
    expect(row.querySelector('.native-project-row-activity .ai-mark')?.getAttribute('data-tool')).toBe('codex');
    // 各社名は押せる行の説明（aria-describedby）とツールチップに付ける。キーで行へ移った時にも読まれ・出る。丸は飾り。
    expect(row.querySelector('.native-project-row-activity .ai-mark')?.getAttribute('aria-hidden')).toBe('true');
    const description = (element: HTMLElement) => (element.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean)
      .map(id => document.getElementById(id)?.textContent ?? '').join(' ');
    expect(description(row)).toContain('担当の AI: Codex');
    expect(description(row)).toContain('AI が作業中');
    expect(row.getAttribute('aria-description')).toBeNull();
    expect(row.getAttribute('data-tooltip')).toBe('案件 a · Codex');
    expect(row.getAttribute('title')).toBeNull();
    expect(description(screen.getByRole('button', { name: '案件 b' }))).toContain('確認待ち');
    expect(row.querySelector('.native-project-row-activity')?.textContent).toContain('冒頭を詰めています');
    expect(screen.getByRole('button', { name: '案件 b' }).querySelector('.native-project-row-status')?.getAttribute('data-status')).toBe('attention');
    expect(screen.getByRole('button', { name: '案件 c' }).querySelector('.native-project-row-status')?.getAttribute('data-status')).toBe('done');
    fireEvent.click(row);
    expect(onOpen).toHaveBeenCalledWith('a');
  });
  it('依頼が無い時は、頼み方を 1 行で案内する', () => {
    render(<HomeWorkPage work={{ tool: null, items: [] }} projects={[project('a')]} board={{}} loading={false} now={1} onOpen={vi.fn()} />);
    expect(screen.getByText(/AI に頼んでいる案件はありません/)).toBeTruthy();
  });
});
