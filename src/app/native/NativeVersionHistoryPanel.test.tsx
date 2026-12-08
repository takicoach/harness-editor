/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NativeVersionHistoryPanel } from './NativeVersionHistoryPanel';
import type { VersionEntry } from './versionHistoryApi';

const today = new Date();
const at = (hours: number, minutes: number) => { const d = new Date(today); d.setHours(hours, minutes, 0, 0); return d.toISOString(); };
const ENTRIES: VersionEntry[] = [
  { id: 'v3', at: at(14, 5), kind: 'ai', operations: ['update-clip'], revision: 9, contentHash: 'c'.repeat(64), counts: { clips: 1, captions: 4, audio: 0, other: 0 }, bytes: 10 },
  { id: 'v2', at: at(9, 30), kind: 'named', label: '初稿', revision: 6, contentHash: 'b'.repeat(64), counts: { clips: 0, captions: 0, audio: 2, other: 0 }, bytes: 10 },
  { id: 'v1', at: at(9, 0), kind: 'manual', operations: ['split', 'move'], revision: 5, contentHash: 'a'.repeat(64), counts: { clips: 2, captions: 0, audio: 0, other: 0 }, bytes: 10 },
];
const RESTORED = { sessionId: 's1', document: { revision: 11 }, savedRevision: 11, savedContentHash: 'b'.repeat(64), dirty: false };

