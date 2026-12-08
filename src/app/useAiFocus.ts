import { useEffect, useMemo, useRef } from 'react';
import type { AiFocusBeat, AiScreen } from '../shared/aiFocus';

/** 画面の状況を送る間隔。サーバは 15 秒届かない画面を忘れる（AI_FOCUS_TTL_MS）。 */
export const AI_FOCUS_BEAT_MS = 2000;
let pageId: string | null = null, sequence = 0;
/** ブラウザのページ 1 枚に 1 つ。案件を切り替えて編集画面が作り直されても変わらない（主画面を保つため）。 */
export function aiPageId(): string { return pageId ??= crypto.randomUUID(); }
export interface AiFocusHandle { pageId: string; screen: AiScreen | null; beat(): AiFocusBeat }
/** すぐ送り直す変化（案件・モード・書き込み先）。再生位置や選択は 2 秒ごとの報告で追いつく。 */
const identity = (screen: AiScreen | null) => screen ? JSON.stringify([screen.projectId, screen.mode, screen.target]) : 'home';
/**
 * 画面が替わった知らせをサーバが受け取った合図（window のイベント）。AI タブの上の「画面: …」（useAiPresence）が、3 秒ごとの取り直しを待たずに読み直す。
 * AI の端末は案件を替えても作り直さない（native/aiTerminalDock.tsx）ので、これが無いと前の案件の名前が最長 3 秒残る（2026-11-18）。
 */
export const AI_FOCUS_SENT_EVENT = 'harness-ai-focus-sent';
function post(path: string, body: unknown): Promise<void> {
  // 返事の中身は使わないが読み捨てる。読まないとブラウザは要求を読み込み中のまま残し、2 秒ごとに積み上がる（停止の再現試験の connections-left）。
  try { return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(response => { void response.body?.cancel(); }).catch(() => undefined); }
  catch { return Promise.resolve(); /* 送れなくても編集は止めない。次の定期報告で追いつく */ }
}
/** 画面の状況をサーバ（/api/ai/focus）へ送る。外したら「ホーム」（null）を送る。順序の入れ替わりは連番でサーバが捨てる。 */
/**
 * live: 送る時に今の画面を作り直す（再生中は描き直さないので、screen の再生位置は再生を始めた時のまま。タイムラインを滑らかにする 段階 1-3）。
 * 無ければ最後の描画の screen。
 */
export function useAiFocus(screen: AiScreen | null, live?: () => AiScreen | null): AiFocusHandle {
  const id = aiPageId(), latest = useRef(screen), latestLive = useRef(live);
  latest.current = screen; latestLive.current = live;
  const key = identity(screen);
  const beat = useMemo(() => (): AiFocusBeat => ({ pageId: id, seq: ++sequence, screen: latestLive.current ? latestLive.current() : latest.current }), [id]);
  useEffect(() => { void post('/api/ai/focus', beat()).then(() => window.dispatchEvent(new Event(AI_FOCUS_SENT_EVENT))); }, [key, beat]);
  useEffect(() => {
    const timer = window.setInterval(() => void post('/api/ai/focus', beat()), AI_FOCUS_BEAT_MS);
    const release = () => {
      try { navigator.sendBeacon?.('/api/ai/focus/release', new Blob([JSON.stringify({ pageId: id })], { type: 'application/json' })); }
      catch { /* 届かなくても 15 秒で忘れられる */ }
    };
    window.addEventListener('pagehide', release);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('pagehide', release);
      void post('/api/ai/focus', { pageId: id, seq: ++sequence, screen: null });
    };
  }, [id, beat]);
  return useMemo(() => ({ pageId: id, screen, beat }), [id, screen, beat]);
}
