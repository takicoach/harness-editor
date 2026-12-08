/**
 * 「AI の準備」の状態の型（計画 B2a）。サーバー（server/setup/status.ts・loginJob.ts）が作り、
 * 画面（app/setup）が /api/setup/status で読む。画面はサーバーの部品（node:fs などを引く）を読めないので、型はここに置く。
 */
export type SetupItemId = 'node' | 'ffmpeg' | 'chrome' | 'cli' | 'claude' | 'codex' | 'antigravity';
export const SETUP_ITEM_IDS: readonly SetupItemId[] = ['node', 'ffmpeg', 'chrome', 'cli', 'claude', 'codex', 'antigravity'];

export type LoginPhase = 'idle' | 'waiting' | 'done' | 'failed';
export interface LoginJobStatus {
  phase: LoginPhase;
  /** ブラウザが開かない時に見せる URL。 */
  url: string | null;
  /** failed の時の、利用者に見せる 1 行。 */
  error?: string;
}

export interface SetupItem {
  id: SetupItemId;
  label: string;
  state: 'ok' | 'missing' | 'outdated' | 'installing' | 'failed';
  /** 1 行の説明（版、足りない時の直し方、失敗の理由）。 */
  detail: string | null;
  /** この口から入れられるか（ffmpeg は false: setup をもう一度実行してもらう）。 */
  installable: boolean;
  /** AI の道具だけ: ログインの状態。 */
  login?: 'ok' | 'missing' | 'unknown';
  /**
   * AI の道具だけ: ログインは AI タブで起動した時に道具の画面がする（端末なしのログインの命令もログインの状態の確かめも無い。Antigravity）。
   * この時の login は 'unknown' のままで、入っていれば使える物として扱う（確かめられないのに「ログインはまだ」で止めない）。
   */
  loginInTab?: boolean;
  /** AI の道具だけ: 「ログインする」の仕事の状態（動いていない idle の時は付けない）。 */
  loginJob?: LoginJobStatus;
}
/** AI の道具の行が「使える」か（入っていてログイン済み。loginInTab の道具はログインが切れていると分かっていなければ使える）。画面とサーバーが同じ判定を使う。 */
export function setupItemUsable(item: SetupItem | undefined): boolean {
  if (item?.state !== 'ok') return false;
  return item.login === 'ok' || (item.loginInTab === true && item.login !== 'missing');
}
export interface SetupStatus {
  items: SetupItem[];
  /** AI の道具が 1 つ以上、入っていてログイン済み（loginInTab の道具は、入っていてログインが切れていると分かっていなければ数える）。 */
  ready: boolean;
}
