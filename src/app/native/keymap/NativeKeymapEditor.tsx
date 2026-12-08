// src/app/native/keymap/NativeKeymapEditor.tsx
import { useEffect, useMemo, useRef, useState } from 'react';
import type { EditStyle } from '../../layout/editStylePref';
import type { WorkspaceMode } from '../../layout/layoutPreset';
import { Icon } from '../../Icon';
import { useFocusTrap } from '../../useFocusTrap';
import { isEscape } from '../keyboard';
import { NativeSegmented } from '../NativeSegmented';
import { actionDef, type ActionId } from './actions';
import { chordFromEvent } from './keys';
import { effectiveStyle, presetFor, overridesFor, resolveFor, withOverrides } from './style';
import { conflictWith, resolveKeymap, type Overrides } from './resolve';
import { shortcutRows } from './rows';
import type { KeymapPrefs } from './storage';
import './keymap.css';

const searchTerm=(value:string)=>value.normalize('NFKC').toLocaleLowerCase('ja');
const MODE_ITEMS = [{ value: 'review', label: '確認' }, { value: 'edit', label: '編集' }, { value: 'finish', label: '仕上げ' }] as const;

export interface NativeKeymapEditorProps { prefs: KeymapPrefs; style: EditStyle; initialMode: WorkspaceMode; onChange(next: KeymapPrefs): void; onClose(): void;
  /** プロモード（段 4）。切の時は「編集」のキー設定を出さない。既定は入（単体の部品として使う時に今の並び）。 */ proMode?: boolean;
  editNotesEnabled?: boolean; markersEnabled?: boolean }

/** ショートカットの変更（設定 → ショートカット → キーを変更）。変更は即保存。重複は保存前に止める。編集タブはトラック配置のプリセットと上書きの入れ物（trackEdit）を使う（2026-11-29 段 5 で配置の 2 択を外した）。 */
export function NativeKeymapEditor({ prefs, style, initialMode, onChange, onClose, editNotesEnabled, markersEnabled, proMode = true }: NativeKeymapEditorProps) {
  const root = useRef<HTMLDivElement>(null), closeButton = useRef<HTMLButtonElement>(null);
  const [mode, setMode] = useState<WorkspaceMode>(initialMode), [query, setQuery] = useState('');
  const [recording, setRecording] = useState<ActionId | null>(null), [error, setError] = useState('');
  const layout = style;
  const features = useMemo(()=>({editNotes:editNotesEnabled,markers:markersEnabled}),[editNotesEnabled,markersEnabled]);
  const map = useMemo(() => resolveFor(prefs, mode, layout, features), [prefs, mode, layout, features]);
  const current = overridesFor(prefs, mode, layout);
  const needle=searchTerm(query.trim());
  const rows=shortcutRows(map).filter(row=>[row.label,row.id,...row.chords.flat()].some(value=>searchTerm(value).includes(needle)));
  const write = (next: Overrides) => onChange(withOverrides(prefs, mode, layout, next));
  useFocusTrap(root);
  useEffect(() => { const previous = document.activeElement as HTMLElement | null; closeButton.current?.focus(); return () => previous?.focus(); }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!recording) { if (isEscape(event)) { event.stopPropagation(); onClose(); } return; }
      event.preventDefault(); event.stopPropagation();
      if (isEscape(event)) { setRecording(null); setError(''); return; }
      const chord = chordFromEvent(event); if (!chord) return;
      const owner = conflictWith(map, recording, chord);
      if (owner) { setError(`このキーは「${actionDef(owner).label}」で使っています。先にそちらを変えてください。`); return; }
      write({ ...current, [recording]: [chord] }); setRecording(null); setError('');
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });
  // 戻した後のキーを同じタブの別の操作が使っていたら（上書き側が優先される）、通常の変更と同じく保存前に止める。
  const reset = (id: ActionId) => {
    const next = { ...current }; delete next[id];
    const after = resolveKeymap(presetFor(mode, layout), next, mode, effectiveStyle(mode, layout), features);
    for (const { action, chord } of presetFor(mode, layout)) {
      const owner = action === id ? conflictWith(after, id, chord) : null;
      if (owner) { setError(`このキーは「${actionDef(owner).label}」で使っています。先にそちらを変えてください。`); return; }
    }
    setError(''); write(next);
  };
  return <div className="native-dialog-backdrop" onClick={onClose}>
    <div ref={root} className="native-dialog native-keymap-editor" role="dialog" aria-modal="true" aria-label="ショートカットの変更" onClick={e => e.stopPropagation()}>
      <div className="native-dialog-head"><strong>ショートカットの変更</strong><button ref={closeButton} className="btn-ghost native-header-icon" aria-label="閉じる" onClick={onClose}><Icon name="x" /></button></div>
      <div className="native-keymap-tools">
        <NativeSegmented role="group" label="タブ" items={proMode ? MODE_ITEMS : MODE_ITEMS.filter(item => item.value !== 'edit')} value={mode} onChange={value => { setMode(value); setRecording(null); setError(''); }} />
        <input type="search" aria-label="操作を探す" placeholder="操作を探す" value={query} onChange={e => { setQuery(e.target.value); setRecording(null); setError(''); }} />
      </div>
      {mode==='edit'&&<p className="native-subtle">工具のキーは各工具を直接選びます。同じ枠の工具は長押し・右クリック・Shift+F10 でも切り替えられます。</p>}
      {error && <p role="alert" className="native-keymap-error">{error}</p>}
      {rows.length===0&&<p className="native-subtle">一致する操作がありません。</p>}
      <table className="native-keymap-table"><tbody>
        {rows.map(r => <tr key={r.id} aria-label={r.label}>
          <td>{r.label}</td>
          <td>{recording === r.id ? <span className="native-keymap-recording">キーを押してください（Esc で取消）</span>
            : r.chords.length ? r.chords.map((tokens, i) => <span key={i}>{i > 0 && ' / '}{tokens.map((k, j) => <kbd key={j} className="native-key">{k}</kbd>)}</span>) : 'なし'}</td>
          <td>{!actionDef(r.id).fixed && <>
            <button className="btn-secondary" onClick={() => { setRecording(r.id); setError(''); }}>変更</button>
            {current[r.id] && <button className="btn-ghost" onClick={() => reset(r.id)}>初期値に戻す</button>}
          </>}</td>
        </tr>)}
      </tbody></table>
      <div className="native-keymap-foot"><button className="btn-ghost" onClick={() => write({})}>このタブを全て初期値に戻す</button></div>
    </div>
  </div>;
}
