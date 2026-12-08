// src/app/native/keymap/keys.ts
/** 割り当て表のキー表記。例: "Space" "J" "Shift+J" "Mod+K" "Mod+Shift+Z" "ArrowLeft" "?" "Delete"。Mod = ⌘ または Ctrl。 */
export type Chord = string;
export interface ChordEvent { key: string; code: string; shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean; isComposing?: boolean; keyCode?: number }

const NAMED = ['Space', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Delete', 'Backspace', 'Escape', 'Enter', 'Tab'];
const MODIFIER_KEYS = ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn'];
const MOD_ORDER = ['Mod', 'Alt', 'Shift'] as const;

/** キー入力を表記へ。割り当てに使えない入力（IME 変換中・修飾キー単独・不明なキー）は null。 */
export function chordFromEvent(e: ChordEvent): Chord | null {
  if (typeof e.key !== 'string') return null; // 自動入力が投げる key の無い keydown
  if (e.isComposing || e.key === 'Process' || e.keyCode === 229 || MODIFIER_KEYS.includes(e.key)) return null;
  let base: string, shiftCounts = true;
  if (/^Key[A-Z]$/.test(e.code)) base = e.code.slice(3);
  else if (/^Digit[0-9]$/.test(e.code)) base = e.code.slice(5);
  else if (e.code === 'Space' || e.key === ' ') base = 'Space';
  else if (NAMED.includes(e.key)) base = e.key;
  else if (e.code === '' && /^[a-zA-Z]$/.test(e.key)) base = e.key.toUpperCase();
  else if (e.key.length === 1) { base = e.key; shiftCounts = false; }
  else return null;
  const mods: string[] = [];
  if (e.metaKey || e.ctrlKey) mods.push('Mod');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey && shiftCounts) mods.push('Shift');
  return [...mods, base].join('+');
}

function split(s: string): { mods: string[]; base: string } | null {
  if (s === '+') return { mods: [], base: '+' };
  if (s.endsWith('++')) return { mods: s.slice(0, -2).split('+').filter(Boolean), base: '+' };
  const parts = s.split('+'); const base = parts.pop() ?? '';
  return { mods: parts, base };
}

/** 保存値・入力値を正規の表記へ。読めないものは null。 */
export function normalizeChord(s: string): Chord | null {
  const parts = split(s.trim()); if (!parts || !parts.base) return null;
  const mods = new Set<string>();
  for (const m of parts.mods) { const n = MOD_ORDER.find(o => o.toLowerCase() === m.toLowerCase()); if (!n) return null; mods.add(n); }
  let base = parts.base;
  if (/^[a-z]$/i.test(base)) base = base.toUpperCase();
  else if (base.length > 1) { const named = NAMED.find(n => n.toLowerCase() === base.toLowerCase()); if (!named) return null; base = named; }
  return [...MOD_ORDER.filter(m => mods.has(m)), base].join('+');
}

export function baseOfChord(c: Chord): string { return split(c)?.base ?? c; }

const SHOW: Record<string, string> = { Mod: '⌘/Ctrl', Shift: '⇧', Alt: '⌥/Alt', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Escape: 'Esc' };
export function displayTokens(c: Chord): string[] { const p = split(c); return p ? [...p.mods, p.base].map(t => SHOW[t] ?? t) : [c]; }
export function ariaKeys(c: Chord): string { return c.replace(/^Mod\+/, 'Meta+').replace('+Mod+', '+Meta+'); }

/** Show the physical Shift+/ combination for the logical "?" used by the keymap. */
export function menuChordPresentation(c: Chord, mac = typeof navigator !== 'undefined' && /^Mac/.test(navigator.platform)): {
  shortcut: string;
  ariaShortcut: string;
} {
  const parts = split(c);
  if (!parts) return {shortcut:c, ariaShortcut:c};
  const question = parts.base === '?';
  const mods = question && !parts.mods.includes('Shift') ? [...parts.mods,'Shift'] : parts.mods;
  const key = question ? '/' : parts.base;
  const labels: Record<string,string> = mac ? {Mod:'⌘',Alt:'⌥',Shift:'⇧'} : {Mod:'Ctrl',Alt:'Alt',Shift:'Shift'};
  return {
    shortcut:[...mods.map(mod=>labels[mod] ?? mod), SHOW[key] ?? key].join(mac ? '' : '+'),
    ariaShortcut:[...mods.map(mod=>mod === 'Mod' ? mac ? 'Meta' : 'Control' : mod), key].join('+'),
  };
}
