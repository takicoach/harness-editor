import type { TrackSequenceMarkersProps } from './trackPlacement';
import { useId, useRef, useState } from 'react';
import { useDialogEscape } from '../useDialogEscape';
import { useFocusTrap } from '../useFocusTrap';
import { MAX_EDIT_NOTES, MAX_EDIT_NOTE_TEXT, adjacentEditNotes, numberedEditNotes } from '../../core/sequence/editNotes';
import { formatTimecode } from '../../shared/timecode';
import { CLIP_LABEL_COLORS, CLIP_LABEL_COLOR_IDS } from './clipLabelColors';
import { editNotesUiInstalled } from './editNotesUi';
import type { EditNoteMarkerDetails, SequenceLabelColor } from '../../core/sequence/model';

function MarkerFields({value,onChange,max,disabled}:{value:EditNoteMarkerDetails;onChange(value:EditNoteMarkerDetails):void;max:number;disabled:boolean}) {
  return <>
    <label>長さ（フレーム） <input type="number" min={0} max={max} step={1} disabled={disabled} value={value.durationFrames ?? 0}
      onChange={event=>onChange({...value,durationFrames:Math.max(0,Math.min(max,Math.floor(Number(event.currentTarget.value))))})}/></label>
    <label>色 <select disabled={disabled} value={value.color ?? ''} onChange={event=>onChange({...value,color:(event.currentTarget.value || undefined) as SequenceLabelColor|undefined})}>
      <option value="">既定</option>
      {CLIP_LABEL_COLOR_IDS.map(color=><option key={color} value={color}>{CLIP_LABEL_COLORS[color].label}</option>)}
    </select></label>
    <label className="native-marker-full-field">コメント <textarea rows={2} maxLength={MAX_EDIT_NOTE_TEXT} disabled={disabled} value={value.comment ?? ''}
      onChange={event=>onChange({...value,comment:event.currentTarget.value})}/></label>
  </>;
}

/** sharedWithNotes: 編集指示（有料）がある版か。マーカーは同じメモなので、ある時だけ「編集指示にも出る」と添える。 */
export function NativeSequenceMarkers({ notes, details, endFrame, frame, at, fps, canAddAtFrame, blocked, onAdd, onUpdate, onRemove, onSeek, onClose,
  sharedWithNotes = editNotesUiInstalled }: TrackSequenceMarkersProps & { sharedWithNotes?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const sharedHint = useId();
  const [text, setText] = useState('');
  const [marker,setMarker] = useState<EditNoteMarkerDetails>({});
  const [draft, setDraft] = useState<{noteId:string;text:string;marker:EditNoteMarkerDetails} | null>(null);
  const [saving, setSaving] = useState(false);
  useDialogEscape(onClose);
  useFocusTrap(root);
  const sorted = numberedEditNotes({editNotes:[...notes]}).map(({note}) => note);
  const { previous, next } = adjacentEditNotes(notes, frame);
  const full = notes.length >= MAX_EDIT_NOTES;
  const inactive = blocked || saving;
  const run = async (apply: () => Promise<boolean>, after: () => void) => {
    if (inactive) return;
    setSaving(true);
    try { if (await apply()) after(); }
    finally { setSaving(false); }
  };

  return <div className="native-dialog-backdrop" onClick={onClose}>
    <div className="native-dialog native-sequence-markers" ref={root} role="dialog" aria-modal="true" aria-label="シーケンスのマーカー" onClick={event => event.stopPropagation()}>
      <div className="native-dialog-head"><strong>シーケンスのマーカー</strong><button className="btn-ghost" onClick={onClose}>閉じる</button></div>
      <form className="native-marker-form" onSubmit={event => {
        event.preventDefault();
        if (canAddAtFrame && !full && text.trim()) void run(() => onAdd(text, at, marker), () => {setText('');setMarker({});});
      }}>
        <label className="native-marker-full-field">マーカーのメモ
          <input value={text} onChange={event => setText(event.currentTarget.value)} maxLength={MAX_EDIT_NOTE_TEXT} aria-describedby={sharedWithNotes ? sharedHint : undefined} />
        </label>
        <div className="native-marker-position">位置<time title={at + ' fr'}>{formatTimecode(at, fps)}</time></div>
        <MarkerFields value={marker} onChange={setMarker} max={Math.max(0,endFrame-at)} disabled={inactive || full}/>
        <div className="native-marker-submit">
          {sharedWithNotes && <small id={sharedHint}>仕上げタブの編集指示にも出ます</small>}
          <button type="submit" className="btn-primary" disabled={inactive || !canAddAtFrame || full || !text.trim()}>追加</button>
        </div>
        {full && <p>{sharedWithNotes ? 'マーカーと編集指示' : 'マーカー'}は上限の{MAX_EDIT_NOTES}件に達しています。</p>}
      </form>
      <div className="native-marker-navigation">
        <button className="btn-secondary" disabled={!previous} title={!previous?'再生位置より前にマーカーがありません。':undefined}
          onClick={() => previous && onSeek(previous.frame)}>前のマーカー</button>
        <button className="btn-secondary" disabled={!next} title={!next?'再生位置より後ろにマーカーがありません。':undefined}
          onClick={() => next && onSeek(next.frame)}>次のマーカー</button>
        {!sorted.length && <p className="native-subtle">マーカーを追加すると、前後へ移動できます。</p>}
      </div>
      {sorted.length>0&&<ul aria-label="マーカー一覧">
        {sorted.map(note => <li key={note.id} className="native-marker-list-item">
          {draft?.noteId === note.id ? <form onSubmit={event => {
            event.preventDefault();
            if (draft.text.trim()) void run(() => onUpdate(note.id,draft.text,draft.marker), () => setDraft(null));
          }}>
            <label className="native-marker-full-field">書き直すメモ<input value={draft.text} maxLength={MAX_EDIT_NOTE_TEXT} autoFocus disabled={inactive}
              onChange={event => setDraft({...draft,text:event.currentTarget.value})} /></label>
            <MarkerFields value={draft.marker} onChange={marker=>setDraft({...draft,marker})} max={Math.max(0,endFrame-note.frame)} disabled={inactive}/>
            <button type="submit" disabled={inactive || !draft.text.trim()}>更新</button>
            <button type="button" onClick={() => setDraft(null)}>キャンセル</button>
          </form> : <>
            <button className="btn-ghost native-marker-jump" onClick={() => onSeek(note.frame)}>{note.frame} fr · {note.text}</button>
            <button type="button" className="btn-ghost" aria-label={note.text+'を書き直す'} disabled={inactive}
              onClick={() => setDraft({noteId:note.id,text:note.text,marker:details?.[note.id] ?? {}})}>書き直す</button>
            <button type="button" className="btn-danger" aria-label={note.text+'を削除'} disabled={inactive}
              onClick={() => void run(() => onRemove(note.id), () => setDraft(null))}>削除</button>
          </>}
        </li>)}
      </ul>}
    </div>
  </div>;
}

export default NativeSequenceMarkers;
