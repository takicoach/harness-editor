/**
 * 仕上げの編集指示のデータ。
 * 文書の命令（add/update/remove/set-status）・検証・表示番号・結び付けを持つ。位置の付け替えは editNoteRelocation.ts。
 */
import { SequenceError } from './errors';
import { mainTracks } from './mainTrack';
import { mediaSourceSampleAt } from './mediaSourceTime';
import { clipEnd, isSequenceLabelColor, type EditNote, type EditNoteMarkerDetails, type EditNoteAnchor, type EditNoteStatus, type SequenceDocument } from './model';
import { compareTime, isRational, ZERO } from './time';

export const MAX_EDIT_NOTES = 500;
export const MAX_EDIT_NOTE_TEXT = 2000;
export const MAX_EDIT_NOTE_SUMMARY = 500;
export const EDIT_NOTE_COMMAND_TYPES = ['add-edit-note', 'update-edit-note', 'remove-edit-note', 'set-edit-note-status'] as const;
export type EditNoteCommand =
  | { type: 'add-edit-note'; text: string; frame: number; at: string; marker?: EditNoteMarkerDetails | null }
  | { type: 'update-edit-note'; noteId: string; text: string; at: string; marker?: EditNoteMarkerDetails | null }
  | { type: 'remove-edit-note'; noteId: string }
  | { type: 'set-edit-note-status'; noteId: string; status: EditNoteStatus; requestId?: string; version?: number; summary?: string; runId?: string };
export interface NumberedEditNote { note: EditNote; number: number }

const STATUSES: readonly string[] = ['open', 'requested', 'ai-done', 'confirmed'];
const RESOLUTIONS: readonly string[] = ['exact', 'ambiguous', 'lost', 'frame-only'];
const NOTE_KEYS = ['id', 'text', 'createdAt', 'updatedAt', 'version', 'status', 'frame', 'anchor', 'resolution', 'aiRequestId', 'aiRunId', 'aiSummary'];
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const AI_STALE = 'この指示は依頼の後に書き直されたか、人が確かめ済みです。harness-editor notes read で読み直してください';

function invalid(message: string, targets: string[] = []): never { throw new SequenceError('INVALID_DOCUMENT', message, targets); }
function refuse(message: string, targets: string[] = []): never { throw new SequenceError('INVALID_RANGE', message, targets); }
function stale(message: string, targets: string[] = []): never { throw new SequenceError('REVISION_CONFLICT', message, targets); }
function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function filled(value: unknown, max: number): value is string { return typeof value === 'string' && value.trim().length > 0 && value.length <= max; }
function isoTime(value: unknown): value is string { return typeof value === 'string' && ISO.test(value) && Number.isFinite(Date.parse(value)); }

export function isEditNoteCommand(command: { type: string }): command is EditNoteCommand {
  return (EDIT_NOTE_COMMAND_TYPES as readonly string[]).includes(command.type);
}
/** 指示を置ける最後のコマ（終端が 0 の文書は 0）。 */
export function lastNoteFrame(doc: Pick<SequenceDocument, 'sequenceEndFrame'>): number { return Math.max(0, doc.sequenceEndFrame - 1); }

/** メインの映像トラック（main.videoTrackId、無ければ v-main）のその時刻のクリップに結び付ける。無ければ null。 */
export function editNoteAnchorAt(doc: SequenceDocument, frame: number): EditNoteAnchor | null {
  const trackId = mainTracks(doc).videoTrackId;
  if (trackId === undefined) return null;
  const clip = doc.clips.find(item => item.trackId === trackId && item.content.kind === 'video' && item.startFrame <= frame && frame < clipEnd(item));
  if (!clip || clip.content.kind !== 'video') return null;
  return { clipOccurrenceId: clip.id, sourceAssetId: clip.content.assetId, sourceTime: mediaSourceSampleAt(clip, frame, doc.fps) };
}

/** Skip notes on the current frame, including multiple notes at the same time. */
export function adjacentEditNotes(notes: readonly EditNote[], frame: number) {
  let previous: EditNote | undefined, next: EditNote | undefined;
  for (const note of notes) {
    if (note.frame < frame && (!previous || note.frame > previous.frame)) previous = note;
    if (note.frame > frame && (!next || note.frame < next.frame)) next = note;
  }
  return { previous, next };
}

