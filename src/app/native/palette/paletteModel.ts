/**
 * ⌘K の検索窓（Orca の型 O13）の中身を決める純粋な関数。部品（CommandPalette）は描くだけ。
 * 結果は小見出しつきの 4 つのまとまり: 操作（ショートカットの表）・設定の項目・案件・素材。
 */
import type { IconName } from '../../Icon';
import type { Chord } from '../keymap/keys';
import { normalizeQuery, SETTINGS_ROWS, SETTINGS_SECTIONS } from '../settings/settingsCatalog';
import { windowGlassSupported } from '../windowGlass';

export type PaletteGroup = 'actions' | 'settings' | 'projects' | 'assets';
export const PALETTE_GROUPS: readonly { id: PaletteGroup; title: string }[] = [
  { id: 'actions', title: '操作' }, { id: 'settings', title: '設定の項目' }, { id: 'projects', title: '案件' }, { id: 'assets', title: '素材' },
];

export interface PaletteItem {
  /** まとまりの中で一意。 */
  id: string;
  group: PaletteGroup;
  label: string;
  /** 右に小さく出す補足（節の名前・素材の種類など）。探す対象にも入る。 */
  hint?: string;
  /** 右に出すキーの札（"⌘ K" のような空白区切り）。 */
  keys?: string;
  icon?: IconName;
  keywords?: readonly string[];
  run(): void;
}

export interface PaletteSection { group: PaletteGroup; title: string; items: PaletteItem[] }

/** 当たり方の点数（大きいほど上）。当たらなければ 0。 */
export function paletteScore(item: Pick<PaletteItem, 'label' | 'hint' | 'keywords'>, words: readonly string[]): number {
  if (!words.length) return 1;
  const label = normalizeQuery(item.label), rest = normalizeQuery([item.hint ?? '', ...(item.keywords ?? [])].join(' '));
  let score = 0;
  for (const word of words) {
    if (label.startsWith(word)) score += 4;
    else if (label.includes(word)) score += 3;
    else if (rest.includes(word)) score += 1;
    else return 0;
  }
  return score;
}

/** 検索で絞って、まとまりの順に並べる。まとまりの中は点数の高い順（同点は元の順）。空のまとまりは出さない。 */
export function filterPalette(items: readonly PaletteItem[], query: string, limitPerGroup = 8): PaletteSection[] {
  const words = normalizeQuery(query).split(' ').filter(Boolean);
  return PALETTE_GROUPS.flatMap(group => {
    const scored = items.map((item, index) => ({ item, index, score: item.group === group.id ? paletteScore(item, words) : 0 }))
      .filter(entry => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .slice(0, limitPerGroup).map(entry => entry.item);
    return scored.length ? [{ group: group.id, title: group.title, items: scored }] : [];
  });
}

/** 全まとまりを通した並び（↑↓ で動く順）。 */
export function flattenPalette(sections: readonly PaletteSection[]): PaletteItem[] { return sections.flatMap(section => section.items); }

/** ↑↓ で選びを動かす（端で回る）。Home・End は端へ。動かさないキーは null。 */
export function movePaletteIndex(key: string, at: number, count: number): number | null {
  if (count <= 0) return null;
  if (key === 'ArrowDown') return (at + 1 + count) % count;
  if (key === 'ArrowUp') return (at - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/** 設定の目録から「設定の項目」を作る。押すとその行へ飛ぶ。 */
export function settingsPaletteItems(open: (row: string) => void, available?: ReadonlySet<string>): PaletteItem[] {
  const titles = new Map(SETTINGS_SECTIONS.map(section => [section.id, section.title]));
  // 背景の透過は Mac のデスクトップ版だけ（設定の画面も行を描かない）。
  return SETTINGS_ROWS.filter(row => (!available || available.has(row.id)) && (row.id !== 'window-glass' || windowGlassSupported())).map(row => ({
    id: `settings:${row.id}`, group: 'settings', label: row.label, hint: `設定 · ${titles.get(row.section) ?? ''}`, icon: 'settings',
    keywords: [row.desc ?? '', ...(row.keywords ?? [])], run: () => open(row.id),
  }));
}

const NAMED_CODES: Record<string, string> = { Space: 'Space', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown',
  Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Delete: 'Delete', Backspace: 'Backspace', Escape: 'Escape', Enter: 'Enter', Tab: 'Tab' };
const SYMBOL_CODES: Record<string, string> = { '?': 'Slash', '/': 'Slash', ',': 'Comma', '.': 'Period', ';': 'Semicolon', "'": 'Quote', '[': 'BracketLeft', ']': 'BracketRight',
  '-': 'Minus', '=': 'Equal', '\\': 'Backslash', '`': 'Backquote' };

/**
 * 割り当て表のキー表記（"Mod+Shift+K" など）から、同じ操作として読まれるキー入力を作る（検索窓から操作を実行する時に送る）。
 * Mod は Mac で ⌘、ほかで Ctrl。keymap/keys.ts の chordFromEvent に通すと元の表記に戻る。
 */
export function chordKeyboardInit(chord: Chord, mac = typeof navigator !== 'undefined' && /^Mac/.test(navigator.platform)): KeyboardEventInit {
  const parts = chord === '+' ? [''] : chord.split('+');
  let base = parts.pop() ?? '';
  if (base === '' && chord.endsWith('+')) base = '+';
  const mods = new Set(parts);
  const init: KeyboardEventInit = { bubbles: true, cancelable: true, shiftKey: mods.has('Shift'), altKey: mods.has('Alt'),
    metaKey: mods.has('Mod') && mac, ctrlKey: mods.has('Mod') && !mac };
  if (/^[A-Z]$/.test(base)) return { ...init, key: init.shiftKey ? base : base.toLowerCase(), code: `Key${base}` };
  if (/^[0-9]$/.test(base)) return { ...init, key: base, code: `Digit${base}` };
  if (base === 'Space') return { ...init, key: ' ', code: 'Space' };
  if (NAMED_CODES[base]) return { ...init, key: base, code: NAMED_CODES[base] };
  // 記号は文字そのものが表記（Shift は数えない）。? は Shift+/ で打つ。
  return { ...init, key: base, code: SYMBOL_CODES[base] ?? '', shiftKey: base === '?' ? true : init.shiftKey };
}
