import type { z } from 'zod';
import type { EditNoteRequestView } from '../shared/editNotes';
import type { EditNote, SequenceDocument } from '../core/sequence/model';
import type { AiAgentStateRegistry } from './aiAgentState';
import type { AiFocusRegistry } from './aiFocus';
import type { AiRequestLedger } from './aiRequests';
import type { AiToolId } from './aiTools';
import type { CliCommand } from './cli/commands';
import type { InstructionInbox } from './instructionInbox';
import type { EnsureOpts, EnsureResult } from './ptySession';
import type { SequenceService, SequenceSessionState } from './sequence/service';

export const EDIT_NOTES_COMMAND = 'notes read';

export interface AiLaunchContext { editorDir: string; port: number; env: NodeJS.ProcessEnv }
export interface CreateEditNoteRequestInput { projectId: string; sessionId: string; expectedRevision: number; noteIds: string[]; theme: 'light' | 'dark'; tool: AiToolId }
export interface CancelEditNoteRequestInput { projectId: string; requestId: string; sessionId: string; expectedRevision: number }
export interface EditNoteRequestDeps {
  now(): number;
  newId(): string;
  projectDir(projectId: string): string;
  projectRoot(): string;
  sequence: Pick<SequenceService, 'inspect' | 'execute' | 'save'>;
  pty: { state(): 'idle' | 'running' | 'exited'; currentTool(): AiToolId | null; sessionId(): string | null; startedAt(): number | null;
    paste(text: string): { ok: true } | { ok: false; error: string }; write(data: string): void; ensure(opts: EnsureOpts): Promise<EnsureResult> };
  focus: Pick<AiFocusRegistry, 'primary' | 'noteSubmit'>;
  inbox: Pick<InstructionInbox, 'enqueuePasted' | 'markPastedSubmitted' | 'pendingPasted' | 'processingProjectIds' | 'updateStatus'>;
  /** 依頼の台帳。受け箱と同じ番号で依頼を作る（AI はその番号を書き込みの --request に使う。設計 3.1）。 */
  ledger?: Pick<AiRequestLedger, 'create'>;
  agent: Pick<AiAgentStateRegistry, 'knownPhase' | 'current' | 'inputMark'>;
  terminalInput(data: string): void;
  hasDraft(): boolean;
  /** at 以後に AI がエディタを呼んだ（harness-editor コマンドが来た）か。起動の知らせ（hooks）が無い AI の起動の確かめに使う。 */
  aiCalledSince(at: number): boolean;
  toolStatus(tool: AiToolId, ctx: AiLaunchContext): Promise<'ready' | 'missing' | 'login'>;
  schedule(fn: () => void, ms: number): () => void;
}

export interface NotesToolDeps { focus: Pick<AiFocusRegistry, 'primary' | 'request'>; readDocument(projectId: string): SequenceDocument | null }
export interface EditorNotesItem {
  number: number; id: string; text: string; version: number; status: EditNote['status']; frame: number; seconds: number;
  resolution: EditNote['resolution']; fixable: boolean; caption: string | null;
  clip: { id: string; name: string; sourceSeconds: number } | null; aiSummary: string | null;
}
export interface EditorNotesResult {
  requestId: string; requestProjectId: string; primaryProjectId: string | null; sameAsPrimary: boolean; documentId: string;
  notes: EditorNotesItem[]; next: string;
}

export interface EditNoteRequestService {
  create(input: CreateEditNoteRequestInput, context: AiLaunchContext): Promise<{ request: EditNoteRequestView; session: SequenceSessionState }>;
  cancel(input: CancelEditNoteRequestInput): { session: SequenceSessionState };
  view(projectId: string): EditNoteRequestView | null;
  onAgentEvent(): void;
  onTerminalExit(): void;
  cancelForProject(projectId: string): void;
}

export interface EditNotesServerPart {
  createEditNoteRequests(deps: EditNoteRequestDeps): EditNoteRequestService;
  editNoteRequestBodySchema: z.ZodType<{ projectId: string; editNotes: Pick<CreateEditNoteRequestInput, 'sessionId' | 'expectedRevision' | 'noteIds'>;
    focus?: unknown; theme?: 'light' | 'dark'; tool?: AiToolId }>;
  editNoteCancelBodySchema: z.ZodType<CancelEditNoteRequestInput>;
  notesReadCommand: CliCommand;
  videoGuide: string;
}
