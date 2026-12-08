/**
 * 「声で入力」（AI の端末の上）を出すか。既定 OFF：外部の音声入力アプリを使っている人が多いので、
 * 使いたい人だけ設定でオンにする。この Mac の localStorage に保存し、開いている端末にもすぐ効かせる。
 */
import { useSyncExternalStore } from 'react';

const KEY = 'sme-voice-note-enabled';
const CHANGED = 'sme-voice-note-pref';

export function loadVoiceNoteEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function saveVoiceNoteEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(KEY, enabled ? '1' : '0');
  } catch {
    /* 失敗は無視（読めなければ OFF のまま） */
  }
  window.dispatchEvent(new Event(CHANGED));
}

function subscribe(changed: () => void): () => void {
  window.addEventListener(CHANGED, changed);
  window.addEventListener('storage', changed);
  return () => {
    window.removeEventListener(CHANGED, changed);
    window.removeEventListener('storage', changed);
  };
}

export function useVoiceNoteEnabled(): boolean {
  return useSyncExternalStore(subscribe, loadVoiceNoteEnabled, () => false);
}
