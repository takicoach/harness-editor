/** @vitest-environment jsdom */
import {cleanup,fireEvent,render} from '@testing-library/react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import type {ProjectSummary} from '../../shared/types';
import type {TimelineSegment} from '../../shared/projectTimeline';
import {groupProjectRows,projectRowState,readCollapsedGroups,writeCollapsedGroups} from './projectRows';
import {ProjectRow,ProjectRowGroup} from './ProjectRow';
afterEach(()=>{cleanup();localStorage.clear();});

const NOW=Date.parse('2026-12-01T12:00:00Z');
const project=(id:string,patch:Partial<ProjectSummary>={}):ProjectSummary=>({id,name:id,orientation:'h',durationLabel:'6:18',sizeLabel:'1 MB',videoFile:null,status:'cut',lastEditedAt:NOW-60_000,...patch});
const segment=(patch:Partial<TimelineSegment>):TimelineSegment=>({kind:'export',start:NOW-3_600_000,end:NOW-3_000_000,state:'done',lastWriteAt:NOW-3_000_000,...patch});

describe('projectRowState（行の右の印と見出し）',()=>{
  it('AI の作業中（2 時間以内）は回る印で「作業中」。2 行目は今していること',()=>{
    expect(projectRowState(project('a',{activityLabel:'字幕を直しています',activityStartedAt:new Date(NOW-60_000).toISOString()}),[],NOW))
      .toEqual({indicator:'working',group:'working',detail:'字幕を直しています'});
  });
  it('実行中の記録（書き出し）も作業中。判断待ち・止まった記録は作業中に数えない',()=>{
    expect(projectRowState(project('a'),[segment({end:null,state:'running',lastWriteAt:NOW-1000})],NOW)).toMatchObject({indicator:'working',detail:'書き出し'});
    expect(projectRowState(project('a'),[segment({kind:'import',end:null,state:'running',lastWriteAt:NOW-1000,waitingFor:'コピーするか選んでください'})],NOW))
      .toEqual({indicator:'attention',group:'attention',detail:'コピーするか選んでください'});
    expect(projectRowState(project('a'),[segment({end:null,state:'running',lastWriteAt:NOW-60*60_000})],NOW)).toMatchObject({indicator:'attention'});
  });
  it('最後の書き出し・文字起こしが失敗なら赤い点（確認待ちの見出し）。後で成功していれば出さない',()=>{
    expect(projectRowState(project('a'),[segment({state:'failed'})],NOW)).toEqual({indicator:'failed',group:'attention',detail:'書き出しが失敗したままです'});
    expect(projectRowState(project('a'),[segment({kind:'transcribe',state:'failed'})],NOW)).toMatchObject({indicator:'failed'});
    expect(projectRowState(project('a'),[segment({state:'failed'}),segment({start:NOW-1000,state:'done'})],NOW).indicator).toBeNull();
  });
  it('2 時間を超えた作業中の表示（中断?）と結果不明の AI の操作は確認待ちの点',()=>{
    expect(projectRowState(project('a',{activityLabel:'カット',activityStartedAt:new Date(NOW-3*3_600_000).toISOString()}),[],NOW))
      .toEqual({indicator:'attention',group:'attention',detail:'カット（中断?）'});
    expect(projectRowState(project('a'),[segment({kind:'ai',state:'unknown'})],NOW)).toMatchObject({indicator:'attention'});
  });
  it('印が無い行は 書き出し済み／最近（7 日以内）／動きなし',()=>{
    expect(projectRowState(project('a',{status:'rendered'}),[],NOW)).toEqual({indicator:null,group:'done'});
    expect(projectRowState(project('a'),[],NOW)).toEqual({indicator:null,group:'recent'});
    expect(projectRowState(project('a',{lastEditedAt:NOW-30*86_400_000}),[],NOW)).toEqual({indicator:null,group:'idle'});
  });
  it('見出しは 作業中 → 確認待ち → 最近 → 書き出し済み → 動きなし の順で、空の見出しは出さない。中はサーバーの並び',()=>{
    const groups=groupProjectRows([
      project('old',{lastEditedAt:NOW-30*86_400_000}),project('done',{status:'rendered'}),project('r1'),
      project('work',{activityLabel:'書き出し',activityStartedAt:new Date(NOW).toISOString()}),project('r2'),project('fail'),
    ],new Map([['fail',[segment({state:'failed'})]]]),NOW);
    expect(groups.map(group=>[group.label,group.rows.map(row=>row.project.id)])).toEqual([
      ['作業中',['work']],['確認待ち',['fail']],['最近',['r1','r2']],['書き出し済み',['done']],['動きなし',['old']],
    ]);
  });
  it('畳んだ見出しは記憶し、壊れた記録・知らない見出しは捨てる',()=>{
    writeCollapsedGroups(new Set(['done','idle']));
    expect([...readCollapsedGroups()]).toEqual(['done','idle']);
    localStorage.setItem('harness.native.projectGroups.collapsed','["done","bogus"]');
    expect([...readCollapsedGroups()]).toEqual(['done']);
    localStorage.setItem('harness.native.projectGroups.collapsed','{');
    expect(readCollapsedGroups().size).toBe(0);
  });
});

