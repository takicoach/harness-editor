import { SequenceError } from '../core/sequence/errors';
import { SaveLockCore, type SaveLockOptions } from './saveLockCore.mjs';

// 判定の本体は saveLockCore.mjs（別のスレッドの saveLockWorker.mjs と共有するため素の JavaScript）。
export { LOCK_MAX_AGE_MS, ownerMayStillRun, saveProcessAlive, type SaveLockHandle, type SaveLockOptions } from './saveLockCore.mjs';

/**
 * 保存ファイルの排他ロック（`<name>.save.lock`）。動画・スライド・サムネの各ストアが同じ判定を使う（同期）。
 * 判定は SaveLockCore の説明。取れなければ REVISION_CONFLICT（busyMessage）で断る。
 */
export class SaveLock extends SaveLockCore {
  constructor(file: string, busyMessage = '別の保存処理が進行中です。少し待ってから保存してください', options: SaveLockOptions = {}) {
    super(file, () => new SequenceError('REVISION_CONFLICT', busyMessage), options);
  }
}
