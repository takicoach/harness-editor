/**
 * 下端の帯の右側を窓の幅に収める（束 A O10）。左から並べ、入らない分は右から順に「+N」へまとめる。
 * widths は左から順の各項目の幅、available は右側に使える幅、chip は「+N」の札の幅、gap は項目の間。
 * 返すのは見せる項目の数（0 〜 widths.length）。全部入るなら札は出さない。
 */
export function fitStatusItems(widths: readonly number[], available: number, chip: number, gap = 0): number {
  const total = (count: number) => widths.slice(0, count).reduce((sum, width) => sum + width, 0) + Math.max(0, count - 1) * gap;
  if (total(widths.length) <= available) return widths.length;
  let count = widths.length - 1;
  while (count > 0 && total(count) + gap + chip > available) count -= 1;
  return count;
}
