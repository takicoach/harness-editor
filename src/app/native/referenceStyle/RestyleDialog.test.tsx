/** @vitest-environment jsdom */
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {RestyleDialog} from './RestyleDialog';
import {DEFAULT_TEXT_APPEARANCE,type SequenceDocument} from '../../../core/sequence/model';
import {rational as r} from '../../../core/sequence/time';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const telop=(id:string,start:number,appearance:object|null)=>({id,name:id,trackId:'cap',startFrame:start,durationFrames:30,clock:{offset:r(0),rate:r(1),duration:r(30)},
  content:{kind:'telop' as const,data:{text:id},...(appearance?{textMode:'free' as const,appearance:{...DEFAULT_TEXT_APPEARANCE,...appearance}}:{})}});
const doc={schemaVersion:2,id:'d',name:'n',revision:0,fps:r(30),resolution:{width:1920,height:1080},sequenceEndFrame:120,background:'#000',assets:[],transcripts:[],transitions:[],
  ducking:{enabled:false,strength:'mid'},tracks:[{id:'cap',kind:'visual',name:'字幕',enabled:true}],clips:[telop('a',0,{}),telop('b',30,{}),telop('comp',60,null)]} as unknown as SequenceDocument;
const stubStyles=(styles:unknown[])=>vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({styles}),{status:200,headers:{'Content-Type':'application/json'}})));
it('lists targets, skipped captions with reasons and changed values, then applies one command',async()=>{
  stubStyles([{id:'s-20261203-abcdef',name:'Aさん風',createdAt:'',approved:{color:'#ffdc00'}}]);
  const apply=vi.fn(async()=>true),close=vi.fn();
  render(<RestyleDialog document={doc} onApply={apply} onClose={close}/>);
  expect(await screen.findByText('当てる字幕 2 件')).toBeTruthy();
  expect(screen.getByText('部品テロップ（スタイル一覧の見た目）')).toBeTruthy();
  // 色は名前と見本が主で、#rrggbb は控えめな添え書き。
  expect(screen.getAllByText('白')).toHaveLength(2);
  expect(screen.getAllByText('黄色')).toHaveLength(2);
  expect(screen.getAllByText('#ffdc00').every(node=>node.className==='style-ref-detail')).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'「Aさん風」を当てる'}));
  await vi.waitFor(()=>expect(apply).toHaveBeenCalledWith({type:'restyle-captions',clipIds:['a','b'],style:{color:'#ffdc00'}}));
  expect(close).toHaveBeenCalled();
});
it('stays open when the edit is refused, and says when no style is saved yet',async()=>{
  stubStyles([{id:'s-20261203-abcdef',name:'Aさん風',createdAt:'',approved:{color:'#ffdc00'}}]);
  const apply=vi.fn(async()=>false),close=vi.fn();
  render(<RestyleDialog document={doc} onApply={apply} onClose={close}/>);
  fireEvent.click(await screen.findByRole('button',{name:'「Aさん風」を当てる'}));
  await vi.waitFor(()=>expect(apply).toHaveBeenCalled());
  expect(close).not.toHaveBeenCalled();
  cleanup();stubStyles([]);
  render(<RestyleDialog document={doc} onApply={apply} onClose={close}/>);
  expect(await screen.findByText(/保存したスタイルがありません/)).toBeTruthy();
});
it('marks a value fitted to the document limit',async()=>{
  stubStyles([{id:'s-20261203-abcdef',name:'太い縁',createdAt:'',approved:{outlines:[{color:'#000000',widthRatio:0.05}]}}]);
  // 4K では画面の高さの 5% は 108px で、縁取りの上限 60px を超える。
  render(<RestyleDialog document={{...doc,resolution:{width:3840,height:2160}}} onApply={vi.fn(async()=>true)} onClose={()=>{}}/>);
  expect(await screen.findAllByText('上限に合わせました')).toHaveLength(2);
  expect(screen.getAllByText('黒・太い')).toHaveLength(2);
});
it('adds hand-adjusted captions only when the user ticks them (per row or all at once); component telops have no checkbox',async()=>{
  stubStyles([{id:'s-20261203-abcdef',name:'Aさん風',createdAt:'',approved:{color:'#ffdc00'}}]);
  const withHand={...doc,clips:[...doc.clips,telop('hand1',90,{color:'#ff0000'}),telop('hand2',120,{fontSize:90})]} as unknown as SequenceDocument;
  const apply=vi.fn(async()=>false);
  render(<RestyleDialog document={withHand} onApply={apply} onClose={()=>{}}/>);
  expect(await screen.findByText('当てる字幕 2 件')).toBeTruthy();
  const boxes=screen.getAllByRole('checkbox') as HTMLInputElement[];
  // まとめての 1 つと、手で直した 2 件ぶん。部品テロップ（comp）には無い。
  expect(boxes).toHaveLength(3);
  expect(boxes.every(box=>!box.checked)).toBe(true);
  fireEvent.click(screen.getByRole('checkbox',{name:'hand1'}));
  expect(screen.getByText('当てる字幕 3 件（手で直した字幕 1 件を含む）')).toBeTruthy();
  // 選んだ行は「当てる」側へ移り、「当てない」は残りの件数になる。
  const lists=()=>Array.from(document.querySelectorAll('.style-ref-plan ul')).map(list=>Array.from(list.querySelectorAll('.style-ref-name')).map(node=>node.textContent));
  expect(lists()).toEqual([['a','b','hand1'],['comp','hand2']]);
  expect(screen.getByText('当てない字幕 2 件')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'「Aさん風」を当てる'}));
  await vi.waitFor(()=>expect(apply).toHaveBeenLastCalledWith({type:'restyle-captions',clipIds:['a','b'],includeHandAdjusted:['hand1'],style:{color:'#ffdc00'}}));
  fireEvent.click(screen.getByRole('checkbox',{name:'手で直した字幕もまとめて当てる（2 件）'}));
  expect(lists()).toEqual([['a','b','hand1','hand2'],['comp']]);
  fireEvent.click(screen.getByRole('button',{name:'「Aさん風」を当てる'}));
  await vi.waitFor(()=>expect(apply).toHaveBeenLastCalledWith({type:'restyle-captions',clipIds:['a','b'],includeHandAdjusted:['hand1','hand2'],style:{color:'#ffdc00'}}));
  // 当てる側の行のチェックを外すと「当てない」へ戻る。
  fireEvent.click(screen.getByRole('checkbox',{name:'hand2'}));
  expect(lists()).toEqual([['a','b','hand1'],['comp','hand2']]);
  fireEvent.click(screen.getByRole('checkbox',{name:'手で直した字幕もまとめて当てる（2 件）'}));
  fireEvent.click(screen.getByRole('checkbox',{name:'手で直した字幕もまとめて当てる（2 件）'}));
  expect(screen.getByText('当てる字幕 2 件')).toBeTruthy();
});
