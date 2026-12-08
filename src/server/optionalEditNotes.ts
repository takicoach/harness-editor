import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { SequenceDocument } from '../core/sequence/model';
import { aiAgentState } from './aiAgentState';
import { buttonDelivery } from './aiDelivery';
import { aiFocus } from './aiFocus';
import { aiLoginState } from './aiLogin';
import { aiRequests } from './aiRequests';
import { handleTerminalInput, hasTerminalDraft } from './aiTerminalInput';
import { findTool } from './aiToolBin';
import { AI_TOOLS } from './aiTools';
import { cliLastSeen } from './cli/seen';
import { EDIT_NOTES_COMMAND, type AiLaunchContext, type CancelEditNoteRequestInput, type CreateEditNoteRequestInput, type EditNotesServerPart, type EditNoteRequestService } from './editNotesServerContract';
import { instructionInbox } from './instructionInbox';
import { packagedFile, partFailure, partHasFunctions, startPart } from './startupPart';
import { getProjectRoot, resolveProjectDir } from './projectRoot';
import { ptySessions } from './ptySession';
import { sequenceService } from './sequence/service';
import { SequenceStore } from './sequence/store';

function notesFile() {
  try { return fileURLToPath(new URL('./editNotesServerPart.ts', import.meta.url)); }
  catch { return undefined; }
}

function hasNotesOptions(options: unknown): boolean {
  if (!options || typeof options !== 'object' || Array.isArray(options)) return false;
  const names = Object.keys(options);
  return names.includes('requestId') && names.includes('projectId')
    && Object.values(options as Record<string, unknown>).every(option =>
      !!option && typeof option === 'object' && 'type' in option && option.type === 'string'
      && 'help' in option && typeof option.help === 'string' && option.help.trim().length > 0);
}

const part = await startPart<EditNotesServerPart>(packagedFile(notesFile()), module =>
  partHasFunctions(module, 'createEditNoteRequests') &&
  partHasFunctions(module.notesReadCommand, 'run') && module.notesReadCommand.name === EDIT_NOTES_COMMAND &&
  module.notesReadCommand.access === 'read' && hasNotesOptions(module.notesReadCommand.options) &&
  partHasFunctions(module.notesReadCommand.schema, 'safeParse') &&
  typeof module.videoGuide === 'string' && module.videoGuide.length > 0 &&
  partHasFunctions(module.editNoteRequestBodySchema, 'safeParse') && partHasFunctions(module.editNoteCancelBodySchema, 'safeParse'));
export const EDIT_NOTES_UNAVAILABLE = 'EDIT_NOTES_UNAVAILABLE';
export const availableEditNotesPart = part.state === 'ready' ? part.module : undefined;
export const editNotesAvailable = () => availableEditNotesPart !== undefined;
export function loadEditNotesPart(): EditNotesServerPart {
  if (part.state !== 'ready') throw partFailure(part, 'この版では編集指示は使えません', EDIT_NOTES_UNAVAILABLE);
  return part.module;
}

let service: EditNoteRequestService | undefined;
function getNotesService() {
  if (service) return service;
  const notes = loadEditNotesPart();
  // Use the calling server's live sessions even if Vite bundled its config separately.
  return service = notes.createEditNoteRequests({
    now: Date.now,
    newId: () => `enr-${randomUUID()}`,
    projectDir: projectId => resolveProjectDir(getProjectRoot(), projectId),
    projectRoot: getProjectRoot,
    sequence: sequenceService,
    pty: ptySessions,
    focus: aiFocus,
    inbox: instructionInbox,
    agent: aiAgentState,
    ledger: aiRequests,
    terminalInput: data => handleTerminalInput(data),
    // 画面のボタンの依頼を貼ってから Enter までの間（aiDelivery.ts）も書きかけとして扱い、その間に入力欄へ貼らない（2 つの文が混ざって送られるため）。
    hasDraft: () => hasTerminalDraft(aiFocus) || buttonDelivery.busy(),
    aiCalledSince: at => { const seen = cliLastSeen(); return seen !== null && seen >= at; },
    toolStatus: async (tool, ctx) => {
      if (!await findTool(AI_TOOLS[tool], { editorDir: ctx.editorDir })) return 'missing';
      return await aiLoginState(tool, { editorDir: ctx.editorDir, env: ctx.env }) === 'missing' ? 'login' : 'ready';
    },
    schedule: (fn, ms) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); },
  });
}
export const editNoteRequests = {
  create(input: CreateEditNoteRequestInput, context: AiLaunchContext) { return getNotesService().create(input, context); },
  view(projectId: string) { return getNotesService().view(projectId); },
  cancel(input: CancelEditNoteRequestInput) { return getNotesService().cancel(input); },
  onAgentEvent() { service?.onAgentEvent(); },
  onTerminalExit() { service?.onTerminalExit(); },
  cancelForProject(projectId: string) { service?.cancelForProject(projectId); },
};

