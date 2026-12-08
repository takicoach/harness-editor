/**
 * 選択中のクリップ ID のうち、文書に残っているものだけを返す。何も消えていなければ同じ配列を返す。
 * 同じ配列なら React は状態の更新を省くので、コマンドの応答ごとに画面全体をもう一度描かずに済む（第3弾。以前は毎回 filter の新しい配列で 2 回描いていた）。
 */
export function retainSelection(ids: readonly string[], clips: readonly { id: string }[]): readonly string[] {
  if (!ids.length) return ids;
  const live = new Set(clips.map(c => c.id));
  const kept = ids.filter(id => live.has(id));
  return kept.length === ids.length ? ids : kept;
}
