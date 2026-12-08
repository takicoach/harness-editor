import { useEffect, useRef } from 'react';

/** ⌘,（Windows・Linux は Ctrl+,）か。配列に依らないよう、文字と物理キーのどちらかで見る。 */
export function isSettingsChord(event: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'isComposing'>): boolean {
  if (event.isComposing || event.shiftKey || event.altKey || event.metaKey === event.ctrlKey) return false;
  return event.key === ',' || event.code === 'Comma';
}

/**
 * ⌘, で設定を開く（束 A O1 の入口。下端の帯の歯車と同じ）。
 * 別の確認・ダイアログ（aria-modal）が開いている間は開かない（その下に重ねない）。
 */
export function useSettingsShortcut(onSettings: () => void, enabled = true): void {
  const latest = useRef(onSettings);
  latest.current = onSettings;
  useEffect(() => {
    if (!enabled) return;
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isSettingsChord(event)) return;
      if (document.querySelector('[role=dialog][aria-modal=true],[role=alertdialog]')) return;
      event.preventDefault();
      latest.current();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [enabled]);
}
