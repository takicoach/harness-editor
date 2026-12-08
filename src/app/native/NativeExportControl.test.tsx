/** @vitest-environment jsdom */
import { projectExportUi } from './availableProjectExport';
import {act,cleanup,fireEvent,render,waitFor,within} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {NativeExportControl} from './NativeExportControl';
import * as nativeExport from '../../shared/nativeExport';
import * as notificationHistory from './notificationHistory';

const request=vi.hoisted(()=>vi.fn());
vi.mock('./api',async original=>({...await original<typeof import('./api')>(),nativeRequest:request}));
afterEach(()=>{cleanup();vi.restoreAllMocks();sessionStorage.clear();localStorage.clear();vi.clearAllMocks();});
const status={id:'job',projectId:'p',revision:5,contentHash:'a'.repeat(64),executionId:'exec',phase:'complete',completedFrames:30,totalFrames:30,createdAt:'2026-09-11T00:00:00.000Z',settings:{resolution:'720p',quality:'light'},outputResolution:{width:1280,height:720}};
function setup(){
  request.mockImplementation(async(_project,path)=>{
    if(path==='/export/list')return {jobs:[],total:0,nextOffset:null};
    if(path==='/session')return {sessionId:'session',document:{revision:5}};
    if(path==='/export/preflight')return {checked:1,referenceCount:1,issues:[]};
    if(path==='/export/request')return {job:null};
    if(path==='/export')return status;
    if(path==='/export/track/list')return {jobs:[]};
    throw new Error(path);
  });
  const save=vi.fn(async()=>true),props={projectId:'p',revision:5,resolution:{width:1920,height:1080},disabled:false,save};
  return {props,save};
}

it('queues another saved export with its own settings while the current job is running',async()=>{
  const {props,save}=setup(),normal=request.getMockImplementation()!;
  const active={...status,id:'active',phase:'rendering'};
  const queued={...status,id:'queued',phase:'queued',notice:'ほかの処理が終わるのを待っています。'};
  request.mockImplementation(async(...args)=>{
    if(args[1]==='/export/list')return {jobs:[active],total:1,nextOffset:null};
    if(args[1]==='/export')return queued;
    return normal(...args);
  });
  const view=render(<NativeExportControl {...props}/>);
  const button=await view.findByRole('button',{name:'書き出し中…'});
  fireEvent.click(button);
  fireEvent.click(view.getByRole('button',{name:'追加の書き出し設定'}));
  fireEvent.change(view.getByLabelText('書き出し画質'),{target:{value:'light'}});
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'キューに追加'})));
  expect(save).toHaveBeenCalledOnce();
  expect(request.mock.calls.find(call=>call[1]==='/export')?.[2]).toMatchObject({
    queue:true,expectedRevision:5,settings:{quality:'light'},
  });
  expect(view.getByText(queued.notice)).toBeTruthy();
});

