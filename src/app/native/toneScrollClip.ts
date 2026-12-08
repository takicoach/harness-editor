/**
 * Harness 配置＋背景を透かすの、名前欄（83%）の下へ回り込んだ時間軸の描画を切る値を、読む要素にだけ書く（タイムラインを滑らかにする 段階 1-1）。
 *
 * 前は送り量（--tone-scroll-left）を中身（.native-timeline-content）に受け継ぐ値として書き、全要素が読んでいた。そのためスクロールの
 * たびに中身の全要素の見た目の計算がやり直しになっていた（.sdd/tl-gpu/AUDIT.md §3 の B）。今は:
 * - 段（目盛・トラック・帯・指示の一覧）: 地の塗り（--tone-row-paint）に使う --tone-scroll-left を段そのものに書く（段は十数本）。
 * - 時間軸の描画（--tone-x を持つ要素）: 切り幅 --tone-clip-left を書く。名前欄の右端をまたぐ・近い要素だけが毎回変わり、十分右・
 *   すっかり左の要素は固定の値なので、スクロールしても書き直さない。
 * どちらも子へ受け継がない値（native-mg.css の @property）なので、書いた要素の子は計算し直さない。CSS は背景を透かすの入の時だけ
 * これらを読む（切の時は書いても見た目に効かない）。
 */

/** 名前欄の右端からこの幅の中にある要素は、ちょうどの切り幅を毎回書く（再生位置の三角・選択の枠など、箱からはみ出す分の余裕）。 */
export const TONE_CLIP_MARGIN = 48;
/** 十分右: 左は切らない。 */
export const TONE_CLIP_FAR_RIGHT = '-100vw';
/** すっかり名前欄の下より左: 箱と、右へはみ出す余裕の分まで全部切る。 */
export const TONE_CLIP_FAR_LEFT = `calc(100% + ${TONE_CLIP_MARGIN}px)`;

/**
 * 名前欄の右端 edge（中身の座標 = 送り量＋名前欄の幅）より左へ回り込んだ分の切り幅。x・width は要素の左端と幅（中身の座標）。
 * 幅がまだ分からない（null）時は、十分右かどうかだけ決め、それ以外はちょうどの切り幅（全部切る固定の値は幅が要る）。
 * scale は要素の座標が中身の何倍か（ズームの伸び縮み中に 1/倍率 で打ち消した線＝倍率。zoomStretchView.ts）。幅は要素の座標で測った値。
 */
export function toneClipLeft(edge: number, x: number, width: number | null, scale = 1): string {
  if (x >= edge + TONE_CLIP_MARGIN) return TONE_CLIP_FAR_RIGHT;
  if (width !== null && x + width / scale + TONE_CLIP_MARGIN <= edge) return TONE_CLIP_FAR_LEFT;
  return `${(edge - x) * scale}px`;
}

const ROWS = '.native-ruler,.native-track,.native-cut-lane,.native-edit-notes-board';
/** width は測るまで null（null の間、名前欄の右端に掛かる要素はちょうどの切り幅。すっかり左の固定の値は幅が分かってから）。 */
type Leaf = { el: HTMLElement; x: number; styleWidth: string; width: number | null; last: string | null; scale?: number };

export class ToneScrollClip {
  private rows: HTMLElement[] = [];
  private leaves: Leaf[] = [];
  /** 要素から切り幅の記録を引く（伸び縮みの間は毎コマ数百の要素について引く。一覧を頭から探すと数千 × 数百になる）。 */
  private index = new Map<HTMLElement, Leaf>();
  private labelWidth = 0;
  private scrollLeft = 0;

