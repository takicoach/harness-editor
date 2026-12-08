/**
 * 下端の帯（NativeStatusBar）へ外から頼む合図。「…」の「新しい版を確かめる」が帯に今すぐ読み直させる（束 A O3）。
 * 帯は画面ごとに 1 つなので、window の合図で足りる（部品の間で ref を渡さない）。
 */
export const UPDATE_CHECK_EVENT = 'harness:update-check';

export function requestUpdateCheck(): void {
  window.dispatchEvent(new Event(UPDATE_CHECK_EVENT));
}
