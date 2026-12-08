/**
 * ホームから案件を「サムネの画面で」開く頼み（ホームの縦タブの「サムネ」・O8）。
 * 移り方は全ページの遷移のことも画面内の切り替えのこともあるので、この窓の sessionStorage に案件の id を 1 つ残し、
 * 編集画面が文書を読めた時に 1 回だけ受け取る（受け取ったら消す）。読み書きできない環境では頼みは捨てる（普通に開く）。
 */
const KEY = 'harness-open-thumbnail';

export function requestThumbnailOnOpen(projectId: string): void {
  try { sessionStorage.setItem(KEY, projectId); } catch { /* 普通に開く */ }
}

/** この案件への頼みがあれば true を返して消す。別の案件への頼みは残さない（古い頼みで後から開いた案件がサムネになるのを防ぐ）。 */
export function takeThumbnailIntent(projectId: string): boolean {
  try {
    const wanted = sessionStorage.getItem(KEY);
    if (wanted === null) return false;
    sessionStorage.removeItem(KEY);
    return wanted === projectId;
  } catch { return false; }
}
