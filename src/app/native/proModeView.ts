import { useCallback, useEffect, useState } from 'react';
import type { NativeViewState } from './viewState';

type Mode = NativeViewState['mode'];

/** 開く時のモード。記録が編集でも、プロモードが切なら仕上げ（2026-11-29 段 4）。右の欄の引き継ぎもこのモードで判定する。 */
export function openingMode(saved: Mode, pro: boolean): Mode {
  return saved === 'edit' && !pro ? 'finish' : saved;
}

/** 編集タブを出すか。プロモードが入の時と、まだ編集にいる間（入力の確定待ち・無音カットの処理中で仕上げへ移れない間）は出す。 */
export function editTabVisible(pro: boolean, mode: Mode): boolean {
  return pro || mode === 'edit';
}

/**
 * 有料の取り込み案内が編集タブを見せる間だけ、プロモードを入として扱う（保存値は書き換えない）。
 * 案内（チュートリアル）が終わったら呼び手が end を呼ぶ（案内の状態は enter より後で作られるため、終わりは呼び手が知らせる）。
 */
export function useTutorialProMode(): { on: boolean; enter(): void; end(): void } {
  const [on, setOn] = useState(false);
  const enter = useCallback(() => setOn(true), []);
  const end = useCallback(() => setOn(false), []);
  return { on, enter, end };
}

/** 案内が進行中でなくなったら end を呼ぶ。 */
export function useEndWhenInactive(active: boolean, end: () => void): void {
  useEffect(() => { if (!active) end(); }, [active, end]);
}
