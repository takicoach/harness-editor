/**
 * ホーム（看板）と編集画面の間で渡す、ホームの AI の状態（NativeApp の ref）。
 * open: AI の画面を開いていたか（開いたまま移ると、向こうでも同じ AI の端末を開いたまま。AI はエディタ全体で 1 本）。
 * target: 編集画面からホームへ戻る時の、開いていた案件（ホームの AI の対象になる）。ホームから編集画面へは使わない。
 * 受け取った側が最初の描画で読み、NO_AI_CARRY に戻す。
 */
export interface AiCarry { open: boolean; target: string | null }
export type AiCarryRef = { current: AiCarry };
export const NO_AI_CARRY: AiCarry = Object.freeze({ open: false, target: null });
