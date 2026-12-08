import { useEffect, useRef } from 'react';

/**
 * ダイアログを Escape で閉じる（status-ia-12）。
 *
 * ヘルプ（HelpModal）とホームの作成モーダルだけが Escape に対応しており、
 * 書き出し・削除確認は同じ見た目なのに閉じられない、という不統一があった。
 * 閉じ方の規則をここへ 1 つ置き、各ダイアログはこれを呼ぶ。
 *
 * - IME 変換確定中（isComposing）の Escape は握らない（変換のキャンセルに譲る）。
 * - onClose は ref に保持し、毎レンダーで購読し直さない。
 */
export function useDialogEscape(onClose: () => void, enabled = true, capture = false): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!enabled) return;
    function onKey(e: KeyboardEvent): void {
      if (e.isComposing || e.keyCode === 229 || e.key !== 'Escape') return;
      // 編集画面の上に重なる確認は、window のバブル段の編集キーに先に渡ると選択まで解除される。
      if (capture) e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
    }
    window.addEventListener('keydown', onKey, capture);
    return () => window.removeEventListener('keydown', onKey, capture);
  }, [enabled, capture]);
}
