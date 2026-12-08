/**
 * 再生の時刻の入れ物（タイムラインを滑らかにする 段階 1-3）。
 *
 * 前はプレビューが 1 コマ描くたびに NativeWorkspace の setFrame を呼び、画面全体（タイムラインを含む）を描き直していた。今は再生中の
 * 時刻をここに置き、読む所だけが直接読む:
 * - 再生ヘッドと追従スクロール: playheadDriver.ts が rAF で transform・scrollLeft を書く（React を通さない）。
 * - 時刻の表示・再生位置に追従する欄: throttledPlayhead で 1 秒に数回だけ受け取る（LivePlayhead.tsx の LiveFrame）。
 * - 再生位置で変わる判定（使用箇所・アングル）: 値が変わった時だけ（usePlayheadSelector）。
 * 止まった時・止まっている時のシークは今までどおり React の state（NativeWorkspace の frame）へ確定させ、その時はこの入れ物も同じ値になる。
 *
 * get / subscribe は useSyncExternalStore にそのまま渡せる形。
 */
export type PlayheadListener = () => void;

export interface PlayheadStore {
  /** 今の再生位置（最後に描けたコマ）。 */
  get(): number;
  /** 再生中か（プレビューの onPlaybackChanged で変わる）。 */
  isPlaying(): boolean;
  set(frame: number): void;
  setPlaying(playing: boolean): void;
  subscribe(listener: PlayheadListener): () => void;
}

export function createPlayheadStore(initial: number): PlayheadStore {
  let frame = initial, playing = false;
  const listeners = new Set<PlayheadListener>();
  const notify = () => { for (const listener of [...listeners]) if (listeners.has(listener)) listener(); };
  return {
    get: () => frame,
    isPlaying: () => playing,
    set(next) { if (next === frame) return; frame = next; notify(); },
    setPlaying(next) { if (next === playing) return; playing = next; notify(); },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

export interface ThrottleClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
}
const defaultClock: ThrottleClock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: id => clearTimeout(id as ReturnType<typeof setTimeout>),
};

/**
 * 1 秒に hz 回までに間引いた見え方。止まっている時（シーク・コマ送り）と止まった瞬間は待たずに渡す。再生中は間隔が空いていれば即座、
 * 詰まっていれば残りの時間の後に最新の値を 1 回渡す（最後の値を落とさない）。get / subscribe は useSyncExternalStore にそのまま渡せる。
 */
export function throttledPlayhead(store: PlayheadStore, hz: number, clock: ThrottleClock = defaultClock) {
  const interval = 1000 / hz;
  let shown = store.get(), last = -Infinity, timer: unknown = null;
  const listeners = new Set<PlayheadListener>();
  let off: (() => void) | null = null;
  const cancel = () => { if (timer !== null) { clock.clearTimeout(timer); timer = null; } };
  const emit = () => {
    cancel();
    last = clock.now();
    const next = store.get();
    if (next === shown) return;
    shown = next;
    for (const listener of [...listeners]) if (listeners.has(listener)) listener();
  };
  const changed = () => {
    if (!store.isPlaying()) { emit(); return; }
    const wait = last + interval - clock.now();
    if (wait <= 0) emit();
    else if (timer === null) timer = clock.setTimeout(emit, wait);
  };
  return {
    get: () => shown,
    subscribe(listener: PlayheadListener) {
      if (!listeners.size) { shown = store.get(); last = -Infinity; off = store.subscribe(changed); }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) { cancel(); off?.(); off = null; }
      };
    },
  };
}
