/** 編集指示（仕上げ）の依頼を AI が読む（harness-editor notes read）。画面で開いている案件は編集中の文書、開いていなければ保存済みの文書を読む。 */
import { z } from 'zod';
import { numberedEditNotes } from '../core/sequence/editNotes';
import { mainTracks } from '../core/sequence/mainTrack';
import { clipEnd, sourceTimeAt } from '../core/sequence/model';
import { enabledClipFilter } from '../core/sequence/clipEnabled';
import { timeNumber } from '../core/sequence/time';

import type { CliCommand, CliContext } from './cli/commands';
import { EDIT_NOTES_COMMAND, type EditorNotesItem, type EditorNotesResult, type NotesToolDeps } from './editNotesServerContract';

const requestIdHelp = '依頼文の「編集指示の依頼 enr-…」の ID';
const schema = z.object({
  requestId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/).describe(requestIdHelp),
  projectId: z.string().min(1).max(256).optional().describe('依頼の案件（harness-editor context --request <番号> の request.projectId）。省略時は最後に依頼された時の画面の案件'),
});

export const notesReadCommand = {
  name: EDIT_NOTES_COMMAND,
  summary: '編集指示の依頼を読む',
  access: 'read',
  options: { requestId: { type: 'string', help: requestIdHelp }, projectId: { type: 'string', help: '案件の ID' } },
  schema,
  run(input: z.infer<typeof schema>, context: CliContext) {
    return editorNotes({ focus: context.focus, readDocument: context.readNotesDocument }, input);
  },
} satisfies CliCommand;

const round3 = (value: number) => Math.round(value * 1000) / 1000;

export function editorNotes(deps: NotesToolDeps, input: { requestId: string; projectId?: string }): EditorNotesResult {
  const projectId = input.projectId ?? deps.focus.request()?.projectId;
  if (!projectId) throw new Error('EDIT_NOTES_PROJECT_REQUIRED: 依頼した時点の案件が分かりません（サーバーの再起動で消えます）。harness-editor context の request.projectId、無ければ screen.projectId（今の主画面の案件）を projectId に指定してください');
  const doc = deps.readDocument(projectId);
  if (!doc) throw new Error('EDITOR_UNAVAILABLE: 案件の編集データを読めません。利用者に案件を開いてもらってください');
  const mainTrackId = mainTracks(doc).videoTrackId, fps = timeNumber(doc.fps);
  // 依頼に属する指示: 依頼中・対応済み、および AI が理由つきで返した open（aiSummary あり）。
  // 取り消し（一言なし）と書き直し（aiSummary が消え version が変わる）は理由つきの open と見分けて一覧から外す。
  const listed = numberedEditNotes(doc).filter(({ note }) => note.aiRequestId === input.requestId
    && (note.status === 'requested' || note.status === 'ai-done' || (note.status === 'open' && !!note.aiSummary)));
  if (!listed.length) throw new Error(`EDIT_NOTES_REQUEST_NOT_FOUND: この案件に依頼 ${input.requestId} の指示がありません（取り消されたか、別の案件です）`);
  const enabled=enabledClipFilter(doc.tracks);
  const notes = listed.map(({ note, number }): EditorNotesItem => {
    const at = (start: number, end: number) => start <= note.frame && note.frame < end;
    const captions = doc.clips.flatMap(clip => clip.content.kind === 'telop' && at(clip.startFrame, clipEnd(clip))
      && enabled(clip) ? [clip.content.data.text] : []).filter(Boolean).slice(0, 3);
    const clip = mainTrackId === undefined ? undefined
      : doc.clips.find(item => item.trackId === mainTrackId && item.content.kind === 'video' && enabled(item) && at(item.startFrame, clipEnd(item)));
    return { number, id: note.id, text: note.text, version: note.version, status: note.status, frame: note.frame, seconds: round3(note.frame / fps),
      resolution: note.resolution, fixable: note.resolution === 'exact', caption: captions.length ? captions.join(' / ') : null,
      clip: clip ? { id: clip.id, name: clip.name, sourceSeconds: round3(timeNumber(sourceTimeAt(clip, note.frame, doc.fps))) } : null,
      aiSummary: note.aiSummary ?? null };
  });
  const primary = deps.focus.primary()?.screen?.projectId ?? null;
  return { requestId: input.requestId, requestProjectId: projectId, primaryProjectId: primary, sameAsPrimary: primary === projectId, documentId: doc.id, notes,
    next: notes.some(note => note.status === 'requested')
      ? 'status が requested の指示だけを number の大きい順に扱う。fixable が true なら直し、その編集と同じ harness-editor video apply の commands の最後に set-edit-note-status（noteId・requestId・version はこの値、status: ai-done、summary に一言）を入れる。fixable が false なら直さず、set-edit-note-status（status: open、summary に理由）で返す。ai-done・open の指示は返し済みなので触らない。1 件ごとに harness-editor notes read を読み直す。'
      : 'この依頼の指示はすべて返しました。harness-editor report で結果を返してください。' };
}
