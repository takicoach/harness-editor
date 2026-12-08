// src/app/native/editNotesApi.test.ts
/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { NOTES_CANCEL_FAILED_MESSAGE, cancelEditNoteRequest, deliveryAction, notesErrorMessage, requestEditNotes, savedAiTool, shareInFlight, singleFlight, useShareInFlight, useEditNoteRequest, EditNotesApiError } from './editNotesApi';

const focus = { pageId: 'page-aaaa', seq: 1, screen: null };
const body = { projectId: 'p1', sessionId: 's1', expectedRevision: 2, noteIds: ['n1'], focus, theme: 'light' as const, tool: 'claude' as const };
const reply = (status: number, data: unknown) => vi.fn(async (_url: string, _init?: RequestInit) => ({ ok: status < 400, status, json: async () => data }));
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });
describe('編集指示の依頼の口（画面側）', () => {
  it('/api/ai/requests に editNotes を付けて送り、実際にしたことを返す', async () => {
    const fetch = reply(200, { request: { id: 'enr-1', action: 'queued' }, session: { sessionId: 's1' } });
    vi.stubGlobal('fetch', fetch);
    expect((await requestEditNotes(body)).action).toBe('queued');
    expect(fetch.mock.calls[0]![0]).toBe('/api/ai/requests');
    expect(JSON.parse(String(fetch.mock.calls[0]![1]!.body))).toEqual({ projectId: 'p1', focus, theme: 'light', tool: 'claude',
      editNotes: { sessionId: 's1', expectedRevision: 2, noteIds: ['n1'] } });
  });
  it('実際にしたことを返さない旧いサーバーは、貼っただけとして扱う', () => {
    expect(deliveryAction({ request: {} })).toBe('pasted');
    expect(deliveryAction(null)).toBe('pasted');
  });
  it('断りは理由のコードを持つ', async () => {
    vi.stubGlobal('fetch', reply(409, { error: '書きかけがあります', code: 'AI_INPUT_DRAFT' }));
    await expect(requestEditNotes(body)).rejects.toMatchObject({ status: 409, code: 'AI_INPUT_DRAFT', message: '書きかけがあります' });
  });
  it('AI の選び方は AI タブと同じ保存先から読む（無ければ Claude）', () => {
    expect(savedAiTool()).toBe('claude');
    localStorage.setItem('sme.aiTool', 'codex');
    expect(savedAiTool()).toBe('codex');
    localStorage.setItem('sme.aiTool', 'antigravity');
    expect(savedAiTool()).toBe('antigravity');
    localStorage.setItem('sme.aiTool', 'gemini');
    expect(savedAiTool()).toBe('claude');
  });
});

