/**
 * 背景の透過（2026-12-01、.sdd/tl-contrast/DECISIONS.md の 2）。Mac のデスクトップ版だけ、窓の後ろを OS の磨りガラスで見せる。
 * - 保存はこの Mac の localStorage（voiceNotePref と同じ形）。既定は入。
 * - 入の時、根元（html）に data-glass を付ける。CSS（native-mg.css）は外枠・左右の欄・タイムラインの段・名前欄・目盛の地だけを 83% にする。
 * - 窓の側（vibrancy と透明の下地）は preload の setWindowGlass で切り替える（再起動なし）。口が無い環境（ブラウザ・Mac 以外）では
 *   設定の項目を出さず、印も付けない。
 */
import { useEffect, useSyncExternalStore } from 'react';

export const WINDOW_GLASS_KEY = 'sme-window-glass';
const CHANGED = 'sme-window-glass-changed';

/** この画面で透過を使えるか（Mac のデスクトップ版の preload が口を出している時だけ）。 */
export function windowGlassSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.harnessDesktop?.setWindowGlass === 'function';
}

export function loadWindowGlass(): boolean {
  try { return localStorage.getItem(WINDOW_GLASS_KEY) !== '0'; } catch { return true; }
}

export function saveWindowGlass(on: boolean): void {
  try { localStorage.setItem(WINDOW_GLASS_KEY, on ? '1' : '0'); } catch { /* 保存できなくても今の画面では切り替わる */ }
  window.dispatchEvent(new Event(CHANGED));
}

function subscribe(changed: () => void): () => void {
  window.addEventListener(CHANGED, changed);
  window.addEventListener('storage', changed);
  return () => { window.removeEventListener(CHANGED, changed); window.removeEventListener('storage', changed); };
}

/** 設定の値（使えない環境でも保存値を返す。項目を出すかは windowGlassSupported で決める）。 */
export function useWindowGlass(): boolean {
  return useSyncExternalStore(subscribe, loadWindowGlass, () => true);
}

/** 根元の印と窓の vibrancy を設定に合わせる。NativeApp（ホームと編集画面の共通の根）で 1 回だけ使う。 */
export function useApplyWindowGlass(): void {
  const enabled = useWindowGlass();
  const on = enabled && windowGlassSupported();
  useEffect(() => {
    document.documentElement.toggleAttribute('data-glass', on);
    if (windowGlassSupported()) {
      try { window.harnessDesktop?.setWindowGlass?.(on); } catch { /* 窓は前の状態のまま（地は CSS が塗る） */ }
    }
  }, [on]);
  useEffect(() => () => document.documentElement.removeAttribute('data-glass'), []);
}
