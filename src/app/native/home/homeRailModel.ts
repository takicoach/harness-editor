/**
 * ホームの左の縦タブ（Orca の型 O8）の行き先。上から 案件・スライド・サムネ・素材置場・作業、下に 使い方・設定。
 * 「作業」は束 D1（同時進行の作業の一覧・HomeWorkPage）。旗 HOME_RAIL_WORK_ENABLED は残し、試験と切り戻しに使う。
 */
import type { IconName } from '../../Icon';

export type HomeView = 'projects' | 'slides' | 'thumbnails' | 'library' | 'work';
export type HomeRailAction = 'help' | 'settings';

export interface HomeRailItem<T extends string = HomeView | HomeRailAction> { id: T; label: string; icon: IconName; shortcut?: string }

/** 「作業」を出す（束 D1 で中身を作った）。 */
export const HOME_RAIL_WORK_ENABLED = true;

export function homeRailViews(workEnabled = HOME_RAIL_WORK_ENABLED): HomeRailItem<HomeView>[] {
  return [
    { id: 'projects', label: '案件', icon: 'home' },
    { id: 'slides', label: 'スライド', icon: 'slides' },
    { id: 'thumbnails', label: 'サムネ', icon: 'image' },
    { id: 'library', label: '素材置場', icon: 'archive' },
    ...(workEnabled ? [{ id: 'work' as const, label: '作業', icon: 'bell' as const }] : []),
  ];
}

export const HOME_RAIL_ACTIONS: readonly HomeRailItem<HomeRailAction>[] = [
  { id: 'help', label: '使い方', icon: 'help' },
  { id: 'settings', label: '設定', icon: 'settings', shortcut: '⌘ ,' },
];

/** ↑↓・Home・End で縦タブの中の焦点を動かす（端で回る）。動かさないキーは null。 */
export function railFocusIndex(key: string, at: number, count: number): number | null {
  if (count <= 0) return null;
  if (key === 'ArrowDown') return (at + 1) % count;
  if (key === 'ArrowUp') return (at - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}
