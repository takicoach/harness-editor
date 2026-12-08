import type { NativeMarkersPanelProps } from '../trackPanelProps';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MAX_EDIT_NOTES, MAX_EDIT_NOTE_TEXT, numberedEditNotes } from '../../../core/sequence/editNotes';
import { timeNumber } from '../../../core/sequence/time';
import { formatTimecode } from '../../../shared/timecode';
import { CLIP_LABEL_COLORS, CLIP_LABEL_COLOR_IDS } from '../clipLabelColors';
import './native-track-panels.css';

export const DEFAULT_MARKER_NAME = 'マーカー';
const searchText = (value: string) => value.normalize('NFKC').toLocaleLowerCase('ja');

/** Track 配置の左下「マーカー」。マーカーは仕上げの編集メモと同じもの（名前＝メモの本文）。押すとそこへ移る。 */
export function NativeMarkersPanel({ document, frame, readFrame, blocked, onSeek, onAdd, onRename, onRemove }: NativeMarkersPanelProps) {
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [color, setColor] = useState('');
  const [draft, setDraft] = useState<{ noteId: string; text: string; base: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [outside, setOutside] = useState(false);
  const renameInput = useRef<HTMLInputElement>(null);
  const draftId = draft?.noteId;
  // 明示的に編集を始めた時だけ移動し、絞り込みで入力欄が再表示されてもフォーカスを動かさない。
  useLayoutEffect(() => {
    if (draftId) renameInput.current?.focus();
  }, [draftId]);
  const fps = timeNumber(document.fps);
  const { editNotes, editNoteMarkerDetails } = document;
  const notes = useMemo(() => numberedEditNotes({ editNotes }).map(({ note }) => note), [editNotes]);
  const filtered = useMemo(() => {
    const needle = searchText(query).trim();
    return notes.filter(note => {
      const details = editNoteMarkerDetails?.[note.id];
      return (!color || color === (details?.color ?? 'default'))
        && (!needle || searchText(note.text).includes(needle) || searchText(details?.comment ?? '').includes(needle));
    });
  }, [notes, editNoteMarkerDetails, query, color]);
  // 名前を書き直している間に、そのメモが外から（AI・別の編集・元に戻す）変わった／消えたら書きかけを捨てる
  useEffect(() => {
    setDraft(current => {
      if (!current) return null;
      const found = notes.find(item => item.id === current.noteId);
      return found && `${found.version}|${found.text}` === current.base ? current : null;
    });
  }, [notes]);
  const full = notes.length >= MAX_EDIT_NOTES;
  const inactive = blocked || saving;
  const within = (at: number) => at >= 0 && at < document.sequenceEndFrame;
  const canAdd = !inactive && !full && within(frame);
  const run = async (apply: () => Promise<boolean>, after: () => void) => {
    if (inactive) return;
    setSaving(true);
    try { if (await apply()) after(); } finally { setSaving(false); }
  };
  return <div className="native-pp" id="native-panel-markers" role="tabpanel" aria-label="マーカー">
    <div className="native-markers-filter" role="group" aria-label="シーケンスのマーカーの絞り込み">
      <input type="search" aria-label="マーカーを検索" placeholder="シーケンスのマーカーを検索" value={query}
        onChange={event => setQuery(event.currentTarget.value)} />
      <select aria-label="マーカーの色" value={color} onChange={event => setColor(event.currentTarget.value)}>
        <option value="">すべての色</option>
        <option value="default">既定</option>
        {CLIP_LABEL_COLOR_IDS.map(id => <option key={id} value={id}>{CLIP_LABEL_COLORS[id].label}</option>)}
      </select>
    </div>
    <form className="native-markers-add" onSubmit={event => {
      event.preventDefault();
      if (!canAdd) return;
      // 置く位置は押した時の今の位置（再生中の frame は表示用に 1 秒に数回しか変わらない）。
      const at = readFrame?.() ?? frame;
      setOutside(!within(at));
      if (within(at)) void run(() => onAdd(name.trim() || DEFAULT_MARKER_NAME, at), () => setName(''));
    }}>
      <input value={name} maxLength={MAX_EDIT_NOTE_TEXT} placeholder={DEFAULT_MARKER_NAME} aria-label="新しいマーカーの名前" disabled={inactive} onChange={event => setName(event.currentTarget.value)} />
      <button type="submit" className="btn-tonal" disabled={!canAdd}>再生位置に追加</button>
    </form>
    {outside && <p className="native-pp-empty" role="status">再生位置が動画の範囲の外です。範囲内へ移してから追加してください。</p>}
    {full && <p className="native-pp-empty">マーカーと編集メモは上限の{MAX_EDIT_NOTES}件に達しています。</p>}
    {notes.length === 0
      ? <p className="native-pp-empty">マーカーはまだありません。</p>
      : filtered.length === 0
        ? <p className="native-pp-empty" role="status">条件に合うマーカーがありません。</p>
        : <ol className="native-pp-list native-markers-list" aria-label="マーカー一覧">
        {filtered.map(note => <li key={note.id} className="native-pp-row native-marker-row" data-current={note.frame === frame ? 'true' : undefined}>
          {draft?.noteId === note.id
            ? <form className="native-marker-edit" onSubmit={event => {
              event.preventDefault();
              if (draft.text.trim()) void run(() => onRename(note.id, draft.text), () => setDraft(null));
            }}>
              <input ref={renameInput} value={draft.text} maxLength={MAX_EDIT_NOTE_TEXT} disabled={inactive} aria-label={`${note.text}の新しい名前`}
                onChange={event => setDraft({ ...draft, text: event.currentTarget.value })} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setDraft(null); } }} />
              <button type="submit" className="btn-tonal" disabled={inactive || !draft.text.trim()}>更新</button>
              <button type="button" className="btn-ghost" onClick={() => setDraft(null)}>やめる</button>
            </form>
            : <>
              <button type="button" className="native-pp-row-button native-marker-jump" onClick={() => onSeek(note.frame)} title={note.text}>
                <span className="native-marker-time">{formatTimecode(note.frame, fps)}</span>
                <span className="native-marker-name">{note.text}</span>
              </button>
              <button type="button" className="btn-ghost native-marker-action" aria-label={`${note.text}の名前を書き直す`} disabled={inactive} onClick={() => setDraft({ noteId: note.id, text: note.text, base: `${note.version}|${note.text}` })}>書き直す</button>
              <button type="button" className="btn-ghost native-marker-action" aria-label={`${note.text}を削除`} disabled={inactive} onClick={() => void run(() => onRemove(note.id), () => setDraft(null))}>削除</button>
            </>}
        </li>)}
      </ol>}
  </div>;
}