describe('ProjectRow',()=>{
  it('名前・2 行目「横 · 6:18 · 時刻」・選んだ行は aria-current。押すと案件の id を知らせる',()=>{
    const onPick=vi.fn();
    const view=render(<ProjectRow project={project('案件A')} state={{indicator:null,group:'recent'}} active disabled={false} now={NOW} onPick={onPick}/>);
    const row=view.getByRole('button',{name:'案件A'});
    expect(row.classList.contains('fb-item')).toBe(true);
    expect(row.getAttribute('aria-current')).toBe('true');
    expect(row.querySelector('.fb-item-meta')?.textContent).toMatch(/^横·6:18·/);
    expect(row.querySelector('.native-project-row-status')).toBeNull();
    fireEvent.click(row);fireEvent.keyDown(row,{key:'Enter'});
    expect(onPick.mock.calls).toEqual([['案件A'],['案件A']]);
  });
  it('作業中は 2 行目が今していることで、右に回る印。確認待ち・失敗は点とツールチップ',()=>{
    const view=render(<>
      <ProjectRow project={project('w')} state={{indicator:'working',group:'working',detail:'字幕を直しています'}} active={false} disabled={false} now={NOW} onPick={vi.fn()}/>
      <ProjectRow project={project('a')} state={{indicator:'attention',group:'attention',detail:'カット（中断?）'}} active={false} disabled={false} now={NOW} onPick={vi.fn()}/>
      <ProjectRow project={project('f')} state={{indicator:'failed',group:'attention',detail:'書き出しが失敗したままです'}} active={false} disabled={false} now={NOW} onPick={vi.fn()}/>
    </>);
    const working=view.getByRole('button',{name:'w'});
    expect(working.querySelector('.fb-item-meta')?.textContent).toBe('字幕を直しています');
    expect(working.querySelector('.native-project-row-status svg.ui-icon-spin')).not.toBeNull();
    expect(view.getByRole('img',{name:'確認待ち: カット（中断?）'}).querySelector('.native-project-row-dot')).not.toBeNull();
    expect(view.getByRole('img',{name:'失敗: 書き出しが失敗したままです'}).getAttribute('data-tooltip-side')).toBe('left');
  });
  it('押せない間（保存中・AI の操作中）は選ばない',()=>{
    const onPick=vi.fn();
    const view=render(<ProjectRow project={project('a')} state={{indicator:null,group:'recent'}} active={false} disabled now={NOW} onPick={onPick}/>);
    fireEvent.click(view.getByRole('button',{name:'a'}));
    expect(onPick).not.toHaveBeenCalled();
  });
  it('見出しは件数と畳む矢印を持ち、畳むと行を出さない',()=>{
    const onToggle=vi.fn();
    const group={id:'done' as const,label:'書き出し済み',rows:[{project:project('d'),state:{indicator:null,group:'done' as const}}]};
    const view=render(<ProjectRowGroup group={group} collapsed={false} onToggle={onToggle}><span>行</span></ProjectRowGroup>);
    const head=view.getByRole('button',{name:'書き出し済み 1 件'});
    expect(head.getAttribute('aria-expanded')).toBe('true');
    expect(view.getByRole('group',{name:'書き出し済み'})).toBeTruthy();
    fireEvent.click(head);
    expect(onToggle).toHaveBeenCalledWith('done');
    view.rerender(<ProjectRowGroup group={group} collapsed onToggle={onToggle}><span>行</span></ProjectRowGroup>);
    expect(view.queryByText('行')).toBeNull();
  });
});

describe('ProjectRow（作業の一覧の形・束 D1）',()=>{
  it('終わった印は check、2 行目は渡した中身（AI の印と、していること）',()=>{
    const view=render(<ProjectRow project={project('a')} state={{indicator:'done',group:'done',detail:'3 か所詰めました'}} active={false} disabled={false} now={NOW} onPick={vi.fn()}
      activity={<><span data-testid="mark"/><span>3 か所詰めました</span></>}/>);
    const status=view.container.querySelector('.native-project-row-status')!;
    expect(status.getAttribute('data-status')).toBe('done');
    expect(status.getAttribute('aria-label')).toBe('終わった: 3 か所詰めました');
    expect(status.querySelector('.ui-icon')).not.toBeNull();
    expect(view.container.querySelector('.native-project-row-activity [data-testid=mark]')).not.toBeNull();
    expect(view.container.querySelector('.fb-orientation')).toBeNull();
  });
});

