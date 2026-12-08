// src/app/native/ProjectRow.tsx
import { useId, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from '../Icon';
import { ProjectCover } from '../panels/projectCover';
import { FolderThumb, ORIENTATION_LABEL } from '../panels/FolderBrowser';
import { formatRelativeTime } from '../panels/projectStatusView';
import type { ProjectSummary } from '../../shared/types';
import type { ProjectGroup, ProjectGroupId, ProjectRowState } from './projectRows';

const INDICATOR_LABEL = { working: 'AI が作業中', attention: '確認待ち', failed: '失敗', done: '終わった' } as const;

/**
 * 案件の一覧の 1 行（束 C の O9。Orca の worktree の行の寸法）: サムネ 48×28・名前・2 行目（作業中は AI が今していること、ほかは「横 · 6:18 · 11/18」）・右に状態の印。
 * 監査と既存の CSS が使う fb-item / fb-thumb / fb-item-name / fb-item-meta の名前は残す。
 */
export function ProjectRow({ project: p, state, active, disabled, now, onPick, activity, aiName }: {
  project: ProjectSummary; state: ProjectRowState; active: boolean; disabled: boolean; now: number; onPick(id: string): void;
  /** 2 行目を差し替える（作業の一覧: AI の印＋していること。束 D1）。省略時は今までどおり。 */
  activity?: ReactNode;
  /** 担当の AI の各社名（作業の一覧）。行の説明（aria-describedby）とツールチップに付け、キーで行へ移った時にも出す。 */
  aiName?: string;
}) {
  const descId = useId();
  const pick = () => { if (!disabled) onPick(p.id); };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault(); event.stopPropagation(); onPick(p.id);
  };
  const tip = state.indicator ? `${INDICATOR_LABEL[state.indicator]}${state.detail && state.indicator !== 'working' ? `: ${state.detail}` : ''}` : undefined;
  return <div className={`native-project-row fb-item${active ? ' active' : ''}${state.indicator === 'working' ? ' fb-working' : ''}`}
    role="button" tabIndex={disabled ? -1 : 0} aria-label={p.name} aria-disabled={disabled} aria-current={active ? 'true' : undefined}
    aria-description={aiName ? undefined : tip} aria-describedby={aiName ? descId : undefined} data-status={state.indicator ?? undefined}
    title={aiName ? undefined : p.name} data-tooltip={aiName ? `${p.name} · ${aiName}` : undefined} onClick={pick} onKeyDown={onKeyDown}>
    {aiName && <span id={descId} hidden>{[tip, `担当の AI: ${aiName}`].filter(Boolean).join('。')}</span>}
    <div className={'fb-thumb' + (p.orientation === 'h' ? ' h' : p.orientation === 'sq' ? ' sq' : '')}>
      <ProjectCover project={p}><FolderThumb project={p} /></ProjectCover>
    </div>
    <div className="fb-item-text">
      <div className="fb-item-name"><span className="fb-item-name-text">{p.name}</span></div>
      {activity !== undefined
        ? <div className="fb-item-meta native-project-row-activity">{activity}</div>
        : state.indicator === 'working' && state.detail
        ? <div className="fb-item-meta native-project-row-activity"><span>{state.detail}</span></div>
        : <div className="fb-item-meta">
          <span className={'fb-orientation ' + p.orientation}>{ORIENTATION_LABEL[p.orientation]}</span>
          <span className="sep">·</span>
          <span>{p.durationLabel}</span>
          {p.lastEditedAt !== undefined && <><span className="sep">·</span><span>{formatRelativeTime(p.lastEditedAt, now)}</span></>}
        </div>}
    </div>
    {state.indicator && <span className="native-project-row-status" data-status={state.indicator} role="img" aria-label={tip} data-tooltip={tip} data-tooltip-side="left">
      {state.indicator === 'working' ? <Icon name="loader" size={14} /> : state.indicator === 'done' ? <Icon name="check" size={14} /> : <span className="native-project-row-dot" />}
    </span>}
  </div>;
}

/** 見出し（作業中・確認待ち・書き出し済み など）ごとの行のまとまり。見出しを押すと畳む・開く（記憶は呼ぶ側）。 */
export function ProjectRowGroup({ group, collapsed, onToggle, children }: {
  group: ProjectGroup; collapsed: boolean; onToggle(id: ProjectGroupId): void; children: React.ReactNode;
}) {
  const bodyId = `native-project-group-${group.id}`;
  return <div className="native-project-group" data-group={group.id}>
    <button type="button" className="native-project-group-head" aria-label={`${group.label} ${group.rows.length} 件`} aria-expanded={!collapsed} aria-controls={collapsed ? undefined : bodyId} onClick={() => onToggle(group.id)}>
      <span className="native-project-group-label">{group.label}</span>
      <span className="native-project-group-count">{group.rows.length}</span>
      <Icon name={collapsed ? 'chevron-right' : 'chevron-down'} size={12} />
    </button>
    {!collapsed && <div className="native-project-group-rows" id={bodyId} role="group" aria-label={group.label}>{children}</div>}
  </div>;
}
