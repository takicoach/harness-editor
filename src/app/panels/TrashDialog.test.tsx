/**
 * @vitest-environment jsdom
 */
/**
 * 案件のゴミ箱（素材）ダイアログ。旧経路の「空にする」は新しい編集画面の素材の組を消さずに残し、残した数（left）を返す。
 * 黙って残すと消えたと思われるので、残した数と消せる場所を短く知らせる。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react';
import { TrashDialog } from './TrashDialog';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const ENTRIES = [
  { id: 'e1', kind: 'material', name: 'a.mp3', originalPath: 'public/se/a.mp3', deletedAt: '2026-12-01T01:02:03.000Z' },
  { id: 'e2', kind: 'asset', name: '素材の組', originalPath: 'assets/x', deletedAt: '2026-12-01T02:02:03.000Z' },
];

function mockTrashApi(emptyReply: Record<string, unknown>) {
  let entries: unknown[] = ENTRIES;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (url.startsWith('/api/trash/empty')) {
      entries = entries.filter((e) => (e as { kind: string }).kind === 'asset');
      return json(emptyReply);
    }
    if (url.startsWith('/api/trash')) return json({ entries });
    throw new Error(`unexpected fetch: ${url}`);
  });
}

async function emptyAll() {
  render(<TrashDialog projectId="p" onClose={vi.fn()} onChanged={vi.fn()} />);
  await waitFor(() => expect(screen.getByText('ゴミ箱を空にする')).toBeTruthy());
  fireEvent.click(screen.getByText('ゴミ箱を空にする'));
  await waitFor(() => expect(document.querySelector('.hjc-confirm')).not.toBeNull());
  fireEvent.click(document.querySelector('.hjc-confirm') as HTMLElement);
}

describe('案件のゴミ箱ダイアログ', () => {
  it('空にした後に残した素材の組があれば、残した数と消せる場所を知らせる', async () => {
    mockTrashApi({ removed: 1, left: 1 });
    await emptyAll();
    expect(await screen.findByText('編集画面の素材のゴミ箱にある素材 1 件は残しました（編集画面の素材のゴミ箱から消せます）')).toBeTruthy();
  });

  it('サーバーが何をなぜ残したかを返したら、その文で知らせる', async () => {
    const notice = '「a.mp3」は版の履歴（「初稿」）で使われているため残しました。編集画面の素材のゴミ箱にある素材 1 件は残しました（編集画面の素材のゴミ箱から消せます）。';
    mockTrashApi({ removed: 0, left: 2, notice });
    await emptyAll();
    expect(await screen.findByText(notice)).toBeTruthy();
  });

  it('残した物が無ければ知らせない', async () => {
    mockTrashApi({ removed: 2, left: 0 });
    await emptyAll();
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(screen.queryByText(/は残しました/)).toBeNull();
  });
});
