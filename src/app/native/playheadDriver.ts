import type { PlayheadStore } from './playheadStore';

/**
 * 再生ヘッドを React の外で動かす（タイムラインを滑らかにする 段階 1-3）。時刻の入れ物（playheadStore.ts）が変わったら次の rAF で 1 回:
 * 1. 再生中なら追従スクロール（scrollLeft）を書く
 * 2. 再生ヘッドの要素に、React が最後に描いた位置（baseX）からの差を translate（CSS の個別の移動）で書く
 * React が描き直した直後（止まった時・シークの確定）は apply() を呼べば差が 0 になり translate が外れる。
 * transform には書かない: ズームの伸び縮みの間は zoomStretchView.ts が線の幅を transform の scaleX(1/倍率) で打ち消しており、
 * 丸ごと書き換えるとその打ち消しが消えて線が太い帯になる。translate は transform の後（外側）に掛かるので、移動の量は今までどおり中身の座標。
 */
export interface PlayheadDriverHost {
  /** 再生ヘッドの要素（描いていない時は null）。 */
  element(): HTMLElement | null;
  /** React が最後に描いた再生ヘッドの left（中身の座標・px）。描いていない時は null。 */
  baseX(): number | null;
  /** 時刻 → 中身の座標（px）。時刻で動かさない時（カット前の確認など）は null。 */
  toX(frame: number): number | null;
  /** 再生中だけ、1 コマごとに呼ぶ（追従スクロール）。 */
  follow(frame: number): void;
  /** 書いた位置を伝える（名前欄の切り幅 toneScrollClip.ts）。 */
  moved?(element: HTMLElement, x: number): void;
}

type Raf = (callback: FrameRequestCallback) => number;
type Caf = (handle: number) => void;

export class PlayheadDriver {
  private animation = 0;

  constructor(
    private readonly store: PlayheadStore,
    private readonly host: PlayheadDriverHost,
    private readonly raf: Raf = callback => requestAnimationFrame(callback),
    private readonly caf: Caf = handle => cancelAnimationFrame(handle),
  ) {}

  /** 購読を始める。返り値で止める。 */
  start(): () => void {
    const off = this.store.subscribe(() => {
      if (!this.animation) this.animation = this.raf(() => { this.animation = 0; this.apply(); });
    });
    return () => {
      off();
      if (this.animation) { this.caf(this.animation); this.animation = 0; }
    };
  }

  /** 今の時刻で書く（rAF から・React の描き直しの直後から）。 */
  apply(): void {
    const frame = this.store.get();
    if (this.store.isPlaying()) this.host.follow(frame);
    const element = this.host.element();
    if (!element) return;
    const x = this.host.toX(frame), base = this.host.baseX();
    const translate = x !== null && base !== null && x !== base ? `${x - base}px` : '';
    if (element.style.translate !== translate) element.style.translate = translate;
    if (x !== null) this.host.moved?.(element, x);
  }
}
