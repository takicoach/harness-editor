/**
 * 編集タブの配置の案内（初めて編集タブを開いた時だけ）を出したか。この Mac の localStorage（sme-edit-style-intro-v1）に記録する。
 * 読めない時は「出した」扱いにする（毎回出して煩わせない。チュートリアルの完了記録と同じ方針）。値の中身は見ない（あれば出した）。
 */
const KEY = 'sme-edit-style-intro-v1';
const SHOWN = '{"v":1,"shown":true}';

export function editStyleIntroShown(): boolean {
  try { return localStorage.getItem(KEY) !== null; } catch { return true; }
}

export function markEditStyleIntroShown(): void {
  try { localStorage.setItem(KEY, SHOWN); } catch { /* 記録できなくても、この画面では閉じれば出ない */ }
}
