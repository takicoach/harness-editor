import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { TIMELINE_POLL_MS, type ProjectTimelineResponse } from '../../shared/projectTimeline';
import { extractErrorMessage } from '../fetchJson';

const ms = z.number().finite().nonnegative();
const segmentSchema = z.object({
  kind: z.enum(['import', 'transcribe', 'export', 'ai', 'activity']), start: ms, end: ms.nullable(),
  state: z.enum(['running', 'done', 'failed', 'cancelled', 'unknown']), endFromFileTime: z.boolean().optional(), lastWriteAt: ms,
  progress: z.number().min(0).max(1).optional(), outputKey: z.string().max(32).optional(), frames: z.number().int().positive().optional(),
  label: z.string().max(64).optional(), waitingFor: z.string().max(120).optional(),
}).strict();
export const projectTimelineResponseSchema = z.object({
  schemaVersion: z.literal(1), observedAt: ms, since: ms,
  projects: z.array(z.object({ id: z.string().min(1).max(1024), segments: z.array(segmentSchema) }).strict()),
}).strict();

export interface ProjectTimelineState {
  /** 最後に取れた記録（失敗しても消さない＝古いまま薄く見せる）。 */
  data: ProjectTimelineResponse | null;
  /** 最後に取れた時刻（画面側の時計）。 */
  fetchedAt: number | null;
  error: string | null;
  refresh(): Promise<void>;
}

const REQUEST_TIMEOUT_MS = 8000;

/** 「時間軸」を表示している間だけ記録を取りに行く。 */
export function useProjectTimeline(enabled: boolean, intervalMs = TIMELINE_POLL_MS): ProjectTimelineState {
  const [state, setState] = useState<Omit<ProjectTimelineState, 'refresh'>>({ data: null, fetchedAt: null, error: null });
  const generation = useRef(0), controller = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    if (!enabled) return;
    const current = ++generation.current;
    controller.current?.abort();
    const request = new AbortController(); controller.current = request;
    let timedOut = false;
    const timeout = window.setTimeout(() => { timedOut = true; request.abort(); }, REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch('/api/projects/timeline', { signal: request.signal });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(extractErrorMessage(body));
      const data = projectTimelineResponseSchema.parse(body);
      if (current !== generation.current) return;
      setState({ data, fetchedAt: Date.now(), error: null });
    } catch (error) {
      if (current !== generation.current || (request.signal.aborted && !timedOut)) return;
      const message = timedOut ? '記録の応答がありません' : error instanceof Error ? error.message : String(error);
      setState((previous) => ({ ...previous, error: message }));
    } finally {
      window.clearTimeout(timeout);
    }
  }, [enabled]);
  useEffect(() => {
    if (!enabled) { generation.current += 1; controller.current?.abort(); controller.current = null; return; }
    // 窓が隠れている間は取りに行かない（2 台目の画面で眺める前提なので、見えたらすぐ取り直す）。
    let timer: number | undefined;
    const start = () => {
      if (timer !== undefined || document.hidden) return;
      void refresh();
      timer = window.setInterval(() => { void refresh(); }, intervalMs);
    };
    const stop = () => { if (timer !== undefined) { window.clearInterval(timer); timer = undefined; } };
    const onVisibility = () => { if (document.hidden) stop(); else start(); };
    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => { generation.current += 1; controller.current?.abort(); stop(); document.removeEventListener('visibilitychange', onVisibility); };
  }, [enabled, intervalMs, refresh]);
  return { ...state, refresh };
}
