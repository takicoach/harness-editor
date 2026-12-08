// src/app/native/NativeEditNotesLane.tsx
import { NOTE_PILL_TAG, notePillWidth, packNotePills } from './editNotesView';
import './native-edit-notes.css';
import { toneX } from './toneX';

import type { NotePlacement } from './editNotesUi';
export { EDIT_NOTES_LANE_HEIGHT, type DraftMarker } from './editNotesUi';
const unplaced = (resolution: string) => resolution === 'lost' || resolution === 'ambiguous';

/** タイムラインのいちばん上の行。番号つきの点（種別は出さない）。押すとその指示へ。位置は仕上げの表示の換算（displayFrame）を通す。 */
export function NativeEditNotesLane({ notes, draft, selectedId, displayFrame, pixels, offset, disabled, onPick, onToggle }: NotePlacement & { selectedId: string | null; disabled: boolean; onPick(id: string): void; onToggle?(): void }) {
  return <div className="native-cut-lane native-edit-notes-lane" role="group" aria-label="指示の帯">
    <div className="native-track-label">{onToggle ? <NotesToggle expanded={false} onToggle={onToggle} /> : '指示'}</div>
    {notes.map(({ note, number }) => {
      const at = displayFrame(note.frame);
      return <button key={note.id} type="button" className="native-edit-note-point" data-edit-note-id={note.id} data-status={note.status}
        data-unplaced={unplaced(note.resolution) ? 'true' : undefined} data-frame={note.frame} data-display-frame={at}
        aria-pressed={selectedId === note.id} aria-label={`指示 ${number}`} title={note.text} disabled={disabled} style={{ left: offset + at * pixels, ...toneX(offset + at * pixels) }}
        onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()} onClick={event => { event.currentTarget.blur(); onPick(note.id); }}>{number}</button>;
    })}
    {draft && <button type="button" className="native-edit-note-point" data-edit-note-draft="true" data-status="open" data-frame={draft.frame} data-display-frame={displayFrame(draft.frame)}
      data-number={draft.number} aria-label={`書きかけの指示 ${draft.number}`} disabled={disabled} style={{ left: offset + displayFrame(draft.frame) * pixels, ...toneX(offset + displayFrame(draft.frame) * pixels) }}
      onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()} onClick={() => draft.onFocus()}>{draft.number}</button>}
  </div>;
}
/** 点から下へ引く薄い線（その時刻のトラックが分かるように）。 */
export function NativeEditNoteLines({ notes, draft, displayFrame, pixels, offset, top }: NotePlacement & { top: number }) {
  return <>{notes.map(({ note }) => <i key={note.id} className="native-edit-note-line" data-status={note.status} aria-hidden="true"
    style={{ left: offset + displayFrame(note.frame) * pixels, ...toneX(offset + displayFrame(note.frame) * pixels), top }} />)}
    {draft && <i className="native-edit-note-line" data-status="open" data-edit-note-draft-line="true" aria-hidden="true" style={{ left: offset + displayFrame(draft.frame) * pixels, top }} />}</>;
}
/** 左の「指示 ▶／▼」。押すとタイムラインを指示の一覧に切り替える（もう一度押すと戻る）。 */
function NotesToggle({ expanded, onToggle }: { expanded: boolean; onToggle(): void }) {
  return <button type="button" className="native-edit-notes-toggle" aria-expanded={expanded} title={expanded ? 'いつものタイムラインに戻す' : '指示を文ごと一覧にする'}
    onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()} onClick={event => { event.currentTarget.blur(); onToggle(); }}>
    指示 <span aria-hidden="true">{expanded ? '▼' : '▶'}</span></button>;
}
const PILL_TOP = 10, PILL_ROW = 36;
/** 吹き出しの文の幅を画面の字形（本文の字体・12px・太さ 500）で測る。測れない所（試験の jsdom）では null で、文字数の見積もりに任せる。 */
let pillContext: CanvasRenderingContext2D | null | undefined;
function measurePillText(text: string): number | null {
  if (pillContext === undefined) {
    try { pillContext = document.createElement('canvas').getContext('2d'); } catch { pillContext = null; }
    if (pillContext) pillContext.font = `500 12px ${getComputedStyle(document.body).fontFamily}`;
  }
  return pillContext ? Math.ceil(pillContext.measureText(text).width) : null;
}
/**
 * 指示の一覧（タイムラインを切り替えた表示）。指示の位置に縦の線、その右に「番号＋文」の吹き出し。重なる時だけ下の段へずらす。
 * 位置は帯と同じく仕上げの表示の換算（displayFrame）を通す。吹き出しを押すとその指示へ（帯の点と同じ）。
 */
