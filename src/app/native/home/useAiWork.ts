/**
 * 作業の一覧（GET /api/ai/work。束 D1）を、ホームを出している間だけ読み直す。読めない時は前の値を残す（一覧とベルの点がちらつかない）。
 */
import { useEffect, useState } from 'react';
import { AI_WORK_PATH, type AiWorkList } from '../../../shared/aiWork';
import { fetchJson } from '../../fetchJson';

/** 作業中の様子は数秒で変わるが、ホームの一覧の読み直しより重くしない。 */
export const AI_WORK_POLL_MS = 4000;

export function useAiWork(enabled: boolean): AiWorkList | null {
  const [work, setWork] = useState<AiWorkList | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true, controller: AbortController | null = null;
    const read = async () => {
      controller?.abort(); controller = new AbortController();
      try {
        const value = await fetchJson<AiWorkList>(AI_WORK_PATH, { signal: controller.signal });
        if (alive && Array.isArray(value?.items)) setWork(value);
      } catch { /* 読めない時は前の値のまま（次の読み直しで戻る） */ }
    };
    void read();
    const timer = window.setInterval(() => void read(), AI_WORK_POLL_MS);
    return () => { alive = false; window.clearInterval(timer); controller?.abort(); };
  }, [enabled]);
  return work;
}
