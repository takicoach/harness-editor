import {z} from 'zod';

const name = z.string().trim().min(1).max(256);
export const placementWorkId = name;
export const placementNoticeId = name;
export const PLACEMENT_NOTICE_LEASE_MS = 15_000;
export const editorProjectKey = z.string().min(1).max(256).refine(value=>value.trim().length>0);
export const placementStages = z.array(z.object({name,total:z.number().int().positive().max(Math.floor(Number.MAX_SAFE_INTEGER / 100))}).strict())
  .min(1).max(100).refine(stages=>new Set(stages.map(stage=>stage.name)).size===stages.length,'工程名が重複しています');
export const placementReference = z.object({id:placementWorkId,stage:name}).strict();
export const placementDeclaration = z.object({projectId:editorProjectKey,id:placementWorkId,stages:placementStages}).strict();
export const placementRecord = placementDeclaration.extend({
  startedAt:z.number(), dismissed:z.literal(true).optional(), completedAt:z.number().optional(),
  noticeId:placementNoticeId.optional(),
  noticeClaim:z.object({id:placementNoticeId,expiresAt:z.number()}).optional(),
  closed:z.object({status:z.enum(['stopped','failed']),at:z.number(),reason:z.string()}).optional(),
});
export type PlacementStages = z.infer<typeof placementStages>;
export interface PlacementProgress {
  projectId:string; id:string; status:'running'|'stopped'|'failed'|'complete';
  stages:Array<{name:string;total:number;done:number}>; done:number; stage:string;
  startedAt:number; elapsedMs:number; canUndoGrouped:boolean; reason?:string;
}

export type PlacementNotice = Pick<PlacementProgress,'projectId'|'id'|'done'>;
