import { trackCompatibility } from '../../layout/trackCompatibility';
// src/app/native/keymap/storage.ts
import { useSyncExternalStore } from 'react';
import type { WorkspaceMode } from '../../layout/layoutPreset';
import { ACTIONS, type ActionId } from './actions';
import { normalizeChord, type Chord } from './keys';
import type { Overrides } from './resolve';

const KEY = 'sme-keymap-v1';
/** この画面で保存した時の知らせ。別のウィンドウの保存は storage イベントで届く（editStylePref.ts と同じ形）。 */
const CHANGED = 'sme-keymap-pref';
const MODES: readonly WorkspaceMode[] = ['review', 'edit', 'finish'];
export interface KeymapPrefs {
  overrides: Record<WorkspaceMode, Overrides>;
  /** 編集タブを追加の編集配置にしている時の上書き。Harness 配置の編集タブは overrides.edit を使う。 */
  trackEdit: Overrides;
}
export const EMPTY_KEYMAP_PREFS: KeymapPrefs = { overrides: { review: {}, edit: {}, finish: {} }, trackEdit: {} };

/** 1 タブ分の上書きを検証する。無ければ空（repaired にしない）、読めない項目だけ捨てる。 */
function readOverrides(entry: unknown, mode: WorkspaceMode): { overrides: Overrides; repaired: boolean } {
  const overrides: Overrides = {};
  if (entry === undefined) return { overrides, repaired: false };
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { overrides, repaired: true };
  let repaired = false;
  for (const [id, chords] of Object.entries(entry as Record<string, unknown>)) {
    const def = ACTIONS.find(a => a.id === id);
    if (!def || def.fixed || !def.modes.includes(mode) || !Array.isArray(chords)) { repaired = true; continue; }
    const ok: Chord[] = [];
    for (const c of chords) { const n = typeof c === 'string' ? normalizeChord(c) : null; if (n) ok.push(n); else repaired = true; }
    // 空配列は「明示的に割り当てを外した」意味。読めたキーが 1 つも無い壊れた保存値は、プリセットに戻す。
    if (chords.length > 0 && ok.length === 0) continue;
    overrides[id as ActionId] = ok;
  }
  return { overrides, repaired };
}

/** 項目ごとに検証し、読めない項目だけ捨てる。捨てたら repaired=true（画面で知らせる）。Phase 1 の保存値（trackEdit 無し）はそのまま読む。 */
export function normalizeKeymapPrefs(value: unknown): { prefs: KeymapPrefs; repaired: boolean } {
  let repaired = false;
  const root: Record<string, unknown> = value && typeof value === 'object' ? value as Record<string, unknown> : (repaired = true, {});
  const raw: Record<string, unknown> = root['overrides'] && typeof root['overrides'] === 'object' ? root['overrides'] as Record<string, unknown> : (repaired = true, {});
  const overrides = { review: {}, edit: {}, finish: {} } as Record<WorkspaceMode, Overrides>;
  for (const mode of MODES) { const read = readOverrides(raw[mode], mode); overrides[mode] = read.overrides; repaired ||= read.repaired; }
  const track = readOverrides(Object.hasOwn(root, 'trackEdit') ? root.trackEdit : trackCompatibility?.keys(root), 'edit');
  return { prefs: { overrides, trackEdit: track.overrides }, repaired: repaired || track.repaired };
}

export type LoadedKeymapPrefs = { prefs: KeymapPrefs; repaired: boolean };
const UNSAVED_NONE: LoadedKeymapPrefs = { prefs: EMPTY_KEYMAP_PREFS, repaired: false }, UNREADABLE: LoadedKeymapPrefs = { prefs: EMPTY_KEYMAP_PREFS, repaired: true };
function parseKeymapPrefs(raw: string | null): LoadedKeymapPrefs {
  if (raw === null) return UNSAVED_NONE;
  try { return normalizeKeymapPrefs(JSON.parse(raw)); } catch { return UNREADABLE; }
}

export function loadKeymapPrefs(): LoadedKeymapPrefs {
  try { return parseKeymapPrefs(localStorage.getItem(KEY)); } catch { return UNREADABLE; }
}

/** 保存に失敗した時だけ、この画面の間の値を持つ（書けたら捨てる）。 */
let unsaved: LoadedKeymapPrefs | null = null;
/** 同じ保存値からは同じ値を返す（useSyncExternalStore は読むたびに同じ値でないと描き直し続ける）。 */
let cached: { raw: string | null; value: LoadedKeymapPrefs } | null = null;
function snapshot(): LoadedKeymapPrefs {
  if (unsaved) return unsaved;
  let raw: string | null;
  try { raw = localStorage.getItem(KEY); } catch { return UNREADABLE; }
  if (!cached || cached.raw !== raw) cached = { raw, value: parseKeymapPrefs(raw) };
  return cached.value;
}

export function saveKeymapPrefs(prefs: KeymapPrefs): void {
  // 保存できなくても、この画面の間は効かせる
  try { localStorage.setItem(KEY, JSON.stringify({overrides:prefs.overrides, trackEdit:prefs.trackEdit})); unsaved = null; }
  catch { unsaved = { prefs, repaired: false }; }
  window.dispatchEvent(new Event(CHANGED));
}

function subscribe(changed: () => void): () => void {
  window.addEventListener(CHANGED, changed);
  window.addEventListener('storage', changed);
  return () => { window.removeEventListener(CHANGED, changed); window.removeEventListener('storage', changed); };
}

/**
 * 今のキー設定。saveKeymapPrefs と別ウィンドウでの保存（storage イベント）で読み直す。
 * 起動時に 1 回だけ読むと、2 つのウィンドウで別々に変えた時に後から保存した側が相手の変更を消す。
 */
export function useKeymapPrefs(): LoadedKeymapPrefs {
  return useSyncExternalStore(subscribe, snapshot, () => UNSAVED_NONE);
}
