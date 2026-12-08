/**
 * 作業の一覧（束 D1・O15）: 依頼の台帳を 1 案件 1 行に縮める純粋な関数。新しい物を探さず、今ある事実だけを使う
 * （台帳の状態・止めた記録・入った実行、受け箱の依頼文と AI の一言、送信のフックが知らせる AI の様子）。
 * 端末は 1 本なので AI の様子（確認待ち）はサーバー全体で 1 つ。それを開いている依頼の行に映す。
 */
import { AI_MODE_LABEL } from '../shared/aiFocus';
import type { AiWorkItem, AiWorkList } from '../shared/aiWork';
import type { AiToolId } from '../shared/aiToolId';
import type { InstructionRecord } from '../shared/types';
import type { AiAgentPhase } from './aiAgentState';
import type { AiRequest } from './aiRequests';

const DETAIL_MAX = 80;
/** 依頼文・一言の 1 行目を、2 行目に収まる長さで。 */
function firstLine(text: string | null | undefined): string | null {
  const line = text?.split('\n').map(part => part.trim()).find(Boolean);
  if (!line) return null;
  return line.length > DETAIL_MAX ? `${line.slice(0, DETAIL_MAX - 1)}…` : line;
}

function itemOf(request: AiRequest, record: InstructionRecord | undefined, phase: AiAgentPhase | null): AiWorkItem | null {
  const base = { projectId: request.projectId, projectName: request.projectName, mode: request.mode, requestId: request.id, runs: request.runs.length };
  // 止めた記録は、止めた後に依頼が閉じても残す（利用者が見るまで確認待ち）。
  if (request.blocked) return { ...base, state: 'review', detail: `別の案件（${request.blocked.targetProjectId}）への書き込みを止めました`, updatedAt: request.blocked.at };
  if (request.state === 'open') {
    const updatedAt = request.lastWriteAt ?? request.createdAt;
    if (phase === 'permission') return { ...base, state: 'review', detail: 'AI が確認を待っています', updatedAt };
    return { ...base, state: 'working', detail: firstLine(record?.text) ?? `${AI_MODE_LABEL[request.mode]}の依頼を進めています`, updatedAt };
  }
  const closedAt = request.closedAt ?? request.createdAt;
  if (request.state === 'done') return { ...base, state: 'done', detail: firstLine(record?.reply) ?? `${AI_MODE_LABEL[request.mode]}の依頼が終わりました`, updatedAt: closedAt };
  // 取り消し（端末の起動し直し・利用者の取り消し）。何も入れていなければ出さない。入れていたら途中の編集を確かめてもらう。
  return request.runs.length ? { ...base, state: 'review', detail: 'AI が途中で止まりました。入った編集を確かめてください', updatedAt: closedAt } : null;
}

export function aiWorkList(input: { requests: readonly AiRequest[]; recordOf(id: string, projectId: string): InstructionRecord | undefined; phase: AiAgentPhase | null; tool: AiToolId | null }): AiWorkList {
  const rows = new Map<string, AiWorkItem>();
  // requests は新しい順。案件ごとに作業中の依頼を優先し、無ければ一番新しい依頼 1 件。
  for (const request of input.requests) {
    const item = itemOf(request, input.recordOf(request.id, request.projectId), input.phase);
    if (!item) continue;
    const seen = rows.get(item.projectId);
    if (!seen || (seen.state !== 'working' && item.state === 'working')) rows.set(item.projectId, item);
  }
  return { tool: input.tool, items: [...rows.values()] };
}
