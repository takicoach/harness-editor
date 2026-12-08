import type { EditStyle } from '../../layout/editStylePref';
import type { WorkspaceMode } from '../../layout/layoutPreset';
import type { KeyLayout } from './actions';
import { HARNESS_PRESET, TRACK_PRESET, type Binding } from './presets';
import { resolveKeymap, type Overrides, type ResolvedKeymap } from './resolve';
import type { KeymapPrefs } from './storage';

/**
 * 編集タブは常にトラック配置のキー（2026-11-29 段 5 で Harness 配置を外した）。確認・仕上げタブは Harness のキー（決定事項 D8）。
 * style（track / track-only）はキーを変えない。引数は呼び手の形を保つために残す。
 */
const usesTrackLayout = (mode: WorkspaceMode, _style?: EditStyle): boolean => mode === 'edit';

export function presetFor(mode: WorkspaceMode, style: EditStyle): readonly Binding[] {
  return usesTrackLayout(mode, style) ? TRACK_PRESET : HARNESS_PRESET;
}

/** 利用者の上書きの入れ物。追加の編集配置の編集タブは trackEdit、それ以外は overrides[mode]（D3）。 */
export function overridesFor(prefs: KeymapPrefs, mode: WorkspaceMode, style: EditStyle): Overrides {
  return usesTrackLayout(mode, style) ? prefs.trackEdit : prefs.overrides[mode];
}

/** 今の配置の入れ物だけを next に差し替えた新しい値を返す（元の prefs は変えない）。 */
export function withOverrides(prefs: KeymapPrefs, mode: WorkspaceMode, style: EditStyle, next: Overrides): KeymapPrefs {
  return usesTrackLayout(mode, style) ? { ...prefs, trackEdit: next } : { ...prefs, overrides: { ...prefs.overrides, [mode]: next } };
}

/** 解決に使う配置。追加の編集配置が効くのは編集タブだけ（D8）。 */
export function effectiveStyle(mode: WorkspaceMode, style: EditStyle): KeyLayout {
  return usesTrackLayout(mode, style) ? 'track' : 'harness';
}

export function resolveFor(prefs: KeymapPrefs, mode: WorkspaceMode, style: EditStyle, features?: { editNotes?: boolean; markers?: boolean }): ResolvedKeymap {
  return resolveKeymap(presetFor(mode, style), overridesFor(prefs, mode, style), mode, effectiveStyle(mode, style), features);
}