it('moves keyboard focus into export settings and restores it on Escape',async()=>{
  const {props}=setup(),view=render(<NativeExportControl {...props}/>);
  const trigger=await view.findByRole('button',{name:/^書き出し$/});
  await waitFor(()=>expect((trigger as HTMLButtonElement).disabled).toBe(false));
  trigger.focus();
  fireEvent.click(trigger,{detail:0});
  const panel=view.getByRole('region',{name:'動画の書き出し'});
  expect(document.activeElement).toBe(panel);
  fireEvent.keyDown(panel,{key:'Escape',code:'Escape'});
  expect(view.queryByRole('region',{name:'動画の書き出し'})).toBeNull();
  expect(document.activeElement).toBe(trigger);
});
it('leaves the export panel open when Escape belongs to an open select or IME composition', async () => {
  const {props}=setup(),view=render(<NativeExportControl {...props}/>);
  const trigger=await view.findByRole('button',{name:/^書き出し$/});
  await waitFor(()=>expect((trigger as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(trigger);
  const panel=view.getByRole('region',{name:'動画の書き出し'});
  const select=view.getByLabelText('書き出し画質');
  const match=vi.spyOn(select,'matches').mockImplementation(selector=>selector===':open');
  fireEvent.keyDown(select,{key:'Escape',code:'Escape'});
  expect(view.getByRole('region',{name:'動画の書き出し'})).toBe(panel);
  match.mockReturnValue(false);
  fireEvent.keyDown(panel,{key:'Escape',code:'Escape',isComposing:true});
  fireEvent.keyDown(panel,{key:'Escape',code:'Escape',keyCode:229});
  expect(view.getByRole('region',{name:'動画の書き出し'})).toBe(panel);
  fireEvent.keyDown(select,{key:'Escape',code:'Escape'});
  expect(view.queryByRole('region',{name:'動画の書き出し'})).toBeNull();
});
it('opens settings without saving, then freezes chosen settings only when the user starts',async()=>{
  const {props,save}=setup(),view=render(<NativeExportControl {...props}/>);
  await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(view.getByText('書き出し'));expect(save).not.toHaveBeenCalled();
  expect(view.getByRole('option',{name:'720p・軽量（1280×720）'})).toBeTruthy();
  fireEvent.change(view.getByLabelText('書き出し解像度'),{target:{value:'720p'}});
  fireEvent.change(view.getByLabelText('書き出し画質'),{target:{value:'light'}});
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  expect(save).toHaveBeenCalledTimes(1);
  expect(request.mock.calls.filter(call=>call[1]==='/export')).toEqual([['p','/export',{sessionId:'session',expectedRevision:5,executionId:expect.any(String),settings:{resolution:'720p',quality:'light'}}]]);
  expect(view.getAllByText('720p · 1280×720 · 軽量 · 今までの方式').length).toBeGreaterThan(0);
});
it('shows the fallback notice only on a completed export, never on a failed record that carries one',async()=>{
  const {props}=setup(),normal=request.getMockImplementation()!,notice='速い方式で書き出せなかったので、今までの方式で書き出しました。';
  for(const [record,shown] of [[{...status,notice},true],[{...status,phase:'failed',error:'boom',notice},false]] as const){
    request.mockImplementation(async(...args)=>args[1]==='/export'?record:normal(...args));
    const view=render(<NativeExportControl {...props}/>);await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(view.getByText('書き出し'));await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
    await waitFor(()=>expect(view.getByText(/開始/,{selector:'p'})).toBeTruthy());
    expect(!!view.queryByText(notice)).toBe(shown);if(!shown)expect(view.getByRole('alert').textContent).toContain('boom');
    view.unmount();sessionStorage.clear();
  }
});
it('explains a full disk and opens settings without starting another video export',async()=>{
  const {props,save}=setup(),normal=request.getMockImplementation()!;
  const error='書き出しに必要な空き容量が足りません（必要: 約 3.1 GB・空き: 1.0 GB）。';
  request.mockImplementation(async(...args)=>args[1]==='/export'?{...status,phase:'failed',error}:normal(...args));
  const view=render(<NativeExportControl {...props}/>);
  await waitFor(()=>expect(view.getByRole('button',{name:'書き出し'})).toHaveProperty('disabled',false));
  fireEvent.click(view.getByRole('button',{name:'書き出し'}));
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  const alert=view.getByRole('alert');
  expect(alert.textContent).toContain('保存先の空き容量が足りません。');
  expect(alert.textContent).toContain('空きを増やすか、解像度や画質を下げて');
  expect(within(alert).getByText(error)).toBeTruthy();
  fireEvent.click(view.getByRole('button',{name:'書き出し設定を見直す'}));
  const settings=view.getByRole('group',{name:'書き出し設定'});
  expect(document.activeElement).toBe(settings);
  expect(within(settings).getByRole('button',{name:'書き出し開始'})).toBeTruthy();
  expect(save).toHaveBeenCalledOnce();
  expect(request.mock.calls.filter(call=>call[1]==='/export')).toHaveLength(1);
});
it.each([
  ['素材「main.mp4」が変更されています。保存時の素材を復元してください','書き出しに使う素材が、保存した時から変わっています。'],
  ['読み取り中に素材が変更されました','書き出しに使う素材が、保存した時から変わっています。'],
  ['保存時の素材と内容が一致しません','書き出しに使う素材が、保存した時から変わっています。'],
  ['参照素材を読み取れません。接続と登録情報を確認してください','書き出しに使う素材を読み取れませんでした。'],
])('names the source as the cause of a failed export (%s), not a generic stop',async(error,cause)=>{
  const {props}=setup(),normal=request.getMockImplementation()!;
  request.mockImplementation(async(...args)=>args[1]==='/export'?{...status,phase:'failed',error}:normal(...args));
  const view=render(<NativeExportControl {...props}/>);
  await waitFor(()=>expect(view.getByRole('button',{name:'書き出し'})).toHaveProperty('disabled',false));
  fireEvent.click(view.getByRole('button',{name:'書き出し'}));
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  const alert=view.getByRole('alert');
  expect(within(alert).getByText(cause,{selector:'strong'})).toBeTruthy();
  expect(alert.textContent).not.toContain('途中で止まりました');
  expect(within(alert).getByText(error)).toBeTruthy();
});
it('shows named offline sources before creating any export request',async()=>{
 const {props}=setup(),normal=request.getMockImplementation()!;
 request.mockImplementation(async(...args)=>args[1]==='/export/preflight'?{checked:2,referenceCount:2,issues:[{assetId:'source-a',name:'撮影.mov',message:'参照先が見つかりません。接続を確認してください。'},{assetId:'source-b',name:'音声.wav',message:'素材が変更されています。'}]}:normal(...args));
 const view=render(<NativeExportControl {...props}/>);await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));fireEvent.click(view.getByText('書き出し'));
 await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
 expect(view.getByRole('alert').textContent).toContain('撮影.mov');expect(view.getByRole('alert').textContent).toContain('音声.wav');
 expect(request.mock.calls.some(args=>args[1]==='/export')).toBe(false);expect(sessionStorage.getItem('harness.native.export.pending:p')).toBeNull();
 request.mockImplementation(normal);await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
 expect(request.mock.calls.filter(args=>args[1]==='/export')).toHaveLength(1);
});
it('waits for source checks and does not start the old project after switching',async()=>{
 const {props}=setup(),normal=request.getMockImplementation()!;let finish!:(value:unknown)=>void;
 request.mockImplementation(async(...args)=>args[1]==='/export/preflight'?new Promise(resolve=>{finish=resolve;}):normal(...args));
 const view=render(<NativeExportControl {...props}/>);await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));fireEvent.click(view.getByText('書き出し'));
 await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
 expect(view.getByRole('progressbar',{name:'素材と接続を確認しています'})).toBeDefined();expect(request.mock.calls.some(args=>args[1]==='/export')).toBe(false);
 view.rerender(<NativeExportControl {...props} projectId="other"/>);
 await act(async()=>finish({checked:1,referenceCount:1,issues:[]}));
 expect(request.mock.calls.some(args=>args[1]==='/export')).toBe(false);expect(sessionStorage.getItem('harness.native.export.pending:p')).toBeNull();
});
it('keeps the exact settings and saved revision across an uncertain response, reload and replay',async()=>{
  const {props,save}=setup(),normal=request.getMockImplementation()!;
  request.mockImplementation(async(...args)=>{if(args[1]==='/export')throw new Error('connection lost');return normal(...args);});
  const view=render(<NativeExportControl {...props}/>);
  await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(view.getByText('書き出し'));fireEvent.change(view.getByLabelText('書き出し解像度'),{target:{value:'720p'}});
  fireEvent.change(view.getByLabelText('書き出し画質'),{target:{value:'light'}});
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  const first=request.mock.calls.find(call=>call[1]==='/export')![2];
  expect(JSON.parse(sessionStorage.getItem('harness.native.export.pending:p')!)).toEqual(first);
  localStorage.setItem('sme:render-preset',JSON.stringify({resolution:'full',quality:'high'}));
  view.unmount();request.mockImplementation(normal);
  const restored=render(<NativeExportControl {...props} revision={9}/>);
  await waitFor(()=>expect((restored.getByRole('button',{name:'開始状況を再確認'}) as HTMLButtonElement).disabled).toBe(false));
  await act(async()=>fireEvent.click(restored.getByRole('button',{name:'開始状況を再確認'})));
  expect(request.mock.calls.filter(call=>call[1]==='/export').map(call=>call[2])).toEqual([first,first]);
  expect(save).toHaveBeenCalledTimes(1);expect(sessionStorage.getItem('harness.native.export.pending:p')).toBeNull();
  expect(JSON.parse(localStorage.getItem('sme:render-preset')!)).toEqual({resolution:'full',quality:'high'});
});
it('inherits legacy resolution and quality without sending its output name or ducking to native export',async()=>{
  localStorage.setItem('sme:render-preset',JSON.stringify({resolution:'1080p',quality:'standard',outputName:'old-project.mp4',ducking:{enabled:true,strength:'mid'}}));
  const {props}=setup(),view=render(<NativeExportControl {...props}/>);
  await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));fireEvent.click(view.getByText('書き出し'));
  expect((view.getByLabelText('書き出し解像度') as HTMLSelectElement).value).toBe('1080p');
  expect((view.getByLabelText('書き出し画質') as HTMLSelectElement).value).toBe('standard');
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  expect(request.mock.calls.find(call=>call[1]==='/export')![2].settings).toEqual({resolution:'1080p',quality:'standard'});
  expect(JSON.parse(localStorage.getItem('sme:render-preset')!)).toEqual({resolution:'1080p',quality:'standard',ducking:{enabled:true,strength:'mid'}});
});
it.each(['corrupt','read-denied','write-denied'] as const)('continues export with %s preference storage',async failure=>{
  if(failure==='corrupt')localStorage.setItem('sme:render-preset','{broken');
  if(failure==='read-denied')vi.spyOn(window,'localStorage','get').mockImplementation(()=>{throw new Error('storage denied');});
  if(failure==='write-denied'){
    const set=Storage.prototype.setItem;
    vi.spyOn(Storage.prototype,'setItem').mockImplementation(function(this:Storage,key:string,value:string){if(this===window.localStorage)throw new Error('quota exceeded');set.call(this,key,value);});
  }
  const {props,save}=setup(),view=render(<NativeExportControl {...props}/>);
  await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));fireEvent.click(view.getByText('書き出し'));
  expect((view.getByLabelText('書き出し解像度') as HTMLSelectElement).value).toBe('full');
  expect((view.getByLabelText('書き出し画質') as HTMLSelectElement).value).toBe('high');
  fireEvent.change(view.getByLabelText('書き出し解像度'),{target:{value:'720p'}});fireEvent.change(view.getByLabelText('書き出し画質'),{target:{value:'light'}});
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  expect(save).toHaveBeenCalledTimes(1);expect(request.mock.calls.find(call=>call[1]==='/export')![2].settings).toEqual({resolution:'720p',quality:'light'});
  expect(view.queryByRole('alert')).toBeNull();
});
it('remembers started settings across a new mount, but does not remember an unstarted selection',async()=>{
  const {props}=setup(),view=render(<NativeExportControl {...props}/>);
  await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));fireEvent.click(view.getByText('書き出し'));
  fireEvent.change(view.getByLabelText('書き出し解像度'),{target:{value:'720p'}});fireEvent.change(view.getByLabelText('書き出し画質'),{target:{value:'light'}});
  expect(localStorage.getItem('sme:render-preset')).toBeNull();
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  expect(JSON.parse(localStorage.getItem('sme:render-preset')!)).toEqual({resolution:'720p',quality:'light'});
  view.unmount();const next=render(<NativeExportControl {...props}/>);
  await waitFor(()=>expect((next.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));fireEvent.click(next.getByText('書き出し'));
  expect((next.getByLabelText('書き出し解像度') as HTMLSelectElement).value).toBe('720p');expect((next.getByLabelText('書き出し画質') as HTMLSelectElement).value).toBe('light');
});
it('restores and exports named resolution, format and bitrate after mounting again',async()=>{
  const {props}=setup(),view=render(<NativeExportControl {...props}/>);
  await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(view.getByText('書き出し'));
  fireEvent.change(view.getByLabelText('書き出し解像度'),{target:{value:'1080p'}});
  fireEvent.change(view.getByLabelText('書き出し形式'),{target:{value:'mov'}});
  fireEvent.change(view.getByLabelText('映像ビットレートの目安'),{target:{value:'12'}});
  fireEvent.click(view.getByText('プリセットに名前を付けて保存'));
  fireEvent.change(view.getByLabelText('プリセット名'),{target:{value:'発表会'}});
  fireEvent.click(view.getByRole('button',{name:'書き出しプリセットを保存'}));
  expect(view.getByText('「発表会」を保存しました。')).toBeTruthy();

  view.unmount();
  const reopened=render(<NativeExportControl {...props}/>);
  await waitFor(()=>expect((reopened.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(reopened.getByText('書き出し'));
  fireEvent.change(reopened.getByLabelText('保存したプリセット'),{target:{value:'発表会'}});
  expect((reopened.getByLabelText('書き出し解像度') as HTMLSelectElement).value).toBe('1080p');
  expect((reopened.getByLabelText('書き出し形式') as HTMLSelectElement).value).toBe('mov');
  expect((reopened.getByLabelText('映像ビットレートの目安') as HTMLSelectElement).value).toBe('12');
  await act(async()=>fireEvent.click(reopened.getByRole('button',{name:'書き出し開始'})));
  expect(request.mock.calls.find(call=>call[1]==='/export')![2].settings).toEqual({
    resolution:'1080p',quality:'high',container:'mov',bitrateMbps:12,
  });
});
it('does not enqueue export after save rejection and preserves the chosen settings for retry',async()=>{
  const {props,save}=setup();save.mockResolvedValue(false);const view=render(<NativeExportControl {...props}/>);
  await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(view.getByText('書き出し'));fireEvent.change(view.getByLabelText('書き出し画質'),{target:{value:'standard'}});
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  expect(request.mock.calls.some(call=>call[1]==='/export')).toBe(false);
  expect((view.getByLabelText('書き出し画質') as HTMLSelectElement).value).toBe('standard');
  expect(sessionStorage.getItem('harness.native.export.pending:p')).toBeNull();
});
it('reports setting validation failure, releases starting, and allows a corrected retry',async()=>{
  const {props,save}=setup(),view=render(<NativeExportControl {...props}/>);
  await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));fireEvent.click(view.getByText('書き出し'));
  vi.spyOn(nativeExport,'nativeExportSettings').mockImplementationOnce(()=>{throw new Error('invalid export setting');});
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  expect(view.getByRole('alert').textContent).toBe('invalid export setting');
  expect((view.getByRole('group',{name:'書き出し設定'}) as HTMLFieldSetElement).disabled).toBe(false);
  expect(save).not.toHaveBeenCalled();expect(request.mock.calls.some(call=>call[1]==='/export')).toBe(false);
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  expect(save).toHaveBeenCalledTimes(1);expect(view.queryByRole('alert')).toBeNull();
});
it('clears a previous failure when opening fresh settings',async()=>{
  const {props,save}=setup();save.mockRejectedValueOnce(new Error('save failed'));
  const view=render(<NativeExportControl {...props}/>);
  await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));fireEvent.click(view.getByText('書き出し'));
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  expect(view.getByRole('alert').textContent).toBe('save failed');
  fireEvent.click(view.getByRole('button',{name:'書き出しパネルを閉じる'}));fireEvent.click(view.getByRole('button',{name:'書き出し'}));
  expect(view.queryByRole('alert')).toBeNull();expect(save).toHaveBeenCalledTimes(1);
});
it('retains the uncertain-request error during pending replay, then clears it on acceptance',async()=>{
  const {props}=setup(),normal=request.getMockImplementation()!;
  request.mockImplementation(async(...args)=>{if(args[1]==='/export')throw new Error('connection lost');return normal(...args);});
  const view=render(<NativeExportControl {...props}/>);
  await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));fireEvent.click(view.getByText('書き出し'));
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  expect(view.getByRole('alert').textContent).toBe('connection lost');
  let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
  request.mockImplementation(async(...args)=>{if(args[1]==='/export'){await gate;return status;}return normal(...args);});
  try{
    await act(async()=>fireEvent.click(view.getByRole('button',{name:'開始状況を再確認'})));
    expect(view.getByRole('alert').textContent).toBe('connection lost');
  }finally{await act(async()=>release());}
  expect(view.queryByRole('alert')).toBeNull();
});
it('distinguishes known history settings without inventing settings for old records',async()=>{
  const {props}=setup(),normal=request.getMockImplementation()!;
  const {settings:_settings,outputResolution:_resolution,...legacy}=status;
  request.mockImplementation(async(...args)=>args[1]==='/export/list'?{jobs:[
    {...status,id:'full',settings:{resolution:'full',quality:'high'},outputResolution:{width:640,height:360}},
    {...status,id:'small',outputResolution:{width:426,height:240}},
    {...legacy,id:'old'},
  ],total:3,nextOffset:null}:normal(...args));
  const view=render(<NativeExportControl {...props}/>);
  await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));fireEvent.click(view.getByText('書き出し'));
  fireEvent.click(view.getByText('書き出し履歴（3件）'));
  const buttons=within(view.getByRole('list',{name:'書き出し履歴'})).getAllByRole('button');
  expect(buttons[0]!.textContent).toContain('そのまま · 640×360 · 高画質');
  expect(buttons[1]!.textContent).toContain('720p · 426×240 · 軽量');
  expect(buttons[2]!.textContent).not.toMatch(/そのまま|1080p|720p|×|高画質|標準|軽量/);
});
it('does not report a job that was already complete when the screen opened, nor one picked from history',async()=>{
  const {props}=setup(),normal=request.getMockImplementation()!,onComplete=vi.fn();
  request.mockImplementation(async(...args)=>args[1]==='/export/list'?{jobs:[status,{...status,id:'older'}],total:2,nextOffset:null}:normal(...args));
  const view=render(<NativeExportControl {...props} onComplete={onComplete}/>);
  await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(view.getByRole('button',{name:'書き出し結果を表示'}));fireEvent.click(view.getByText('書き出し履歴（2件）'));
  fireEvent.click(within(view.getByRole('list',{name:'書き出し履歴'})).getAllByRole('button')[1]!);
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,700));});
  expect(onComplete).not.toHaveBeenCalled();
});
it('reports the running → complete transition of a started job exactly once',async()=>{
  const {props}=setup(),normal=request.getMockImplementation()!,onComplete=vi.fn();
  const running={...status,phase:'rendering',completedFrames:10};let polls=0,started=false;
  request.mockImplementation(async(...args)=>{
    if(args[1]==='/export'){started=true;return running;}
    if(args[1]==='/export/list')return {jobs:started?[running]:[],total:started?1:0,nextOffset:null};
    if(args[1]==='/export/status'){polls++;return polls<2?running:status;}
    return normal(...args);
  });
  const view=render(<NativeExportControl {...props} onComplete={onComplete}/>);
  await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));fireEvent.click(view.getByText('書き出し'));
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  expect(onComplete).not.toHaveBeenCalled();
  await waitFor(()=>expect(onComplete).toHaveBeenCalledTimes(1),{timeout:3000});
  expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({id:'job',phase:'complete'}));
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,700));});
  expect(onComplete).toHaveBeenCalledTimes(1);
});
it('reports a job recovered complete after a lost start response once, including the replay after reload',async()=>{
  const {props}=setup(),normal=request.getMockImplementation()!,onComplete=vi.fn();
  request.mockImplementation(async(...args)=>{
    if(args[1]==='/export')throw new Error('connection lost');
    if(args[1]==='/export/request')return {job:status};
    return normal(...args);
  });
  const view=render(<NativeExportControl {...props} onComplete={onComplete}/>);
  await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));fireEvent.click(view.getByText('書き出し'));
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  expect(onComplete).toHaveBeenCalledTimes(1);
  view.unmount();
  sessionStorage.setItem('harness.native.export.pending:p',JSON.stringify({sessionId:'session',expectedRevision:5,executionId:'exec'}));
  const reloaded=vi.fn();render(<NativeExportControl {...props} onComplete={reloaded}/>);
  await waitFor(()=>expect(reloaded).toHaveBeenCalledTimes(1));
});
it('reports a running job it found on opening when that job completes',async()=>{
  const {props}=setup(),normal=request.getMockImplementation()!,onComplete=vi.fn();
  const running={...status,phase:'rendering',completedFrames:10};
  request.mockImplementation(async(...args)=>{
    if(args[1]==='/export/list')return {jobs:[running],total:1,nextOffset:null};
    if(args[1]==='/export/status')return status;
    return normal(...args);
  });
  render(<NativeExportControl {...props} onComplete={onComplete}/>);
  await waitFor(()=>expect(onComplete).toHaveBeenCalledTimes(1),{timeout:3000});
});
it('suppresses a repeated complete delivery for the same job even after onComplete is swapped by a rerender',async()=>{
  const {props}=setup(),normal=request.getMockImplementation()!;
  const first=vi.fn(),second=vi.fn();
  const running={...status,phase:'rendering',completedFrames:10};
  let listCalls=0;let statusCalls=0;let releaseList!:()=>void;
  const listGate=new Promise<void>(resolve=>{releaseList=resolve;});
  request.mockImplementation(async(...args)=>{
    if(args[1]==='/export')return running;
    if(args[1]==='/export/list'){
      listCalls++;
      if(listCalls===1)return {jobs:[],total:0,nextOffset:null};
      await listGate;
      // A stale snapshot: by the time this resolves the job already completed once,
      // but the list still shows the job running.
      return {jobs:[running],total:1,nextOffset:null};
    }
    if(args[1]==='/export/status'){statusCalls++;return status;}
    return normal(...args);
  });
  const view=render(<NativeExportControl {...props} onComplete={first}/>);
  await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(view.getByText('書き出し'));
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  await waitFor(()=>expect(first).toHaveBeenCalledTimes(1),{timeout:3000});
  view.rerender(<NativeExportControl {...props} onComplete={second}/>);
  const statusBefore=statusCalls;
  releaseList();
  // Letting the stale list resolve reinstates a running entry, restarting the poller,
  // which then receives the same job complete a second time. Prove that re-poll really
  // happened (existence check) before asserting it was not reported again; otherwise a
  // poller that never restarted would pass this test vacuously.
  // The status response is handled (notifyComplete) in the microtasks right after the mocked
  // request resolves, so by the time waitFor observes the call, the repeated delivery has been decided.
  await waitFor(()=>expect(statusCalls).toBeGreaterThan(statusBefore),{timeout:3000});
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).not.toHaveBeenCalled();
});
it('reports completion found in the list refreshed right after accepting a job that finished in between',async()=>{
  const {props}=setup(),normal=request.getMockImplementation()!,onComplete=vi.fn();
  const running={...status,phase:'rendering',completedFrames:10};let listCalls=0;
  request.mockImplementation(async(...args)=>{
    if(args[1]==='/export')return running;
    if(args[1]==='/export/list'){
      listCalls++;
      return listCalls===1?{jobs:[],total:0,nextOffset:null}:{jobs:[status],total:1,nextOffset:null};
    }
    // The poller itself must not be what reports completion in this scenario.
    if(args[1]==='/export/status')return running;
    return normal(...args);
  });
  const view=render(<NativeExportControl {...props} onComplete={onComplete}/>);
  await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(view.getByText('書き出し'));
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  await waitFor(()=>expect(onComplete).toHaveBeenCalledTimes(1),{timeout:3000});
  expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({id:'job',phase:'complete'}));
});
it('受付の直後に失敗した書き出しは、一覧の取り直しで失敗と理由を表示し、「素材を確認中」のまま止まらない',async()=>{
  const {props}=setup(),normal=request.getMockImplementation()!;
  const preparing={...status,phase:'preparing',completedFrames:0};
  const failed={...status,phase:'failed',completedFrames:0,error:'素材が書き換えられたため書き出しを中止しました'};
  let listCalls=0;
  request.mockImplementation(async(...args)=>{
    if(args[1]==='/export')return preparing;
    if(args[1]==='/export/list'){listCalls++;return listCalls===1?{jobs:[],total:0,nextOffset:null}:{jobs:[failed],total:1,nextOffset:null};}
    // 失敗した書き出しは実行中ではないので、状態の取得（poller）は始まらない。
    if(args[1]==='/export/status')throw new Error('poller must not run');
    return normal(...args);
  });
  const view=render(<NativeExportControl {...props}/>);
  await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(view.getByText('書き出し'));
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  await waitFor(()=>expect(listCalls).toBe(2));
  await waitFor(()=>expect(view.getByRole('alert').textContent).toContain('素材が書き換えられたため書き出しを中止しました'));
  expect(view.queryByText('素材を確認中')).toBeNull();
  expect(view.queryByRole('button',{name:'中止'})).toBeNull();
});
it('routes a throwing onComplete to the notification history, not the export panel error',async()=>{
  const {props}=setup(),onComplete=vi.fn(()=>{throw new Error('listener boom');});
  const spy=vi.spyOn(notificationHistory,'reportEditorError').mockImplementation(()=>{});
  const view=render(<NativeExportControl {...props} onComplete={onComplete}/>);
  await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(view.getByText('書き出し'));
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  expect(onComplete).toHaveBeenCalledTimes(1);
  expect(spy).toHaveBeenCalledWith('p',expect.any(String),'listener boom');
  expect(view.queryByRole('alert')).toBeNull();
});
/** setup() with GET /export/engines answering `engines` (or failing), /export echoing the settings it was sent and
 * the list holding the job it started. */
