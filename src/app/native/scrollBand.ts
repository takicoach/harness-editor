/**
 * タイムラインの見える範囲を固定の区画に丸める（タイムラインを滑らかにする 段階 1-2・.sdd/tl-gpu/AUDIT.md §4）。
 *
 * 前はスクロールのたびに見える範囲（scrollLeft そのもの）を React の state に入れ、タイムライン全体と、見えているクリップ行・
 * 波形・コマ絵を毎フレーム描き直していた。今は区画（画面の幅の半分）をまたいだ時だけ state が変わり、描く範囲（波形・コマ絵・
 * 名前を出すか）は区画のどの位置でも見える範囲を含むように前後へ余白を持たせる。区画の中のスクロールは描き直さない。
 * 正確な送り量が要る所（操作の座標・端のスクロール・名前欄の切り幅）は、その時に scroller.scrollLeft を読む。
 */

/** 区画の幅の下限（px）。画面がまだ測れていない（幅 0）時もこの幅で数える。 */
export const SCROLL_BAND_MIN = 64;

/** 区画の幅 = 画面の幅（viewport）の半分。 */
export function scrollBandStep(viewport: number): number {
  return Math.max(SCROLL_BAND_MIN, Math.round(viewport / 2));
}

/** 今の送り量が何番目の区画か。区画の中では同じ値で、またいだ時だけ変わる。 */
export function scrollBand(scroll: number, viewport: number): number {
  return Math.floor(Math.max(0, scroll) / scrollBandStep(viewport));
}

/**
 * 区画 band で描く範囲（送り量の座標）。送り量が区画のどこにあっても [送り量, 送り量 + visible] を含み、さらに前後へ区画の 1/4 の
 * 余白を持つ（区画をまたいだ直後、描き直しが確定するまでの数コマも端が欠けない）。visible は名前欄を除いた見える幅。
 */
export function scrollBandSpan(band: number, viewport: number, visible: number): { start: number; end: number } {
  const step = scrollBandStep(viewport), pad = Math.round(step / 4), from = band * step;
  return { start: Math.max(0, from - pad), end: from + step + Math.max(0, visible) + pad };
}
