import { thumbnailAiButtonSchema, thumbnailAiRequestText, thumbnailAiStatus, THUMBNAIL_AI_STATUS_LABEL, type ThumbnailAiLatest } from '../../shared/thumbnailAi';
import { withRequestNumber } from '../../shared/agentPrompts';
import type { InstructionInbox } from '../instructionInbox';
import type { AiScreen } from '../../shared/aiFocus';
import { instructionStateView } from '../../shared/instructionDelivery';
import { requestTargetOf } from '../aiRequests';
import type { ButtonDeliveryEntry } from '../aiDelivery';
import { ThumbnailAgentError, type ThumbnailAgent } from './agent';

export interface ThumbnailAiApiDeps {
  agent: ThumbnailAgent; inbox: Pick<InstructionInbox, 'enqueuePasted' | 'updateStatus' | 'list'>;
  running(): boolean; projectDir(projectId: string): string;
  /**
   * 受け箱に「待っている」で作った依頼を、届け方（aiDelivery.ts の buttonDelivery）へ渡す。届けてよい時だけ貼って送信まで行い、
   * 届ける時に同じ番号で依頼の台帳にも作る（AI はその番号を --request に使う）。
   */
  deliver(entry: ButtonDeliveryEntry): void;
  /** 今の主画面（案件の名前を貼る文の頭に入れるため）。 */
  screen?(): AiScreen | null;
}
export function thumbnailAiLatest(projectId: string, deps: ThumbnailAiApiDeps): ThumbnailAiLatest {
  const request = deps.agent.latest(projectId) ?? null, cutout = deps.agent.cutoutState();
  if (!request) return { request: null, status: null, label: null, message: null, cutout };
  const inbox = request.route === 'button' ? deps.inbox.list(projectId).find(record => record.id === request.requestId) ?? null : null;
  const { status, message } = thumbnailAiStatus(request, inbox);
  // 届ける前（待っている・入力欄に入れた）は、依頼の届け方の状態と理由を出す（設計 3.3。動画・スライドの依頼と同じ文言）。
  if (status === 'pending' && inbox) {
    const view = instructionStateView(inbox);
    return { request, status, label: view.label, message: view.message, cutout, canForce: view.canForce };
  }
  return { request, status, label: THUMBNAIL_AI_STATUS_LABEL[status], message, cutout };
}
/** 画面の「AI に頼む」。依頼の記録を先に確かめてから受け箱に「待っている」で積み、届け方へ渡す（届けてよい時だけ貼って送信まで）。 */
export function createThumbnailAiButtonRequest(body: unknown, deps: ThumbnailAiApiDeps): { status: number; body: unknown } {
  const parsed = thumbnailAiButtonSchema.safeParse(body);
  if (!parsed.success) return { status: 400, body: { error: '依頼の形が正しくありません', code: 'INVALID_INPUT' } };
  const input = parsed.data;
  if (!deps.running()) return { status: 409, body: { error: 'AI が起動していません。AI タブを開いてから、もう一度押してください', code: 'AI_NOT_RUNNING' } };
  let draft: ReturnType<ThumbnailAgent['draft']>;
  try { draft = deps.agent.draft({ projectId: input.projectId, kind: input.kind, pageId: input.pageId, cutout: input.cutout, note: input.note, route: 'button' }); }
  catch (error) {
    if (error instanceof ThumbnailAgentError) return { status: error.code === 'NOT_FOUND' ? 404 : error.code === 'INVALID_INPUT' ? 400 : 409, body: { error: error.message, code: error.code } };
    throw error;
  }
  const text = thumbnailAiRequestText({ kind: input.kind, targetName: draft.targetPageName, cutout: input.cutout, note: input.note });
  const { record, created } = deps.inbox.enqueuePasted({ requestId: input.requestId, requestCreatedAt: input.requestCreatedAt, projectId: input.projectId,
    projectDir: deps.projectDir(input.projectId), text, context: { frame: 0, timeSec: 0, selection: null } }, { waiting: true });
  // 新しい受け箱の依頼は必ず今の内容で記録を作り直す（受け箱の番号 inst-N は受け箱を作り直すと 1 に戻り、案件側の古い記録と同じ番号になりうる。put は同じ番号を置き換える）。
  // 再送（created=false）は、記録が無い（記録の前に止まった）時だけ作る。
  if (created || !deps.agent.find(input.projectId, record.id)) deps.agent.store(input.projectId, { requestId: record.id, ...draft });
  if (created) {
    const target = requestTargetOf(deps.screen?.() ?? null, input.projectId, 'thumbnail', true);
    deps.deliver({ recordId: record.id, text: withRequestNumber(record.text, record.id, target), target });
    // 届けようとして台帳に作れなかった・入力欄に入れられなかった時は、記録が失敗になっている（理由は記録の返答）。
    if (record.status === 'failed') return { status: 409, body: { error: record.reply ?? 'AI が起動していません。AI タブを開いてから、もう一度押してください', code: 'AI_NOT_RUNNING' } };
  }
  return { status: 200, body: thumbnailAiLatest(input.projectId, deps) };
}
