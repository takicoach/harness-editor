// src/app/native/keymap/rows.ts
import type { NativeTool } from '../NativeTimeline';
import { ACTIONS, TOOL_ACTIONS, type ActionGroup, type ActionId } from './actions';
import { ariaKeys, displayTokens, menuChordPresentation } from './keys';
import type { ResolvedKeymap } from './resolve';

export interface ShortcutRow { id: ActionId; label: string; group: ActionGroup; chords: string[][] }

export function shortcutRows(map: ResolvedKeymap, mac?: boolean): ShortcutRow[] {
  return ACTIONS.filter(a => map.byAction.has(a.id)).map(a => ({ id: a.id, label: a.label, group: a.group,
    chords: map.byAction.get(a.id)!.map(chord=>[menuChordPresentation(chord,mac).shortcut]) }));
}

const first = (map: ResolvedKeymap, id: ActionId) => map.byAction.get(id)?.[0];
export function keyLabel(map: ResolvedKeymap, id: ActionId): string | null { const c = first(map, id); return c ? displayTokens(c).join('') : null; }
export function ariaFor(map: ResolvedKeymap, id: ActionId): string | undefined { const c = first(map, id); return c ? ariaKeys(c) : undefined; }
export function contextMenuShortcut(map: ResolvedKeymap, id: ActionId) {
  const chord = first(map, id);
  return chord ? menuChordPresentation(chord) : undefined;
}

const FOOTER_TOOLS = ['select','razor','range','ripple','roll'] as const;

/** フッターの文脈ヒント。範囲選択中はカットと解除だけ、それ以外は再生・J/K/L・他の工具・再生位置で分割。割り当ての無いものは出さない。 */
export function footerHints(tool: NativeTool, rangeActive: boolean, map: ResolvedKeymap, mac?: boolean): { label: string; keys: string[] }[] {
  const hint = (id: ActionId) => { const c = first(map, id); return c ? [{ label: ACTIONS.find(a => a.id === id)!.label, keys: [menuChordPresentation(c,mac).shortcut] }] : []; };
  if (rangeActive) return [...(first(map, 'delete') ? hint('delete') : hint('clear-selection')), ...hint('escape')];
  const shuttle = (['shuttle-reverse', 'shuttle-stop', 'shuttle-forward'] as const).map(id => first(map, id));
  const shuttleHint = shuttle.every(Boolean) ? [{ label: '逆再生 / 停止 / 順再生', keys: shuttle.map(c => menuChordPresentation(c!,mac).shortcut) }] : [];
  const tools = FOOTER_TOOLS.filter(t => t !== tool).flatMap(t => hint(TOOL_ACTIONS[t]));
  return [...hint('play-toggle'), ...shuttleHint, ...tools, ...(first(map, 'split') ? hint('split') : hint('add-edit'))];
}
