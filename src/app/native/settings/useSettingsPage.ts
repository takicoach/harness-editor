/**
 * 設定の全画面を開いているか（O1）。ホームと編集画面がそれぞれ 1 つ持つ。
 * - ⌘,（Windows は Ctrl+,）で開閉する。
 * - openSettings()（appCommands.ts。帯の歯車・⌘K・「…」の設定）で、節・行を指定して開く。
 * - setOpen は useState の更新関数と同じ形（呼ぶ側の setSettingsOpen(open => !open) をそのまま使える）。
 */
import { useCallback, useEffect, useState, type SetStateAction } from 'react';
import { isModChord, OPEN_SETTINGS_EVENT, TOGGLE_SETTINGS_EVENT, useAppCommand, type SettingsTarget } from '../appCommands';

export interface SettingsPageState {
  open: boolean;
  /** 開いた時に送る節・行。開くたびに新しい物を作る（同じ行を続けて指定しても送り直す）。 */
  target: SettingsTarget | undefined;
  setOpen(next: SetStateAction<boolean>): void;
  openAt(target?: SettingsTarget): void;
  close(): void;
}

export function useSettingsPage(): SettingsPageState {
  // 開いているかと送り先を 1 つの値で持つ（閉じる・開閉の切り替えでは送り先を消す。次に開いた時に古い行へ飛ばない）。
  const [state, setState] = useState<{ open: boolean; target: SettingsTarget | undefined }>({ open: false, target: undefined });
  const setOpen = useCallback((next: SetStateAction<boolean>) => {
    setState(previous => {
      const open = typeof next === 'function' ? next(previous.open) : next;
      return open === previous.open ? previous : { open, target: undefined };
    });
  }, []);
  const openAt = useCallback((next?: SettingsTarget) => {
    setState({ open: true, target: next && (next.row || next.section) ? { ...next } : undefined });
  }, []);
  const close = useCallback(() => setOpen(false), [setOpen]);
  useAppCommand<SettingsTarget | undefined>(OPEN_SETTINGS_EVENT, detail => openAt(detail));
  useAppCommand(TOGGLE_SETTINGS_EVENT, () => setOpen(value => !value));
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isModChord(event, ',')) return;
      event.preventDefault();
      setOpen(value => !value);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [setOpen]);
  return { open: state.open, target: state.target, setOpen, openAt, close };
}
