/** AI からのサムネの編集の入力の決まり・失敗の形（harness-editor の thumbnail の命令が使う）。依頼のモードの照合は依頼の台帳（aiRequests.ts）が行う。 */
import { z } from 'zod';
import { THUMBNAIL_AI_CUTOUTS, THUMBNAIL_AI_KINDS, THUMBNAIL_AI_MAX_FRAMES_PER_CALL } from '../../shared/thumbnailAi';
import { ThumbnailAgentError } from './agent';

/** サムネの画面で使う命令（harness-editor context の tools に入る）。 */
export const THUMBNAIL_TOOLS = ['harness-editor thumbnail begin', 'harness-editor thumbnail read', 'harness-editor thumbnail research', 'harness-editor thumbnail research-save',
  'harness-editor thumbnail frames', 'harness-editor thumbnail cutout', 'harness-editor thumbnail preview', 'harness-editor thumbnail apply', 'harness-editor thumbnail runs'] as const;
const id = z.string().min(1).max(256), request = { projectId: id, requestId: id };
export const THUMBNAIL_TOOL_INPUT_SCHEMAS = {
  begin: z.object({ projectId: id, kind: z.enum(THUMBNAIL_AI_KINDS), pageId: id.optional(), replacePageId: id.optional(), cutout: z.enum(THUMBNAIL_AI_CUTOUTS).optional(), note: z.string().max(100).optional() }),
  read: z.object({ ...request, transcriptOffset: z.number().int().nonnegative().optional(), transcriptLimit: z.number().int().min(1).max(300).optional() }),
  research: z.object(request),
  researchSave: z.object({ ...request, theme: z.string().min(1).max(40), analysis: z.string().min(1).max(20_000) }),
  frames: z.object({ ...request, assetId: id, streamIndex: z.number().int().nonnegative().optional(),
    seconds: z.array(z.number().nonnegative()).min(1).max(THUMBNAIL_AI_MAX_FRAMES_PER_CALL).optional(),
    range: z.object({ start: z.number().nonnegative(), end: z.number().nonnegative(), count: z.number().int().min(1).max(THUMBNAIL_AI_MAX_FRAMES_PER_CALL) }).optional() }),
  cutout: z.object({ ...request, frameId: id.optional(), assetId: id.optional(), streamIndex: z.number().int().nonnegative().optional(), seconds: z.number().nonnegative().optional() }),
  preview: z.object({ ...request, ops: z.array(z.unknown()) }),
  apply: z.object({ ...request, operationId: id, baseRevision: z.number().int().nonnegative(), ops: z.array(z.unknown()) }),
  runs: z.object(request),
} as const;
export function thumbnailToolError(error: unknown): { code: string; message: string; recovery: string } {
  if (error instanceof ThumbnailAgentError) return { code: error.code, message: error.message, recovery: error.recovery };
  return { code: 'FAILED', message: error instanceof Error ? error.message : String(error), recovery: 'harness-editor thumbnail read で今の状態を確かめてから、もう一度試してください' };
}
