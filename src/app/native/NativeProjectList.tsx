import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {fetchJson} from '../fetchJson';
import {applyStatusPatch,mergeProjectSummaries,type ProjectListEntry} from '../projectSummaries';
import {useProjectsWatch} from '../useProjectsWatch';
import {TaskProgress} from '../components/TaskProgress';
import {useLiveNow} from '../useLiveNow';
import {useProjectTimeline} from '../panels/useProjectTimeline';
import type {ProjectSummary} from '../../shared/types';
import type {TimelineSegment} from '../../shared/projectTimeline';
import {groupProjectRows,readCollapsedGroups,writeCollapsedGroups,type ProjectGroupId} from './projectRows';
import {ProjectRow,ProjectRowGroup} from './ProjectRow';

/** 編集画面の一覧が記録（書き出し・文字起こし・AI の作業の失敗や判断待ち）を読み直す間隔。ホームの時間軸（15 秒）より緩くする。 */
const TIMELINE_POLL_IN_EDITOR_MS=60_000;

/**
 * 最後に読めた一覧。案件を切り替えると編集画面ごと（読み込み中の枠から編集画面へ移る時も）一覧が作り直されるので、
 * 前の一覧を先に出しておき、読み直しの間に「読み込み中」へ戻して一覧が一瞬消えるのを防ぐ（2026-11-18）。中身は読み直しで必ず最新に揃える。
 */
let lastProjects:ProjectListEntry[]|null=null;
/** The existing project browser, with the same live status as the home screen. */
export function NativeProjectList({projectId,disabled,onPick,onGoHome}:{projectId:string;disabled:boolean;onPick(id:string):void;
  /** 下端の「ホームですべて見る」（F1）。読み込み中の枠のように離れられない所では渡さない（件数だけ出す）。 */
  onGoHome?():void}) {
  const [projects,setProjects]=useState<ProjectListEntry[]>(()=>lastProjects??[]),[loading,setLoading]=useState(()=>lastProjects===null),[error,setError]=useState<string|null>(null);
  useEffect(()=>{if(!loading)lastProjects=projects;},[projects,loading]);
  const generation=useRef(0),request=useRef<AbortController|null>(null);
  const refresh=useCallback(async()=>{
    const version=++generation.current;request.current?.abort();
    const controller=new AbortController();request.current=controller;
    try {
      const result=await fetchJson<{projects:ProjectSummary[]}>('/api/projects',{signal:controller.signal});
      if(!Array.isArray(result.projects))throw new Error('プロジェクト一覧を読み込めませんでした。もう一度読み込んでください。');
      if(!controller.signal.aborted&&version===generation.current){setProjects(previous=>mergeProjectSummaries(previous,result.projects));setError(null);}
    } catch(error) {
      if(!controller.signal.aborted&&version===generation.current)setError(error instanceof Error?error.message:String(error));
    } finally {if(!controller.signal.aborted&&version===generation.current)setLoading(false);}
  },[]);
  useEffect(()=>{void refresh();return()=>{generation.current++;request.current?.abort();};},[refresh]);
  useProjectsWatch(true,(id,patch)=>setProjects(previous=>applyStatusPatch(previous,id,patch)),()=>void refresh());
  // O9: 見出し（作業中・確認待ち…）と行の右の印。記録が取れない間は要約だけで決める。
  const timeline=useProjectTimeline(true,TIMELINE_POLL_IN_EDITOR_MS),now=useLiveNow();
  const segments=useMemo(()=>new Map<string,readonly TimelineSegment[]>(timeline.data?.projects.map(entry=>[entry.id,entry.segments])??[]),[timeline.data]);
  const groups=useMemo(()=>groupProjectRows(projects,segments,now),[projects,segments,now]);
  const [collapsed,setCollapsed]=useState(readCollapsedGroups);
  const toggleGroup=(id:ProjectGroupId)=>setCollapsed(current=>{const next=new Set(current);if(!next.delete(id))next.add(id);writeCollapsedGroups(next);return next;});
  // F1: 開いている案件の行を一度だけ見える所へ送る（行が 40px になり、下の方の案件は開いても一覧の外に隠れていた）。読み直しのたびには動かさない。
  const host=useRef<HTMLElement|null>(null),revealed=useRef<string|null>(null);
  useEffect(()=>{
    if(loading||revealed.current===projectId)return;
    const row=host.current?.querySelector<HTMLElement>('.fb-item[aria-current="true"]');
    if(!row)return;
    revealed.current=projectId;row.scrollIntoView?.({block:'nearest'});
  },[loading,projects,projectId]);
  return <section ref={host} className="native-project-list" aria-label="プロジェクト一覧" data-native-script-flush>
    {loading?<TaskProgress label="プロジェクトを読み込み中…" compact/>:<fieldset disabled={disabled}>
      <div className="fb" data-variant="rows"><div className="fb-list">
        {error&&<div className="sme-warnings sme-error">{error}</div>}
        {!error&&projects.length===0&&<div className="sme-center"><p>プロジェクトが見つかりません</p><p className="hint">プロジェクトを新しく作成するか、動画プロジェクトのあるフォルダを選んでください</p></div>}
        {groups.map(group=><ProjectRowGroup key={group.id} group={group} collapsed={collapsed.has(group.id)} onToggle={toggleGroup}>
          {group.rows.map(({project,state})=><ProjectRow key={project.id} project={project} state={state} active={project.id===projectId} disabled={disabled} now={now}
            onPick={id=>{if(!disabled&&id!==projectId)onPick(id);}}/>)}
        </ProjectRowGroup>)}
      </div></div>
    </fieldset>}
    {error&&<button onClick={()=>void refresh()}>一覧を再読み込み</button>}
    {/* F1: 見出しの件数（「動画プロジェクト n 件」）は出さず、下端に件数とホームへの道を 1 行で置く。 */}
    {!loading&&!error&&<p className="native-project-list-foot"><span>{projects.length} 件</span>{onGoHome&&<><span aria-hidden="true">・</span>
      <button type="button" className="native-project-list-home" onClick={onGoHome}>ホームですべて見る</button></>}</p>}
  </section>;
}