let calls: Array<{ url: string; body?: unknown }>;
function serve(routes: Record<string, unknown>) {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input), route = new URL(url, 'http://x').pathname.replace('/api/sequence', '');
    calls.push({ url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    return new Response(JSON.stringify(routes[route] ?? { error: 'none' }), { status: route in routes ? 200 : 404 });
  }));
}
const props = (over: Partial<Parameters<typeof NativeVersionHistoryPanel>[0]> = {}) => ({
  projectId: 'case-a', savedContentHash: 'c'.repeat(64), dirty: false, disabled: false,
  read: () => ({ sessionId: 's1', revision: 9 }), prepare: vi.fn(async () => true),
  onRestored: vi.fn(), onOpenProject: vi.fn(), onNotice: vi.fn(), ...over,
});
beforeEach(() => serve({ '/versions': { entries: ENTRIES } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('NativeVersionHistoryPanel（右の縦タブの「履歴」）', () => {
  it('版の行: 時刻（等幅の数字）・誰が（AI の印か「手で」）・何をしたか・変わった物の数', async () => {
    const view = render(<NativeVersionHistoryPanel {...props()} />);
    const rows = await view.findAllByRole('listitem');
    expect(rows).toHaveLength(3);
    const [ai, named, manual] = rows as [HTMLElement, HTMLElement, HTMLElement];
    expect(within(ai).getByText('14:05').tagName).toBe('TIME');
    expect(ai.querySelector('.ai-mark')).not.toBeNull();
    expect(within(ai).getByText('クリップを調整')).toBeTruthy();
    expect(within(ai).getByText('クリップ 1 · 字幕 4')).toBeTruthy();
    expect(within(named).getByText('初稿')).toBeTruthy();
    expect(within(named).getByText('手で')).toBeTruthy();
    expect(within(named).getByText('音 2')).toBeTruthy();
    expect(within(manual).getByText('クリップを分割 ほか 1 件')).toBeTruthy();
    // 保存済みの今と同じ中身の版に「今」の札
    expect(within(ai).getByText('今')).toBeTruthy();
    expect(view.container.textContent).not.toMatch(/commit|branch|git/i);
  });
  it('行を押すと選ぶ（明るい面＋太字は is-selected と aria-pressed）', async () => {
    const view = render(<NativeVersionHistoryPanel {...props()} />);
    const select = await view.findByRole('button', { name: /初稿/ });
    fireEvent.click(select);
    expect(select.getAttribute('aria-pressed')).toBe('true');
    expect(select.closest('li')!.classList.contains('is-selected')).toBe(true);
  });
  it('比べる: 今との違いを種類ごとの言葉で行の下に出す', async () => {
    serve({ '/versions': { entries: ENTRIES }, '/versions/compare': { counts: { clips: 0, captions: 1, audio: 0, other: 0 }, lines: ['字幕: 1 件変更（「ゆる素振り」）'], contentHash: 'b'.repeat(64) } });
    const view = render(<NativeVersionHistoryPanel {...props()} />);
    const row = (await view.findAllByRole('listitem'))[1]!;
    fireEvent.click(within(row).getByRole('button', { name: '比べる' }));
    expect(await within(row).findByText('字幕: 1 件変更（「ゆる素振り」）')).toBeTruthy();
    expect(calls.at(-1)!.body).toEqual({ sessionId: 's1', versionId: 'v2' });
    expect(within(row).getByRole('button', { name: '比べる' }).getAttribute('data-tooltip')).toBeTruthy();
  });
  it('比べるの古い応答は捨てる: 別の版を比べ直した後に前の応答が届いても、今の比べる結果を上書きしない', async () => {
    const held = new Map<string, (value: Response) => void>();
    vi.stubGlobal('fetch', vi.fn((input: string, init?: RequestInit) => {
      const route = new URL(String(input), 'http://x').pathname.replace('/api/sequence', '');
      if (route === '/versions/compare') {
        const { versionId } = JSON.parse(String(init?.body)) as { versionId: string };
        return new Promise<Response>(resolve => held.set(versionId, resolve));
      }
      return Promise.resolve(new Response(JSON.stringify({ entries: ENTRIES })));
    }));
    const hashOf = (versionId: string) => ENTRIES.find(entry => entry.id === versionId)!.contentHash;
    const answer = (versionId: string, line: string) => held.get(versionId)!(new Response(JSON.stringify({ counts: { clips: 0, captions: 1, audio: 0, other: 0 }, lines: [line], contentHash: hashOf(versionId) })));
    const view = render(<NativeVersionHistoryPanel {...props()} />);
    const [, named, manual] = (await view.findAllByRole('listitem')) as [HTMLElement, HTMLElement, HTMLElement];
    fireEvent.click(within(named).getByRole('button', { name: '比べる' }));
    fireEvent.click(within(manual).getByRole('button', { name: '比べる' }));
    await waitFor(() => expect(held.size).toBe(2));
    answer('v1', '新しい応答');
    expect(await within(manual).findByText('新しい応答')).toBeTruthy();
    answer('v2', '古い応答');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(view.queryByText('古い応答')).toBeNull();
    expect(within(manual).getByText('新しい応答')).toBeTruthy();
  });
  it('比べている間に版の中身が変わっていたら（応答の中身ハッシュが開いた行と違う）、結果を古い行に出さない', async () => {
    serve({ '/versions': { entries: ENTRIES }, '/versions/compare': { counts: { clips: 1, captions: 0, audio: 0, other: 0 }, lines: ['新しい中身との違い'], contentHash: 'd'.repeat(64) } });
    const view = render(<NativeVersionHistoryPanel {...props()} />);
    const [, , manual] = (await view.findAllByRole('listitem')) as [HTMLElement, HTMLElement, HTMLElement];
    fireEvent.click(within(manual).getByRole('button', { name: '比べる' }));
    await waitFor(() => expect(calls.some(call => call.url.includes('/versions/compare'))).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(view.queryByText('新しい中身との違い')).toBeNull();
    expect(within(manual).getByText('比べている間に版の中身が変わりました。もう一度比べてください')).toBeTruthy();
  });
  it('この版に戻す: 入力中の値を確定してから、今の版から戻し、結果の状態を画面へ渡す', async () => {
    serve({ '/versions': { entries: ENTRIES }, '/versions/restore': RESTORED });
    const p = props();
    const view = render(<NativeVersionHistoryPanel {...p} />);
    const row = (await view.findAllByRole('listitem'))[1]!;
    fireEvent.click(within(row).getByRole('button', { name: 'この版に戻す' }));
    await waitFor(() => expect(p.onRestored).toHaveBeenCalledWith(RESTORED));
    expect(p.prepare).toHaveBeenCalled();
    expect(calls.find(call => call.url.includes('/versions/restore'))!.body).toEqual({ sessionId: 's1', expectedRevision: 9, versionId: 'v2', expectedContentHash: 'b'.repeat(64) });
    expect(p.onNotice).toHaveBeenCalledWith(expect.stringContaining('元に戻す'));
  });
  it('連打しても戻すは 1 回だけ送る', async () => {
    serve({ '/versions': { entries: ENTRIES }, '/versions/restore': RESTORED });
    const p = props();
    const view = render(<NativeVersionHistoryPanel {...p} />);
    const button = within((await view.findAllByRole('listitem'))[1]!).getByRole('button', { name: 'この版に戻す' });
    fireEvent.click(button); fireEvent.click(button);
    await waitFor(() => expect(p.onRestored).toHaveBeenCalledTimes(1));
    expect(calls.filter(call => call.url.includes('/versions/restore'))).toHaveLength(1);
  });
  it('今と同じ中身の版では「この版に戻す」を押せない', async () => {
    const view = render(<NativeVersionHistoryPanel {...props()} />);
    const row = (await view.findAllByRole('listitem'))[0]!;
    expect((within(row).getByRole('button', { name: 'この版に戻す' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('別案として複製: 新しい案件を作って開く', async () => {
    serve({ '/versions': { entries: ENTRIES }, '/versions/duplicate': { id: 'case-a-別案' } });
    const p = props();
    const view = render(<NativeVersionHistoryPanel {...p} />);
    const row = (await view.findAllByRole('listitem'))[2]!;
    fireEvent.click(within(row).getByRole('button', { name: '別案として複製' }));
    await waitFor(() => expect(p.onOpenProject).toHaveBeenCalledWith('case-a-別案'));
    expect(calls.at(-1)!.body).toEqual({ versionId: 'v1', expectedContentHash: 'a'.repeat(64) });
  });
  it('比べている間に版の中身が変わっていたら一覧を読み直し（選んだ行はそのまま）、もう一度比べると新しい中身で比べられる', async () => {
    const routes: Record<string, unknown> = { '/versions': { entries: ENTRIES }, '/versions/compare': { counts: { clips: 1, captions: 0, audio: 0, other: 0 }, lines: ['新しい中身との違い'], contentHash: 'd'.repeat(64) } };
    serve(routes);
    const view = render(<NativeVersionHistoryPanel {...props()} />);
    const rows = () => view.getAllByRole('listitem') as [HTMLElement, HTMLElement, HTMLElement];
    await view.findAllByRole('listitem');
    fireEvent.click(within(rows()[2]).getByRole('button', { name: /クリップを分割/ }));
    const listed = () => calls.filter(call => call.url.includes('/versions?')).length, before = listed();
    // 手での自動保存で、同じ版 ID（v1）の中身が d に替わっている
    routes['/versions'] = { entries: ENTRIES.map(entry => entry.id === 'v1' ? { ...entry, contentHash: 'd'.repeat(64) } : entry) };
    fireEvent.click(within(rows()[2]).getByRole('button', { name: '比べる' }));
    await waitFor(() => expect(listed()).toBe(before + 1));
    await waitFor(() => expect(within(rows()[2]).getByText('比べている間に版の中身が変わりました。もう一度比べてください')).toBeTruthy());
    expect(within(rows()[2]).getByRole('button', { name: /クリップを分割/ }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(rows()[2]).getByRole('button', { name: '比べる' }));
    expect(await within(rows()[2]).findByText('新しい中身との違い')).toBeTruthy();
  });
  it('同じ版 ID の中身が保存で変わったら、開いていた比較を閉じる', async () => {
    serve({ '/versions': { entries: ENTRIES }, '/versions/compare': { counts: { clips: 1, captions: 0, audio: 0, other: 0 }, lines: ['クリップ 1 件を移動'], contentHash: 'a'.repeat(64) } });
    const view = render(<NativeVersionHistoryPanel {...props()} />);
    const [, , manual] = await view.findAllByRole('listitem');
    fireEvent.click(within(manual!).getByRole('button', { name: '比べる' }));
    await view.findByText('クリップ 1 件を移動');
    // 手での自動保存は同じ版 ID のまま中身を更新する
    serve({ '/versions': { entries: ENTRIES.map(entry => entry.id === 'v1' ? { ...entry, contentHash: 'd'.repeat(64) } : entry) } });
    view.rerender(<NativeVersionHistoryPanel {...props({ savedContentHash: 'd'.repeat(64) })} />);
    await waitFor(() => expect(calls.some(call => call.url.includes('/versions?'))).toBe(true));
    await waitFor(() => expect(view.queryByText('クリップ 1 件を移動')).toBeNull());
    expect(within(view.getAllByRole('listitem')[2]!).getByRole('button', { name: '比べる' }).getAttribute('aria-expanded')).toBe('false');
  });
  it('一覧を読み直しても中身が同じ版なら、比較は開いたまま', async () => {
    serve({ '/versions': { entries: ENTRIES }, '/versions/compare': { counts: { clips: 1, captions: 0, audio: 0, other: 0 }, lines: ['クリップ 1 件を移動'], contentHash: 'a'.repeat(64) } });
    const view = render(<NativeVersionHistoryPanel {...props()} />);
    const [, , manual] = await view.findAllByRole('listitem');
    fireEvent.click(within(manual!).getByRole('button', { name: '比べる' }));
    await view.findByText('クリップ 1 件を移動');
    const before = calls.filter(call => call.url.includes('/versions?')).length;
    view.rerender(<NativeVersionHistoryPanel {...props({ savedContentHash: 'e'.repeat(64) })} />);
    await waitFor(() => expect(calls.filter(call => call.url.includes('/versions?')).length).toBe(before + 1));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(view.getByText('クリップ 1 件を移動')).toBeTruthy();
  });
  it('戻す・複製は表示中の版の中身ハッシュを送る', async () => {
    serve({ '/versions': { entries: ENTRIES }, '/versions/restore': RESTORED, '/versions/duplicate': { id: 'case-b' } });
    const view = render(<NativeVersionHistoryPanel {...props()} />);
    const [, named] = await view.findAllByRole('listitem');
    fireEvent.click(within(named!).getByRole('button', { name: 'この版に戻す' }));
    await waitFor(() => expect(calls.find(call => call.url.includes('/versions/restore'))?.body).toMatchObject({ versionId: 'v2', expectedContentHash: 'b'.repeat(64) }));
    await waitFor(() => expect((within(named!).getByRole('button', { name: '別案として複製' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(named!).getByRole('button', { name: '別案として複製' }));
    await waitFor(() => expect(calls.find(call => call.url.includes('/versions/duplicate'))?.body).toMatchObject({ versionId: 'v2', expectedContentHash: 'b'.repeat(64) }));
  });
  // 別のサーバーの手での自動保存で、同じ版 ID の中身が替わっていた。読み直さないと、押し直しても古いハッシュを送り続ける。
  it('戻す・複製で版の中身が更新されたと断られたら一覧を読み直し、押し直すと新しい中身ハッシュを送る', async () => {
    const changed = { entries: ENTRIES.map(entry => entry.id === 'v2' ? { ...entry, contentHash: 'd'.repeat(64) } : entry) };
    let entries: unknown = { entries: ENTRIES };
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input), route = new URL(url, 'http://x').pathname.replace('/api/sequence', '');
      const body = init?.body ? JSON.parse(String(init.body)) as { expectedContentHash?: string } : undefined;
      calls.push({ url, ...(body ? { body } : {}) });
      if (route === '/versions') return new Response(JSON.stringify(entries));
      if (body?.expectedContentHash !== 'd'.repeat(64)) {
        entries = changed; // 断った時には、もう新しい中身になっている
        return new Response(JSON.stringify({ error: 'この版の中身が更新されました。一覧を読み直してください' }), { status: 409 });
      }
      return new Response(JSON.stringify(route === '/versions/restore' ? RESTORED : { id: 'case-b' }));
    }));
    const listed = () => calls.filter(call => call.url.includes('/versions?')).length;
    for (const [name, route] of [['この版に戻す', '/versions/restore'], ['別案として複製', '/versions/duplicate']] as const) {
      cleanup(); entries = { entries: ENTRIES };
      const p = props();
      const view = render(<NativeVersionHistoryPanel {...p} />);
      const named = () => view.getAllByRole('listitem')[1]!;
      await view.findAllByRole('listitem');
      const before = listed();
      await waitFor(() => expect((within(named()).getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(within(named()).getByRole('button', { name }));
      await waitFor(() => expect(p.onNotice).toHaveBeenCalledWith('この版の中身が更新されました。一覧を読み直してください'));
      await waitFor(() => expect(listed()).toBe(before + 1));
      await waitFor(() => expect((within(named()).getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(within(named()).getByRole('button', { name }));
      await waitFor(() => expect(calls.filter(call => call.url.includes(route)).at(-1)?.body).toMatchObject({ versionId: 'v2', expectedContentHash: 'd'.repeat(64) }));
      await waitFor(() => expect(route === '/versions/restore' ? p.onRestored : p.onOpenProject).toHaveBeenCalledWith(route === '/versions/restore' ? RESTORED : 'case-b'));
    }
  });
  // 版の記録は保存の中で済むので、一覧を間を置いて読み直さない（古いサーバーが pending を添えても見ない）。
  it('一覧の応答に pending があっても、読み直しの予約をしない', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      serve({ '/versions': { entries: ENTRIES, pending: 1 } });
      const view = render(<NativeVersionHistoryPanel {...props()} />);
      await vi.waitFor(() => expect(view.getAllByRole('listitem')).toHaveLength(3));
      for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(1000);
      expect(calls.filter(call => call.url.includes('/versions?'))).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });
  it('名前を付けて残す: 名前を入れて Enter で残し、一覧を新しくする', async () => {
    const named: VersionEntry = { ...ENTRIES[0]!, id: 'v4', kind: 'named', label: '確認用' };
    serve({ '/versions': { entries: ENTRIES }, '/versions/name': { entries: [named, ...ENTRIES] } });
    const view = render(<NativeVersionHistoryPanel {...props()} />);
    await view.findAllByRole('listitem');
    fireEvent.click(view.getByRole('button', { name: '名前を付けて残す' }));
    const input = view.getByRole('textbox', { name: '版の名前' });
    fireEvent.change(input, { target: { value: '確認用' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await view.findByText('確認用')).toBeTruthy();
    expect(calls.at(-1)!.body).toEqual({ sessionId: 's1', label: '確認用' });
    expect(view.queryByRole('textbox', { name: '版の名前' })).toBeNull();
  });
  it('作業中（AI の作業・保存中）は戻す・複製・名前付けを押せない。保存済みの中身が変わると読み直す', async () => {
    const view = render(<NativeVersionHistoryPanel {...props({ disabled: true })} />);
    const row = (await view.findAllByRole('listitem'))[1]!;
    expect((within(row).getByRole('button', { name: 'この版に戻す' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(row).getByRole('button', { name: '別案として複製' }) as HTMLButtonElement).disabled).toBe(true);
    expect((view.getByRole('button', { name: '名前を付けて残す' }) as HTMLButtonElement).disabled).toBe(true);
    const before = calls.filter(call => call.url.includes('/versions?')).length;
    view.rerender(<NativeVersionHistoryPanel {...props({ disabled: true, savedContentHash: 'd'.repeat(64) })} />);
    await waitFor(() => expect(calls.filter(call => call.url.includes('/versions?')).length).toBe(before + 1));
  });
  it('版が無い時は案内を出す', async () => {
    serve({ '/versions': { entries: [] } });
    const view = render(<NativeVersionHistoryPanel {...props()} />);
    expect(await view.findByText(/保存すると版が残ります/)).toBeTruthy();
  });
});
