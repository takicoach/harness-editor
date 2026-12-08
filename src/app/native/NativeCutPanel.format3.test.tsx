/** @vitest-environment jsdom */
import {createRef} from 'react';
import {cleanup,fireEvent,render,waitFor,within} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {applySequenceCommand,type SequenceCommand} from '../../core/sequence/commands';
import {fixture} from '../../core/sequence/fixtures';
import type {SequenceDocument} from '../../core/sequence/model';
import type {NativeCommand,NativeSession} from './api';
import {cutBandKind,withThreeBandKinds} from './__fixtures__/cutBandKinds';
import {NativeCutPanel,type NativeCutHandle} from './NativeCutPanel';

/** 本番の復元を試す下見と、長さだけの下見の呼び出しを数える（中身は本物）。 */
const calls=vi.hoisted(()=>({trial:0,length:0}));
vi.mock('../../core/sequence/commands',async importOriginal=>{
  const actual=await importOriginal<typeof import('../../core/sequence/commands')>();
  return {...actual,
    previewCutRestoration:(...args:Parameters<typeof actual.previewCutRestoration>)=>{calls.trial++;return actual.previewCutRestoration(...args);},
    previewCutRestorationLength:(...args:Parameters<typeof actual.previewCutRestorationLength>)=>{calls.length++;return actual.previewCutRestorationLength(...args);}};
});
// 全体実行で CPU を取り合っても時間切れにならない余裕（帯 30 件の表示は単独でも 1〜2 秒かかる）。
vi.setConfig({testTimeout:20_000});
afterEach(cleanup);
const counted=()=>{const value={trial:calls.trial,length:calls.length};calls.trial=0;calls.length=0;return value;};

/** ロックの前に詰めた帯 10 件・ロックで詰めた（段を絞った）帯 10 件・その後に普通に詰めた（all-live）帯 10 件、合わせて 30 件の版 3 の文書。 */
// 30 件の帯は本物の ripple-delete を 30 回かけて作る重い文書。5 件の試験が同じ物を使うので、1 回だけ作って使い回す
// （命令は新しい文書を返し、渡した文書は書き換えない）。
let sharedBands:SequenceDocument|undefined;
function thirtyBands():SequenceDocument{
  sharedBands??=withThreeBandKinds(fixture(),{first:5,spacing:9,width:2,preserveTrackIds:['a2']});
  return sharedBands;
}
function setup(){
  // 下見の覚え書きは同じ文書なら答えを使い回すので、試験ごとに独立した写しを渡す（組み立ては 1 回のまま）。
  const document=structuredClone(thirtyBands());
  let state:NativeSession={sessionId:'one',document,savedRevision:document.revision,savedContentHash:'saved',dirty:false,canUndo:false,canRedo:false};
  const ref=createRef<NativeCutHandle>();
  const execute=vi.fn(async(command:NativeCommand)=>{
    if(command.type==='undo'||command.type==='redo')return false;
    state={...state,document:applySequenceCommand(state.document,command)};refresh();return true;
  });
  const props={projectId:'project',state,compact:false,visible:true,allowEndRestore:false,busy:false,playing:false,frame:15,activeId:null as string|null,
    read:()=>state,prepare:vi.fn(async()=>true),execute,onWorking:vi.fn(),onRestored:vi.fn()};
  const view=render(<NativeCutPanel {...props} ref={ref}/>);
  function refresh(){props.state=state;view.rerender(<NativeCutPanel {...props} ref={ref}/>);}
  const unrelatedEdit=()=>{
    const caption=state.document.clips.find(clip=>clip.trackId==='v2')!;
    state={...state,document:applySequenceCommand(state.document,{type:'update-clip',clipId:caption.id,patch:{name:`編集 ${state.document.revision}`}} as SequenceCommand)};refresh();
  };
  const row=(entryId:string)=>within(view.container.querySelector<HTMLElement>(`[data-cut-entry-id="${entryId}"]`)!);
  return {props,view,execute,refresh,unrelatedEdit,row,get state(){return state;}};
}

