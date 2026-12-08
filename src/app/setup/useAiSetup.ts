/**
 * 「AI の準備」の状態を読み続ける hook（計画 B2a Task 2）。/api/setup/status を読み、見せ方は aiSetupModel に任せる。
 * - 読む間隔: 導入中・ログインの仕事を待っている間は 1 秒、それ以外は 5 秒。active が false の間・外した後は読まない。
 * - 通信の失敗は error に入れ、前の status を残す（画面を空にしない）。
 * - 読み直しが重なった時は、後から出した要求の答えだけを使う（古い答えで画面が戻らないように）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SetupItemId, SetupStatus } from '../../shared/aiSetup';
import type { AiToolId } from '../../shared/aiToolId';
import { setupView, type SetupView } from './aiSetupModel';

type AiTool = AiToolId;
export interface AiSetupApi {
  status: SetupStatus | null;
  error: string | null;
  view: SetupView;
  run(): Promise<void>;
  retry(id: SetupItemId): Promise<void>;
  next(): void;
  login(tool: AiTool): Promise<void>;
  cancelLogin(tool: AiTool): Promise<void>;
}

const FAST_MS = 1000;
const SLOW_MS = 5000;
const READ_FAILED = '状態を読めませんでした。少し待っても直らない時は、アプリを開き直してください';
const ACTION_FAILED = 'うまく始められませんでした。もう一度お試しください';

/** 速く読み直すべき時（導入中・ブラウザでのログインを待っている）。 */
function needsFastPoll(status: SetupStatus | null): boolean {
  return status?.items.some(item => item.state === 'installing' || item.loginJob?.phase === 'waiting') ?? false;
}

async function post(url: string, body: unknown): Promise<string | null> {
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (res.ok) return null;
    const data = await res.json().catch(() => null) as { error?: unknown } | null;
    return typeof data?.error === 'string' ? data.error : ACTION_FAILED;
  } catch {
    return ACTION_FAILED;
  }
}

export function useAiSetup(active: boolean): AiSetupApi {
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const [wantsLogin, setWantsLogin] = useState(false);
  const [seenInstalling, setSeenInstalling] = useState<readonly SetupItemId[]>([]);
  const seq = useRef(0);
  const applied = useRef(0);
  const alive = useRef(true);
  /** 間隔を決めるための最新の状態（操作の後の読み直しも含める）。 */
  const latest = useRef<SetupStatus | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    const mine = ++seq.current;
    try {
      const res = await fetch('/api/setup/status');
      if (!res.ok) throw new Error(String(res.status));
      const next = await res.json() as SetupStatus;
      if (!alive.current || mine < applied.current) return;
      applied.current = mine;
      latest.current = next;
      setStatus(next);
      setReadError(null);
      const installing = next.items.filter(item => item.state === 'installing').map(item => item.id);
      if (installing.length > 0) setSeenInstalling(prev => installing.every(id => prev.includes(id)) ? prev : [...new Set([...prev, ...installing])]);
    } catch {
      if (alive.current && mine >= applied.current) setReadError(READ_FAILED);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  // 読み終えてから次を予約する（遅い応答の間に要求が積み重ならないように）。
  useEffect(() => {
    if (!active) return undefined;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async (): Promise<void> => {
      await refresh();
      if (stopped) return;
      timer = setTimeout(() => { void tick(); }, needsFastPoll(latest.current) ? FAST_MS : SLOW_MS);
    };
    void tick();
    return () => { stopped = true; if (timer !== null) clearTimeout(timer); };
  }, [active, refresh]);

  const run = useCallback(async () => {
    setActionError(null);
    setStarted(true);
    const error = await post('/api/setup/run', {});
    // 始められなかったら「準備を始める」を押せる状態へ戻す（「準備しています…」のまま止まらないように）。
    if (error !== null) { setStarted(false); setActionError(error); }
    await refresh();
  }, [refresh]);

  const retry = useCallback(async (id: SetupItemId) => {
    setActionError(null);
    setStarted(true);
    const error = await post('/api/setup/run', { items: [id] });
    if (error !== null) setActionError(error);
    await refresh();
  }, [refresh]);

  const login = useCallback(async (tool: AiTool) => {
    setActionError(null);
    const error = await post('/api/setup/login', { tool });
    if (error !== null) setActionError(error);
    await refresh();
  }, [refresh]);

  const cancelLogin = useCallback(async (tool: AiTool) => {
    setActionError(null);
    const error = await post('/api/setup/login/cancel', { tool });
    if (error !== null) setActionError(error);
    await refresh();
  }, [refresh]);

  const next = useCallback(() => { setWantsLogin(true); }, []);
  const view = useMemo(() => setupView(status, { started, wantsLogin, seenInstalling }), [status, started, wantsLogin, seenInstalling]);

  return { status, error: actionError ?? readError, view, run, retry, next, login, cancelLogin };
}
