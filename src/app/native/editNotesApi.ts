// src/app/native/editNotesApi.ts
/** 編集指示（仕上げ）の依頼の口（画面側）。/api/ai/requests に editNotes を付けて送り、実際にしたことを受け取る。 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AiFocusBeat } from '../../shared/aiFocus';
import type { EditNoteDeliveryAction, EditNoteRequestView } from '../../shared/editNotes';
import { DEFAULT_AI_TOOL, isAiToolId, type AiToolId } from '../../shared/aiToolId';
import { AI_TOOL_STORAGE_KEY } from '../panels/aiToolSwitcher';
import type { NativeSession } from './api';

export class EditNotesApiError extends Error {
  constructor(readonly status: number, message: string, readonly code: string | null) { super(message); this.name = 'EditNotesApiError'; }
}
async function post<T>(url: string, body: unknown, fallback = '依頼できませんでした'): Promise<T> {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) throw new EditNotesApiError(response.status, typeof data?.error === 'string' ? data.error : fallback,
    typeof data?.code === 'string' ? data.code : null);
  return data as T;
}
export interface EditNotesRequestBody { projectId: string; sessionId: string; expectedRevision: number; noteIds: string[]; focus: AiFocusBeat; theme: 'light' | 'dark'; tool: AiToolId }
export interface EditNotesRequestResult { action: EditNoteDeliveryAction; request: EditNoteRequestView | null; session: NativeSession | null }
/** 実際にしたことを返さない旧いサーバーは、貼っただけとして扱う（設計「送り方」）。 */
export function deliveryAction(response: { request?: { action?: EditNoteDeliveryAction } } | null): EditNoteDeliveryAction {
  return response?.request?.action ?? 'pasted';
}
export async function requestEditNotes(body: EditNotesRequestBody): Promise<EditNotesRequestResult> {
  const { projectId, focus, theme, tool, ...editNotes } = body;
  const response = await post<{ request?: EditNoteRequestView; session?: NativeSession } | null>('/api/ai/requests', { projectId, focus, theme, tool, editNotes });
  return { action: deliveryAction(response), request: response?.request ?? null, session: response?.session ?? null };
}
export function cancelEditNoteRequest(body: { projectId: string; requestId: string; sessionId: string; expectedRevision: number }): Promise<{ session: NativeSession }> {
  return post('/api/ai/edit-note-requests/cancel', body, NOTES_CANCEL_FAILED_MESSAGE);
}
export async function fetchEditNoteRequest(projectId: string): Promise<EditNoteRequestView | null> {
  const response = await fetch(`/api/ai/edit-note-requests?${new URLSearchParams({ id: projectId })}`);
  if (!response.ok) return null;
  return ((await response.json()) as { request: EditNoteRequestView | null }).request;
}
export function savedAiTool(): AiToolId {
  try { const saved = localStorage.getItem(AI_TOOL_STORAGE_KEY); return isAiToolId(saved) ? saved : DEFAULT_AI_TOOL; } catch { return DEFAULT_AI_TOOL; }
}
/** 画面に出す失敗の文: サーバーの決まった文言（EditNotesApiError）だけ。通信の失敗など（英文を含みうる）は fallback にする。 */
export const NOTES_FAILED_MESSAGE = '依頼できませんでした。通信を確かめてから、もう一度押してください';
export const NOTES_CANCEL_FAILED_MESSAGE = '取り消せませんでした。通信を確かめてから、もう一度押してください';
export const notesErrorMessage = (error: unknown, fallback: string): string => error instanceof EditNotesApiError && error.message ? error.message : fallback;
/** 同時に 1 つだけ走らせる（最初の await より前に同期で立つ。二重押しを止める）。走っている間の呼び出しは捨てる。 */
export function singleFlight() {
  let running = false;
  return async (work: () => Promise<void>): Promise<void> => {
    if (running) return;
    running = true;
    try { await work(); } finally { running = false; }
  };
}
/** 走っている間の呼び出しは同じ結果（同じ Promise）を返す。同期で立つので二重押しで 2 回走らない。 */
export function shareInFlight<T>() {
  let running: Promise<T> | null = null;
  return (work: () => Promise<T>): Promise<T> => {
    if (running) return running;
    const mine = work().finally(() => { if (running === mine) running = null; });
    return running = mine;
  };
}
/** shareInFlight を画面の入口に結ぶ（呼ぶ側は毎回 work の最新を渡せる）。 */
export function useShareInFlight<T>(work: () => Promise<T>): () => Promise<T> {
  const flight = useRef(shareInFlight<T>());
  return () => flight.current(work);
}
/** 依頼の状態。依頼中の指示がある間だけ 2 秒ごとに読み、読むのをやめる時に最後に 1 回読む（完了 done を拾う）。loaded は最初の応答が来たか。 */
export function useEditNoteRequest(projectId: string, active: boolean) {
  const [view, setView] = useState<EditNoteRequestView | null>(null), [loaded, setLoaded] = useState(false);
  // 出した順に番号を振り、後から出た問い合わせ（や set）より前に出た応答は捨てる（遅れて返った古い状態で上書きしない）。
  const issued = useRef(0), applied = useRef(0);
  const refresh = useCallback(async () => {
    const n = ++issued.current;
    try {
      const next = await fetchEditNoteRequest(projectId);
      if (n < applied.current) return;
      applied.current = n; setView(next); setLoaded(true);
    } catch { /* 次の問い合わせで追いつく */ }
  }, [projectId]);
  // 案件を切り替えたら番号を戻さずに進め、それより前に出た（前の案件の）問い合わせの遅れた応答を捨てる。
  useEffect(() => { applied.current = ++issued.current; setView(null); setLoaded(false); }, [projectId]);
  const was = useRef(false);
  useEffect(() => {
    if (!active) { if (was.current) void refresh(); was.current = false; return; }
    was.current = true;
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 2000);
    return () => window.clearInterval(timer);
  }, [active, refresh]);
  return { view, set: (next: EditNoteRequestView | null) => { applied.current = ++issued.current; setView(next); setLoaded(true); }, refresh, loaded };
}
