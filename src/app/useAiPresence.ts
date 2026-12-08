import { useEffect, useState } from 'react';
import type { AiPresence } from '../shared/aiFocus';
import { AI_FOCUS_SENT_EVENT } from './useAiFocus';

/** 在席の取り直しの間隔。 */
export const AI_PRESENCE_POLL_MS = 3000;
/** 「AI が使えるか」（端末が起動していて、開いた直後の harness-editor の試し打ちが通っているか、AI がエディタを呼んでいる）と主画面の台帳。取れない間は前の値のまま。 */
export function useAiPresence(active: boolean): AiPresence | null {
  const [presence, setPresence] = useState<AiPresence | null>(null);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const check = async () => {
      try {
        const response = await fetch('/api/ai/presence');
        if (response.ok && alive) setPresence(await response.json() as AiPresence);
      } catch { /* サーバの再起動中などは前の値を出し続ける */ }
    };
    void check();
    const timer = window.setInterval(() => void check(), AI_PRESENCE_POLL_MS);
    // 画面（案件・モード）が替わったら、取り直しの間隔を待たずに読み直す。
    const changed = () => void check();
    window.addEventListener(AI_FOCUS_SENT_EVENT, changed);
    return () => { alive = false; window.clearInterval(timer); window.removeEventListener(AI_FOCUS_SENT_EVENT, changed); };
  }, [active]);
  return presence;
}
