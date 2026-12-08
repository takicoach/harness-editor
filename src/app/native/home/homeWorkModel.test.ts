/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
import type { AiWorkItem, AiWorkList } from '../../../shared/aiWork';
import type { EditorProjectBoardItem } from '../../../shared/editorBoard';
import type { ProjectSummary } from '../../../shared/types';
import { hasUnseenWork, latestWorkAt, readWorkSeenAt, workGroups, writeWorkSeenAt } from './homeWorkModel';

afterEach(() => { localStorage.clear(); });

const project = (id: string): ProjectSummary => ({ id, name: `案件 ${id}`, orientation: 'h', durationLabel: '1:00', sizeLabel: '1 MB', videoFile: null, status: 'cut' });
const item = (projectId: string, state: AiWorkItem['state'], patch: Partial<AiWorkItem> = {}): AiWorkItem =>
  ({ projectId, projectName: projectId, mode: 'video', requestId: `r-${projectId}`, state, detail: `${projectId} の様子`, runs: 0, updatedAt: 100, ...patch });
const list = (...items: AiWorkItem[]): AiWorkList => ({ tool: 'claude', items });
const board = (projectId: string, patch: Partial<EditorProjectBoardItem>): EditorProjectBoardItem =>
  ({ projectId, editor: { connected: false, ready: false, dirty: false, failed: false }, operation: null, humanReview: null, ...patch });

describe('workGroups（作業の一覧の見出しと行）', () => {
  it('作業中（回る印）→ 確認待ち（点）→ 終わった（check）の順。空の見出しは出さない。一覧に無い案件は出さない', () => {
    const groups = workGroups(list(item('a', 'done'), item('b', 'working'), item('gone', 'working')), [project('a'), project('b')], {});
    expect(groups.map(group => [group.id, group.label, group.rows.map(row => [row.project.id, row.state.indicator, row.state.detail])])).toEqual([
      ['working', '作業中', [['b', 'working', 'b の様子']]],
      ['done', '終わった', [['a', 'done', 'a の様子']]],
    ]);
  });
  it('終わった依頼でも、AI の編集を人が確かめていない（作業板）・結果不明なら確認待ち', () => {
    const groups = workGroups(list(item('a', 'done'), item('b', 'done')), [project('a'), project('b')], {
      a: board('a', { humanReview: 'pending' }),
      b: board('b', { operation: { phase: 'unknown', updatedAt: 1, applied: false, saved: false, reconciled: false } }),
    });
    expect(groups.map(group => [group.id, group.rows.map(row => [row.project.id, row.state.indicator, row.state.detail])])).toEqual([
      ['attention', [['a', 'attention', 'AI の編集の確認を待っています'], ['b', 'attention', 'AI の操作の結果を確かめてください']]],
    ]);
  });
});

describe('ベルの点（終わった作業を見たか）', () => {
  it('終わった行の時刻が、最後に作業の画面を開いた時刻より新しい時だけ点を出す', () => {
    const work = list(item('a', 'done', { updatedAt: 200 }), item('b', 'working', { updatedAt: 500 }));
    expect(hasUnseenWork(work, 100)).toBe(true);
    expect(hasUnseenWork(work, 200)).toBe(false);
    expect(hasUnseenWork(null, 0)).toBe(false);
    expect(latestWorkAt(work)).toBe(500);
  });
  it('見た時刻は記憶する。読めない時は 0', () => {
    expect(readWorkSeenAt()).toBe(0);
    writeWorkSeenAt(300);
    expect(readWorkSeenAt()).toBe(300);
    localStorage.setItem('harness.home.work.seenAt', 'x');
    expect(readWorkSeenAt()).toBe(0);
  });
});
