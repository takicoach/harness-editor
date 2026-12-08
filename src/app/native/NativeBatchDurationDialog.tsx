import {useEffect, useRef, useState} from 'react';
import {useFocusTrap} from '../useFocusTrap';
import {isEscape} from './keyboard';
import {parseEntry} from './timecodeEntry';

export function NativeBatchDurationDialog({count, fps, dropFrame, onClose, onSave}: {
  count: number; fps: number; dropFrame: boolean; onClose(): void; onSave(frames: number): Promise<boolean>;
}) {
  const dialog = useRef<HTMLFormElement>(null), input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(''), [saving, setSaving] = useState(false);
  useFocusTrap(dialog);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => previous?.focus({preventScroll:true});
  }, []);
  const frames = parseEntry(draft, fps, dropFrame);
  const close = () => { if (!saving) onClose(); };
  return <div className="native-dialog-backdrop" onClick={close}>
    <form ref={dialog} className="native-dialog native-clip-edit-dialog" role="dialog" aria-modal="true" aria-label="クリップの長さを揃える"
      onClick={event => event.stopPropagation()}
      onKeyDown={event => {
        event.stopPropagation();
        if (isEscape(event.nativeEvent)) { event.preventDefault(); close(); }
      }}
      onSubmit={event => {
        event.preventDefault();
        if (!frames || saving) return;
        setSaving(true);
        void onSave(frames).then(ok => { if (ok) onClose(); else setSaving(false); });
      }}>
      <div className="native-dialog-head"><strong>クリップの長さを揃える</strong></div>
      <p className="native-subtle">選択した {count} 件とリンク先の終了点を調整します。</p>
      <label className="native-property"><span>長さ（時:分:秒:コマ）</span><input ref={input} inputMode="decimal" value={draft}
        disabled={saving} onChange={event => setDraft(event.currentTarget.value)}/></label>
      <div className="export-actions"><button type="button" className="export-cancel" disabled={saving} onClick={close}>キャンセル</button>
        <button type="submit" className="export-start" disabled={saving || !frames}>変更する</button></div>
    </form>
  </div>;
}
