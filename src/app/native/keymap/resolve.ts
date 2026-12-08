// src/app/native/keymap/resolve.ts
import type { WorkspaceMode } from '../../layout/layoutPreset';
import { ACTIONS, type ActionId, type KeyLayout } from './actions';
import { baseOfChord, chordFromEvent, type Chord, type ChordEvent } from './keys';
import type { Binding } from './presets';
import { isTrackMarkerAction, trackMarkersInstalled } from '../trackPlacement';
import { editNotesUiInstalled } from '../editNotesUi';

export type Overrides = Partial<Record<ActionId, Chord[]>>;
export interface ResolvedKeymap { mode: WorkspaceMode; byChord: ReadonlyMap<Chord, ActionId>; byAction: ReadonlyMap<ActionId, readonly Chord[]>; dropped: readonly Binding[] }

export function resolveKeymap(preset: readonly Binding[], overrides: Overrides, mode: WorkspaceMode, style: KeyLayout = 'harness',
  {editNotes = editNotesUiInstalled, markers = trackMarkersInstalled}: { editNotes?: boolean; markers?: boolean } = {}): ResolvedKeymap {
  const wanted = new Map<ActionId, Chord[]>();
  for (const a of ACTIONS) if ((editNotes || a.id !== 'edit-note') && (markers || !isTrackMarkerAction(a.id))
    && a.modes.includes(mode) && (!a.styles || a.styles.includes(style))) wanted.set(a.id, []);
  for (const b of preset) wanted.get(b.action)?.push(b.chord);
  const overridden = new Set<ActionId>();
  for (const a of ACTIONS) {
    const chords = overrides[a.id];
    if (!chords || a.fixed || !wanted.has(a.id)) continue;
    wanted.set(a.id, [...chords]); overridden.add(a.id);
  }
  const order = [...wanted.keys()].sort((x, y) => Number(overridden.has(y)) - Number(overridden.has(x)));
  const byChord = new Map<Chord, ActionId>(), byAction = new Map<ActionId, Chord[]>(), dropped: Binding[] = [];
  for (const id of order) {
    const kept: Chord[] = [];
    for (const chord of wanted.get(id)!) { if (byChord.has(chord)) dropped.push({ action: id, chord }); else { byChord.set(chord, id); kept.push(chord); } }
    byAction.set(id, kept);
  }
  return { mode, byChord, byAction: new Map(ACTIONS.filter(a => byAction.has(a.id)).map(a => [a.id, byAction.get(a.id)!])), dropped };
}

export function matchAction(e: ChordEvent, map: ResolvedKeymap): ActionId | null {
  const chord = chordFromEvent(e);
  if (!chord) return null;
  // JIS emits '=' from Shift+Minus and from the zoom key. Resolve the physical Minus first only for an assigned chord.
  if (chord === '=' && e.shiftKey && e.code === 'Minus') return map.byChord.get('Shift+-') ?? map.byChord.get(chord) ?? null;
  return map.byChord.get(chord) ?? null;
}

export function conflictWith(map: ResolvedKeymap, action: ActionId, chord: Chord): ActionId | null {
  const owner = map.byChord.get(chord); return owner && owner !== action ? owner : null;
}

export function releases(e: ChordEvent, map: ResolvedKeymap, action: ActionId): boolean {
  // 本物の KeyboardEvent の key / code などはプロトタイプ上の getter なので、スプレッドでは写らない。明示的に読む。
  const bare = chordFromEvent({ key: e.key, code: e.code, isComposing: e.isComposing, keyCode: e.keyCode, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false });
  return !!bare && (map.byAction.get(action) ?? []).some(c => baseOfChord(c) === bare);
}