function setupEngines(engines:unknown){
  const result=setup(),normal=request.getMockImplementation()!;let started:unknown=null;
  request.mockImplementation(async(...args)=>{
    if(args[1]==='/export/engines'){if(engines instanceof Error)throw engines;return engines;}
    if(args[1]==='/export'){started={...status,settings:args[2].settings,outputResolution:{width:1920,height:1080}};return started;}
    if(args[1]==='/export/list')return {jobs:started?[started]:[],total:started?1:0,nextOffset:null};
    return normal(...args);
  });
  return result;
}
const engineRadio=(view:ReturnType<typeof render>,name:string)=>view.queryByRole('radio',{name}) as HTMLInputElement|null;
const fastRadio=(view:ReturnType<typeof render>)=>engineRadio(view,'速い方式（おすすめ）'),oldRadio=(view:ReturnType<typeof render>)=>engineRadio(view,'今までの方式');
async function openSettings(view:ReturnType<typeof render>){
  await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));
  await act(async()=>{});fireEvent.click(view.getByText('書き出し'));
}
const exportSettingsSent=()=>request.mock.calls.filter(call=>call[1]==='/export').map(call=>call[2].settings);
it.each([
  ['the engines answer that this machine cannot',{canvas:{available:false,reason:'速い書き出しは Apple シリコンの Mac でだけ使えます'}}],
  ['the engines request fails',new Error('connection lost')],
  ['the engines answer is not the expected shape',{canvas:null}],
])('shows no engine choice when %s, and names no engine (the server falls back to the old method)',async(_case,engines)=>{
  localStorage.setItem('harness.nativeExport.engine','screenshot');
  const {props}=setupEngines(engines),view=render(<NativeExportControl {...props}/>);
  await openSettings(view);
  await waitFor(()=>expect(request).toHaveBeenCalledWith('p','/export/engines',undefined,expect.anything()));await act(async()=>{});
  expect(fastRadio(view)).toBeNull();
  expect(view.queryByRole('alert')).toBeNull();
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  expect(exportSettingsSent()).toEqual([{resolution:'full',quality:'high'}]);
  // The remembered choice stays for a machine (or a moment) where the choice is offered.
  expect(localStorage.getItem('harness.nativeExport.engine')).toBe('screenshot');
});
it('offers the fast method as the default (nothing stored), names no engine so the default decides, and shows the method in the result and history',async()=>{
  const {props}=setupEngines({canvas:{available:true}}),view=render(<NativeExportControl {...props}/>);
  await openSettings(view);
  await waitFor(()=>expect(fastRadio(view)).not.toBeNull());
  expect(fastRadio(view)!.checked).toBe(true);expect(oldRadio(view)!.checked).toBe(false);
  expect(view.queryByText('試験中',{exact:false})).toBeNull();
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  expect(exportSettingsSent()).toEqual([{resolution:'full',quality:'high'}]);
  expect(localStorage.getItem('harness.nativeExport.engine')).toBeNull();
  // The server's answer carries the engine it chose.
  const summary='そのまま · 1920×1080 · 高画質 · 今までの方式';
  expect(view.getByText(summary,{selector:'p'})).toBeTruthy();
  expect(view.getByText(summary,{selector:'li span'})).toBeTruthy();
  // The old dialog's shared preset never carries the engine.
  expect(JSON.parse(localStorage.getItem('sme:render-preset')!)).toEqual({resolution:'full',quality:'high'});
});
it('names the old method only when it is chosen, and remembers that choice under the same key',async()=>{
  const {props}=setupEngines({canvas:{available:true}}),view=render(<NativeExportControl {...props}/>);
  await openSettings(view);
  await waitFor(()=>expect(oldRadio(view)).not.toBeNull());
  fireEvent.click(oldRadio(view)!);expect(oldRadio(view)!.checked).toBe(true);
  expect(localStorage.getItem('harness.nativeExport.engine')).toBeNull();
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  expect(exportSettingsSent()).toEqual([{resolution:'full',quality:'high',engine:'screenshot'}]);
  expect(localStorage.getItem('harness.nativeExport.engine')).toBe('screenshot');
  view.unmount();
  const next=render(<NativeExportControl {...props}/>);
  await openSettings(next);
  await waitFor(()=>expect(oldRadio(next)).not.toBeNull());
  expect(oldRadio(next)!.checked).toBe(true);
  // Choosing the fast method again forgets the old-method record: the default is the fast method.
  fireEvent.click(fastRadio(next)!);
  await act(async()=>fireEvent.click(next.getByRole('button',{name:'書き出し開始'})));
  expect(localStorage.getItem('harness.nativeExport.engine')).toBeNull();
});
it('treats a choice saved by the old switch ("canvas") as the fast method, and keeps the fast choice at another resolution with a note (the server uses the old method there)',async()=>{
  localStorage.setItem('sme:render-preset',JSON.stringify({resolution:'720p',quality:'light'}));
  localStorage.setItem('harness.nativeExport.engine','canvas');
  const {props}=setupEngines({canvas:{available:true}}),view=render(<NativeExportControl {...props}/>);
  await openSettings(view);
  await waitFor(()=>expect(fastRadio(view)).not.toBeNull());
  expect(fastRadio(view)!.checked).toBe(true);
  expect(view.getByText('速い方式は解像度「そのまま」の時だけ使えます。今の解像度では今までの方式で書き出します。')).toBeTruthy();
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  expect(exportSettingsSent()).toEqual([{resolution:'720p',quality:'light'}]);
});
it('disabledReason があれば書き出しを押せず、理由を title と見える補足文で示す',async()=>{
  const {props}=setup(),view=render(<NativeExportControl {...props} disabledReason="試し表示中は書き出せません"/>);
  await waitFor(()=>expect(request).toHaveBeenCalledWith('p','/export/list',undefined,expect.anything()));await act(async()=>{});
  const button=view.getByText('書き出し') as HTMLButtonElement;
  expect(button.disabled).toBe(true);expect(button.title).toBe('試し表示中は書き出せません');
  expect(view.getByText('試し表示中は書き出せません',{selector:':not(button)'})).toBeTruthy();
  // 理由が外れれば押せる（読み込み中で無効だったのではないことの確認）。
  view.rerender(<NativeExportControl {...props}/>);
  expect(button.disabled).toBe(false);expect(button.title).toBe('');expect(view.queryByText('試し表示中は書き出せません')).toBeNull();
});

