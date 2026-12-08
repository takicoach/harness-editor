import { normalizeInstructionId, type InstructionInbox } from './instructionInbox';
import type { AiRequestLedger } from './aiRequests';
import type { InstructionStatus } from '../shared/types';

/** 依頼の結果の報告（harness-editor report）の入力。 */
export interface ReportStatusArgs {
  id: string;
  status: Extract<InstructionStatus, 'done' | 'failed'>;
  reply: string;
}

/**
 * AI からの状態報告を受け箱へ反映し、依頼の台帳の依頼を閉じる（設計 3.1: 報告で依頼は終わり、以後は書けない）。
 * 端末からの依頼（r-…）は受け箱に記録が無いので、台帳だけで閉じる。失敗の報告も「終わった依頼」として閉じる。
 */
export function reportInstructionStatus(
  inbox: InstructionInbox,
  args: ReportStatusArgs,
  requests?: Pick<AiRequestLedger, 'get' | 'close'>,
): { ok: boolean } {
  const id = normalizeInstructionId(args.id);
  const updated = inbox.updateStatus(id, args.status, args.reply);
  const request = requests?.get(id) ?? null;
  const wasOpen = request?.state === 'open';
  if (wasOpen) requests!.close(request.id, 'done');
  return { ok: updated !== null || wasOpen };
}