describe('依頼の状態の読み取り', () => {
  const view = (state: string) => ({ request: { id: 'enr-1', projectId: 'p1', state, action: 'submitted', reason: null, message: state, noteIds: [], remaining: 0 } });
  it('読むのをやめる時に最後に 1 回読み、完了（done）を拾う。最初の応答が来るまでは loaded が false', async () => {
    let state = 'sent';
    const fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => view(state) }));
    vi.stubGlobal('fetch', fetch);
    const { result, rerender } = renderHook(({ active }) => useEditNoteRequest('p1', active), { initialProps: { active: true } });
    expect(result.current.loaded).toBe(false);
    await waitFor(() => expect(result.current.view?.state).toBe('sent'));
    expect(result.current.loaded).toBe(true);
    state = 'done';
    rerender({ active: false });
    await waitFor(() => expect(result.current.view?.state).toBe('done'));
  });
});
describe('読み直しの順番', () => {
  it('取り消しの直前に出た定期の問い合わせが遅れて返っても、取り消し後の状態のまま', async () => {
    const reply = (state: string) => ({ ok: true, status: 200, json: async () => ({ request: { id: 'enr-1', projectId: 'p1', state, action: 'submitted', reason: null, message: state, noteIds: [], remaining: 1 } }) });
    let slow!: (value: unknown) => void;
    const fetch = vi.fn().mockImplementationOnce(() => new Promise(resolve => { slow = resolve; })).mockImplementationOnce(async () => reply('cancelled'));
    vi.stubGlobal('fetch', fetch);
    const { result } = renderHook(() => useEditNoteRequest('p1', false));
    let first!: Promise<void>;
    await act(async () => { first = result.current.refresh(); });
    await act(async () => { await result.current.refresh(); });
    expect(result.current.view?.state).toBe('cancelled');
    await act(async () => { slow(reply('sent')); await first; });
    expect(result.current.view?.state).toBe('cancelled');
  });
  it('案件を切り替えた後に、前の案件の問い合わせが遅れて返っても採用しない', async () => {
    const reply = (projectId: string) => ({ ok: true, status: 200, json: async () => ({ request: { id: `enr-${projectId}`, projectId, state: 'sent', action: 'submitted', reason: null, message: 'x', noteIds: [], remaining: 1 } }) });
    let slow!: (value: unknown) => void;
    const fetch = vi.fn().mockImplementationOnce(() => new Promise(resolve => { slow = resolve; })).mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ request: null }) }));
    vi.stubGlobal('fetch', fetch);
    const { result, rerender } = renderHook(({ projectId }) => useEditNoteRequest(projectId, false), { initialProps: { projectId: 'p1' } });
    let first!: Promise<void>;
    await act(async () => { first = result.current.refresh(); });
    rerender({ projectId: 'p2' });
    await act(async () => { slow(reply('p1')); await first; });
    expect(result.current.view).toBeNull();
    expect(result.current.loaded).toBe(false);
  });
});
describe('二重押しの止め', () => {
  it('走っている間の呼び出しは捨て、終わったらまた走れる', async () => {
    const run = singleFlight(); let release!: () => void; const work = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
    const first = run(work); void run(work);
    expect(work).toHaveBeenCalledTimes(1);
    release(); await first;
    const second = run(work); release(); await second;
    expect(work).toHaveBeenCalledTimes(2);
  });
  it('失敗した時も止めを外す', async () => {
    const run = singleFlight();
    await expect(run(async () => { throw new Error('x'); })).rejects.toThrow('x');
    const work = vi.fn(async () => {}); await run(work); expect(work).toHaveBeenCalledTimes(1);
  });
});
describe('入力欄を開く二重押し', () => {
  it('待っている間に 2 回押しても 1 回だけ走り、同じ結果を返す', async () => {
    const run = shareInFlight<number>(); let release!: (n: number) => void; let key = 0;
    const work = vi.fn(() => new Promise<number>(resolve => { release = n => resolve(n + ++key); }));
    const first = run(work), second = run(work);
    expect(work).toHaveBeenCalledTimes(1);
    release(10);
    expect(await first).toBe(11); expect(await second).toBe(11);
    const third = run(work); release(20); expect(await third).toBe(22);
  });
});
describe('入力欄を開く入口の結線', () => {
  it('useShareInFlight 越しに待っている間 2 回呼んでも 1 回だけ走る', async () => {
    let release!: () => void; const work = vi.fn(() => new Promise<number>(resolve => { release = () => resolve(1); }));
    const { result } = renderHook(() => useShareInFlight(work));
    const first = result.current(), second = result.current();
    expect(work).toHaveBeenCalledTimes(1);
    release(); expect(await first).toBe(1); expect(await second).toBe(1);
  });
});
describe('取り消しの失敗', () => {
  it('応答が JSON でなくても、取り消し用の既定の文を持つ', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 502, json: async () => { throw new Error('x'); } })));
    await expect(cancelEditNoteRequest({ projectId: 'p1', requestId: 'r', sessionId: 's', expectedRevision: 1 })).rejects.toMatchObject({ status: 502, message: NOTES_CANCEL_FAILED_MESSAGE });
  });
});
describe('知らせの文', () => {
  it('サーバーの文言だけ出し、通信の失敗（英文）は日本語の決まり文句にする', () => {
    expect(notesErrorMessage(new EditNotesApiError(409, '書きかけがあります', null), 'x')).toBe('書きかけがあります');
    expect(notesErrorMessage(new TypeError('Failed to fetch'), '通信を確かめてください')).toBe('通信を確かめてください');
  });
});