it('shows the target editor heading toggle only when its export panel is installed, and opens it on demand',async()=>{
  const {props}=setup(),view=render(<NativeExportControl {...props}/>);
  await waitFor(()=>expect((view.getByText('書き出し') as HTMLButtonElement).disabled).toBe(false));fireEvent.click(view.getByText('書き出し'));
  expect(view.queryByRole('region',{name:'トラック型 向けに書き出す'})).toBeNull();
  if(!projectExportUi){expect(view.queryByRole('button',{name:'トラック型 向けに書き出す'})).toBeNull();return;}
  const toggle=view.getByRole('button',{name:'トラック型 向けに書き出す'});
  expect(toggle.parentElement).toBe(view.getByRole('button',{name:'書き出しパネルを閉じる'}).parentElement);
  fireEvent.click(toggle);
  expect(view.getByRole('region',{name:'トラック型 向けに書き出す'})).toBeTruthy();
  fireEvent.click(view.getByRole('button',{name:'書き出しパネルを閉じる'}));fireEvent.click(view.getByText('書き出し'));
  expect(view.getByRole('button',{name:'トラック型 向けに書き出す'}).getAttribute('aria-expanded')).toBe('false');
});

it('shows one offer for a new successful export and keeps it dismissed on later exports', async()=>{
  const {props}=setup(),normal=request.getMockImplementation()!;
  let id=0;
  request.mockImplementation(async(...args)=>args[1]==='/export'?{...status,id:String(++id)}:normal(...args));
  const claimPaidOffer=vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  const view=render(<NativeExportControl {...props} claimPaidOffer={claimPaidOffer}/>);
  const start=async()=>{
    fireEvent.click(view.getByRole('button',{name:'書き出し'}));
    await act(async()=>fireEvent.click(view.getByRole('button',{name:'書き出し開始'})));
  };
  await waitFor(()=>expect(view.getByRole('button',{name:'書き出し'})).toHaveProperty('disabled',false));
  await start();
  expect(view.getByRole('note')).toBeTruthy();
  fireEvent.click(view.getByRole('button',{name:'有料プラグインの案内を閉じる'}));
  expect(view.queryByRole('note')).toBeNull();
  await start();
  expect(view.queryByRole('note')).toBeNull();
  expect(claimPaidOffer).toHaveBeenCalledTimes(2);
});

it('書き出しの方式のそばに図鑑を開くボタンを出し、実行を開始しない', async () => {
  const { props, save } = setupEngines({canvas:{available:true}}), onOpenHelp = vi.fn();
  const view = render(<NativeExportControl {...props} onOpenHelp={onOpenHelp} />);
  await openSettings(view);
  const section = view.getByText('書き出しの方式').parentElement!;
  fireEvent.click(within(section).getByRole('button', { name: '書き出しの方式の使い方を見る' }));
  expect(onOpenHelp).toHaveBeenCalledTimes(1);
  expect(save).not.toHaveBeenCalled();
  expect(exportSettingsSent()).toEqual([]);
});
