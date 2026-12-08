import type { ComponentType, ReactNode } from 'react';
import type { NumberedEditNote } from '../../core/sequence/editNotes';
import type { EditNote, SequenceDocument } from '../../core/sequence/model';
import type { AiFocusBeat } from '../../shared/aiFocus';
import type { AiToolId } from '../../shared/aiToolId';
import type { EditNoteDeliveryAction, EditNoteRequestView } from '../../shared/editNotes';
import type { NativeSession } from './api';
import type { FinishDisplayPoint } from './finishDisplayMap';

// The keymap and settings only need the file's presence here.
export const editNotesUiInstalled = Object.keys(import.meta.glob('./editNotesWorkspacePart.ts')).length > 0;

export type EditNoteInsertPoint = { ok: true; frame: number } | { ok: false; reason: string };
/** 開いている入力欄。key は開くたびに変わる（声の入力先の固定に使う）。 */
export interface EditNoteDraft { key: number; frame: number }
export type DraftCommitResult = 'moved' | 'committed' | 'wait' | 'failed';

export interface NativeEditNotesPanelProps {
  projectId: string;
  document: SequenceDocument;
  /** 今の再生位置に指示を足せるか（カットした部分では足せない）。 */
  insert: EditNoteInsertPoint;
  draft: EditNoteDraft | null;
  /** 入力欄を開く（再生中なら止める）。開けなければ null。 */
  onOpenDraft(): Promise<EditNoteDraft | null>;
  onCloseDraft(): void;
  /** 今の入力欄を Enter と同じ処理で確定する口を作業画面へ渡す（次の入力欄へ進む前に書きかけを確定するため）。外す時は null。 */
  registerCommit?(commit: (() => Promise<DraftCommitResult>) | null): void;
  /** 書いている文（入力欄が閉じていれば空）。タイムラインの指示の一覧で、書きかけの吹き出しにそのまま出す。 */
  onDraftText?(text: string): void;
  selectedId: string | null;
  onPick(id: string): void;
  onAdd(frame: number, text: string): Promise<boolean>;
  onUpdate(id: string, text: string): Promise<boolean>;
  onRemove(id: string): Promise<boolean>;
  onStatus(id: string, status: 'open' | 'confirmed'): Promise<boolean>;
  request: EditNoteRequestView | null;
  onRequest(): void;
  onCancelRequest(requestId: string): void;
  busy: boolean;
  /** 依頼の状態の最初の応答を待っている間。待つ間は「依頼が止まっています」を出さない。 */
  loading?: boolean;
  /** 有料版の案内を出してよいか（無料版・起動中にまだ出していない・チュートリアル中でない）を 1 回だけ聞く口。取れた時だけ下端に閉じられる 1 行を出す。 */
  claimOffer?(): boolean;
  /** 設定の「声で入力」がオンの時だけ声のボタンを出す。 */
  voiceEnabled: boolean;
  /** 指示タブが見えている間だけ true（隠れたら声のボタンを外して録音を捨てる）。省略は見えている扱い。 */
  active?: boolean;
  onVoiceError(message: string): void;
}

/** 指示の帯の高さ（「カットした部分」の行と同じ 34px。タイムラインの行の高さの計算に足す）。 */
export const EDIT_NOTES_LANE_HEIGHT = 34;
export interface DraftMarker { frame: number; number: number; text?: string; onFocus(): void }
export interface NotePlacement { notes: readonly NumberedEditNote[]; draft?: DraftMarker | null; displayFrame(frame: number): number; pixels: number; offset: number }

type SelectableNotes = NotePlacement & { selectedId: string | null; disabled: boolean; onPick(id: string): void };
export interface EditNotesLanePart {
  Lane: ComponentType<SelectableNotes & { onToggle?(): void }>;
  Board: ComponentType<SelectableNotes & { onToggle(): void; minHeight: number }>;
  Lines: ComponentType<NotePlacement & { top: number }>;
}
export interface EditNotesRequestBody { projectId: string; sessionId: string; expectedRevision: number; noteIds: string[]; focus: AiFocusBeat; theme: 'light' | 'dark'; tool: AiToolId }
export interface EditNotesRequestResult { action: EditNoteDeliveryAction; request: EditNoteRequestView | null; session: NativeSession | null }
export interface EditNoteRequestState {
  view: EditNoteRequestView | null;
  set(view: EditNoteRequestView | null): void;
  refresh(): Promise<void>;
  loaded: boolean;
}
export interface EditNotesWorkspacePart {
  Panel: ComponentType<NativeEditNotesPanelProps>;
  host(hidden: boolean, content: ReactNode): ReactNode;
  status(progress: { total: number; done: number }): ReactNode;
  insert(input: { mode: string; inclusive: boolean; inclusivePoint: FinishDisplayPoint | null; cutSourceActive: boolean; frame: number; sequenceEndFrame: number }): EditNoteInsertPoint;
  numbered(doc: Pick<SequenceDocument, 'editNotes'>, draftFrame: number | null): { notes: NumberedEditNote[]; draft: { frame: number; number: number } | null };
  openIds(doc: Pick<SequenceDocument, 'editNotes'>): string[];
  requested(doc: Pick<SequenceDocument, 'editNotes'>): EditNote[];
  progress(doc: Pick<SequenceDocument, 'editNotes'> | undefined, view: EditNoteRequestView | null): { total: number; done: number } | null;
  request(body: EditNotesRequestBody): Promise<EditNotesRequestResult>;
  cancel(body: { projectId: string; requestId: string; sessionId: string; expectedRevision: number }): Promise<{ session: NativeSession }>;
  error(error: unknown, cancelling: boolean): string;
  shouldOpenAi(error: unknown): boolean;
  draftWait: string;
  draftFailed: string;
  savedTool(): AiToolId;
  singleFlight(): (work: () => Promise<void>) => Promise<void>;
  useShareInFlight<T>(work: () => Promise<T>): () => Promise<T>;
  useRequest(projectId: string, active: boolean): EditNoteRequestState;
}
