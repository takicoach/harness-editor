/**
 * プロモードの案内（プロモードで初めて編集タブを開いた時だけ。2026-11-29 段 4）を出したか。この Mac の localStorage（sme-pro-mode-intro-v1）に記録する。
 * 読めない時は「出した」扱い（毎回出して煩わせない）。値の中身は見ない（あれば出した）。旧い配置の案内の記録（sme-edit-style-intro-v1）は読まない・消さない。
 */
const KEY = 'sme-pro-mode-intro-v1';
const SHOWN = '{"v":1,"shown":true}';

export function proModeIntroShown(): boolean {
  try { return localStorage.getItem(KEY) !== null; } catch { return true; }
}

export function markProModeIntroShown(): void {
  try { localStorage.setItem(KEY, SHOWN); } catch { /* 記録できなくても、この画面では閉じれば出ない */ }
}
