// 保存ロックを別のスレッドで取る・外す入口（saveLockThread.ts が操作ごとに 1 本起こす）。鍵の操作は同期のファイル操作なので、
// 応答しないドライブではこのスレッドだけが止まり、サーバー（メインのスレッド）とほかの操作は止まらない。
// 素の JavaScript（配布版は tsx を使わない）。同梱した src から読まれる（saveLockThread.ts の saveLockWorkerUrl）。
import { closeSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { SaveLockCore } from './saveLockCore.mjs';

const BUSY = 'SAVE_LOCK_BUSY';
const busy = () => Object.assign(new Error('別の処理が鍵を持っています'), { code: BUSY });

let result;
try {
  const { op, file, maxAgeMs, nonce } = workerData ?? {};
  if (typeof file !== 'string') throw new Error('鍵の場所がありません');
  const lock = new SaveLockCore(file, busy, typeof maxAgeMs === 'number' ? { maxAgeMs } : {});
  if (op === 'acquire') {
    const handle = lock.acquire();
    // 中身は書き終えている。fd はこのスレッドで閉じる（外す時は nonce で持ち主を確かめる）。
    try { closeSync(handle.fd); } catch { /* 閉じ済み */ }
    result = { ok: true, nonce: handle.nonce };
  } else if (op === 'release' && typeof nonce === 'string') {
    lock.release(nonce);
    result = { ok: true };
  } else throw new Error(`知らない鍵の操作です: ${String(op)}`);
} catch (error) {
  result = error?.code === BUSY ? { ok: false, busy: true, message: error.message }
    : { ok: false, ...(typeof error?.code === 'string' ? { code: error.code } : {}), message: String(error?.message ?? error) };
}
parentPort?.postMessage(result);
