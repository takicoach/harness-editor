/** プレビューで選んだクリップの行が隠れていれば、縦にだけ送る量（px。正で下へ）。横の送り・再生位置は動かさない（設計書 §4.2）。
 *  ルーラーは sticky ではなく中身と一緒に流れる（native.css:296）ので、見える範囲はスクロールする要素の上端〜下端そのまま。 */
export function revealRowDelta(view:{top:number;bottom:number},row:{top:number;bottom:number}):number {
  if(row.top<view.top)return row.top-view.top;
  if(row.bottom>view.bottom)return Math.min(row.bottom-view.bottom,row.top-view.top);
  return 0;
}
