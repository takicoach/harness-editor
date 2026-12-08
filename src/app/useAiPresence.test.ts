// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAiPresence } from './useAiPresence';
import { AI_FOCUS_SENT_EVENT } from './useAiFocus';

const presence = { terminal: 'running', tool: 'claude', called: true, connected: true, focus: { primary: null, request: null, lastRead: null } };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('useAiPresence', () => {
  it('動いている間だけ /api/ai/presence を取る', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => presence }));
    vi.stubGlobal('fetch', fetchMock);
    const off = renderHook(() => useAiPresence(false));
    expect(off.result.current).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    const on = renderHook(() => useAiPresence(true));
    await waitFor(() => expect(on.result.current).toEqual(presence));
    expect(fetchMock).toHaveBeenCalledWith('/api/ai/presence');
  });
  it('取れなかった時は前の値のまま', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => presence }).mockRejectedValue(new Error('down'));
    vi.stubGlobal('fetch', fetchMock);
    const view = renderHook(() => useAiPresence(true));
    await waitFor(() => expect(view.result.current).toEqual(presence));
  });
  it('画面が替わった知らせを送り終えたら、取り直しの間隔を待たずに読み直す（案件を替えても端末を作り直さないため。2026-11-18）', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => presence }));
    vi.stubGlobal('fetch', fetchMock);
    const view = renderHook(() => useAiPresence(true));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    window.dispatchEvent(new Event(AI_FOCUS_SENT_EVENT));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    view.unmount();
    window.dispatchEvent(new Event(AI_FOCUS_SENT_EVENT));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
