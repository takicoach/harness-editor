/**
 * @vitest-environment jsdom
 */
// ホームの AI が案件を書き換えた時（一覧のライブ更新で statusSeq・最終編集が変わる）、時間軸を 15 秒の定期を待たずに取り直す。
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import type { ProjectSummary } from '../../shared/types';
import { HomeDashboard } from './HomeDashboard';
import { saveHomeView } from './homeViewPref';

afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });
const project = (statusSeq: number): ProjectSummary => ({ id: 'a', name: 'a', orientation: 'v', durationLabel: '1:00', sizeLabel: '1 MB', videoFile: null,
  status: 'telop', statusSeq, lastEditedAt: statusSeq });
const props = { error: null, onPick: () => {}, onSetStage: () => {}, onCreate: async () => {}, onProjectsChanged: () => {}, now: 1_000 };

it('refetches the timeline soon after a project changes, without waiting for the 15 second poll', async () => {
  saveHomeView('timeline');
  const fetchMock = vi.fn(async (_url: string) => ({ ok: true, json: async () => ({ schemaVersion: 1, observedAt: 1, since: 0, projects: [] }) }));
  vi.stubGlobal('fetch', fetchMock);
  const timelineCalls = () => fetchMock.mock.calls.filter(([url]) => String(url) === '/api/projects/timeline').length;
  const view = render(<HomeDashboard {...props} projects={[project(1)]} />);
  await waitFor(() => expect(timelineCalls()).toBe(1));
  view.rerender(<HomeDashboard {...props} projects={[project(2)]} />);
  await waitFor(() => expect(timelineCalls()).toBe(2), { timeout: 2000 });
  // 同じ中身の再描画では取り直さない。
  view.rerender(<HomeDashboard {...props} projects={[project(2)]} />);
  await new Promise(resolve => setTimeout(resolve, 600));
  expect(timelineCalls()).toBe(2);
});
