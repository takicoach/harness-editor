/** @vitest-environment jsdom */
import {useState} from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,within} from '@testing-library/react';
import {NativePlacementNotice,NativePlacementProgress} from './NativePlacementProgress';
import {editorAgentPost} from '../useEditorAgentConnection';
vi.mock('../useEditorAgentConnection',()=>({editorAgentPost:vi.fn()}));
const work={projectId:'case',id:'A',status:'running' as const,stages:[{name:'字幕',total:5,done:0}],done:0,stage:'字幕',startedAt:0,elapsedMs:0,canUndoGrouped:true};
const props={work,undoReady:true,prepareUndo:async()=>true,credentials:{sessionId:'s',sessionKey:'k'},onNotice:vi.fn()};
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.clearAllMocks();});
it('同じ工程名の二作業で、目に見えるIDとボタンの名前が同じ作業を指す',async()=>{
  const view=render(<><NativePlacementProgress {...props}/><NativePlacementProgress {...props} work={{...work,id:'B'}}/></>);
  expect(view.getByText('A')).toBeTruthy();expect(view.getByText('B')).toBeTruthy();
  const button=within(view.getByText('B').closest('section')!).getByRole('button',{name:/B.*止める|止める.*B/});
  await act(async()=>fireEvent.click(button));
  expect(editorAgentPost).toHaveBeenCalledWith('work-stop',expect.objectContaining({workId:'B'}));
});
it('非表示中は完了通知を取得せず、表示に戻った時だけ1回知らせる',async()=>{
  let hidden=true;vi.spyOn(document,'hidden','get').mockImplementation(()=>hidden);
  vi.mocked(editorAgentPost).mockResolvedValue({announce:true});
  render(<NativePlacementNotice {...props} notice={{projectId:'case',id:'A',done:5}}/>);
  expect(editorAgentPost).not.toHaveBeenCalled();
  hidden=false;await act(async()=>document.dispatchEvent(new Event('visibilitychange')));
  await act(async()=>document.dispatchEvent(new Event('visibilitychange')));
  expect(vi.mocked(editorAgentPost).mock.calls.map(([route])=>route)).toEqual(['work-notice','work-notice-shown']);
  expect(props.onNotice).toHaveBeenCalledTimes(1);
});
it('配置を見ていた画面には完了と取り消しを残し、新しく開いた画面は完了カードを表示しない',()=>{
  const complete={...work,status:'complete' as const,done:5,stages:[{name:'字幕',total:5,done:5}]};
  const view=render(<NativePlacementProgress {...props}/>);
  view.rerender(<NativePlacementProgress {...props} work={complete}/>);
  expect(view.getByRole('button',{name:'この作業で入った物をまとめて外す'})).toBeTruthy();
  view.unmount();
  expect(render(<NativePlacementProgress {...props} work={complete}/>).queryByRole('region')).toBeNull();
});
it('配置以外を含む束をまとめて外すボタンは出さず、束ごとの取り消しを案内する',()=>{
  const view=render(<NativePlacementProgress {...props}/>);
  const complete={...work,status:'complete' as const,done:5,canUndoGrouped:false};
  view.rerender(<NativePlacementProgress {...props} work={complete}/>);
  expect(view.queryByRole('button',{name:'この作業で入った物をまとめて外す'})).toBeNull();
  expect(view.getByText(/通常の取り消しで束ごとに/)).toBeTruthy();
});
it('通知を表示した画面だけが確認を返し、確認の再送で表示を繰り返さない',async()=>{
  vi.spyOn(document,'hidden','get').mockReturnValue(false);
  vi.mocked(editorAgentPost).mockImplementation(async route=>{
    if(route==='work-notice')return {announce:true};
    if(vi.mocked(editorAgentPost).mock.calls.filter(([route])=>route==='work-notice-shown').length===1)throw new Error('response lost');
    return {confirmed:true};
  });
  vi.useFakeTimers();
  try {
    render(<NativePlacementNotice {...props} notice={{projectId:'case',id:'A',done:5}}/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(2500);});
    expect(vi.mocked(editorAgentPost).mock.calls.map(([route])=>route)).toEqual(['work-notice','work-notice-shown','work-notice-shown']);
    expect(props.onNotice).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});
it('確認が期限まで届かず同じ通知がまた届いたら、表示は繰り返さず確認だけ送り直す',async()=>{
  vi.spyOn(document,'hidden','get').mockReturnValue(false);
  let offline=true;
  vi.mocked(editorAgentPost).mockImplementation(async route=>{
    if(route==='work-notice')return {announce:true};
    if(offline)throw new Error('offline');
    return {confirmed:true};
  });
  vi.useFakeTimers();
  try {
    const view=render(<NativePlacementNotice {...props} notice={{projectId:'case',id:'A',done:5}}/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(60_000);});
    const shown=()=>vi.mocked(editorAgentPost).mock.calls.filter(([route])=>route==='work-notice-shown').length;
    const before=shown();
    offline=false;
    view.rerender(<NativePlacementNotice {...props} notice={{projectId:'case',id:'A',done:5}}/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(100);});
    expect(shown()).toBe(before+1);
    expect(vi.mocked(editorAgentPost).mock.calls.filter(([route])=>route==='work-notice')).toHaveLength(1);
    expect(props.onNotice).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});
