/** @vitest-environment jsdom */
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
vi.mock('../useNativeFileReference',()=>({useNativeFileReference:()=>({resolve:async()=>({path:'/v/ref.mp4',expectedFingerprint:'a'.repeat(64)}),cancel(){},picker:null})}));
import {ReferenceStyleImportDialog} from './ReferenceStyleImportDialog';
import {manualValues} from './ManualStyleForm';
import {RIGHTS_LABEL,SEND_NOTICE} from './styleCopy';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const frames=Array.from({length:16},(_,index)=>({index,seconds:index,width:640,height:144}));
const json=(reply:unknown,status=200)=>new Response(JSON.stringify(reply),{status,headers:{'Content-Type':'application/json'}});
function stubFetch(override:(url:string)=>Response|undefined=()=>undefined){
  const calls:Array<[string,unknown]>=[];
  vi.stubGlobal('fetch',vi.fn(async(url:string,init?:RequestInit)=>{
    const body=init?.body?JSON.parse(String(init.body)):undefined;calls.push([url,body]);
    const replaced=override(url);if(replaced)return replaced;
    const reply=url.endsWith('/start')||url.endsWith('/reshuffle')?{measureId:'m'.repeat(32),phase:'choosing',area:'bottom',source:{fileName:'ref.mp4',durationSeconds:12},frames}
      :url.endsWith('/manual')?{measureId:'m'.repeat(32),phase:'observed',area:'bottom',source:{fileName:'ref.mp4',durationSeconds:12},frames:[],
        observed:{color:{value:'#ffdc00',confidence:1,source:'manual',frames:0,adopt:true,reason:'手で入れた値'}},notApplied:[],unreadableReasons:{font:'AI が読めなかった'}}
      :url.endsWith('/save')?{id:'s-20261203-abcdef',name:body.name,createdAt:'',approved:{color:'#ffdc00'}}:{ok:true};
    return json(reply);
  }));
  return calls;
}
async function toChoose(){
  fireEvent.change(screen.getByTestId('style-ref-file'),{target:{files:[new File(['x'],'ref.mp4',{type:'video/mp4'})]}});
  fireEvent.click(screen.getByLabelText(RIGHTS_LABEL));fireEvent.click(screen.getByRole('button',{name:'字幕のコマを探す'}));
  await screen.findByText(SEND_NOTICE);
}
it('needs the rights checkbox before reading the video',async()=>{
  stubFetch();render(<ReferenceStyleImportDialog projectId="case" onClose={()=>{}} onSaved={()=>{}}/>);
  fireEvent.change(screen.getByTestId('style-ref-file'),{target:{files:[new File(['x'],'ref.mp4',{type:'video/mp4'})]}});
  const start=screen.getByRole('button',{name:'字幕のコマを探す'}) as HTMLButtonElement;
  expect(start.disabled).toBe(true);
  fireEvent.click(screen.getByLabelText(RIGHTS_LABEL));
  expect(start.disabled).toBe(false);
});
it('shows what is sent before sending, offers manual entry, and saves only chosen fields',async()=>{
  const calls=stubFetch(),saved=vi.fn();
  render(<ReferenceStyleImportDialog projectId="case" onClose={()=>{}} onSaved={saved}/>);
  await toChoose();
  fireEvent.click(screen.getByRole('button',{name:'AI を使わずに手で入れる'}));
  fireEvent.change(screen.getByLabelText('文字色'),{target:{value:'#ffdc00'}});
  fireEvent.click(screen.getByRole('button',{name:'この値で確かめる'}));
  fireEvent.change(await screen.findByLabelText('スタイルの名前'),{target:{value:'手入れ風'}});
  fireEvent.click(screen.getByRole('button',{name:'保存する'}));
  await waitFor(()=>expect(saved).toHaveBeenCalled());
  expect(calls.find(([url])=>url.endsWith('/save'))![1]).toEqual({measureId:'m'.repeat(32),name:'手入れ風',fields:['color']});
});
it('shows the reason next to each field that could not be measured',async()=>{
  stubFetch();render(<ReferenceStyleImportDialog projectId="case" onClose={()=>{}} onSaved={()=>{}}/>);
  await toChoose();
  fireEvent.click(screen.getByRole('button',{name:'AI を使わずに手で入れる'}));
  fireEvent.change(screen.getByLabelText('文字色'),{target:{value:'#ffdc00'}});
  fireEvent.click(screen.getByRole('button',{name:'この値で確かめる'}));
  expect(await screen.findByText('測れませんでした（AI が読めなかった）')).toBeTruthy();
  // 色は名前と見本が主で、#rrggbb は控えめな添え書き。
  expect(screen.getByText('黄色')).toBeTruthy();
  expect(screen.getByText('#ffdc00').className).toBe('style-ref-detail');
});
it('a frame reshuffle that fails offers choosing again or stopping',async()=>{
  let fail=true;
  const calls=stubFetch(url=>url.endsWith('/reshuffle')&&fail?json({error:'コマを切り出せませんでした'},400):undefined),closed=vi.fn();
  render(<ReferenceStyleImportDialog projectId="case" onClose={closed} onSaved={()=>{}}/>);
  await toChoose();
  fireEvent.click(screen.getByRole('button',{name:'別のコマにする'}));
  expect((await screen.findByRole('alert')).textContent).toContain('コマを切り出せませんでした');
  expect(screen.queryByRole('button',{name:'AI に読ませる'})).toBeNull();
  fail=false;
  fireEvent.click(screen.getByRole('button',{name:'選び直す'}));
  await screen.findByText(SEND_NOTICE);
  expect(calls.filter(([url])=>url.endsWith('/reshuffle'))).toHaveLength(2);
  fail=true;
  fireEvent.click(screen.getByRole('button',{name:'別のコマにする'}));
  await screen.findByRole('button',{name:'選び直す'});
  fireEvent.click(screen.getByRole('button',{name:'やめる'}));
  expect(closed).toHaveBeenCalled();
});
it('a linked cache folder shows the plain message from the server',async()=>{
  stubFetch(url=>url.endsWith('/start')?json({error:'この案件の作業用フォルダ（.harness/cache）が、別の場所へのリンクになっています。',reason:'CACHE_LINKED'},409):undefined);
  render(<ReferenceStyleImportDialog projectId="case" onClose={()=>{}} onSaved={()=>{}}/>);
  fireEvent.change(screen.getByTestId('style-ref-file'),{target:{files:[new File(['x'],'ref.mp4',{type:'video/mp4'})]}});
  fireEvent.click(screen.getByLabelText(RIGHTS_LABEL));fireEvent.click(screen.getByRole('button',{name:'字幕のコマを探す'}));
  expect((await screen.findByRole('alert')).textContent).toContain('リンクになっています');
  expect(screen.getByRole('button',{name:'字幕のコマを探す'})).toBeTruthy();
});
it('turns percent inputs into ratios and leaves empty inputs unmeasured',()=>{
  expect(manualValues({bottomPct:'9',sizePct:'5',color:'',outline1Color:'#000000',outline1Pct:'0.4',outline2Color:'',outline2Pct:'',bandColor:'',font:'rounded'}))
    .toEqual({bottomRatio:0.09,glyphHeightRatio:0.05,outlines:[{color:'#000000',widthRatio:0.004}],font:{category:'rounded',weight:700}});
});
it('if asking the AI fails after the frames were chosen, keeps them and only resends the request',async()=>{
  let fail=true;
  const calls=stubFetch(url=>url.endsWith('/select')?json({measureId:'m'.repeat(32),phase:'waiting-ai',area:'bottom',source:{fileName:'ref.mp4',durationSeconds:12},frames:frames.slice(0,8)})
    :url.endsWith('/api/ai/requests')&&fail?json({error:'AI タブが開いていません'},503):undefined);
  render(<ReferenceStyleImportDialog projectId="case" onClose={()=>{}} onSaved={()=>{}}/>);
  await toChoose();
  fireEvent.click(screen.getByRole('button',{name:'AI に読ませる'}));
  expect((await screen.findByRole('alert')).textContent).toContain('AI タブが開いていません');
  expect(screen.queryByRole('button',{name:'AI に読ませる'})).toBeNull();
  fail=false;
  fireEvent.click(screen.getByRole('button',{name:'AI にもう一度頼む'}));
  await screen.findByText(/AI がコマを読んでいます/);
  expect(calls.filter(([url])=>url.endsWith('/select'))).toHaveLength(1);
  expect(calls.filter(([url])=>url.endsWith('/api/ai/requests'))).toHaveLength(2);
});
it('closing while the start request runs cancels the measurement when it arrives',async()=>{
  let finish:(r:Response)=>void=()=>{};
  const calls=stubFetch(url=>url.endsWith('/start')?undefined:undefined);
  const base=vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async(url,init)=>String(url).endsWith('/start')?new Promise<Response>(resolve=>{finish=resolve;}):base(url,init));
  const view=render(<ReferenceStyleImportDialog projectId="case" onClose={()=>{}} onSaved={()=>{}}/>);
  fireEvent.change(screen.getByTestId('style-ref-file'),{target:{files:[new File(['x'],'ref.mp4',{type:'video/mp4'})]}});
  fireEvent.click(screen.getByLabelText(RIGHTS_LABEL));fireEvent.click(screen.getByRole('button',{name:'字幕のコマを探す'}));
  await screen.findByText(/字幕のコマを探しています/);
  view.unmount();
  finish(json({measureId:'m'.repeat(32),phase:'choosing',area:'bottom',source:{fileName:'ref.mp4',durationSeconds:12},frames}));
  await waitFor(()=>expect(calls.find(([url])=>url.endsWith('/cancel'))?.[1]).toEqual({measureId:'m'.repeat(32)}));
});
it('a reference file replaced during a reshuffle goes back to choosing a video',async()=>{
  stubFetch(url=>url.endsWith('/reshuffle')?json({error:'お手本の動画が、確かめた後に変わりました。'},410):undefined);
  render(<ReferenceStyleImportDialog projectId="case" onClose={()=>{}} onSaved={()=>{}}/>);
  await toChoose();
  fireEvent.click(screen.getByRole('button',{name:'別のコマにする'}));
  expect((await screen.findByRole('alert')).textContent).toContain('変わりました');
  expect(screen.getByRole('button',{name:'字幕のコマを探す'})).toBeTruthy();
  expect(screen.queryByRole('button',{name:'選び直す'})).toBeNull();
});
it('clears the rights checkbox whenever a different video is chosen',async()=>{
  stubFetch();render(<ReferenceStyleImportDialog projectId="case" onClose={()=>{}} onSaved={()=>{}}/>);
  fireEvent.change(screen.getByTestId('style-ref-file'),{target:{files:[new File(['x'],'a.mp4',{type:'video/mp4'})]}});
  const rights=screen.getByLabelText(RIGHTS_LABEL) as HTMLInputElement;
  fireEvent.click(rights);expect(rights.checked).toBe(true);
  fireEvent.change(screen.getByTestId('style-ref-file'),{target:{files:[new File(['y'],'b.mp4',{type:'video/mp4'})]}});
  expect(rights.checked).toBe(false);
  expect((screen.getByRole('button',{name:'字幕のコマを探す'}) as HTMLButtonElement).disabled).toBe(true);
});
it('keeps what was typed in the manual form when the server refuses it',async()=>{
  stubFetch(url=>url.endsWith('/manual')?json({error:'入れた値に正しくない物があります'},400):undefined);
  render(<ReferenceStyleImportDialog projectId="case" onClose={()=>{}} onSaved={()=>{}}/>);
  await toChoose();
  fireEvent.click(screen.getByRole('button',{name:'AI を使わずに手で入れる'}));
  fireEvent.change(screen.getByLabelText('文字色'),{target:{value:'#ffdc00'}});
  fireEvent.change(screen.getByLabelText('文字の大きさ（%）'),{target:{value:'5'}});
  fireEvent.click(screen.getByRole('button',{name:'この値で確かめる'}));
  expect((await screen.findByRole('alert')).textContent).toContain('正しくない');
  expect((screen.getByLabelText('文字色') as HTMLInputElement).value).toBe('#ffdc00');
  expect((screen.getByLabelText('文字の大きさ（%）') as HTMLInputElement).value).toBe('5');
});
it('closing while the frames are being chosen does not send the AI request',async()=>{
  let finish:(r:Response)=>void=()=>{};
  const calls=stubFetch();
  const base=vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async(url,init)=>String(url).endsWith('/select')?new Promise<Response>(resolve=>{finish=resolve;}):base(url,init));
  const view=render(<ReferenceStyleImportDialog projectId="case" onClose={()=>{}} onSaved={()=>{}}/>);
  await toChoose();
  fireEvent.click(screen.getByRole('button',{name:'AI に読ませる'}));
  await screen.findByText('AI に頼んでいます');
  view.unmount();
  finish(json({measureId:'m'.repeat(32),phase:'waiting-ai',area:'bottom',source:{fileName:'ref.mp4',durationSeconds:12},frames:frames.slice(0,8)}));
  await waitFor(()=>expect(calls.some(([url])=>url.endsWith('/cancel'))).toBe(true));
  await new Promise(resolve=>setTimeout(resolve,20));
  expect(calls.some(([url])=>url.endsWith('/api/ai/requests'))).toBe(false);
});
it('"AI にもう一度頼む" goes straight to the review when the AI has already answered',async()=>{
  let answered=false;
  const calls=stubFetch(url=>url.endsWith('/select')?json({measureId:'m'.repeat(32),phase:'waiting-ai',area:'bottom',source:{fileName:'ref.mp4',durationSeconds:12},frames:frames.slice(0,8)})
    :url.endsWith('/api/ai/requests')?json({error:'届きませんでした'},503)
    :url.includes('/status')&&answered?json({measureId:'m'.repeat(32),phase:'observed',area:'bottom',source:{fileName:'ref.mp4',durationSeconds:12},frames:[],
      observed:{color:{value:'#ffdc00',confidence:0.9,source:'ai',frames:8,adopt:true,reason:'AI の読み'}},notApplied:[]}):undefined);
  render(<ReferenceStyleImportDialog projectId="case" onClose={()=>{}} onSaved={()=>{}}/>);
  await toChoose();
  fireEvent.click(screen.getByRole('button',{name:'AI に読ませる'}));
  await screen.findByRole('button',{name:'AI にもう一度頼む'});
  answered=true;
  fireEvent.click(screen.getByRole('button',{name:'AI にもう一度頼む'}));
  expect(await screen.findByLabelText('スタイルの名前')).toBeTruthy();
  expect(calls.filter(([url])=>url.endsWith('/api/ai/requests'))).toHaveLength(1);
});
