/**
 * 画面のどこからでも呼べる「開く」の口（Orca の型 束 B、2026-12-01）。
 * 設定の全画面・初回の案内・⌘K の検索窓を、部品どうしの props を通さずに開けるよう、window の合図で伝える。
 * 受け手はホームと編集画面の片方だけが描かれている（NativeApp が切り替える）ので、同じ合図を両方が聞いてよい。
 *
 * - openSettings(target?)   設定の全画面を開く（節・行を指定すると、そこまで送って照らす）。帯の歯車（束 A）もこれを呼ぶ。
 * - toggleSettings()        ⌘, と同じ（開いていれば閉じる）。
 * - openOnboarding()        「…」→「はじめの案内」。初回でなくても 5 段の案内を最初から出す。
 * - openCommandPalette()    ⌘K と同じ。
 */
import { useEffect, useRef } from 'react';

export interface SettingsTarget {
  /** settingsCatalog.ts の節の id（display・ai・timeline など）。 */
  section?: string;
  /** settingsCatalog.ts の行の id。指定すると、その行まで送って照らす。 */
  row?: string;
}

export const OPEN_SETTINGS_EVENT = 'harness:open-settings';
export const TOGGLE_SETTINGS_EVENT = 'harness:toggle-settings';
export const OPEN_ONBOARDING_EVENT = 'harness:open-onboarding';
export const OPEN_COMMAND_PALETTE_EVENT = 'harness:open-command-palette';

function send(name: string, detail?: unknown): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(name, { detail }));
}

export function openSettings(target: SettingsTarget = {}): void { send(OPEN_SETTINGS_EVENT, target); }
export function toggleSettings(): void { send(TOGGLE_SETTINGS_EVENT); }
export function openOnboarding(): void { send(OPEN_ONBOARDING_EVENT); }
export function openCommandPalette(): void { send(OPEN_COMMAND_PALETTE_EVENT); }

/** 合図を聞く。handler は最新の物を呼ぶ（毎回の描画で付け外ししない）。 */
export function useAppCommand<T = undefined>(name: string, handler: (detail: T) => void): void {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    const listener = (event: Event) => latest.current((event as CustomEvent<T>).detail);
    window.addEventListener(name, listener);
    return () => window.removeEventListener(name, listener);
  }, [name]);
}

/** ⌘（Mac）・Ctrl（ほか）と 1 文字のキーの組み合わせか。Shift・Alt が付いていたら別の組み合わせとして扱う。 */
export function isModChord(event: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'isComposing'>, key: string): boolean {
  if (event.isComposing || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return false;
  if (key === ',') return event.key === ',' || event.code === 'Comma';
  return event.key.toLowerCase() === key || event.code === `Key${key.toUpperCase()}`;
}