export function NativeEditNotesBoard({ notes, draft, selectedId, displayFrame, pixels, offset, disabled, onPick, onToggle, minHeight }: NotePlacement & { selectedId: string | null; disabled: boolean; onPick(id: string): void; onToggle(): void; minHeight: number }) {
  type Item = { key: string; left: number; width: number; number: number; text: string; status: string; tag?: string; id?: string; unplaced?: boolean; frame: number; at: number };
  const items: Item[] = notes.map(({ note, number }) => {
    const at = displayFrame(note.frame), tag = NOTE_PILL_TAG[note.status];
    return { key: note.id, id: note.id, left: offset + at * pixels, width: notePillWidth(note.text, tag, measurePillText), number, text: note.text, status: note.status, tag, unplaced: unplaced(note.resolution), frame: note.frame, at };
  });
  if (draft) { const at = displayFrame(draft.frame), text = draft.text ?? ''; items.push({ key: 'draft', left: offset + at * pixels, width: notePillWidth(text || '入力中…', undefined, measurePillText), number: draft.number, text, status: 'open', frame: draft.frame, at }); }
  const placed = packNotePills(items), rows = placed.reduce((most, { row }) => Math.max(most, row + 1), 0);
  return <div className="native-edit-notes-board" role="group" aria-label="指示の一覧（タイムライン）" style={{ height: Math.max(minHeight, PILL_TOP * 2 + rows * PILL_ROW) }}>
    <div className="native-track-label"><NotesToggle expanded onToggle={onToggle} /></div>
    {!items.length && <p className="native-edit-notes-board-empty" style={{ left: offset + 12, ...toneX(offset + 12) }}>指示はまだありません。止めた位置で N キーを押すか、右の「いま止めた位置に指示」で足せます。</p>}
    {placed.map(({ item }) => <i key={`line-${item.key}`} className="native-edit-notes-board-line" data-status={item.status} data-edit-note-draft-line={item.id ? undefined : 'true'} aria-hidden="true" style={{ left: item.left, ...toneX(item.left - 1) }} />)}
    {placed.map(({ item, row }) => {
      const style = { left: item.left - 2, ...toneX(item.left - 2), top: PILL_TOP + row * PILL_ROW, width: item.width };
      const body = <><span className="native-edit-note-number">{item.number}</span><span className="native-edit-note-pill-text">{item.text || (item.id ? '' : '入力中…')}</span>
        {item.tag && <span className="native-edit-note-pill-tag">{item.tag}</span>}</>;
      return item.id
        ? <button key={item.key} type="button" className="native-edit-note-pill" data-edit-note-id={item.id} data-status={item.status} data-row={row} data-frame={item.frame} data-display-frame={item.at}
            data-unplaced={item.unplaced ? 'true' : undefined} aria-pressed={selectedId === item.id} aria-label={`指示 ${item.number}: ${item.text}`} title={item.text} disabled={disabled} style={style}
            onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()} onClick={event => { event.currentTarget.blur(); onPick(item.id!); }}>{body}</button>
        : <button key={item.key} type="button" className="native-edit-note-pill" data-edit-note-draft="true" data-status="open" data-row={row} data-frame={item.frame} data-display-frame={item.at} data-number={item.number}
            aria-label={`書きかけの指示 ${item.number}`} disabled={disabled} style={style}
            onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()} onClick={() => draft!.onFocus()}>{body}</button>;
    })}
  </div>;
}

export default { Lane: NativeEditNotesLane, Board: NativeEditNotesBoard, Lines: NativeEditNoteLines };