it('帯 30 件（旧来 10・all-live 10・段を絞った帯 10）の版 3 の文書で、「戻せるか確かめる」になるのは段を絞った 10 件だけ。ほかの 20 件は戻す長さを出し、関係の無い編集の後はどの帯の下見も作り直さない',()=>{
  calls.trial=0;calls.length=0;
  const h=setup();
  const entries=h.state.document.cutArchive!.entries;
  expect(h.state.document.schemaVersion).toBe(3);
  expect(entries.map(cutBandKind).sort()).toEqual([...Array(10).fill('all-live'),...Array(10).fill('legacy'),...Array(10).fill('scoped')]);
  expect(counted()).toEqual({trial:0,length:20});
  expect(h.view.getAllByRole('button',{name:'戻せるか確かめる'})).toHaveLength(10);
  for(const entry of entries){
    const row=h.row(entry.id);
    if(cutBandKind(entry)==='scoped'){expect(row.getByRole('button',{name:'戻せるか確かめる'})).toBeTruthy();expect(row.queryByText(/戻ります。$/)).toBeNull();}
    else{expect(row.queryByRole('button',{name:'戻せるか確かめる'})).toBeNull();expect(row.getByText(/戻ります。$/)).toBeTruthy();}
  }
  h.unrelatedEdit();
  expect(counted()).toEqual({trial:0,length:0});
});
it('「戻せるか確かめる」の行の案内は、押すと何が起きるかと、編集内容が変わらない事を 1 文で言う',()=>{
  const h=setup();
  const scoped=h.state.document.cutArchive!.entries.filter(entry=>cutBandKind(entry)==='scoped');
  for(const entry of scoped)expect(h.row(entry.id).getByText('「戻せるか確かめる」を押すと、編集内容は変えずに、戻せるかどうかと戻す長さを表示します。',{exact:true})).toBeTruthy();
  // 「押した時に計算します」は、押しても計算だけのように読める（実際の「このカットを戻す」は確かめたうえで戻す）。
  expect(h.view.queryByText(/押した時に計算します/)).toBeNull();
});
it('ロックで詰めた帯は「戻せるか確かめる」・選んだ帯・戻す位置の指定で本番を試し、開いた帯だけを編集のたびに作り直す',()=>{
  const h=setup();
  const scoped=h.state.document.cutArchive!.entries.filter(entry=>cutBandKind(entry)==='scoped');
  counted();
  fireEvent.click(h.row(scoped[0]!.id).getByRole('button',{name:'戻せるか確かめる'}));
  expect(counted()).toEqual({trial:1,length:0});
  expect(h.row(scoped[0]!.id).getByText(/戻ります。$/)).toBeTruthy();
  h.unrelatedEdit();
  expect(counted()).toEqual({trial:1,length:0});
  // 選んだ帯は一覧の中で見える所へ動かす（jsdom には無いので差し替える）。
  const previous=Element.prototype.scrollIntoView;Element.prototype.scrollIntoView=vi.fn();
  try{h.props.activeId=scoped[1]!.id;h.refresh();}finally{Element.prototype.scrollIntoView=previous;}
  expect(counted()).toEqual({trial:1,length:0});
  fireEvent.click(h.row(scoped[2]!.id).getByRole('checkbox',{name:/現在の再生位置/}));
  expect(counted()).toEqual({trial:1,length:0});
});
it('開いていないロックの帯でも「このカットを戻す」は本番を試してから送る',async()=>{
  const h=setup();
  const target=h.state.document.cutArchive!.entries.filter(entry=>cutBandKind(entry)==='scoped')[3]!;
  counted();
  fireEvent.click(h.row(target.id).getByRole('button',{name:'このカットを戻す'}));
  await waitFor(()=>expect(h.execute).toHaveBeenCalledWith(expect.objectContaining({type:'restore-cut',entryId:target.id})));
  expect(counted().trial).toBeGreaterThanOrEqual(1);
});
it('all-live の帯の「このカットを戻す」は、旧来の帯と同じく本番を試さずに送る',async()=>{
  const h=setup();
  const target=h.state.document.cutArchive!.entries.filter(entry=>cutBandKind(entry)==='all-live')[3]!;
  counted();
  fireEvent.click(h.row(target.id).getByRole('button',{name:'このカットを戻す'}));
  await waitFor(()=>expect(h.execute).toHaveBeenCalledWith(expect.objectContaining({type:'restore-cut',entryId:target.id})));
  expect(counted().trial).toBe(0);
});