  /**
   * 描き直しの後（要素・位置・幅が変わり得る）に呼ぶ。要素を拾い直し、今の送り量で書く。描き直しの直後は配置が未確定なので幅を測らない
   * （測ると配置の計算を前倒しで強いる）。位置と幅の指定が前と同じ要素は前に測った幅と書いた値を使い回し、値が変わる要素にだけ書く。
   * scrollLeft は初回だけ渡す（以後は sync で受けた値。scrollLeft を読むのも配置の計算を強いる）。
   */
  refresh(content: HTMLElement, labelWidth: number, scrollLeft?: number): void {
    this.labelWidth = labelWidth;
    if (scrollLeft !== undefined) this.scrollLeft = scrollLeft;
    this.rows = [...content.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el.matches(ROWS));
    const previous = new Map(this.leaves.map(leaf => [leaf.el, leaf]));
    this.leaves = [...content.querySelectorAll<HTMLElement>('[style*="--tone-x"]')].map(el => {
      const x = Number.parseFloat(el.style.getPropertyValue('--tone-x')) || 0, styleWidth = el.style.width, before = previous.get(el);
      // 前の描画から残った要素は、書いた値が style に残っている（React は自分の持たない値を消さない）。
      const last = before?.last ?? (el.style.getPropertyValue('--tone-clip-left') || null);
      // 伸び縮みの間の倍率（scaleLeaf）は同じ要素なら引き継ぐ。逆の倍率の transform は React の持たない値なので描き直しでも要素に残っている。
      return { el, x, styleWidth, width: before && before.x === x && before.styleWidth === styleWidth ? before.width : null, last, ...(before?.scale !== undefined ? { scale: before.scale } : {}) };
    });
    this.index = new Map(this.leaves.map(leaf => [leaf.el, leaf]));
    this.write(false);
  }

  /** スクロールのたびに呼ぶ（描き直しを待たない）。 */
  sync(scrollLeft: number): void {
    this.scrollLeft = scrollLeft;
    this.write(true);
  }

  /**
   * transform で動かした要素（再生中の再生ヘッド。playheadDriver.ts）の今の位置 x（中身の座標）を伝え、その位置で切り幅を書く。
   * 以後の sync もこの位置で計る（次の refresh で style の --tone-x に戻るので、動かす側は描き直しの後にも呼ぶ）。
   */
  moveLeaf(el: HTMLElement, x: number): void {
    const leaf = this.index.get(el);
    if (!leaf) return;
    leaf.x = x;
    const edge = this.scrollLeft + this.labelWidth;
    if (leaf.width === null && x < edge + TONE_CLIP_MARGIN) leaf.width = el.offsetWidth;
    const value = toneClipLeft(edge, x, leaf.width, leaf.scale);
    if (value === leaf.last) return;
    el.style.setProperty('--tone-clip-left', value);
    leaf.last = value;
  }

  /**
   * 要素の座標が中身の scale 倍になった（ズームの伸び縮み中に線の幅を 1/倍率 で打ち消した。zoomStretchView.ts）ことを伝える。
   * 次の sync から、その要素の切り幅を要素の座標で書く。null で元に戻す。描き直しで拾い直しても同じ要素なら引き継ぐ（伸び縮みは描き直しの後も続く）。
   */
  scaleLeaf(el: HTMLElement, scale: number | null): void {
    const leaf = this.index.get(el);
    if (leaf) leaf.scale = scale ?? undefined;
  }

  /** 書いた値を消す（Harness 配置でなくなった時・外す時）。 */
  clear(): void {
    for (const row of this.rows) row.style.removeProperty('--tone-scroll-left');
    for (const leaf of this.leaves) leaf.el.style.removeProperty('--tone-clip-left');
    this.rows = []; this.leaves = []; this.index.clear();
  }

  private write(measure: boolean): void {
    const edge = this.scrollLeft + this.labelWidth;
    // 幅は名前欄の右端より左に掛かる要素だけ、書く前にまとめて測る（書いた後に測ると、要素ごとに見た目の計算を前倒しで強いる）。
    if (measure) for (const leaf of this.leaves) if (leaf.width === null && leaf.x < edge + TONE_CLIP_MARGIN) leaf.width = leaf.el.offsetWidth;
    for (const leaf of this.leaves) {
      const value = toneClipLeft(edge, leaf.x, leaf.width, leaf.scale);
      if (value === leaf.last) continue;
      leaf.el.style.setProperty('--tone-clip-left', value);
      leaf.last = value;
    }
    const rowValue = `${this.scrollLeft}px`;
    for (const row of this.rows) if (row.style.getPropertyValue('--tone-scroll-left') !== rowValue) row.style.setProperty('--tone-scroll-left', rowValue);
  }
}
