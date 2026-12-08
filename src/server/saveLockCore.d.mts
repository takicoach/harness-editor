// saveLockCore.mjs の型。
export declare const LOCK_MAX_AGE_MS: number;
export declare function saveProcessAlive(pid: number): boolean;
export declare function ownerMayStillRun(pid: number, startedAtMs: number | null): boolean;
export interface SaveLockHandle { fd: number; nonce: string }
export interface SaveLockOptions {
  /** 持ち主の pid が生きているロックを、この古さまでは回収しない（既定は LOCK_MAX_AGE_MS）。保存 1 回より長く持つロックが延ばす。 */
  maxAgeMs?: number;
}
export declare class SaveLockCore {
  readonly file: string;
  private readonly busy;
  private readonly maxAgeMs;
  constructor(file: string, busy: () => Error, options?: SaveLockOptions);
  acquire(): SaveLockHandle;
  owns(nonce: string): boolean;
  /** 自分の nonce のときだけ消す。回収されて他者の新しいロックになっていたら触らない。 */
  release(nonce: string): void;
  private read;
  private reclaimStale;
  private reclaimUnreadable;
  private putBack;
  private mtimeAge;
}
