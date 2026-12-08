/** AI からの動画の編集の入力の決まり（harness-editor の video・projects・preferences の命令が使う）。 */
import { z } from 'zod';
import { editorChangeSetSchema } from '../shared/editorCommands';
import { MAX_IMPORT_BATCH_ITEMS } from '../shared/importBatches';

const id = z.string().min(1).max(256);
const pagination = { offset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(100).optional() };
const activityPagination = {
  offset: z.number().int().nonnegative().optional()
    .describe('初回は省略または0。続きは直前の応答にある正のnextOffsetを指定し、nullなら終端'),
  limit: z.number().int().min(1).max(100).optional().describe('1回に返す件数。省略時20、最大100'),
};
export const EDITOR_TOOL_INPUT_SCHEMAS = {
  projects: z.object(pagination),
  preferences: z.object({ projectId: id, ruleId: id.optional(), version: z.number().int().positive().optional(), ...pagination }),
  read: z.object({ sessionId: id.optional(), offset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(100).optional(),
    section:z.enum(['clips','assets','tracks','cuts','transcripts']).optional(),revision:id.optional() }),
  validate: z.object({ sessionId: id, request: editorChangeSetSchema }),
  apply: z.object({ sessionId: id, request: editorChangeSetSchema }),
  runs: z.object({ runId: id.optional(), projectId: id.optional(), ...activityPagination }),
  cancel: z.object({ runId: id }),
  import: z.object({ sessionId: id, projectId: id, operationId: id, paths: z.array(z.string().min(1).max(4096)).min(1).max(MAX_IMPORT_BATCH_ITEMS),
    placement: z.literal('append-main'), mode: z.enum(['link', 'copy']).optional() }),
  importRuns: z.object({ projectId: id, batchId: id.optional(),
    cursor: z.string().min(1).max(128).optional().describe('初回は省略。続きは直前の応答のnextCursorをそのまま指定し、nullなら終端'),
    limit: z.number().int().min(1).max(100).optional().describe('1回に返す件数。省略時20、最大100') }),
  importCancel: z.object({ projectId: id, batchId: id }),
} as const;
