import { NativeEditNotesPanel, notePanelHost, notePanelStatus } from './NativeEditNotesPanel';
import type { EditNotesWorkspacePart } from './editNotesUi';
import { editNoteInsertPoint, editNoteProgress, numberedEditNotesWithDraft, openEditNoteIds, requestedNotes, DRAFT_COMMIT_FAILED_REASON, DRAFT_WAIT_REASON } from './editNotesView';
import { cancelEditNoteRequest, EditNotesApiError, notesErrorMessage, NOTES_CANCEL_FAILED_MESSAGE, NOTES_FAILED_MESSAGE,
  requestEditNotes, savedAiTool, singleFlight, useShareInFlight, useEditNoteRequest } from './editNotesApi';

export default {
  Panel: NativeEditNotesPanel,
  host: notePanelHost,
  status: notePanelStatus,
  insert: editNoteInsertPoint,
  numbered: numberedEditNotesWithDraft,
  openIds: openEditNoteIds,
  requested: requestedNotes,
  progress: editNoteProgress,
  request: requestEditNotes,
  cancel: cancelEditNoteRequest,
  error: (error, cancelling) => notesErrorMessage(error, cancelling ? NOTES_CANCEL_FAILED_MESSAGE : NOTES_FAILED_MESSAGE),
  shouldOpenAi: error => error instanceof EditNotesApiError && (error.code === 'AI_NOT_INSTALLED' || error.code === 'AI_LOGIN_REQUIRED'),
  draftWait: DRAFT_WAIT_REASON,
  draftFailed: DRAFT_COMMIT_FAILED_REASON,
  savedTool: savedAiTool,
  singleFlight,
  useShareInFlight,
  useRequest: useEditNoteRequest,
} satisfies EditNotesWorkspacePart;
