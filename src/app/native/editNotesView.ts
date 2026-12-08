import type { EditNoteDraft, EditNoteInsertPoint } from './editNotesUi';
export type { EditNoteDraft, EditNoteInsertPoint, DraftCommitResult } from './editNotesUi';
/** 指示タブと指示の帯の見え方（仕上げ・設計「画面」）。純関数。 */
import { lastNoteFrame, numberedEditNotes, type NumberedEditNote } from '../../core/sequence/editNotes';
import type { EditNote, EditNoteStatus, SequenceDocument } from '../../core/sequence/model';
import { timeNumber, type Rational } from '../../core/sequence/time';
import type { EditNoteRequestView } from '../../shared/editNotes';
import type { FinishDisplayPoint } from './finishDisplayMap';

export const EDIT_NOTE_STATUS_LABEL: Record<EditNoteStatus, string> = { open: '未対応', requested: '依頼中', 'ai-done': 'AI 対応済み・要確認', confirmed: '済' };
/**
 * 書いている途中の仮の点を含めた番号。新しい指示は同じコマの既存の後ろに並ぶ（numberedEditNotes と同じ規則）ので、
 * 仮の点の番号は「そのコマ以前の指示の数 + 1」、それより後ろの指示は 1 つ繰り下がる。帯と一覧の両方がこれを使う。
 */
export function numberedEditNotesWithDraft(doc: Pick<SequenceDocument, 'editNotes'>, draftFrame: number | null): { notes: NumberedEditNote[]; draft: { frame: number; number: number } | null } {
  const notes = numberedEditNotes(doc);
  if (draftFrame === null) return { notes, draft: null };
  const before = notes.filter(item => item.note.frame <= draftFrame).length;
  return { notes: notes.map(item => item.note.frame <= draftFrame ? item : { ...item, number: item.number + 1 }), draft: { frame: draftFrame, number: before + 1 } };
}
/**
 * 指示の一覧（タイムラインを切り替えた表示）の吹き出しの幅。文の幅は画面の字形で測る（measure）。測れない所（試験の jsdom）では
 * 文字数から見積もる（全角 12px・半角 7px）。長い文は 300px で「…」にする。
 */
export const NOTE_PILL_TEXT_MAX = 300;
const NOTE_PILL_CHROME = 48; // 左の余白 4 + 番号 20 + 間 6 + 右の余白 12 + 点線の枠 3 + ゆとり 3
export const NOTE_PILL_TAG: Partial<Record<EditNoteStatus, string>> = { 'ai-done': '✓ AI 対応済み', confirmed: '✓ 済' };
const pillTextWidth = (text: string) => [...text].reduce((sum, char) => sum + (char.codePointAt(0)! > 0xff ? 12 : 7), 0);
export function notePillWidth(text: string, tag?: string, measure?: (text: string) => number | null): number {
  const width = (value: string) => measure?.(value) ?? pillTextWidth(value);
  return NOTE_PILL_CHROME + Math.min(width(text), NOTE_PILL_TEXT_MAX) + (tag ? width(tag) + 6 : 0);
}
/** 吹き出しの段。左から順に、前の吹き出しと重ならない最初の段へ置く（空いた段があれば上に詰める）。同じ位置は渡した順。 */
export function packNotePills<T extends { left: number; width: number }>(items: readonly T[], gap = 8): { item: T; row: number }[] {
  const ends: number[] = [];
  return [...items].sort((a, b) => a.left - b.left).map(item => {
    let row = ends.findIndex(end => end + gap <= item.left);
    if (row < 0) { row = ends.length; ends.push(0); }
    ends[row] = item.left + item.width;
    return { item, row };
  });
}
/** 次の入力欄へ進む前に、今の入力欄をどうするか。文が空白だけなら足さずに移る・変換中なら確定せず待つ・それ以外は Enter と同じに確定する。 */
export type DraftCommitPlan = { kind: 'move' } | { kind: 'wait' } | { kind: 'commit'; frame: number; text: string };
export function planDraftCommit(draft: EditNoteDraft | null, text: string, composing: boolean): DraftCommitPlan {
  const value = text.trim();
  if (!draft || !value) return { kind: 'move' };
  return composing ? { kind: 'wait' } : { kind: 'commit', frame: draft.frame, text: value };
}
export const DRAFT_WAIT_REASON = '日本語の変換を確定してから、もう一度押してください';
export const DRAFT_COMMIT_FAILED_REASON = '書きかけの指示を追加できなかったので、入力欄に残しています';
export const CUT_PLAYHEAD_REASON = 'カットした部分では指示を足せません。完成の時刻へ移ってください';
export const CUT_SOURCE_REASON = 'カット前を確認している間は指示を足せません。「完成動画に戻る」を押してください';
export const NOT_FINISH_REASON = '指示は仕上げで書けます';

