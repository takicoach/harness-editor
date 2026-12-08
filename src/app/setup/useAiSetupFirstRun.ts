/**
 * ホームの初回の「AI の準備」（計画 B2b Task 2）。設定（/api/config）と状態（/api/setup/status）を 1 回ずつ読み、
 * firstRunDecision で出すかを決める。
 * - open: 全画面を出している。
 * - settled: 判定が済んだ（出さないと決めた・出して閉じた）。チュートリアルの自動開始はこれが true になるまで待つ。
 *   出している間は false のまま（閉じてから始める）。
 * - close(): 閉じる・終える。記録を付ける。
 * 記録済みなら最初の描画から settled で、何も読まない（毎回の起動で通信を増やさない）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SetupStatus } from '../../shared/aiSetup';
import { aiSetupSeen, firstRunDecision, markAiSetupSeen } from './aiSetupFirstRun';

export interface AiSetupFirstRunApi {
  open: boolean;
  settled: boolean;
  close(): void;
}

/**
 * 状態の応答を待つ上限。状態は道具の版やログインを調べるので数秒かかる事があるが、
 * 返らないままチュートリアルを待たせ続けないよう、これを過ぎたら「読めなかった」扱いにする（記録は付けない）。
 */
const STATUS_TIMEOUT_MS = 20_000; // 設定の取得と合わせた上限

function isSetupStatus(value: unknown): value is SetupStatus {
  const body = value as Partial<SetupStatus> | null;
  return typeof body === 'object' && body !== null && Array.isArray(body.items) && typeof body.ready === 'boolean';
}

export function useAiSetupFirstRun(): AiSetupFirstRunApi {
  const [seen] = useState(aiSetupSeen);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [closed, setClosed] = useState(false);
  const marked = useRef(false);

  useEffect(() => {
    if (seen) return undefined;
    let alive = true;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const fail = (): void => { if (alive) setStatusFailed(true); };
    // 上限は、設定と状態の両方を合わせた待ち時間に掛ける。設定の応答が返らない時も、ここで「出さない」に決めて
    // チュートリアルの待ちを解く（設定の取得だけ上限が無いと、返らない時に hold が解けない）。
    timer = setTimeout(() => {
      controller.abort();
      if (!alive) return;
      setEnabled(previous => previous ?? false);
      setStatusFailed(true);
    }, STATUS_TIMEOUT_MS);
    void (async () => {
      let on = false;
      try {
        const res = await fetch('/api/config', { signal: controller.signal });
        const body = res.ok ? await res.json() as { aiSetupEnabled?: unknown } | null : null;
        on = body?.aiSetupEnabled === true;
      } catch { /* 設定を読めない時は出さない（チュートリアルの設定と同じ扱い） */ }
      if (!alive || controller.signal.aborted) return;
      setEnabled(on);
      if (!on) { if (timer !== null) clearTimeout(timer); return; }
      try {
        const res = await fetch('/api/setup/status', { signal: controller.signal });
        const body: unknown = res.ok ? await res.json() : null;
        if (!alive || controller.signal.aborted) return;
        if (isSetupStatus(body)) setStatus(body);
        else fail();
      } catch {
        fail();
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    })();
    return () => { alive = false; controller.abort(); if (timer !== null) clearTimeout(timer); };
  }, [seen]);

  const decision = firstRunDecision({ seen, enabled, status, statusFailed });

  // もう使える人には出さず、次から判定しないよう記録だけ付ける。
  useEffect(() => {
    if (decision !== 'skip-ready' || marked.current) return;
    marked.current = true;
    markAiSetupSeen();
  }, [decision]);

  const close = useCallback(() => {
    markAiSetupSeen();
    setClosed(true);
  }, []);

  const open = decision === 'show' && !closed;
  return { open, settled: decision !== 'pending' && !open, close };
}
