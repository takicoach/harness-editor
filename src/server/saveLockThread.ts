import { Worker } from 'node:worker_threads';

/** 別のスレッドで行う保存ロックの操作（saveLockWorker.mjs）。 */
export type SaveLockThreadRequest = { op: 'acquire'; file: string; maxAgeMs?: number } | { op: 'release'; file: string; nonce: string };
/** 取れた（nonce つき）・外した、または取れない（busy は別の持ち主・code はファイル操作の失敗の種類）。 */
export type SaveLockThreadResult = { ok: true; nonce?: string } | { ok: false; busy?: boolean; code?: string; message: string };

/**
 * 別のスレッドの入口の場所。開発時は src のこの隣、配布版の束では import.meta.url が「runtime の中の元のファイル」を指す
 * （desktop/prebuild.mjs の sourceLocationPlugin）ので、同梱した src（desktop/runtime-support.mjs の stageEditorSources）の
 * saveLockWorker.mjs を読む。.mjs は tsx も束ねる処理も要らない。最初に要る時に決める（読み込み時に全体を落とさない）。
 */
export const saveLockWorkerUrl = (): URL => new URL('./saveLockWorker.mjs', import.meta.url);

const isResult = (value: unknown): value is SaveLockThreadResult =>
  typeof value === 'object' && value !== null && typeof (value as { ok?: unknown }).ok === 'boolean';

/**
 * 保存ロックの操作を、操作ごとに起こす別のスレッドで行う。同期のファイル操作が応答しないドライブで止まっても、止まるのは
 * そのスレッドだけで、メインのスレッドもほかの操作も巻き込まない（1 本を使い回すと、止まった 1 件の後ろに並ぶ）。
 * 返り値はスレッドの操作が終わった時に決まる。待つ上限は呼び手が決める（締め切りを過ぎても操作は止まらず、後で結果が届く）。
 * スレッドはプロセスの終了を引き止めない（unref）。試験から差し替えられるよう、関数ではなくこの入れ物の口から呼ぶ。
 */
export const saveLockThread = {
  run(request: SaveLockThreadRequest): Promise<SaveLockThreadResult> {
    return new Promise((resolve, reject) => {
      let worker: Worker;
      // 親の起動の指定（--import tsx・--input-type 等）は引き継がない。入口は素の .mjs で、引き継ぐと読み込みの指定と合わずに起動できない。
      try { worker = new Worker(saveLockWorkerUrl(), { workerData: request, execArgv: [] }); }
      catch (error) { reject(error); return; }
      worker.unref();
      let settled = false;
      const finish = (action: () => void) => { if (!settled) { settled = true; action(); } };
      worker.once('message', (value: unknown) => finish(() => isResult(value) ? resolve(value) : reject(new Error('鍵の操作の応答の形が違います'))));
      worker.once('error', error => finish(() => reject(error)));
      worker.once('exit', code => finish(() => reject(new Error(`鍵の操作のスレッドが応答せずに終わりました（${code}）`))));
    });
  },
};
