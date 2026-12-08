// src/app/layout/editLayout.ts
/**
 * 画面に出すパネル配置を決める唯一の場所（タブ × 既存の配置選択）。
 * 編集タブは常にトラック配置（2026-11-29 段 5）。仕上げタブは既存の配置選択（右パネル: ふつう / 縦長）、確認タブは標準。
 * 編集タブの既存の選択（sme-panel-layout-edit）は読まなくなっただけで消さない。
 */
import type { EditStyle } from './editStylePref';
import type { EditingMode, PanelLayout, WorkspaceMode } from './layoutPreset';

export type WorkspaceLayout = PanelLayout | 'track';

export function resolveWorkspaceLayout(mode: WorkspaceMode, _style: EditStyle, chosen: Readonly<Record<EditingMode, PanelLayout>>): WorkspaceLayout {
  if (mode === 'review') return 'standard';
  if (mode === 'edit') return 'track';
  return chosen[mode];
}
