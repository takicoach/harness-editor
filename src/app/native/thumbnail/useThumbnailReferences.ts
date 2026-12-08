import { useCallback, useEffect, useState } from 'react';
import type { ThumbnailReferenceSummary } from '../../../shared/thumbnailAi';

const BASE = '/api/ai/thumbnail-references';
async function errorText(res: Response, fallback: string): Promise<string> {
  try { const body = await res.json() as { error?: unknown }; return typeof body.error === 'string' ? body.error : fallback; } catch { return fallback; }
}
/** 欄の「参考画像」: 置き場の数と容量（active の間だけ読む）・画像を 1 枚ずつ送る・Finder で開く。 */
export function useThumbnailReferences(projectId: string, active: boolean) {
  const [summary, setSummary] = useState<ThumbnailReferenceSummary | null>(null), [busy, setBusy] = useState(false), [notice, setNotice] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try { const res = await fetch(`${BASE}?id=${encodeURIComponent(projectId)}`); if (res.ok) setSummary(await res.json() as ThumbnailReferenceSummary); } catch { /* 次に開いた時に読み直す */ }
  }, [projectId]);
  useEffect(() => { if (active) void refresh(); }, [active, refresh]);
  const add = useCallback(async (files: File[]) => {
    if (files.length === 0) return;
    setBusy(true); setNotice(null);
    let added = 0, failure: string | null = null;
    for (const file of files) {
      try {
        const res = await fetch(`${BASE}?id=${encodeURIComponent(projectId)}&name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
        if (!res.ok) { failure = `${file.name}: ${await errorText(res, '入れられませんでした')}`; continue; }
        const body = await res.json() as { summary: ThumbnailReferenceSummary }; setSummary(body.summary); added += 1;
      } catch { failure = `${file.name}: 入れられませんでした`; }
    }
    setNotice([added > 0 ? `${added} 枚入れました` : null, failure].filter(Boolean).join('。') || null);
    setBusy(false);
  }, [projectId]);
  const open = useCallback(async () => {
    try { const res = await fetch(`${BASE}/open?id=${encodeURIComponent(projectId)}`, { method: 'POST' }); if (!res.ok) setNotice(await errorText(res, '開けませんでした')); }
    catch { setNotice('開けませんでした'); }
  }, [projectId]);
  return { summary, busy, notice, add, open, refresh };
}
export type ThumbnailReferences = ReturnType<typeof useThumbnailReferences>;