it('別の画面が期限切れの受領を取って消えた後、表示済みの画面は受領を取り直してから確認する（表示は 1 回）',async()=>{
  vi.spyOn(document,'hidden','get').mockReturnValue(false);
  let phase:'offline'|'taken'|'free'='offline';
  vi.mocked(editorAgentPost).mockImplementation(async route=>{
    if(route==='work-notice'){if(phase==='taken')phase='free';return {announce:true};}
    if(phase==='offline')throw new Error('offline');
    return {confirmed:phase==='free'};
  });
  vi.useFakeTimers();
  try {
    const view=render(<NativePlacementNotice {...props} notice={{projectId:'case',id:'A',done:5}}/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(60_000);});
    const routes=()=>vi.mocked(editorAgentPost).mock.calls.map(([route])=>route);
    const before=routes().length;
    phase='taken';
    view.rerender(<NativePlacementNotice {...props} notice={{projectId:'case',id:'A',done:5}}/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(100);});
    expect(routes().slice(before)).toEqual(['work-notice-shown','work-notice','work-notice-shown']);
    expect(props.onNotice).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it('取得中に非表示になった通知は、次に見える時まで表示しない',async()=>{
  let hidden=false;vi.spyOn(document,'hidden','get').mockImplementation(()=>hidden);
  let reply!:(result:{announce:boolean})=>void;
  vi.mocked(editorAgentPost).mockReturnValueOnce(new Promise(resolve=>{reply=resolve;})).mockResolvedValue({announce:true});
  render(<NativePlacementNotice {...props} notice={{projectId:'case',id:'A',done:5}}/>);
  hidden=true;await act(async()=>{reply({announce:true});});
  expect(props.onNotice).not.toHaveBeenCalled();
  expect(vi.mocked(editorAgentPost).mock.calls.map(([route])=>route)).toEqual(['work-notice']);
  hidden=false;await act(async()=>{document.dispatchEvent(new Event('visibilitychange'));});
  expect(vi.mocked(editorAgentPost).mock.calls.map(([route])=>route)).toEqual(['work-notice','work-notice','work-notice-shown']);
  expect(vi.mocked(editorAgentPost).mock.calls[1]?.[1]).toEqual(vi.mocked(editorAgentPost).mock.calls[0]?.[1]);expect(props.onNotice).toHaveBeenCalledTimes(1);
});

it('非表示中に A の受領と B の到着が続いても、表示に戻れば両方を順に知らせる',async()=>{
  let hidden=false;
  vi.spyOn(document,'hidden','get').mockImplementation(()=>hidden);
  let reply!:(result:{announce:boolean})=>void;
  vi.mocked(editorAgentPost).mockImplementationOnce(()=>new Promise(resolve=>{reply=resolve;})).mockResolvedValue({announce:true});
  const seen=vi.fn();
  function Screen({id,done}:{id:string;done:number}){
    const [toast,setToast]=useState('');
    return <><NativePlacementNotice {...props} notice={{projectId:'case',id,done}} toastVisible={!!toast}
      onNotice={message=>{seen(message);setToast(message);}}/><button onClick={()=>setToast('')}>閉じる</button>{toast}</>;
  }
  const view=render(<Screen id="A" done={5}/>);
  hidden=true;
  await act(async()=>reply({announce:true}));
  view.rerender(<Screen id="B" done={9}/>);
  expect(seen).not.toHaveBeenCalled();
  hidden=false;
  await act(async()=>document.dispatchEvent(new Event('visibilitychange')));
  expect(seen.mock.calls).toEqual([['AI の配置が完了しました（5 件）。']]);
  await act(async()=>fireEvent.click(view.getByText('閉じる')));
  expect(seen.mock.calls.map(([message])=>message)).toEqual(['AI の配置が完了しました（5 件）。','AI の配置が完了しました（9 件）。']);
});

it('受領中に隠れ、その間に他画面で配置を外した作業の通知は表示しない',async()=>{
  let hidden=false;
  vi.spyOn(document,'hidden','get').mockImplementation(()=>hidden);
  let reply!:(result:{announce:boolean})=>void;
  vi.mocked(editorAgentPost).mockImplementationOnce(()=>new Promise(resolve=>{reply=resolve;})).mockResolvedValue({announce:false});
  render(<NativePlacementNotice {...props} notice={{projectId:'case',id:'A',done:5}}/>);
  hidden=true;
  await act(async()=>reply({announce:true}));
  hidden=false;
  await act(async()=>document.dispatchEvent(new Event('visibilitychange')));
  expect(vi.mocked(editorAgentPost).mock.calls[1]?.[1]).toEqual(vi.mocked(editorAgentPost).mock.calls[0]?.[1]);
  expect(props.onNotice).not.toHaveBeenCalled();
});

it('クリック時に下書きの確定を断られたら、準備済みの画面でも取り消しを送らない',async()=>{
  const prepareUndo=vi.fn(async()=>false);
  const view=render(<NativePlacementProgress {...props} prepareUndo={prepareUndo}/>);
  view.rerender(<NativePlacementProgress {...props} prepareUndo={prepareUndo} work={{...work,status:'complete',done:5}}/>);
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'この作業で入った物をまとめて外す'})));
  expect(prepareUndo).toHaveBeenCalledOnce();
  expect(editorAgentPost).not.toHaveBeenCalled();
});