export function markerForShortcutRemoval(document:Pick<SequenceDocument,'editNotes'|'markerNoteIds'>,frame:number): { kind: 'remove'; noteId: string } | { kind: 'ambiguous' | 'unclassified' } | null {
  const matches = (document.editNotes??[]).filter(note => note.frame === frame);
  if (matches.length > 1) return { kind: 'ambiguous' };
  const note = matches[0];
  if (!note || note.version !== 1 || note.status !== 'open' || note.aiRequestId || note.aiRunId || note.aiSummary) return null;
  return document.markerNoteIds?.includes(note.id) ? { kind: 'remove', noteId: note.id } : { kind: 'unclassified' };
}

/** 追加の編集配置へ渡す色・長さ・追加コメントは、マーカーとして打ったメモから取る。 */
export function explicitMarkerDetails(doc:Pick<SequenceDocument,'editNoteMarkerDetails'|'markerNoteIds'>,noteId:string): EditNoteMarkerDetails|undefined {
  return doc.markerNoteIds?.includes(noteId) ? doc.editNoteMarkerDetails?.[noteId] : undefined;
}

/** 時刻順の表示番号（1 から）。同じ時刻は作った順、同時なら ID 順。 */
export function numberedEditNotes(doc: Pick<SequenceDocument, 'editNotes'>): NumberedEditNote[] {
  return [...(doc.editNotes ?? [])]
    .sort((a, b) => a.frame - b.frame || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .map((note, index) => ({ note, number: index + 1 }));
}

/** 書き出し・描画・学習へ渡す文書。指示を持たない。 */
export function withoutEditNotes(doc: SequenceDocument): SequenceDocument {
  if (doc.editNotes === undefined && doc.editNoteMarkerDetails === undefined && doc.markerNoteIds === undefined) return doc;
  const { editNotes: _notes, editNoteMarkerDetails: _markers, markerNoteIds: _origins, ...rendered } = doc;
  return rendered;
}

/** 生きている文書だけを見る（退避・切り出しの文書は validate.ts が shared で呼ばない）。 */
export function isEditNoteMarkerDetails(value:unknown): value is EditNoteMarkerDetails {
  return record(value) && Object.keys(value).every(key=>['color','durationFrames','comment'].includes(key))
    && (value.color === undefined || isSequenceLabelColor(value.color))
    && (value.durationFrames === undefined || (Number.isSafeInteger(value.durationFrames) && (value.durationFrames as number) >= 0))
    && (value.comment === undefined || (typeof value.comment === 'string' && value.comment.length <= MAX_EDIT_NOTE_TEXT));
}

function setMarkerDetails(doc:SequenceDocument,noteId:string,value:EditNoteMarkerDetails | null):SequenceDocument {
  if (value !== null && !isEditNoteMarkerDetails(value)) invalid('マーカーの設定が不正です',[noteId]);
  const previous = doc.editNoteMarkerDetails?.[noteId];
  const present = value && Object.values(value).some(item=>item !== undefined && item !== '' && item !== 0);
  if (!previous && !present) return doc;
  if (previous && present && previous.color === value.color && previous.durationFrames === value.durationFrames && previous.comment === value.comment) return doc;
  const details = Object.fromEntries((doc.editNotes ?? []).filter(note=>note.id !== noteId && doc.editNoteMarkerDetails?.[note.id])
    .map(note=>[note.id,doc.editNoteMarkerDetails![note.id]!]));
  const next={...doc};
  if (present) next.editNoteMarkerDetails={...details,[noteId]:structuredClone(value)};
  else if (Object.keys(details).length) next.editNoteMarkerDetails=details;
  else delete next.editNoteMarkerDetails;
  return next;
}

export function validateEditNotes(doc: SequenceDocument): void {
  const origins=doc.markerNoteIds;
  // A previous version can delete a note while preserving optional root metadata.
  if(origins!==undefined&&(!Array.isArray(origins)||origins.length>MAX_EDIT_NOTES||new Set(origins).size!==origins.length||
    origins.some(id=>typeof id!=='string'||!ID.test(id))))invalid('マーカーの作成元の記録が不正です');
  const markers = doc.editNoteMarkerDetails;
  if (markers !== undefined && (!record(markers) || Object.keys(markers).length > MAX_EDIT_NOTES
    || Object.entries(markers).some(([noteId,marker])=>!ID.test(noteId) || !isEditNoteMarkerDetails(marker)))) invalid('マーカーの設定一覧が不正です');
  const notes = doc.editNotes as unknown;
  if (notes === undefined) return;
  if (!Array.isArray(notes) || notes.length > MAX_EDIT_NOTES) invalid('編集指示の一覧が不正です');
  const ids = new Set<string>();
  for (const value of notes as unknown[]) {
    if (!record(value) || typeof value.id !== 'string' || !ID.test(value.id) || ids.has(value.id)) invalid('編集指示の ID が不正です');
    const note = value as Record<string, unknown> & { id: string };
    ids.add(note.id);
    const bad = (): never => invalid('編集指示の形が不正です', [note.id]);
    if (Object.keys(note).some(key => !NOTE_KEYS.includes(key))) bad();
    if (!filled(note.text, MAX_EDIT_NOTE_TEXT) || !isoTime(note.createdAt) || !isoTime(note.updatedAt)) bad();
    if (!Number.isSafeInteger(note.version) || (note.version as number) < 1) bad();
    if (!STATUSES.includes(String(note.status)) || !RESOLUTIONS.includes(String(note.resolution))) bad();
    // 上限（sequenceEndFrame）は文書の検査では見ない: 長さを縮めた派生の写しに指示が乗っても落とさず、範囲は add-edit-note の命令と付け替えで守る。
    if (!Number.isSafeInteger(note.frame) || (note.frame as number) < 0) bad();
    if ((note.resolution === 'frame-only') !== (note.anchor === undefined)) bad();
    if (note.anchor !== undefined) {
      const anchor = note.anchor;
      if (!record(anchor) || Object.keys(anchor).sort().join() !== 'clipOccurrenceId,sourceAssetId,sourceTime'
        || typeof anchor.clipOccurrenceId !== 'string' || !ID.test(anchor.clipOccurrenceId)
        || typeof anchor.sourceAssetId !== 'string' || !ID.test(anchor.sourceAssetId)
        || !isRational(anchor.sourceTime) || compareTime(anchor.sourceTime, ZERO) < 0) bad();
    }
    if (note.aiRequestId !== undefined && (typeof note.aiRequestId !== 'string' || !ID.test(note.aiRequestId))) bad();
    if (note.status === 'requested' && note.aiRequestId === undefined) bad();
    if (note.aiRunId !== undefined && !filled(note.aiRunId, 256)) bad();
    if (note.aiSummary !== undefined && !filled(note.aiSummary, MAX_EDIT_NOTE_SUMMARY)) bad();
  }
}

function indexOf(doc: SequenceDocument, noteId: string): number {
  const index = (doc.editNotes ?? []).findIndex(note => note.id === noteId);
  if (index < 0) throw new SequenceError('MISSING_TARGET', '対象の指示が見つかりません', [noteId]);
  return index;
}
function newNoteId(doc: SequenceDocument, at: string): string {
  const base = `note-${Date.parse(at).toString(36)}`, used = new Set((doc.editNotes ?? []).map(note => note.id));
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
}
function replaced(doc: SequenceDocument, index: number, note: EditNote): SequenceDocument {
  const next = structuredClone(doc);
  next.editNotes![index] = note;
  return next;
}
function checkText(text: unknown, at: unknown, targets: string[] = []): void {
  if (!filled(text, MAX_EDIT_NOTE_TEXT)) refuse(`指示の本文を入れてください（${MAX_EDIT_NOTE_TEXT} 文字まで）`, targets);
  if (!isoTime(at)) refuse('指示の時刻が不正です', targets);
}

function setStatus(doc: SequenceDocument, command: Extract<EditNoteCommand, { type: 'set-edit-note-status' }>): SequenceDocument {
  const index = indexOf(doc, command.noteId), note = doc.editNotes![index]!, targets = [note.id];
  const { requestId, version, summary, runId } = command;
  if (requestId !== undefined && !ID.test(requestId)) refuse('依頼の ID が不正です', targets);
  if (summary !== undefined && !filled(summary, MAX_EDIT_NOTE_SUMMARY)) refuse(`一言は ${MAX_EDIT_NOTE_SUMMARY} 文字までで入れてください`, targets);
  if (runId !== undefined && !filled(runId, 256)) refuse('実行の ID が不正です', targets);
  const sameRequest = requestId !== undefined && note.status === 'requested' && note.aiRequestId === requestId;
  const { aiRunId: _run, aiSummary: _summary, ...base } = note;
  switch (command.status) {
    case 'requested':
      if (note.status !== 'open' || requestId === undefined || version !== note.version) stale('依頼の前に指示が変わりました。一覧を確かめてください', targets);
      return replaced(doc, index, { ...base, status: 'requested', aiRequestId: requestId });
    case 'ai-done':
      if (!sameRequest || version !== note.version || summary === undefined) stale(AI_STALE, targets);
      return replaced(doc, index, { ...base, status: 'ai-done', aiSummary: summary.trim(), ...(runId ? { aiRunId: runId } : {}) });
    case 'open':
      if (note.status === 'requested') {
        if (!sameRequest) refuse('依頼中の指示は「前の依頼を取り消す」で戻してください', targets);
        if (summary !== undefined && version !== note.version) stale(AI_STALE, targets);
        return replaced(doc, index, { ...base, status: 'open', ...(summary !== undefined ? { aiSummary: summary.trim() } : {}), ...(runId ? { aiRunId: runId } : {}) });
      }
      if (requestId !== undefined) stale(AI_STALE, targets);
      return note.status === 'open' ? doc : replaced(doc, index, { ...base, status: 'open' });
    case 'confirmed':
      if (requestId !== undefined || note.status === 'requested') refuse('依頼中の指示は「済」にできません。先に依頼を取り消してください', targets);
      return note.status === 'confirmed' ? doc : replaced(doc, index, { ...note, status: 'confirmed' });
  }
}

export function applyEditNoteCommand(doc: SequenceDocument, command: EditNoteCommand): SequenceDocument {
  switch (command.type) {
    case 'add-edit-note': {
      checkText(command.text, command.at);
      if (!Number.isSafeInteger(command.frame) || command.frame < 0 || command.frame > lastNoteFrame(doc)) refuse('指示の位置が動画の外です');
      if ((doc.editNotes?.length ?? 0) >= MAX_EDIT_NOTES) refuse(`指示は ${MAX_EDIT_NOTES} 件までです`);
      const anchor = editNoteAnchorAt(doc, command.frame);
      const note: EditNote = { id: newNoteId(doc, command.at),
        text: command.text.trim(), createdAt: command.at, updatedAt: command.at, version: 1,
        status: 'open', frame: command.frame, resolution: anchor ? 'exact' : 'frame-only', ...(anchor ? { anchor } : {}) };
      const next = structuredClone(doc);
      next.editNotes = [...(next.editNotes ?? []), note];
      if(command.marker){
        const previous=new Set((doc.editNotes??[]).map(item=>item.id));
        next.markerNoteIds=[...(doc.markerNoteIds??[]).filter(id=>previous.has(id)),note.id];
      }
      return setMarkerDetails(next,note.id,command.marker ?? null);
    }
    case 'update-edit-note': {
      const index = indexOf(doc, command.noteId), note = doc.editNotes![index]!;
      checkText(command.text, command.at, [note.id]);
      const text = command.text.trim();
      const withMarker = command.marker === undefined ? doc : setMarkerDetails(doc,note.id,command.marker);
      if (text === note.text) return withMarker;
      // 依頼の後に書き直した指示はその依頼に混ぜない（open に戻す。依頼 ID は「依頼の後に変更あり」の表示のために残す）。
      const { aiRunId: _run, aiSummary: _summary, ...rest } = note;
      return replaced(withMarker, index, { ...rest, text, updatedAt: command.at, version: note.version + 1, status: 'open' });
    }
    case 'remove-edit-note': {
      indexOf(doc, command.noteId);
      const next = structuredClone(doc);
      next.editNotes = next.editNotes!.filter(note => note.id !== command.noteId);
      if (!next.editNotes.length) delete next.editNotes;
      if(next.markerNoteIds){
        next.markerNoteIds=next.markerNoteIds.filter(id=>id!==command.noteId);
        if(!next.markerNoteIds.length)delete next.markerNoteIds;
      }
      return setMarkerDetails(next,command.noteId,null);
    }
    case 'set-edit-note-status': return setStatus(doc, command);
  }
}
