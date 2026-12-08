/**
 * ホームの縦タブ「作業」（束 D1・O15）が読む、AI の依頼の今の様子。サーバーの依頼の台帳から 1 案件 1 行に縮めた物（GET /api/ai/work）。
 * 画面とサーバーの両方が読むので shared に置く。
 */
import type { AiMode } from './aiFocus';
import type { AiToolId } from './aiToolId';

/** working = AI が作業中（回る印）、review = 利用者の確認待ち（点）、done = 終わった（check）。 */
export type AiWorkState = 'working' | 'review' | 'done';
export interface AiWorkItem {
  projectId: string;
  projectName: string;
  mode: AiMode;
  requestId: string;
  state: AiWorkState;
  /** 2 行目に出す「AI がしていること・したこと」。 */
  detail: string;
  /** この依頼で入った動画の実行の数。 */
  runs: number;
  /** 作業中は始めた（最後に書いた）時刻、それ以外は閉じた・止めた時刻。ベルの点の新しさに使う。 */
  updatedAt: number;
}
export interface AiWorkList {
  /** 今の端末の AI（端末は 1 本なので全行で同じ）。動いていなければ null。 */
  tool: AiToolId | null;
  items: AiWorkItem[];
}
export const AI_WORK_PATH = '/api/ai/work';
