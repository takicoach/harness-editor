// 案件の一覧（束 C の O9）の見出しの区分けと、行の右の状態の印を決める純関数。
import type { ProjectSummary } from '../../shared/types';
import { KIND_LABEL, TIMELINE_LOOKBACK_MS, segmentSilent, type TimelineKind, type TimelineSegment } from '../../shared/projectTimeline';
import { resolveStatusView } from '../panels/projectStatusView';

/** 行の右の印。working = 回る印、attention = 確認待ちの点、failed = 赤い点、done = AI の作業が終わった（check。作業の一覧だけ）、null = 出さない。 */
export type ProjectRowIndicator = 'working' | 'attention' | 'failed' | 'done' | null;
export type ProjectGroupId = 'working' | 'attention' | 'recent' | 'done' | 'idle';

export const PROJECT_GROUP_ORDER: readonly ProjectGroupId[] = ['working', 'attention', 'recent', 'done', 'idle'];
export const PROJECT_GROUP_LABEL: Record<ProjectGroupId, string> = {
  working: '作業中', attention: '確認待ち', recent: '最近', done: '書き出し済み', idle: '動きなし',
};

export interface ProjectRowState {
  indicator: ProjectRowIndicator;
  group: ProjectGroupId;
  /** 作業中は今していること（2 行目に出す）、確認待ち・失敗はその理由（印のツールチップ）。 */
  detail?: string;
}

const latestOf = (segments: readonly TimelineSegment[], kind: TimelineKind) =>
  segments.filter(segment => segment.kind === kind && segment.state !== 'cancelled').sort((a, b) => b.start - a.start)[0];

/**
 * 1 件の案件の印と区分け。事実は一覧の要約（`.sme/status.json` の作業中の表示）と、ホームの時間軸と同じ記録（書き出し・文字起こし・AI の作業）。
 * 優先は 作業中 > 失敗 > 確認待ち（判断待ち・結果不明・中断?・止まっている）> 書き出し済み > 最近／動きなし。
 */
export function projectRowState(project: ProjectSummary, segments: readonly TimelineSegment[], now: number): ProjectRowState {
  const view = resolveStatusView(project, now);
  const activity = project.activityLabel !== undefined && project.activityLabel !== '';
  if (activity && view.spinner) return { indicator: 'working', group: 'working', detail: project.activityLabel };
  const running = segments.find(segment => segment.state === 'running' && !segment.waitingFor && !segmentSilent(segment, now));
  if (running) return { indicator: 'working', group: 'working', detail: running.label ?? KIND_LABEL[running.kind] };
  const failed = latestOf(segments, 'export')?.state === 'failed' ? '書き出しが失敗したままです'
    : latestOf(segments, 'transcribe')?.state === 'failed' ? '文字起こしが失敗したままです' : undefined;
  if (failed) return { indicator: 'failed', group: 'attention', detail: failed };
  const waiting = segments.find(segment => segment.state === 'running' && segment.waitingFor)?.waitingFor
    ?? (segments.some(segment => segment.kind === 'ai' && segment.state === 'unknown') ? 'AI の操作の結果を確かめてください'
      : activity ? view.label
      : segments.some(segment => segmentSilent(segment, now)) ? '記録が更新されていません' : undefined);
  if (waiting) return { indicator: 'attention', group: 'attention', detail: waiting };
  if (project.status === 'rendered') return { indicator: null, group: 'done' };
  const last = Math.max(project.lastEditedAt ?? 0, ...segments.map(segment => segment.end ?? segment.start));
  return { indicator: null, group: now - last <= TIMELINE_LOOKBACK_MS ? 'recent' : 'idle' };
}

export interface ProjectGroup {
  id: ProjectGroupId;
  label: string;
  rows: Array<{ project: ProjectSummary; state: ProjectRowState }>;
}

/** 見出しごとにまとめる（空の見出しは出さない）。見出しの中はサーバーの並び（最近の物が上）のまま。 */
export function groupProjectRows(projects: readonly ProjectSummary[], segments: ReadonlyMap<string, readonly TimelineSegment[]>, now: number): ProjectGroup[] {
  const rows = projects.map(project => ({ project, state: projectRowState(project, segments.get(project.id) ?? [], now) }));
  return PROJECT_GROUP_ORDER
    .map(id => ({ id, label: PROJECT_GROUP_LABEL[id], rows: rows.filter(row => row.state.group === id) }))
    .filter(group => group.rows.length > 0);
}

const COLLAPSED_KEY = 'harness.native.projectGroups.collapsed';
/** 畳んだ見出し（記憶する）。読めない・壊れている時は全部開く。 */
export function readCollapsedGroups(): Set<ProjectGroupId> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]');
    return new Set(Array.isArray(value) ? value.filter((id): id is ProjectGroupId => PROJECT_GROUP_ORDER.includes(id as ProjectGroupId)) : []);
  } catch { return new Set(); }
}
export function writeCollapsedGroups(groups: ReadonlySet<ProjectGroupId>): void {
  try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...groups])); } catch { /* 記憶できなくても畳む・開くは効かせる */ }
}
