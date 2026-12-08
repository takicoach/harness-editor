/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NativeExportControl } from './NativeExportControl';

const request = vi.hoisted(() => vi.fn());
vi.mock('./api', async original => ({ ...await original<typeof import('./api')>(), nativeRequest: request }));
vi.mock('./availableProjectExport', () => ({ projectExportUi: undefined }));
afterEach(cleanup);

it('受け渡し先の編集ソフトの部品がない時も動画を書き出せて専用 API は呼ばない', async () => {
  const videoReplies = new Map<string, unknown>([
    ['/export/list', { jobs: [], total: 0, nextOffset: null }],
    ['/export/engines', { canvas: { available: false } }],
    ['/session', { sessionId: 'session', document: { revision: 5 } }],
    ['/export/preflight', { checked: 1, referenceCount: 1, issues: [] }],
    ['/export/request', { job: null }],
    ['/export', { id: 'job', phase: 'complete', revision: 5, completedFrames: 30, totalFrames: 30 }],
  ]);
  request.mockImplementation(async (_project, path: string) => {
    if (!videoReplies.has(path)) throw new Error(path);
    return videoReplies.get(path);
  });
  const save = vi.fn(async () => true);
  const view = render(<NativeExportControl projectId="p" revision={5} resolution={{ width: 1920, height: 1080 }} disabled={false} save={save} />);
  fireEvent.click(await view.findByRole('button', { name: /^書き出し$/ }));
  expect(view.queryByRole('button', { name: 'トラック型 向けに書き出す' })).toBeNull();
  const panel = view.getByRole('region', { name: '動画の書き出し' });
  await act(async () => fireEvent.click(within(panel).getByRole('button', { name: '書き出し開始' })));
  expect(save).toHaveBeenCalledOnce();
  const paths = request.mock.calls.map(([, path]) => path);
  expect(paths).toContain('/export');
  expect(paths.filter(path => !videoReplies.has(path))).toEqual([]);
});
