// 編集画面の左右の欄のタブ。読み込み中の枠（NativeSwitchFrame）と編集画面（NativeWorkspace）で同じ並びを描くため、ここに置く。
// I-2: NativeSegmented の items はモジュール定数で渡す（NativeHeader の MODES と同形）。
// JSX 内のインライン配列だと再生中の毎フレーム再レンダーで参照が変わり、observer 再生成と強制リフローを招く。
export const LEFT_TABS = [
  {value:'projects',label:'プロジェクト',controls:'native-panel-projects'},
  {value:'materials',label:'素材',controls:'native-panel-materials'},
] as const;
/** 追加の編集配置の左下だけに足すタブ（Harness 配置には出さない）。 */
export const TRACK_LEFT_TABS = [
  ...LEFT_TABS,
  {value:'history',label:'ヒストリー',controls:'native-panel-history'},
  {value:'info',label:'情報',controls:'native-panel-info'},
  {value:'markers',label:'マーカー',controls:'native-panel-markers'},
  {value:'effects',label:'エフェクト',controls:'native-panel-effects'},
] as const;
type TrackLeftTab=(typeof TRACK_LEFT_TABS)[number]['value'];
export function isTrackPanelOrder(value:unknown):value is readonly TrackLeftTab[] {
  return Array.isArray(value)&&value.length===TRACK_LEFT_TABS.length&&new Set(value).size===value.length
    &&value.every(id=>TRACK_LEFT_TABS.some(tab=>tab.value===id));
}
/** 畳んだカラムのレールに出すタブ（R2-F2 A）。押すとそのタブでカラムが開く。 */
export const LEFT_RAIL_ITEMS = [
  {value:'projects',label:'プロジェクト',icon:'folder'},
  {value:'materials',label:'素材',icon:'film'},
] as const;
// 右欄のタブは右端の縦タブ（NativeActivityBar、O7・2026-12-01）が常に出すので、畳んだ右欄のレールは無い。
