import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react';
import type { ProjectSummary } from '../../shared/types';
import type { EditorProjectBoardItem } from '../../shared/editorBoard';
import { STATUS_LABEL, type DisplayStatus } from '../../shared/projectStage';
import {
  COLLAPSED_SECTIONS, DEFAULT_ZOOM_INDEX, KIND_LABEL, SECTION_LABEL, SECTION_ORDER, STATE_LABEL, TIMELINE_STALE_DATA_MS, TIMELINE_ZOOMS,
  classifyRow, exportEstimate, formatClock, formatDuration, lastMovement, rowReasons, segmentSilent, timeScale, timeTicks, typicalDuration,
  type ProjectTimelineEntry, type ProjectTimelineResponse, type TimelineSection, type TimelineSegment,
} from '../../shared/projectTimeline';
import { formatRelativeTime } from './projectStatusView';
import { isModalOpen } from '../isModalOpen';
import './home-timeline.css';

export interface HomeTimelineProps {
  projects: ProjectSummary[];
  agentItems?: Record<string, EditorProjectBoardItem>;
  data: ProjectTimelineResponse | null;
  fetchedAt: number | null;
  error: string | null;
  now: number;
  onPick(id: string): void;
}

interface Row {
  project: ProjectSummary;
  segments: TimelineSegment[];
  section: TimelineSection;
  reasons: { attention: string[]; stalled: string[] };
  working: boolean;
  last: number;
}

const OPERATION_LABEL: Record<string, string> = {
  queued: '順番待ち', running: '実行中', applied: '反映済み（保存待ち）', saved: '保存済み', failed: '失敗', cancelled: '取り消し', unknown: '結果不明',
};
const EXPORT_PHASE = (segment: TimelineSegment) => segment.progress !== undefined ? `${Math.round(segment.progress * 100)}%` : '';
const RECENT_MS = 24 * 60 * 60_000;

function activitySegment(project: ProjectSummary): TimelineSegment | null {
  if (!project.activityLabel || !project.activityStartedAt) return null;
  const start = Date.parse(project.activityStartedAt);
  if (!Number.isFinite(start)) return null;
  return { kind: 'activity', start, end: null, state: 'running', lastWriteAt: start, label: project.activityLabel };
}

/** 案件一覧と記録を行へ。記録に無い案件も行にする（動きなし）。 */
export function buildTimelineRows(projects: ProjectSummary[], data: ProjectTimelineResponse | null,
  agentItems: Record<string, EditorProjectBoardItem> | undefined, now: number): Row[] {
  const byId = new Map(data?.projects.map((entry) => [entry.id, entry.segments]) ?? []);
  return projects.map((project) => {
    const activity = activitySegment(project);
    const segments = [...(byId.get(project.id) ?? []), ...(activity ? [activity] : [])];
    const item = agentItems && Object.prototype.hasOwnProperty.call(agentItems, project.id) ? agentItems[project.id] : undefined;
    const facts = {
      status: project.status, lastEditedAt: project.lastEditedAt, activityLabel: project.activityLabel, activityStale: project.activityStale,
      humanReview: item?.humanReview ?? null,
      operationUnknown: item?.operation?.phase === 'unknown' && !item.operation.reconciled,
      editorFailed: item?.editor.failed ?? false,
    };
    return {
      project, segments, section: classifyRow(facts, segments, now), reasons: rowReasons(facts, segments, now),
      working: segments.some((segment) => segment.state === 'running' && !segmentSilent(segment, now)) && !project.activityStale,
      last: lastMovement(facts, segments, now),
    };
  });
}

interface Tip { x: number; y: number; lines: string[] }