/** 画面で開いている案件は編集中の文書、開いていなければ保存済みの文書を読む。 */
export function readEditNotesDocument(projectId: string): SequenceDocument | null {
  let directory: string;
  try { directory = resolveProjectDir(getProjectRoot(), projectId); } catch { return null; }
  try { return sequenceService.inspect(directory, '', true).document; } catch { /* 開いていない案件は保存済みを読む */ }
  try { return new SequenceStore(directory).load()?.document ?? null; } catch { return null; }
}


const noteCommands: ReadonlySet<string> = new Set(['add-edit-note','update-edit-note','remove-edit-note','set-edit-note-status']);
/** 画面の口で部品が要る命令。状態は編集指示だけが使う。 */
const instructionCommands: ReadonlySet<string> = new Set(['set-edit-note-status']);
/** marker を持たない add-edit-note はただの編集指示（画面のマーカーは必ず marker を付けて送る）。 */
const isInstructionNote = (command: unknown): boolean => !!command && typeof command === 'object' && 'type' in command
  && command.type === 'add-edit-note' && !('marker' in command && !!command.marker && typeof command.marker === 'object');

/** The document format still carries notes. Only explicit mutations require the optional editing part. */
export function changesEditNotes(command: unknown, types: ReadonlySet<string> = noteCommands): boolean {
  const pending = [command];
  while (pending.length) {
    const current = pending.pop();
    if (!current || typeof current !== 'object' || !('type' in current) || typeof current.type !== 'string') continue;
    if (types.has(current.type) || (types === instructionCommands && isInstructionNote(current))) return true;
    if (current.type === 'batch' && 'commands' in current && Array.isArray(current.commands))
      for (const item of current.commands) pending.push(item);
  }
  return false;
}

/** CLI・AI の口。メモ（マーカーを含む）を変える命令は、編集指示の部品が無い版では断る。 */
export function requireEditNotesFor(commands: readonly unknown[]): void {
  if (commands.some(command => changesEditNotes(command))) loadEditNotesPart();
}

/**
 * 画面の命令の口（/command）。マーカーの印（marker 付きで付ける・名前を変える・消す）は部品が無くても通す（持ち主の決定: 印だけ無料・2026-11-29）。
 * marker の無いメモ（編集指示）を付ける・状態を変える命令と、印でないメモの名前を変える・消す命令は部品を求める。
 */
export function requireEditNotesForScreen(commands: readonly unknown[], markerNoteIds: () => readonly string[] = () => []): void {
  if (commands.some(command => changesEditNotes(command, instructionCommands))) loadEditNotesPart();
  if (editNotesAvailable()) return;
  // 名前を変える・消すは、対象が印（文書の markerNoteIds）の時だけ。有料版で作った編集指示を OSS の画面から書き換えさせない。
  let markers: ReadonlySet<string> | undefined;
  const pending = [...commands];
  while (pending.length) {
    const current = pending.pop() as { type?: unknown; noteId?: unknown; commands?: unknown } | null;
    if (!current || typeof current !== 'object') continue;
    if (current.type === 'batch' && Array.isArray(current.commands)) { pending.push(...current.commands); continue; }
    if (current.type !== 'update-edit-note' && current.type !== 'remove-edit-note') continue;
    markers ??= new Set(markerNoteIds());
    if (typeof current.noteId !== 'string' || !markers.has(current.noteId)) loadEditNotesPart();
  }
}
