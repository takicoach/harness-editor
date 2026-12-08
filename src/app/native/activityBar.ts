// 右の縦タブ（束 C の O7）の純関数と定数。部品（NativeActivityBar.tsx）と編集画面が同じ規則で開閉する。
import type { IconName } from '../Icon';
import type { DockTab } from './workspaceCarry';

/** 縦タブで押せる行き先。AI（端末）と履歴（版の一覧、束 D2）も右欄の中身の 1 つとして同じ rightTab に入る。 */
export type RailTarget = DockTab | 'ai' | 'history';

/** 「履歴」のタブ（束 D2）。版の履歴の中身ができたので出す。 */
export const HISTORY_TAB_ENABLED = true;

export const DOCK_TAB_ICONS: Record<DockTab, IconName> = {
  transcript: 'captions', script: 'script', properties: 'adjust', notes: 'todo', mixer: 'volume',
};

export interface RailState { tab: RailTarget; hidden: boolean }

/**
 * 縦タブを押した後の右欄。選んでいるタブを押すと右欄を畳み、畳んでいる時に押すとそのタブで開く。
 * 畳めない配置（トラック配置の編集タブ・サムネの画面）では、選んでいるタブを押しても何も変えない。
 */
export function railToggle(state: RailState, clicked: RailTarget, canHide: boolean): RailState {
  if (state.hidden) return { tab: clicked, hidden: false };
  if (clicked === state.tab) return canHide ? { tab: state.tab, hidden: true } : state;
  return { tab: clicked, hidden: false };
}