function segmentLines(segment: TimelineSegment, entries: ProjectTimelineEntry[], now: number): string[] {
  const lines = [`${segment.label ?? KIND_LABEL[segment.kind]}・${STATE_LABEL[segment.state]}`];
  const end = segment.end ?? now;
  lines.push(`${formatClock(segment.start, now)} → ${segment.end === null ? '今' : formatClock(segment.end, now)}（${formatDuration(end - segment.start)}）`);
  if (segment.waitingFor) lines.push(segment.waitingFor);
  if (segment.endFromFileTime) lines.push('終わりの時刻は記録の最終更新です');
  if (segment.state === 'running' && segment.progress !== undefined) lines.push(`進み具合 ${Math.round(segment.progress * 100)}%`);
  if (segmentSilent(segment, now)) lines.push(`記録が ${formatDuration(now - segment.lastWriteAt)} 更新されていません`);
  if (segment.kind === 'export' && segment.state === 'running') {
    const estimate = exportEstimate(segment, entries, now);
    lines.push(estimate
      ? estimate.overdue ? `見込み（${formatClock(estimate.finishAt, now)}）を過ぎています` : `あと ${formatDuration(estimate.remainingMs)} の見込み（過去 ${estimate.samples} 回の速さから・順番待ちを含む）`
      : '見込みの根拠が足りません（同じ大きさの書き出しが 2 回未満）');
  }
  if (segment.kind === 'ai' || segment.kind === 'activity') lines.push('どの AI かは記録されていません');
  if (segment.kind !== 'activity') {
    const typical = typicalDuration(segment.kind, entries);
    if (typical) lines.push(`普段 ${formatDuration(typical.ms)}（過去 ${typical.samples} 回の中央値）`);
  }
  return lines;
}

function bandStyle(start: number, end: number, x: (time: number) => number): CSSProperties | null {
  const left = Math.max(0, x(start)), right = Math.min(1, x(end));
  if (right < 0 || left > 1 || right < left) return null;
  return { left: `${left * 100}%`, width: `max(3px, ${(right - left) * 100}%)` };
}

