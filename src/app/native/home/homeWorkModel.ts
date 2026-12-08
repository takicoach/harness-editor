/**
 * ホームの縦タブ「作業」（束 D1・O15）の中身を決める純関数。事実は 3 つだけ:
 * 依頼の台帳を案件ごとに縮めた物（GET /api/ai/work）、案件の一覧（行の名前・表紙）、作業板（/api/editor/board の人の確認・結果不明）。
 * 行は案件の一覧と同じ ProjectRow（印: 作業中＝回る印、確認待ち＝点、終わった＝check）。
 */
import type { AiWorkList } from '../../../shared/aiWork';
import type { EditorProjectBoardItem } from '../../../shared/editorBoard';
import type { ProjectSummary } from '../../../shared/types';
import type { ProjectGroup, ProjectRowState } from '../projectRows';

type WorkGroupId = 'working' | 'attention' | 'done';
const ORDER: readonly WorkGroupId[] = ['working', 'attention', 'done'];
const LABEL: Record<WorkGroupId, string> = { working: '作業中', attention: '確認待ち', done: '終わった' };

/** 終わった依頼でも、作業板で人の確認が残っている・結果不明なら確認待ちにする（AI の一言より、確かめる事を先に見せる）。 */
function boardReview(item: EditorProjectBoardItem | undefined): string | null {
  if (item?.operation?.phase === 'unknown' && !item.operation.reconciled) return 'AI の操作の結果を確かめてください';
  if (item?.humanReview === 'pending' || item?.humanReview === 'partial') return 'AI の編集の確認を待っています';
  return null;
}

export function workGroups(work: AiWorkList | null, projects: readonly ProjectSummary[], board: Readonly<Record<string, EditorProjectBoardItem>>): ProjectGroup[] {
  const byId = new Map(projects.map(project => [project.id, project]));
  const rows: Array<{ project: ProjectSummary; state: ProjectRowState }> = [];
  for (const item of work?.items ?? []) {
    const project = byId.get(item.projectId);
    if (!project) continue; // 消した案件は開けないので出さない
    const review = item.state === 'done' ? boardReview(board[item.projectId]) : null;
    const state: ProjectRowState = item.state === 'working' ? { indicator: 'working', group: 'working', detail: item.detail }
      : item.state === 'review' || review ? { indicator: 'attention', group: 'attention', detail: review ?? item.detail }
        : { indicator: 'done', group: 'done', detail: item.detail };
    rows.push({ project, state });
  }
  return ORDER.map(id => ({ id, label: LABEL[id], rows: rows.filter(row => row.state.group === id) })).filter(group => group.rows.length > 0);
}

/** 一覧の中で一番新しい時刻（作業の画面を開いた時に「ここまで見た」として残す）。 */
export function latestWorkAt(work: AiWorkList | null): number {
  return Math.max(0, ...(work?.items ?? []).map(item => item.updatedAt));
}
/** ベルの点: 最後に作業の画面を開いた後に終わった依頼がある。 */
export function hasUnseenWork(work: AiWorkList | null, seenAt: number): boolean {
  return (work?.items ?? []).some(item => item.state === 'done' && item.updatedAt > seenAt);
}

const SEEN_KEY = 'harness.home.work.seenAt';
export function readWorkSeenAt(): number {
  try { const value = Number(localStorage.getItem(SEEN_KEY) ?? 0); return Number.isFinite(value) ? value : 0; } catch { return 0; }
}
export function writeWorkSeenAt(at: number): void {
  try { localStorage.setItem(SEEN_KEY, String(at)); } catch { /* 記憶できなくても、この画面の間は点を消す */ }
}
