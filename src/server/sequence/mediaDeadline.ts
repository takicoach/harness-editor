/** 素材 1 本と、書き出し側で素材を調べる全体の上限。 */
export const MEDIA_FILE_DEADLINE_MS = 8000, MEDIA_TOTAL_DEADLINE_MS = 60000;
/** 手放した処理が止める信号で戻るまでの猶予。この間に戻れば次の書き出しで置き場を飛ばさない。 */
export const PROBE_RETURN_GRACE_MS = 4000;

/**
 * 置き場ごとの、まだ戻っていない素材を扱う処理（締め切り・中止で手放した調査・読み込み・加工）の数。書き出しをまたいで持つ（モジュールに 1 つ）。
 * 応答しない置き場の子は止める信号でも落ちない事があるので、同じ書き出しをやり直すたびに新しい子を積み上げないよう、数が残る置き場は書き出しの最初から飛ばす。
 * 手放した処理が後から戻れば（成功でも失敗でも）減らし、0 になった置き場は消す。generation は試験用の口で空にした後に、前の処理の戻りで数を減らさないための印。
 */
const unreturned = new Map<string, Array<{ at: number }>>();
let generation = 0;
/** 期限を過ぎて手放した処理が、この置き場にまだ残っているか。 */
export const hasUnreturnedMediaWork = (volume: string): boolean => unreturned.has(volume);
/** 手放した処理を（手放した時刻つきで）1 本数え、戻った時に呼ぶ関数を返す（2 回呼んでも 1 回だけ減らす）。 */
function holdVolume(volume: string, at: number): () => void {
  const held = generation, entry = { at };
  unreturned.set(volume, [...unreturned.get(volume) ?? [], entry]);
  let released = false;
  return () => {
    if (released || held !== generation) return;
    released = true;
    const left = (unreturned.get(volume) ?? []).filter(e => e !== entry);
    if (left.length > 0) unreturned.set(volume, left); else unreturned.delete(volume);
  };
}
/** 手放してから猶予（PROBE_RETURN_GRACE_MS）を過ぎても戻らない処理が残る置き場。猶予の内に戻った処理は含めない。 */
export const stuckVolumes = (at: number): string[] => [...unreturned].filter(([, list]) => list.some(e => at - e.at >= PROBE_RETURN_GRACE_MS)).map(([volume]) => volume);
/** 試験専用: 置き場ごとの戻っていない処理の数を読む・空にする（試験の間で数を持ち越さない）。製品のコードは呼ばない。 */
export const mediaDeadlineTesting = {
  unreturned: (): Record<string, number> => Object.fromEntries([...unreturned].map(([volume, list]) => [volume, list.length])),
  reset: (): void => { unreturned.clear(); generation++; },
};

/** こちら側の締め切りが先に来た（子のプロセスが戻らなくても先へ進むための印）。 */
export class ProbeDeadlineError extends Error {
  constructor(ms: number) { super(`${ms / 1000} 秒以内に終わりませんでした`); this.name = 'ProbeDeadlineError'; }
}
/**
 * start が返す約束を、締め切り（ms）と取り消しと競わせる。先に来た方で決め、start に渡した stop を止めて（execFile なら子へ止める信号）、
 * 約束の結果は待たずに捨てる。捨てた約束が後から失敗で終わっても、ここで受けているので捕まえられない失敗にならない。
 * 応答しない置き場を読む子は止める信号でも落ちない事があり、その約束は戻らない（execFile は子が終わるまで戻らない）ため。
 * まだ決まっていない約束を手放した時は、その置き場（volume）の戻っていない処理として数え、約束が後から決まった時に減らす。
 * 進んだ量が分かる処理は、実際に進んだ時だけ progress を呼ぶと、そこから ms 待てる。
 */
export function withinDeadline<T>(start: (stop: AbortSignal, progress: () => void) => Promise<T>, ms: number, signal: AbortSignal,
  volume: string, now: () => number): Promise<T> {
  signal.throwIfAborted();
  const stop = new AbortController();
  return new Promise<T>((resolve, reject) => {
    let finished = false, release: (() => void) | undefined;
    const settle = (finish: () => void) => { clearTimeout(timer); signal.removeEventListener('abort', aborted); finish(); };
    const abandon = (why: unknown) => { if (!finished) release ??= holdVolume(volume, now()); stop.abort(why); settle(() => reject(why)); };
    const aborted = () => abandon(signal.reason);
    const timer = setTimeout(() => abandon(new ProbeDeadlineError(ms)), ms);
    signal.addEventListener('abort', aborted, { once: true });
    let work: Promise<T>;
    const progress = () => { if (!finished && !stop.signal.aborted) timer.refresh(); };
    try { work = Promise.resolve(start(stop.signal, progress)); } catch (error) { finished = true; settle(() => reject(error)); return; }
    const done = () => { finished = true; release?.(); };
    work.then(value => { done(); settle(() => resolve(value)); }, error => { done(); settle(() => reject(error)); });
  });
}