/** ホームの「時間軸」表示。1 行＝案件 1 本。 */
export function HomeTimeline({ projects, agentItems, data, fetchedAt, error, now, onPick }: HomeTimelineProps) {
  const [zoomIndex, setZoomIndex] = useState(DEFAULT_ZOOM_INDEX);
  const [panMs, setPanMs] = useState(0);
  const [collapsed, setCollapsed] = useState<Set<TimelineSection>>(() => new Set(COLLAPSED_SECTIONS));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [tip, setTip] = useState<Tip | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const zoomMs = TIMELINE_ZOOMS[zoomIndex]!;
  const scale = timeScale(now - panMs, zoomMs);
  const entries = data?.projects ?? [];
  const rows = useMemo(() => buildTimelineRows(projects, data, agentItems, now), [projects, data, agentItems, now]);
  const sections = SECTION_ORDER.map((section) => ({
    section, rows: rows.filter((row) => row.section === section).sort((a, b) => b.last - a.last),
  })).filter((group) => group.rows.length > 0);
  const visibleRows = sections.flatMap((group) => collapsed.has(group.section) ? [] : group.rows);
  const selected = rows.find((row) => row.project.id === selectedId) ?? null;

  const age = fetchedAt === null ? null : now - fetchedAt;
  const staleData = data !== null && (error !== null || (age !== null && age > TIMELINE_STALE_DATA_MS));

  // キー操作（入力欄の中・修飾キーつきは素通し）。
  const keyState = useRef({ visibleRows, selectedId, detailOpen });
  keyState.current = { visibleRows, selectedId, detailOpen };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      // ボタン・リンクの上の Enter はそのボタン・リンクのもの（「案件を開く」を Enter で押せるように）。
      if (event.key === 'Enter' && target?.closest('button, a[href], [role="button"], [role="link"]')) return;
      if (isModalOpen() || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const { visibleRows: list, selectedId: current, detailOpen: open } = keyState.current;
      const index = list.findIndex((row) => row.project.id === current);
      const move = (next: number) => {
        const row = list[Math.max(0, Math.min(list.length - 1, next))];
        if (!row) return;
        setSelectedId(row.project.id);
        [...(bodyRef.current?.querySelectorAll<HTMLElement>('[data-row-id]') ?? [])]
          .find((element) => element.dataset.rowId === row.project.id)?.scrollIntoView?.({ block: 'nearest' });
      };
      switch (event.key) {
        case 'j': move(index < 0 ? 0 : index + 1); break;
        case 'k': move(index < 0 ? 0 : index - 1); break;
        case 'Enter': if (current) setDetailOpen((value) => !value); else return; break;
        case 'Escape': if (open) setDetailOpen(false); else if (current) setSelectedId(null); else return; break;
        case 'n': setPanMs(0); break;
        case '+': case '=': setZoomIndex((value) => Math.max(0, value - 1)); break;
        case '-': case '_': setZoomIndex((value) => Math.min(TIMELINE_ZOOMS.length - 1, value + 1)); break;
        case 'ArrowLeft': setPanMs((value) => value + zoomMs / 4); break;
        case 'ArrowRight': setPanMs((value) => Math.max(0, value - zoomMs / 4)); break;
        default: return;
      }
      // キーで動かしたら乗せた時の説明は閉じる（行や幅が変わって指している物とずれるため）。
      setTip(null);
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoomMs]);

  const showTip = (event: ReactMouseEvent, lines: string[]) => setTip({ x: event.clientX, y: event.clientY, lines });
  const pick = (id: string) => { setSelectedId(id); setDetailOpen(true); };
  const ticks = timeTicks(scale.from, scale.to);
  const nowX = scale.x(now);

  // 上の帯。
  const needsYou = rows.filter((row) => row.section === 'attention' || row.section === 'stalled').sort((a, b) => b.last - a.last);
  const nextUp = rows.flatMap((row) => row.segments.filter((segment) => segment.kind === 'export' && segment.state === 'running')
    .map((segment) => ({ row, segment, estimate: exportEstimate(segment, entries, now) })))
    .sort((a, b) => (a.estimate?.finishAt ?? Number.POSITIVE_INFINITY) - (b.estimate?.finishAt ?? Number.POSITIVE_INFINITY));
  const finished = rows.flatMap((row) => row.segments.filter((segment) => segment.state !== 'running' && segment.state !== 'cancelled'
    && segment.kind !== 'ai' && segment.end !== null && now - segment.end <= RECENT_MS).map((segment) => ({ row, segment })))
    .sort((a, b) => b.segment.end! - a.segment.end!).slice(0, 3);

  return (
    <section className="home-timeline" data-stale={staleData || undefined} aria-label="案件の流れの時間軸" onMouseLeave={() => setTip(null)}>
      <div className="htl-top">
        <div className="htl-top-block" data-block="needs-you">
          <h2>あなたが動かす物 <span className="htl-count">{needsYou.length}</span></h2>
          {needsYou.length === 0 ? <p className="htl-empty">ありません</p> : (
            <ul>{needsYou.slice(0, 4).map((row) => (
              <li key={row.project.id}><button type="button" className="htl-link" onClick={() => pick(row.project.id)}>
                <span className="htl-link-name">{row.project.name}</span>
                <span className="htl-link-note">{row.reasons.attention[0] ?? row.reasons.stalled[0]}</span>
              </button></li>
            ))}</ul>
          )}
        </div>
        <div className="htl-top-block" data-block="next">
          <h2>次に終わる物</h2>
          {nextUp.length === 0 ? <p className="htl-empty">実行中の書き出しはありません</p> : (
            <ul>{nextUp.slice(0, 3).map(({ row, segment, estimate }) => (
              <li key={`${row.project.id}-${segment.start}`}><button type="button" className="htl-link" onClick={() => pick(row.project.id)}>
                <span className="htl-link-name">{row.project.name}</span>
                <span className="htl-link-note">{estimate
                  ? estimate.overdue ? '書き出しが見込みを過ぎています' : `あと ${formatDuration(estimate.remainingMs)}で書き出し完了`
                  : `書き出し中 ${EXPORT_PHASE(segment)}（見込みは出せません）`}</span>
              </button></li>
            ))}</ul>
          )}
        </div>
        <div className="htl-top-block" data-block="finished">
          <h2>最近終わった物</h2>
          {finished.length === 0 ? <p className="htl-empty">24 時間以内にはありません</p> : (
            <ul>{finished.map(({ row, segment }) => (
              <li key={`${row.project.id}-${segment.kind}-${segment.start}`}><button type="button" className="htl-link" onClick={() => pick(row.project.id)}>
                <span className="htl-link-name">{row.project.name}</span>
                <span className="htl-link-note">{KIND_LABEL[segment.kind]}{segment.state === 'failed' ? 'が失敗' : 'が完了'}・{formatClock(segment.end!, now)}</span>
              </button></li>
            ))}</ul>
          )}
        </div>
        <div className="htl-top-side">
          <p className="htl-fresh" role="status" data-testid="timeline-freshness">{
            data === null ? (error ? `記録を読めません: ${error}` : '記録を読み込んでいます')
              : staleData ? `更新が遅れています（最後の取得: ${formatRelativeTime(fetchedAt!, now)}）`
                : `記録の取得: ${formatRelativeTime(fetchedAt!, now)}`
          }</p>
          <div className="htl-zoom" role="group" aria-label="表示の幅">
            <button type="button" className="htl-key" aria-label="縮小（-）" disabled={zoomIndex === TIMELINE_ZOOMS.length - 1}
              onClick={() => setZoomIndex((value) => Math.min(TIMELINE_ZOOMS.length - 1, value + 1))}>-</button>
            <span className="htl-zoom-label">{formatDuration(zoomMs)}</span>
            <button type="button" className="htl-key" aria-label="拡大（+）" disabled={zoomIndex === 0}
              onClick={() => setZoomIndex((value) => Math.max(0, value - 1))}>+</button>
            <button type="button" className="htl-key" disabled={panMs === 0} onClick={() => setPanMs(0)}>今へ</button>
          </div>
          <a className="htl-window" href="/?home=timeline" target="_blank" rel="noopener">別の窓で開く</a>
        </div>
      </div>

      <div className="htl-main">
        <div className="htl-col">
        <div className="htl-axis" aria-hidden="true">
          <div className="htl-name-col" />
          <div className="htl-rail-col">
            {/* 端の目盛りの文字は切れるので出さない（線は行の中に引く）。 */}
            {ticks.filter((tick) => scale.x(tick) > 0.03 && scale.x(tick) < 0.96).map((tick) =>
              <span key={tick} className="htl-tick" style={{ left: `${scale.x(tick) * 100}%` }}>{formatClock(tick, now)}</span>)}
            {nowX >= 0 && nowX <= 1 && <span className="htl-now-label" style={{ left: `${nowX * 100}%` }}>今</span>}
          </div>
        </div>

        <div className="htl-body" ref={bodyRef} role="grid" aria-label="案件" aria-rowcount={visibleRows.length}
          onWheel={(event) => { if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) setPanMs((value) => Math.max(0, value + event.deltaX * zoomMs / 1500)); }}>
          {sections.map((group) => (
            <div key={group.section} className="htl-section" data-section={group.section}>
              <button type="button" className="htl-section-head" aria-expanded={!collapsed.has(group.section)}
                onClick={() => setCollapsed((previous) => {
                  const next = new Set(previous);
                  if (next.has(group.section)) next.delete(group.section); else next.add(group.section);
                  return next;
                })}>
                <span className="htl-caret" aria-hidden="true">{collapsed.has(group.section) ? '▸' : '▾'}</span>
                {SECTION_LABEL[group.section]} <span className="htl-count">{group.rows.length}</span>
              </button>
              {!collapsed.has(group.section) && group.rows.map((row) => (
                <div key={row.project.id} className="htl-row" role="row" data-row-id={row.project.id}
                  aria-selected={row.project.id === selectedId} data-working={row.working || undefined}
                  onClick={() => pick(row.project.id)}>
                  <div className="htl-name" role="gridcell">
                    <span className="htl-title">{row.project.name}</span>
                    <span className="htl-meta">{STATUS_LABEL[row.project.status as DisplayStatus] ?? row.project.status}
                      {row.last > 0 ? `・${formatRelativeTime(row.last, now)}` : ''}</span>
                  </div>
                  <div className="htl-rail" role="gridcell">
                    {ticks.map((tick) => <span key={tick} className="htl-grid" style={{ left: `${scale.x(tick) * 100}%` }} />)}
                    {row.segments.filter((segment) => segment.kind !== 'ai' && segment.kind !== 'activity').map((segment) => {
                      const style = bandStyle(segment.start, segment.end ?? now, scale.x);
                      const estimate = segment.kind === 'export' && segment.state === 'running' ? exportEstimate(segment, entries, now) : null;
                      const forecast = estimate && !estimate.overdue ? bandStyle(now, estimate.finishAt, scale.x) : null;
                      return [
                        style && <span key={`${segment.kind}-${segment.start}`} className="htl-band" data-kind={segment.kind} data-state={segment.state}
                          data-silent={segmentSilent(segment, now) || undefined} style={style}
                          onMouseEnter={(event) => showTip(event, segmentLines(segment, entries, now))} onMouseMove={(event) => showTip(event, segmentLines(segment, entries, now))}
                          onMouseLeave={() => setTip(null)} />,
                        forecast && <span key={`${segment.kind}-${segment.start}-forecast`} className="htl-band htl-forecast" data-kind={segment.kind} style={forecast}
                          onMouseEnter={(event) => showTip(event, [`書き出しの見込み: ${formatClock(estimate!.finishAt, now)}ごろ完了`, `過去 ${estimate!.samples} 回の速さから（順番待ちを含む）`])}
                          onMouseLeave={() => setTip(null)} />,
                      ];
                    })}
                    {row.project.lastEditedAt !== undefined && (() => {
                      const x = scale.x(row.project.lastEditedAt);
                      return x >= 0 && x <= 1 ? <span className="htl-save" style={{ left: `${x * 100}%` }}
                        onMouseEnter={(event) => showTip(event, ['最後の保存', formatClock(row.project.lastEditedAt!, now), '保存は最後の 1 回だけが記録されています'])}
                        onMouseLeave={() => setTip(null)} /> : null;
                    })()}
                    <div className="htl-ai-lane">
                      {row.segments.filter((segment) => segment.kind === 'ai' || segment.kind === 'activity').map((segment) => {
                        const style = bandStyle(segment.start, segment.end ?? now, scale.x);
                        return style && <span key={`${segment.kind}-${segment.start}`} className="htl-ai" data-kind={segment.kind} data-state={segment.state} style={style}
                          onMouseEnter={(event) => showTip(event, segmentLines(segment, entries, now))} onMouseLeave={() => setTip(null)} />;
                      })}
                    </div>
                    {nowX >= 0 && nowX <= 1 && <span className="htl-now" style={{ left: `${nowX * 100}%` }} />}
                  </div>
                </div>
              ))}
            </div>
          ))}
          {rows.length === 0 && <p className="htl-empty htl-empty-body">案件がありません</p>}
        </div>
        </div>

        {detailOpen && selected && (
          <aside className="htl-detail" aria-label="案件の詳細">
            <div className="htl-detail-head">
              <h3>{selected.project.name}</h3>
              <button type="button" className="htl-key" aria-label="閉じる（Esc）" onClick={() => setDetailOpen(false)}>閉じる</button>
            </div>
            <p className="htl-detail-status">{SECTION_LABEL[selected.section]}・{STATUS_LABEL[selected.project.status as DisplayStatus] ?? selected.project.status}</p>
            {[...selected.reasons.attention, ...selected.reasons.stalled].length > 0 && (
              <ul className="htl-reasons">{[...selected.reasons.attention, ...selected.reasons.stalled].map((reason) => <li key={reason}>{reason}</li>)}</ul>
            )}
            <h4>段階ごとの時間（直近 7 日）</h4>
            <DetailStages row={selected} entries={entries} now={now} />
            <h4>最後の AI 操作</h4>
            <p className="htl-detail-line">{(() => {
              const operation = agentItems?.[selected.project.id]?.operation;
              return operation ? `${OPERATION_LABEL[operation.phase] ?? operation.phase}・${formatClock(operation.updatedAt, now)}` : '記録がありません';
            })()}</p>
            <p className="htl-detail-note">どの AI（Claude・Codex など）が作業したかは記録されていません。カット・テロップ・確認・公開は時刻の記録が無いので帯にしていません。</p>
            <button type="button" className="htl-open" onClick={() => onPick(selected.project.id)}>案件を開く</button>
          </aside>
        )}
      </div>

      {tip && (
        <div className="htl-tip" role="tooltip" style={{ left: Math.min(tip.x + 14, window.innerWidth - 300), top: tip.y + 16 }}>
          {tip.lines.map((line, index) => <span key={index} className={index === 0 ? 'htl-tip-head' : undefined}>{line}</span>)}
        </div>
      )}
    </section>
  );
}

function DetailStages({ row, entries, now }: { row: Row; entries: ProjectTimelineEntry[]; now: number }) {
  const kinds = (['import', 'transcribe', 'ai', 'export'] as const).filter((kind) => row.segments.some((segment) => segment.kind === kind));
  if (kinds.length === 0) return <p className="htl-detail-line">記録がありません</p>;
  return (
    <table className="htl-stage-table">
      <thead><tr><th>段階</th><th>回数</th><th>合計</th><th>最後</th><th>普段</th></tr></thead>
      <tbody>{kinds.map((kind) => {
        const list = row.segments.filter((segment) => segment.kind === kind);
        const total = list.reduce((sum, segment) => sum + ((segment.end ?? now) - segment.start), 0);
        const last = [...list].sort((a, b) => b.start - a.start)[0]!;
        const typical = typicalDuration(kind, entries);
        return (
          <tr key={kind}>
            <td>{KIND_LABEL[kind]}</td><td>{list.length}</td><td>{formatDuration(total)}</td>
            <td>{STATE_LABEL[last.state]}・{formatClock(last.end ?? last.start, now)}</td>
            <td>{typical ? formatDuration(typical.ms) : '—'}</td>
          </tr>
        );
      })}</tbody>
    </table>
  );
}
