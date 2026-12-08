/** ホームの表示モード。panel = Notion 風ギャラリー（横並びカード）、kanban = 工程6列、timeline = 案件の流れの時間軸。 */
export type HomeView = 'panel' | 'kanban' | 'timeline';

const VIEWS: readonly HomeView[] = ['panel', 'kanban', 'timeline'];
const KEY = 'sme-home-view';

/** localStorage からホーム表示モードを読む。未設定・不正値は panel。`?home=timeline`（別の窓で開く）はそれを優先する。 */
export function loadHomeView(): HomeView {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get('home');
    if (VIEWS.includes(fromUrl as HomeView)) return fromUrl as HomeView;
  } catch {
    /* URL を読めなければ保存値へ */
  }
  try {
    const v = localStorage.getItem(KEY);
    return VIEWS.includes(v as HomeView) ? (v as HomeView) : 'panel';
  } catch {
    return 'panel';
  }
}

/** ホーム表示モードを localStorage に保存（失敗は無視）。 */
export function saveHomeView(v: HomeView): void {
  try {
    localStorage.setItem(KEY, v);
  } catch {
    /* 失敗は無視 */
  }
}
