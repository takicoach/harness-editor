import type { CSSProperties } from 'react';

/**
 * 時間軸の描画の左端（タイムラインの中身の座標、px）を CSS に渡す。背景の透過の入では名前欄が 83% なので、横に送って
 * 名前欄の下へ回り込んだクリップ・コマ絵・目盛などを、native-mg.css が名前欄の右端で切る（clip-path）。透過の切では使わない。
 */
export const toneX = (left: number): CSSProperties => ({ '--tone-x': `${left}px` } as CSSProperties);
