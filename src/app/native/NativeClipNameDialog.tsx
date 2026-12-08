import { useEffect, useRef, useState } from 'react';
import {MAX_TRACK_NAME_LENGTH,MOTION_TRACK_NAME,normalizeTrackName,RESERVED_TRACK_NAME_REASON} from '../../core/sequence/commandTypes';
import { useFocusTrap } from '../useFocusTrap';
import { isEscape } from './keyboard';

export function NativeClipNameDialog({ name, kind='clip', onClose, onSave }: {
  name: string;
  kind?: 'clip' | 'track';
  onClose(): void;
  onSave(name: string): Promise<boolean>;
}) {
  const dialog = useRef<HTMLFormElement>(null), input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(name), [saving, setSaving] = useState(false);
  useFocusTrap(dialog);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    input.current?.focus();
    input.current?.select();
    return () => previous?.focus({ preventScroll: true });
  }, []);
  const field=kind==='track'?'トラック名':'クリップ名', title=field+'を変更';
  const value=kind==='track'?normalizeTrackName(draft):draft.trim();
  const reserved=kind==='track'&&value===MOTION_TRACK_NAME;
  return <div className="native-dialog-backdrop" onClick={() => { if (!saving) onClose(); }}>
    <form ref={dialog} className="native-dialog" role="dialog" aria-modal="true" aria-label={title}
      onClick={event => event.stopPropagation()} onKeyDown={event => {
        event.stopPropagation();
        if (isEscape(event.nativeEvent) && !saving) { event.preventDefault(); onClose(); }
      }} onSubmit={event => {
        event.preventDefault();
        if (!value || reserved || saving) return;
        if (value === name) { onClose(); return; }
        setSaving(true);
        void onSave(value).then(ok => { if (ok) onClose(); else setSaving(false); });
      }}>
      <div className="native-dialog-head"><strong>{title}</strong></div>
      <label>{field} <input ref={input} maxLength={kind==='track'?MAX_TRACK_NAME_LENGTH:undefined} value={draft} aria-invalid={reserved || undefined} onChange={event => setDraft(event.target.value)} disabled={saving}/></label>
      {reserved && <p role="status">{RESERVED_TRACK_NAME_REASON}</p>}
      <div className="export-actions">
        <button type="button" className="export-cancel" disabled={saving} onClick={onClose}>キャンセル</button>
        <button type="submit" className="export-start" disabled={saving || !value || reserved}>変更する</button>
      </div>
    </form>
  </div>;
}
