/**
 * 下端の帯が読む受け口（依頼書 .sdd/orca-features）。
 * GET  /api/system/status      … 帯に出す物をまとめて返す（「スリープさせない」・新しい版の案内・AI の使用量・資源の一覧）。
 * POST /api/system/update-check … 「新しい版を確かめる」。配布の最新を今すぐ読み直し（AppUpdateChecker.check）、status と同じ形で返す。
 * POST /api/system/keep-awake  … { mode: 'on' | 'auto' | 'off' } でモードを変える。
 * POST /api/system/ai-usage    … AI タブの Claude Code の状態行（aiUsageStatusLine.mjs）が使用量を送る。hooks と同じ起動ごとの合言葉が要る。
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { HttpError, sendJson } from './http';
import { JOB_BODY_MAX_BYTES, readJsonBody } from './readBody';
import { aiUsage as defaultAiUsage, type AiUsageStatus, type AiUsageStore } from './aiUsage';
import { appUpdate as defaultAppUpdate, type AppUpdateChecker, type AppUpdateStatus } from './appUpdate';
import { readResources, type ResourceSnapshot } from './resourceUsage';
import { isKeepAwakeMode, type KeepAwake, type KeepAwakeStatus } from './keepAwake';
import { keepAwake as defaultKeepAwake } from './keepAwakeService';

export interface SystemStatus {
  keepAwake: KeepAwakeStatus;
  update: AppUpdateStatus;
  usage: AiUsageStatus;
  resources: ResourceSnapshot;
}

export interface SystemStatusDeps {
  keepAwake?: Pick<KeepAwake, 'status' | 'setMode'>;
  update?: Pick<AppUpdateChecker, 'current' | 'check'>;
  usage?: Pick<AiUsageStore, 'current' | 'refreshCodex' | 'receiveClaude'>;
  /** 状態行の合言葉を確かめる（今の AI 端末のセッション ID か null）。 */
  verifyHook?: (token: string) => string | null;
  /** 空き容量を測る場所（案件の置き場）。 */
  projectRoot?: string;
  resources?: (diskPath: string) => Promise<ResourceSnapshot>;
}

export async function handleSystemStatusApi(req: IncomingMessage, res: ServerResponse, url: URL, deps: SystemStatusDeps = {}): Promise<boolean> {
  if (!url.pathname.startsWith('/api/system/')) return false;
  const keep = deps.keepAwake ?? defaultKeepAwake;
  const method = (req.method ?? 'GET').toUpperCase();
  const readStatus = async (update: AppUpdateStatus): Promise<SystemStatus> => {
    const usage = deps.usage ?? defaultAiUsage;
    await usage.refreshCodex().catch(() => undefined);
    const resources = await (deps.resources ?? readResources)(deps.projectRoot ?? process.cwd());
    return { keepAwake: keep.status(), update, usage: usage.current(), resources };
  };
  if (url.pathname === '/api/system/status') {
    if (method !== 'GET') throw new HttpError(405, 'このエンドポイントは GET のみ対応します');
    // 数秒ごとの読み直しは覚えている結果だけ（配布は起動の後と一定の間隔で読む）。
    sendJson(res, 200, await readStatus((deps.update ?? defaultAppUpdate()).current()));
    return true;
  }
  if (url.pathname === '/api/system/update-check') {
    if (method !== 'POST') throw new HttpError(405, 'このエンドポイントは POST のみ対応します');
    sendJson(res, 200, await readStatus(await (deps.update ?? defaultAppUpdate()).check()));
    return true;
  }
  if (url.pathname === '/api/system/keep-awake') {
    if (method !== 'POST') throw new HttpError(405, 'このエンドポイントは POST のみ対応します');
    const body = await readJsonBody(req, JOB_BODY_MAX_BYTES) as { mode?: unknown } | null;
    if (!body || !isKeepAwakeMode(body.mode)) throw new HttpError(400, 'mode は on・auto・off のどれかを指定してください');
    sendJson(res, 200, { keepAwake: await keep.setMode(body.mode) });
    return true;
  }
  if (url.pathname === '/api/system/ai-usage') {
    if (method !== 'POST') throw new HttpError(405, 'このエンドポイントは POST のみ対応します');
    const token = req.headers['x-sme-ai-hook-token'];
    const verify = deps.verifyHook ?? (await import('./ptySession')).ptySessions.verifyHook;
    if (typeof token !== 'string' || verify(token) === null) throw new HttpError(403, '知らせの合言葉が違います');
    const body = await readJsonBody(req, JOB_BODY_MAX_BYTES) as { rate_limits?: unknown } | null;
    sendJson(res, 200, { ok: (deps.usage ?? defaultAiUsage).receiveClaude(body?.rate_limits) });
    return true;
  }
  return false;
}
