/** AI からのスライドの編集の入力の決まりと失敗の形（harness-editor の slides の命令が使う）。 */
import { z } from 'zod';
import { SlidesAgentError } from './agent';

const id = z.string().min(1).max(256);
const target = { projectId: id, documentId: id, sessionId: id, expectedRevision: z.number().int().nonnegative() };
export const SLIDES_TOOL_INPUT_SCHEMAS = {
  read: z.object({ projectId: id.optional(), offset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(200).optional() }),
  validate: z.object({ ...target, kind: z.enum(['outline', 'pages']), regenerate: z.boolean().optional(), payload: z.unknown() }),
  applyOutline: z.object({ ...target, operationId: id, model: z.string().max(80).optional(), payload: z.unknown() }),
  applyPages: z.object({ ...target, operationId: id, runId: id, regenerate: z.boolean().optional(), model: z.string().max(80).optional(), payload: z.unknown() }),
  runs: z.object({ projectId: id, operationId: id.optional(), runId: id.optional(), offset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(100).optional() }),
  cancel: z.object({ ...target, operationId: id, runId: id }),
} as const;
export function slidesToolError(error: unknown): { code: string; message: string; recovery: string } {
  if (error instanceof SlidesAgentError) return { code: error.code, message: error.message, recovery: error.recovery };
  return { code: 'FAILED', message: error instanceof Error ? error.message : String(error), recovery: 'harness-editor slides read で今の状態を確かめてから、もう一度試してください' };
}
