import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, fetchJson } from '../../fetchJson';
import { paidPluginConfirmation, paidPluginList, type PaidPluginList, type PaidPluginManagement } from '../../../shared/paidPluginProtocol';

const endpoint = '/api/paid-plugins';
type Candidate = PaidPluginList['candidates'][number];
type Action = { route: 'confirm' | 'later'; candidate: Candidate } | { route: 'manage'; body: PaidPluginManagement };

export function usePaidPlugins() {
  const [list, setList] = useState<PaidPluginList | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reading = useRef<AbortController | null>(null), sending = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    try {
      const parsed = paidPluginList.safeParse(await fetchJson<unknown>(endpoint, { signal: controller.signal }));
      if (!controller.signal.aborted) setList(parsed.success ? parsed.data : null);
    } catch {
      if (!controller.signal.aborted) setList(null);
    }
  }, []);

  useEffect(() => {
    const focus = () => void refresh();
    focus();
    window.addEventListener('focus', focus);
    return () => {
      window.removeEventListener('focus', focus);
      reading.current?.abort();
      sending.current?.abort();
    };
  }, [refresh]);

  useEffect(() => {
    if (!list?.operationPending) return;
    const next = window.setTimeout(() => void refresh(), 300);
    return () => window.clearTimeout(next);
  }, [list, refresh]);

  const act = async (action: Action, before?: () => Promise<boolean>) => {
    if (sending.current) return;
    const controller = new AbortController();
    sending.current = controller;
    setWorking(true);
    setError(null);
    try {
      if (before && !await before()) {
        if (!controller.signal.aborted) setError('編集を保存できませんでした');
        return;
      }
      controller.signal.throwIfAborted();
      const body = action.route === 'manage' ? action.body : { candidateId: action.candidate.candidateId };
      const result = await fetchJson<unknown>(`${endpoint}/${action.route}`, { method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (controller.signal.aborted) return;
      if (action.route === 'later') {
        if ((result as { hidden?: unknown }).hidden !== true) throw new Error();
        const { id, version } = action.candidate;
        reading.current?.abort();
        setList(current => current && { ...current, candidates: current.candidates.filter(item => item.id !== id || item.version !== version) });
      } else {
        if (!paidPluginConfirmation.safeParse(result).success) throw new Error();
        await refresh();
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof ApiError ? cause.message : '操作を完了できませんでした');
    } finally {
      if (sending.current === controller) sending.current = null;
      if (!controller.signal.aborted) setWorking(false);
    }
  };

  return { list, working: working || list?.operationPending === true, error, act };
}
