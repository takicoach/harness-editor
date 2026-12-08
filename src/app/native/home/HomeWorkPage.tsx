/**
 * ホームの縦タブ「作業」（束 D1・O15）: AI に頼んでいる案件の一覧。端末は 1 本のまま、案件 A を任せている間に B も頼めるので、
 * どの案件で AI が作業中か・確認待ちか・終わったかをここで見渡す。行は案件の一覧と同じ ProjectRow（O9）、
 * 2 行目は AI の印（AiMark の色の丸。各社名は押せる行の説明とツールチップ）と、していること。押すとその案件を開く。
 */
import { useState } from 'react';
import type { AiWorkList } from '../../../shared/aiWork';
import type { EditorProjectBoardItem } from '../../../shared/editorBoard';
import type { ProjectSummary } from '../../../shared/types';
import { AI_TOOL_NAMES, AiMark } from '../AiMark';
import { ProjectRow, ProjectRowGroup } from '../ProjectRow';
import type { ProjectGroupId } from '../projectRows';
import { HomePageHead } from './HomePages';
import { workGroups } from './homeWorkModel';

export function HomeWorkPage({ work, projects, board, loading, now, onOpen }: {
  work: AiWorkList | null; projects: readonly ProjectSummary[]; board: Readonly<Record<string, EditorProjectBoardItem>>;
  loading: boolean; now: number; onOpen(id: string): void;
}) {
  const groups = workGroups(work, projects, board);
  const [collapsed, setCollapsed] = useState<ReadonlySet<ProjectGroupId>>(new Set());
  const toggle = (id: ProjectGroupId) => setCollapsed(current => { const next = new Set(current); if (!next.delete(id)) next.add(id); return next; });
  const count = groups.reduce((sum, group) => sum + group.rows.length, 0);
  return <section className="home-page home-work" aria-label="作業">
    <HomePageHead title="作業" count={work ? `${count} 件` : undefined} />
    <p className="home-page-lead">AI に頼んでいる案件です。ひとつの案件を任せている間に、ほかの案件も頼めます。押すと、その案件を開きます。</p>
    {loading && !work && <p className="home-page-lead" role="status">読み込んでいます…</p>}
    {work && count === 0 && <p className="home-page-lead">いま AI に頼んでいる案件はありません。案件を開いて AI に頼むと、ここに出ます。</p>}
    {count > 0 && <div className="native-project-list home-work-list"><div className="fb" data-variant="rows"><div className="fb-list">
      {groups.map(group => <ProjectRowGroup key={group.id} group={group} collapsed={collapsed.has(group.id)} onToggle={toggle}>
        {group.rows.map(({ project, state }) => <ProjectRow key={project.id} project={project} state={state} active={false} disabled={false} now={now} onPick={onOpen}
          aiName={work?.tool ? AI_TOOL_NAMES[work.tool] : undefined}
          activity={<>{work?.tool && <AiMark tool={work.tool} size={12} />}<span>{state.detail}</span></>} />)}
      </ProjectRowGroup>)}
    </div></div></div>}
  </section>;
}