/** 指示を足す完成の時刻。カットした部分を見ている時は足さない（初版は完成の時刻にだけ置く）。 */
export function editNoteInsertPoint(input: { mode: string; inclusive: boolean; inclusivePoint: FinishDisplayPoint | null;
  cutSourceActive: boolean; frame: number; sequenceEndFrame: number }): EditNoteInsertPoint {
  if (input.mode !== 'finish') return { ok: false, reason: NOT_FINISH_REASON };
  if (input.cutSourceActive) return { ok: false, reason: CUT_SOURCE_REASON };
  const frame = input.inclusive ? (input.inclusivePoint?.kind === 'live' ? input.inclusivePoint.frame : null) : input.frame;
  if (frame === null) return { ok: false, reason: CUT_PLAYHEAD_REASON };
  return { ok: true, frame: Math.min(Math.max(0, Math.round(frame)), lastNoteFrame(input)) };
}
/** 右の欄の「戻る」で開くタブ。「指示」タブは仕上げ専用なので、仕上げ以外では調整に戻す。 */
export { dockTabFor } from './workspaceCarry';
export function formatNoteTime(frame: number, fps: Rational): string {
  const total = Math.floor(frame / timeNumber(fps)), hours = Math.floor(total / 3600), minutes = Math.floor(total % 3600 / 60), seconds = total % 60;
  const ss = String(seconds).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${ss}` : `${minutes}:${ss}`;
}
export function openEditNoteIds(doc: Pick<SequenceDocument, 'editNotes'>): string[] {
  return [...(doc.editNotes ?? [])].filter(note => note.status === 'open').sort((a, b) => a.frame - b.frame).map(note => note.id);
}
export function requestedNotes(doc: Pick<SequenceDocument, 'editNotes'>): EditNote[] {
  return (doc.editNotes ?? []).filter(note => note.status === 'requested');
}
export function activeRequestId(view: EditNoteRequestView | null): string | null {
  return view && view.state !== 'cancelled' && view.state !== 'done' && view.state !== 'reverted' ? view.id : null;
}
/** 依頼の後に変更あり: 今の依頼の open のうち、AI が理由つきで返したもの（aiSummary あり）を除く（サーバーの harness-editor notes read と同じ見分け方）。 */
export function editNoteFlags(note: EditNote, requestId: string | null): { unplaced: boolean; changedAfterRequest: boolean } {
  return { unplaced: note.resolution === 'lost' || note.resolution === 'ambiguous',
    changedAfterRequest: note.status === 'open' && requestId !== null && note.aiRequestId === requestId && !note.aiSummary };
}
/** AI タブの上の「編集指示 N 件を直しています（k / N 済）」。今の依頼が無ければ null。 */
export function editNoteProgress(doc: Pick<SequenceDocument, 'editNotes'> | undefined, view: EditNoteRequestView | null): { total: number; done: number } | null {
  if (!doc) return null;
  const id = activeRequestId(view) ?? requestedNotes(doc)[0]?.aiRequestId ?? null;
  if (id === null) return null;
  const notes = (doc.editNotes ?? []).filter(note => note.aiRequestId === id && note.status !== 'open');
  return notes.length ? { total: notes.length, done: notes.filter(note => note.status === 'ai-done' || note.status === 'confirmed').length } : null;
}

/** 指示タブの上の欄（依頼と「指示を足す」）を、一覧の送りに合わせて Dock のように隠す・出す（設計「画面」）。 */
export interface DockScroll { hidden: boolean; lastTop: number; travel: number }
export const DOCK_SCROLL_START: DockScroll = { hidden: false, lastTop: 0, travel: 0 };
/** 同じ向きにこれだけ送ったら隠す・出す（トラックパッドの小さな揺れでは動かさない）。 */
export const DOCK_SCROLL_TRAVEL = 12;
/** 一覧の先頭のこの範囲にいる間は必ず出す。 */
export const DOCK_TOP_ZONE = 8;
/** 隠れている時、欄の上端からこの範囲にマウスを寄せると出す。 */
export const DOCK_HOVER_ZONE = 16;
export function nextDockScroll(prev: DockScroll, top: number): DockScroll {
  const delta = top - prev.lastTop;
  // 向きが変わったら送った距離を数え直す
  const travel = delta === 0 ? prev.travel : Math.sign(delta) === Math.sign(prev.travel) ? prev.travel + delta : delta;
  if (top <= DOCK_TOP_ZONE) return { hidden: false, lastTop: top, travel: 0 };
  if (travel >= DOCK_SCROLL_TRAVEL) return { hidden: true, lastTop: top, travel };
  if (travel <= -DOCK_SCROLL_TRAVEL) return { hidden: false, lastTop: top, travel };
  return { hidden: prev.hidden, lastTop: top, travel };
}
