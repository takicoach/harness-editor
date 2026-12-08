/** @vitest-environment jsdom */
import {createRef,StrictMode} from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {NativePreview,NATIVE_RESTORATION_TIMEOUT_MS,type NativePreviewHandle} from './NativePreview';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';
import { PreviewResourceError } from '../../preview/native/previewError';
/** 音声クリップ 1 本だけの文書（音声準備・裏準備の試験で共用）。 */
const audioOnlyDocument=():SequenceDocument=>({schemaVersion:2,id:'doc',name:'検証',revision:1,fps:r(30),resolution:{width:16,height:16},sequenceEndFrame:30,background:'#000000',
    assets:[{id:'media',name:'音声',kind:'media',file:'.harness/assets/a.mp4',fingerprint:'a'.repeat(64),streams:[{index:0,kind:'audio',codec:'aac',duration:r(1),sampleRate:48000,channels:2}]}],
    tracks:[{id:'audio',name:'音声',kind:'audio',enabled:true}],clips:[{id:'clip',name:'音声',trackId:'audio',startFrame:0,durationFrames:30,
      clock:{offset:r(0),rate:r(1),duration:r(30)},content:{kind:'audio',assetId:'media',streamIndex:0,sourceIn:r(0),rate:r(1),role:'music',loop:false,settings:{gainDb:0,muted:false,fadeInFrames:0,fadeOutFrames:0}}}],
    transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}});

const lifecycle=vi.hoisted(()=>({created:vi.fn(),disposed:vi.fn(),rendered:vi.fn(),manipulation:vi.fn(),audioError:vi.fn(),flush:vi.fn(),reload:vi.fn()}));
const playback=vi.hoisted(()=>({sample:0}));
vi.mock('../../preview/native/previewBridge',()=>({NativePreviewBridge:class {
  constructor(){lifecycle.created();}
  async render(){const failure=await lifecycle.rendered();if(failure instanceof Error)throw failure;return {documentId:'doc',revision:0,frame:0,resolution:{width:320,height:180},videos:[]};}
  dispose(){lifecycle.disposed();}
  clear(){}
  async reload(){return lifecycle.reload();}
}}));

it.each(['info', 'data'] as const)('notifies the host of PCM %s 404 for imperative play without parsing its error body', async endpoint => {
  vi.stubGlobal('ResizeObserver', class {observe(){}disconnect(){}});
  vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  vi.stubGlobal('AudioContext',class {sampleRate=48000;async resume(){}async close(){}});
  const document=audioOnlyDocument();
  const parseError = vi.fn(async () => { throw new Error('non-JSON body'); });
  vi.stubGlobal('fetch', vi.fn(async (url:string) => endpoint === 'info' || !url.includes('/audio/info')
    ? {ok:false,status:404,json:parseError} : {ok:true,json:async()=>({url:'/pcm',sampleCount:2,sampleRate:48000,rate:r(1)})}));
  const ref=createRef<NativePreviewHandle>(),onError=vi.fn();
  const view=render(<NativePreview ref={ref} projectId="legacy" document={document} legacyContext="lease" onFrame={()=>{}} bypassLut={false} onError={onError}/>);
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  await act(async()=>{await expect(ref.current!.play()).rejects.toMatchObject({status:404});});
  expect(onError).toHaveBeenCalledTimes(1);
  expect(onError).toHaveBeenCalledWith(expect.objectContaining({kind:'context-unavailable',status:404,resource:'pcm'}));
  expect(parseError).not.toHaveBeenCalled();
});

it('notifies a current renderer failure without treating ordinary native 404 as lease expiry', async () => {
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
  vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  const document:SequenceDocument={schemaVersion:2,id:'doc',name:'検証',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:30,background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
  lifecycle.rendered.mockReturnValue(new PreviewResourceError('missing asset',404,'asset',false));
  const onError=vi.fn(), view=render(<NativePreview projectId="native" document={document} onFrame={()=>{}} bypassLut={false} onError={onError}/>);
  await waitFor(()=>expect(view.getByRole('alert').textContent).toBe('missing asset'));
  expect(onError).toHaveBeenLastCalledWith({kind:'resource',message:'missing asset',status:404,resource:'asset'});
});
vi.mock('../../preview/native/audioTransport',()=>({NativeAudioTransport:class {
  constructor(readonly context:{sampleRate:number},_plan:unknown,readonly pcm:Map<string,{ensure?:(ranges:{from:number;to:number}[],signal?:AbortSignal)=>Promise<void>}>,onError:(error:Error)=>void){lifecycle.audioError(onError);}
  currentSample(){return playback.sample;}get isPlaying(){return true;}
  presentationSample(){return playback.sample;}
  /** 実物と同じく、再生位置の窓を各 PCM（RemotePcm）に取り寄せさせる。窓読みの失敗が再生の失敗として届くことを検査するため。 */
  async prime(signal?:AbortSignal){for(const source of this.pcm.values())if(typeof source.ensure==='function')await source.ensure([{from:0,to:1}],signal);}
  seek(){}async play(){}pause(){}dispose(){}
}}));
vi.mock('./NativePreviewManipulation',async()=>{
  const {forwardRef,useImperativeHandle}=await import('react');
  return {NativePreviewManipulation:forwardRef((props,ref)=>{useImperativeHandle(ref,()=>({flush:async()=>true,restore:async()=>lifecycle.flush()??true,cancel:()=>{}}));lifecycle.manipulation(props);return null;})};
});

it('does not refill a new context cache when an old, already-read PCM body completes late',async()=>{
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
  vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  vi.stubGlobal('AudioContext',class {sampleRate=48000;async resume(){}async close(){}});
  const document:SequenceDocument={schemaVersion:2,id:'doc',name:'検証',revision:1,fps:r(30),resolution:{width:16,height:16},sequenceEndFrame:30,background:'#000000',
    assets:[{id:'media',name:'同じ凍結素材',kind:'media',file:'.harness/assets/a.mp4',fingerprint:'a'.repeat(64),streams:[{index:0,kind:'audio',codec:'aac',duration:r(1),sampleRate:48000,channels:2}]}],
    tracks:[{id:'audio',name:'音声',kind:'audio',enabled:true}],clips:[{id:'clip',name:'音声',trackId:'audio',startFrame:0,durationFrames:30,
      clock:{offset:r(0),rate:r(1),duration:r(30)},content:{kind:'audio',assetId:'media',streamIndex:0,sourceIn:r(0),rate:r(1),role:'music',loop:false,settings:{gainDb:0,muted:false,fadeInFrames:0,fadeOutFrames:0}}}],
    transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
  let finish!:()=>void,reading!:()=>void;
  const waiting=new Promise<void>(resolve=>{finish=resolve;}),started=new Promise<void>(resolve=>{reading=resolve;});
  const infoContexts:string[]=[],signals:AbortSignal[]=[];let bodies=0;
  vi.stubGlobal('fetch',vi.fn(async(url:string,options:{signal:AbortSignal})=>{
    if(url.includes('/audio/info')){
      const params=new URL(url,'http://localhost').searchParams;infoContexts.push(`${params.get('context')}:${params.get('rateNum')}`);signals.push(options.signal);
      return {ok:true,json:async()=>({sampleCount:2,sampleRate:48000,url:'/private-pcm',rate:r(1)})};
    }
    const bytes=new Float32Array([.25,.25,.5,.5]).buffer,first=++bodies===1;
    // 窓読み（RemotePcm）は Range の 206 と content-range を確かめてから本文を読む。sampleCount 2 ＝ 16 bytes。
    return {ok:true,status:206,headers:new Headers({'content-range':'bytes 0-15/16'}),arrayBuffer:async()=>{if(first){reading();await waiting;}return bytes;}};
  }));
  const ref=createRef<NativePreviewHandle>(),view=render(<NativePreview ref={ref} projectId="same" document={document} legacyContext="token-A" onFrame={()=>{}} bypassLut={false}/>);
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  let oldPlay!:Promise<void>;await act(async()=>{oldPlay=ref.current!.play();await started;});
  view.rerender(<NativePreview ref={ref} projectId="same" document={document} legacyContext="token-B" onFrame={()=>{}} bypassLut={false}/>);
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));expect(signals[0]!.aborted).toBe(true);
  await act(async()=>{finish();await oldPlay;});await act(async()=>ref.current!.play());
  // 古い貸与の情報は再利用しない。等速で鳴り始めた後の「token-B:2」は 2 倍の裏準備（prewarm）。
  expect(infoContexts).toEqual(['token-A:1','token-B:1','token-B:2']);
});

it('does not erase a newer audio failure when an earlier frame finishes drawing',async()=>{
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
  vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  vi.stubGlobal('AudioContext',class {sampleRate=48000;async resume(){}async close(){}});
  const document:SequenceDocument={schemaVersion:2,id:'doc',name:'検証',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:30,background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
  const ref=createRef<NativePreviewHandle>(),view=render(<NativePreview ref={ref} projectId="test" document={document} onFrame={()=>{}} bypassLut={false}/>);
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  await act(async()=>ref.current!.play());
  let finish!:()=>void;const drawing=new Promise<void>(resolve=>finish=resolve);lifecycle.rendered.mockReturnValueOnce(drawing);
  view.rerender(<NativePreview ref={ref} projectId="test" document={document} onFrame={()=>{}} bypassLut={true}/>);
  await act(async()=>lifecycle.audioError.mock.lastCall![0](new Error('音声の再生が遅れました')));
  expect(view.getByRole('alert').textContent).toBe('音声の再生が遅れました');
  await act(async()=>finish());
  expect(view.getByRole('alert').textContent).toBe('音声の再生が遅れました');
  expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(true);
});
it.each(['success','failure','project-change'] as const)('waits for superseding canonical drawing: %s',async outcome=>{
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
  vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  const document:SequenceDocument={schemaVersion:2,id:'doc',name:'検証',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:30,background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
  const manipulation={selected:[],disabled:false,externalBusy:false,readDocument:()=>document,prepare:async()=>true,commit:async()=>true,commitShape:async()=>true,onBusy:()=>{}};
  const ref=createRef<NativePreviewHandle>(),view=render(<NativePreview ref={ref} projectId="test" document={document} onFrame={()=>{}} bypassLut={false} manipulation={manipulation}/>);
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  let first!:()=>void,next!:(error?:Error)=>void;
  lifecycle.rendered.mockReturnValueOnce(new Promise<void>(resolve=>first=resolve)).mockReturnValueOnce(new Promise<Error|undefined>(resolve=>next=resolve));
  let finished=false,restoration!:Promise<unknown>;
  await act(async()=>{
    restoration=lifecycle.manipulation.mock.lastCall![0].render(null,true).then((value:unknown)=>{finished=true;return value;},(error:Error)=>{finished=true;return error;});
    if(outcome==='project-change')view.rerender(<NativePreview ref={ref} projectId="other" document={document} onFrame={()=>{}} bypassLut={false} manipulation={manipulation}/>);
    else ref.current!.seek(1);
  });
  await act(async()=>first());
  if(outcome==='project-change'){
    expect(await restoration).toBeInstanceOf(Error);await act(async()=>next());expect(view.queryByRole('alert')).toBeNull();
  }else{
    expect(finished).toBe(false);
    await act(async()=>next(outcome==='failure'?new Error('最新描画に失敗'):undefined));
    const result=await restoration;expect(result).toBeDefined();expect(finished).toBe(true);
    if(outcome==='failure'){expect(result).toBeInstanceOf(Error);expect(view.getByRole('alert').textContent).toBe('最新描画に失敗');}
    else expect(result).not.toBeInstanceOf(Error);
  }
});

it('does not start playback before manipulation flush has restored canonical pixels',async()=>{
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  const resume=vi.fn();vi.stubGlobal('AudioContext',class {sampleRate=48000;async resume(){resume();}async close(){}});
  const document:SequenceDocument={schemaVersion:2,id:'doc',name:'検証',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:30,background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
  const manipulation={selected:[],disabled:false,externalBusy:false,readDocument:()=>document,prepare:async()=>true,commit:async()=>true,commitShape:async()=>true,onBusy:()=>{}};
  const ref=createRef<NativePreviewHandle>(),view=render(<NativePreview ref={ref} projectId="test" document={document} onFrame={()=>{}} bypassLut={false} manipulation={manipulation}/>);
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  let finish!:(ok:boolean)=>void;lifecycle.flush.mockReturnValueOnce(new Promise<boolean>(resolve=>finish=resolve));
  let playing!:Promise<void>;await act(async()=>{playing=ref.current!.play();});expect(resume).not.toHaveBeenCalled();
  await act(async()=>finish(false));await playing;expect(resume).not.toHaveBeenCalled();
  lifecycle.flush.mockReturnValueOnce(new Promise<boolean>(resolve=>finish=resolve));
  await act(async()=>{playing=ref.current!.play();});
  await act(async()=>ref.current!.seek(1));await act(async()=>finish(true));await playing;expect(resume).not.toHaveBeenCalled();
  await act(async()=>ref.current!.play());expect(resume).toHaveBeenCalledOnce();
});
it('bounds restoration, disposes the stalled renderer, retries on a fresh one and ignores its late failure',async()=>{
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  const document:SequenceDocument={schemaVersion:2,id:'doc',name:'検証',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:30,background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
  const manipulation={selected:[],disabled:false,externalBusy:false,readDocument:()=>document,prepare:async()=>true,commit:async()=>true,commitShape:async()=>true,onBusy:()=>{}};
  const view=render(<NativePreview projectId="test" document={document} onFrame={()=>{}} bypassLut={false} manipulation={manipulation}/>);
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  vi.useFakeTimers();let finishOld!:(error:Error)=>void;
  lifecycle.rendered.mockReturnValueOnce(new Promise<Error>(resolve=>finishOld=resolve));
  let settled=false,result!:Promise<unknown>;
  try{
    await act(async()=>{result=lifecycle.manipulation.mock.lastCall![0].render(null,true).then(()=>{settled=true;return null;},(error:Error)=>{settled=true;return error;});});
    await act(async()=>vi.advanceTimersByTimeAsync(NATIVE_RESTORATION_TIMEOUT_MS-1));expect(settled).toBe(false);
    await act(async()=>vi.advanceTimersByTimeAsync(1));expect(await result).toBeInstanceOf(Error);
    expect(lifecycle.created).toHaveBeenCalledTimes(2);expect(lifecycle.disposed).toHaveBeenCalledTimes(1);
    expect(view.getByRole('alert').textContent).toContain('タイムアウト');expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false);
    await act(async()=>{expect(await lifecycle.manipulation.mock.lastCall![0].render(null,true)).toBeDefined();});
    expect(view.queryByRole('alert')).toBeNull();const recovered=lifecycle.manipulation.mock.lastCall![0].geometry;
    await act(async()=>finishOld(new Error('古い描画の遅延失敗')));
    expect(view.queryByRole('alert')).toBeNull();expect(lifecycle.manipulation.mock.lastCall![0].geometry).toEqual(recovered);
    await act(async()=>{expect(await lifecycle.manipulation.mock.lastCall![0].render(null,true)).toBeDefined();});
    view.unmount();expect(lifecycle.disposed).toHaveBeenCalledTimes(2);
  }finally{vi.useRealTimers();}
});
it('resumes playback drawing after a stalled playback tick is abandoned by restoration timeout',async()=>{
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});vi.stubGlobal('cancelAnimationFrame',()=>{});
  let tick:FrameRequestCallback|undefined;vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>{tick=callback;return 1;});
  vi.stubGlobal('AudioContext',class {sampleRate=48000;async resume(){}async close(){}});
  const document:SequenceDocument={schemaVersion:2,id:'doc',name:'検証',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:90,background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
  const manipulation={selected:[],disabled:false,externalBusy:false,readDocument:()=>document,prepare:async()=>true,commit:async()=>true,commitShape:async()=>true,onBusy:()=>{}};
  const ref=createRef<NativePreviewHandle>(),view=render(<NativePreview ref={ref} projectId="test" document={document} onFrame={()=>{}} bypassLut={false} manipulation={manipulation}/>);
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  vi.useFakeTimers();await act(async()=>ref.current!.play());
  let finishTick!:()=>void;lifecycle.rendered.mockReturnValueOnce(new Promise<void>(resolve=>finishTick=resolve));
  playback.sample=1600;const beforeTick=lifecycle.rendered.mock.calls.length;
  await act(async()=>tick!(16));expect(lifecycle.rendered).toHaveBeenCalledTimes(beforeTick+1);
  await act(async()=>ref.current!.pause());lifecycle.rendered.mockReturnValueOnce(new Promise(()=>{}));
  let restoration!:Promise<unknown>;
  await act(async()=>{restoration=lifecycle.manipulation.mock.lastCall![0].render(null,true).catch((error:Error)=>error);});
  await act(async()=>vi.advanceTimersByTimeAsync(NATIVE_RESTORATION_TIMEOUT_MS));expect(await restoration).toBeInstanceOf(Error);
  await act(async()=>{await lifecycle.manipulation.mock.lastCall![0].render(null,true);await ref.current!.play();});
  const recovered=lifecycle.rendered.mock.calls.length;playback.sample=3200;
  await act(async()=>tick!(32));expect(lifecycle.rendered).toHaveBeenCalledTimes(recovered+1);expect(ref.current!.frame()).toBe(2);
  // A late completion from the discarded renderer must not unlock an in-flight
  // draw on the replacement renderer and admit overlapping playback requests.
  let finishNew!:()=>void;lifecycle.rendered.mockReturnValueOnce(new Promise<void>(resolve=>finishNew=resolve));
  playback.sample=4800;await act(async()=>tick!(48));const pending=lifecycle.rendered.mock.calls.length;
  await act(async()=>finishTick());playback.sample=6400;await act(async()=>tick!(64));expect(lifecycle.rendered).toHaveBeenCalledTimes(pending);
  await act(async()=>finishNew());await act(async()=>tick!(80));expect(ref.current!.frame()).toBe(4);expect(view.queryByRole('alert')).toBeNull();
});
afterEach(()=>{cleanup();playback.sample=0;vi.useRealTimers();vi.unstubAllGlobals();vi.resetAllMocks();});
it('recreates its renderer and reaches ready after StrictMode cleanup/setup',async()=>{
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
  vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  const document:SequenceDocument={schemaVersion:2,id:'doc',name:'検証',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:30,background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
  const view=render(<StrictMode><NativePreview projectId="test" document={document} onFrame={()=>{}} bypassLut={false}/></StrictMode>);
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  expect(lifecycle.created).toHaveBeenCalledTimes(2);expect(lifecycle.disposed).toHaveBeenCalledTimes(1);expect(lifecycle.rendered.mock.calls.length).toBeGreaterThanOrEqual(2);
});

it('surfaces a failed canonical manipulation render and recovers on a successful seek',async()=>{
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
  vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  const document:SequenceDocument={schemaVersion:2,id:'doc',name:'検証',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:30,background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
  const manipulation={selected:[],disabled:false,externalBusy:false,readDocument:()=>document,prepare:async()=>true,commit:async()=>true,commitShape:async()=>true,onBusy:()=>{}};
  const view=render(<NativePreview projectId="test" document={document} onFrame={()=>{}} bypassLut={false} manipulation={manipulation}/>);
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  lifecycle.rendered.mockReturnValue(new Error('映像を読み込めません'));
  await act(async()=>{await expect(lifecycle.manipulation.mock.lastCall![0].render({...document,revision:1},false)).rejects.toThrow('映像を読み込めません');});
  view.rerender(<NativePreview projectId="test" document={{...document,revision:1}} onFrame={()=>{}} bypassLut={false} manipulation={manipulation}/>);
  expect(view.getByRole('alert').textContent).toBe('映像を読み込めません');
  expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(true);
  expect(lifecycle.manipulation.mock.lastCall![0].geometry).toBeNull();
  lifecycle.rendered.mockReturnValue(undefined);
  await act(async()=>view.getByTitle('1フレーム進む（→）').click());
  await waitFor(()=>expect(view.queryByRole('alert')).toBeNull());
  expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false);
});

it('does not pause when shape draw starts while stopped',async()=>{
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
  vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  vi.stubGlobal('AudioContext',class {sampleRate=48000;async resume(){}async close(){}});
  const document:SequenceDocument={schemaVersion:2,id:'doc',name:'検証',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:30,background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
  vi.stubGlobal('fetch',vi.fn(async()=>{return {ok:true,json:async()=>({sampleCount:2,sampleRate:48000,url:'/pcm',rate:r(1)}),arrayBuffer:async()=>new Float32Array([.25,.25]).buffer};}));
  const onPlaybackChanged=vi.fn();
  const shapeDraw={kind:'rect' as const,disabled:false,color:'#ffffff',onPick:vi.fn(),onComplete:vi.fn(async()=>true)};
  const view=render(<NativePreview projectId="test" document={document} onFrame={()=>{}} bypassLut={false} shapeDraw={shapeDraw} onPlaybackChanged={onPlaybackChanged}/>);
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  expect((view.getByLabelText('再生') as HTMLButtonElement).getAttribute('data-playing')).toBe('false');
  onPlaybackChanged.mockClear();
  const stage=view.container.querySelector('.native-preview-stage') as HTMLElement;
  vi.spyOn(stage,'getBoundingClientRect').mockReturnValue({left:0,top:0,width:320,height:180,right:320,bottom:180} as DOMRect);
  Object.defineProperty(stage,'setPointerCapture',{value:()=>{},configurable:true});
  stage.dispatchEvent(new PointerEvent('pointerdown',{button:0,clientX:100,clientY:100,bubbles:true,pointerId:1}));
  expect(onPlaybackChanged).not.toHaveBeenCalled();
});

it('pauses when shape draw starts while playing',async()=>{
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
  vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  vi.stubGlobal('AudioContext',class {sampleRate=48000;async resume(){}async close(){}});
  const document:SequenceDocument={schemaVersion:2,id:'doc',name:'検証',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:30,background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
  const onPlaybackChanged=vi.fn();
  const shapeDraw={kind:'rect' as const,disabled:false,color:'#ffffff',onPick:vi.fn(),onComplete:vi.fn(async()=>true)};
  const ref=createRef<NativePreviewHandle>();
  const view=render(<NativePreview ref={ref} projectId="test" document={document} onFrame={()=>{}} bypassLut={false} shapeDraw={shapeDraw} onPlaybackChanged={onPlaybackChanged}/>);
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  await act(async()=>ref.current!.play());
  expect(view.container.querySelector('.native-play')!.getAttribute('data-playing')).toBe('true');
  onPlaybackChanged.mockClear();
  const stage=view.container.querySelector('.native-preview-stage') as HTMLElement;
  vi.spyOn(stage,'getBoundingClientRect').mockReturnValue({left:0,top:0,width:320,height:180,right:320,bottom:180} as DOMRect);
  Object.defineProperty(stage,'setPointerCapture',{value:()=>{},configurable:true});
  stage.dispatchEvent(new PointerEvent('pointerdown',{button:0,clientX:100,clientY:100,bubbles:true,pointerId:1}));
  expect(onPlaybackChanged).toHaveBeenCalledWith(false);
});

it('reloads the preview bridge once and restores the current frame while staying stopped',async()=>{
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
  vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  const document:SequenceDocument={schemaVersion:2,id:'doc',name:'検証',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:30,background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
  const ref=createRef<NativePreviewHandle>();
  const view=render(<NativePreview ref={ref} projectId="test" document={document} onFrame={()=>{}} bypassLut={false}/>);
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  await act(async()=>ref.current!.seek(5));
  expect(ref.current!.frame()).toBe(5);
  await act(async()=>{view.getByRole('button',{name:'プレビューを再読み込み'}).click();});
  await waitFor(()=>expect(lifecycle.reload).toHaveBeenCalledTimes(1));
  await waitFor(()=>expect((view.getByRole('button',{name:'プレビューを再読み込み'}) as HTMLButtonElement).disabled).toBe(false));
  expect(ref.current!.frame()).toBe(5);
  expect((view.getByLabelText('再生') as HTMLButtonElement).getAttribute('data-playing')).toBe('false');
});

it('notifies a reload failure without touching the current position or document',async()=>{
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
  vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  const document:SequenceDocument={schemaVersion:2,id:'doc',name:'検証',revision:3,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:30,background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
  const ref=createRef<NativePreviewHandle>();
  const view=render(<NativePreview ref={ref} projectId="test" document={document} onFrame={()=>{}} bypassLut={false}/>);
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  await act(async()=>ref.current!.seek(4));
  // T21 Minor: revision だけを見る assert はテストが自分で作った fixture を見ているだけで
  // 恒真だった。NativePreview には編集の書き込み口が無い、という主張そのものを確かめるため、
  // 渡した document オブジェクト全体が失敗後も一致することを見る。
  const before=structuredClone(document);
  lifecycle.reload.mockRejectedValueOnce(new Error('iframe起動に失敗しました'));
  await act(async()=>{view.getByRole('button',{name:'プレビューを再読み込み'}).click();});
  await waitFor(()=>expect(view.getByRole('alert').textContent).toContain('表示のみ・編集内容は保たれています'));
  expect(view.getByRole('alert').textContent).toContain('位置を指定し直すか、再生で再試行してください');
  expect(ref.current!.frame()).toBe(4);
  expect(document).toEqual(before);
  expect((view.getByRole('button',{name:'プレビューを再読み込み'}) as HTMLButtonElement).disabled).toBe(false);
});

it('does not throw and notifies when the fullscreen API is unavailable',async()=>{
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
  vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  const document:SequenceDocument={schemaVersion:2,id:'doc',name:'検証',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:30,background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
  const view=render(<NativePreview projectId="test" document={document} onFrame={()=>{}} bypassLut={false}/>);
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  // jsdom には requestFullscreen が存在しない（未対応環境の再現そのもの）。
  expect((view.container.querySelector('.native-preview-box') as {requestFullscreen?:unknown}).requestFullscreen).toBeUndefined();
  // R2-M2: 全画面中は見出しごと隠れて案内が読めない。入る前のボタンに戻り方を書いておく。
  expect(view.getByRole('button',{name:'全画面で表示'}).getAttribute('title')).toContain('Esc');
  expect(()=>view.getByRole('button',{name:'全画面で表示'}).click()).not.toThrow();
  await waitFor(()=>expect(view.getByRole('alert').textContent).toBe('全画面にできませんでした。ブラウザの設定を確認してください。'));
});

// 2026-10-17 倍速再生の「止まる」報告への備え: 2 倍の裏準備（prewarm）は等速の再生をやり直しても中断せず、倍速で鳴り始めたら次の段も裏で準備する。
it('keeps an in-flight 2x prewarm alive across a 1x replay and prepares the next rung after shuttling to 2x',async()=>{
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
  vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  vi.stubGlobal('AudioContext',class {sampleRate=48000;async resume(){}async close(){}});
  const document=audioOnlyDocument();
  const infoRates:string[]=[],signals=new Map<string,AbortSignal[]>();let release2!:()=>void;const gate2=new Promise<void>(resolve=>{release2=resolve;});
  vi.stubGlobal('fetch',vi.fn(async(url:string,options:{signal:AbortSignal})=>{
    if(url.includes('/api/sequence/audio?')){
      const rate=new URL(url,'http://localhost').searchParams.get('rateNum')!;infoRates.push(rate);signals.set(rate,[...(signals.get(rate)??[]),options.signal]);
      if(rate==='2')await gate2;
      return {ok:true,json:async()=>({sampleCount:2,sampleRate:48000,url:'/private-pcm',rate:r(Number(rate))})};
    }
    return {ok:true,status:206,headers:new Headers({'content-range':'bytes 0-15/16'}),arrayBuffer:async()=>new Float32Array([.25,.25,.5,.5]).buffer};
  }));
  const ref=createRef<NativePreviewHandle>(),view=render(<NativePreview ref={ref} projectId="native" document={document} onFrame={()=>{}} bypassLut={false}/>);
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  await act(async()=>ref.current!.play());
  await waitFor(()=>expect(infoRates).toContain('2'));
  // 等速の再生をやり直しても、進行中の 2 倍の裏準備は中断せず、重ねて要求もしない
  await act(async()=>{ref.current!.pause();});await act(async()=>ref.current!.play());
  expect(signals.get('2')![0]!.aborted).toBe(false);
  expect(infoRates.filter(rate=>rate==='2')).toHaveLength(1);
  release2();await act(async()=>{await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setTimeout(resolve,0));});
  // 2 倍で鳴り始めたら次の段（4 倍）を裏で準備する。2 倍の情報は裏準備の分を使い、取り直さない
  await act(async()=>{ref.current!.setPlaybackRate(2);});
  await waitFor(()=>expect(infoRates).toContain('4'));
  expect(infoRates.filter(rate=>rate==='2')).toHaveLength(1);
});

// Codex 指摘（2026-10-17 枝全体レビュー）: 裏準備が失敗したら「進行中」を解除し、次の再生で同じ段を再試行する（残すと通信が直っても倍速で待たされ続ける）。
it('retries the 2x prewarm on the next play after the previous attempt failed',async()=>{
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
  vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  vi.stubGlobal('AudioContext',class {sampleRate=48000;async resume(){}async close(){}});
  const document=audioOnlyDocument(),infoRates:string[]=[];
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
    if(url.includes('/api/sequence/audio?')){
      const rate=new URL(url,'http://localhost').searchParams.get('rateNum')!;infoRates.push(rate);
      if(rate==='2'&&infoRates.filter(seen=>seen==='2').length===1)throw new Error('一時的な通信エラー');
      return {ok:true,json:async()=>({sampleCount:2,sampleRate:48000,url:'/private-pcm',rate:r(Number(rate))})};
    }
    return {ok:true,status:206,headers:new Headers({'content-range':'bytes 0-15/16'}),arrayBuffer:async()=>new Float32Array([.25,.25,.5,.5]).buffer};
  }));
  const ref=createRef<NativePreviewHandle>(),view=render(<NativePreview ref={ref} projectId="native" document={document} onFrame={()=>{}} bypassLut={false}/>);
  await waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
  await act(async()=>ref.current!.play());
  await waitFor(()=>expect(infoRates.filter(rate=>rate==='2')).toHaveLength(1));
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setTimeout(resolve,0));});
  // 失敗した裏準備は「進行中」に残らず、次の再生で同じ段をもう一度要求する
  await act(async()=>{ref.current!.pause();});await act(async()=>ref.current!.play());
  await waitFor(()=>expect(infoRates.filter(rate=>rate==='2')).toHaveLength(2));
});

it('starts the program monitor at full playback quality', async () => {
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});
  const view = render(<NativePreview projectId="native" document={audioOnlyDocument()} onFrame={()=>{}} bypassLut={false}
    programControls={{buttons:[],run:()=>{},keyLabel:()=>null,shortcut:()=>undefined,allowIn:false,allowOut:false,canRemove:false,blocked:false}}/>);
  try {
    const select = view.getByRole('combobox', {name:'プログラムの再生画質'});
    expect(select).toBeInstanceOf(HTMLSelectElement);
    if (!(select instanceof HTMLSelectElement)) return;
    expect(select.value).toBe('1');
    expect(Array.from(select.options, option => option.value)).toEqual(['1','0.5','0.25']);
  } finally {
    await act(async () => {});
  }
});

it('Esc restores the monitor position and releases an active hand drag only', async () => {
  let measure=()=>{};
  vi.stubGlobal('ResizeObserver',class {constructor(callback:()=>void){measure=callback;} observe(){} disconnect(){}});
  const view=render(<NativePreview projectId="native" document={audioOnlyDocument()} onFrame={()=>{}} bypassLut={false}
    programControls={{buttons:[],panWithHand:true,run:()=>{},keyLabel:()=>null,shortcut:()=>undefined,allowIn:false,allowOut:false,canRemove:false,blocked:false}}/>);
  const box = view.container.querySelector<HTMLDivElement>('.native-preview-box')!;
  const stage = view.container.querySelector<HTMLDivElement>('.native-preview-stage')!;
  vi.spyOn(box,'getBoundingClientRect').mockReturnValue(new DOMRect(0,0,12,12));
  act(()=>measure());
  fireEvent.change(view.getByRole('combobox',{name:'プログラムの表示倍率'}),{target:{value:'200'}});
  const release=vi.fn();
  Object.assign(box,{setPointerCapture:vi.fn(),hasPointerCapture:()=>true,releasePointerCapture:release});
  fireEvent.pointerDown(stage,{pointerId:7,button:0,clientX:0,clientY:0});
  fireEvent.pointerMove(box,{pointerId:7,clientX:8,clientY:4});
  expect([stage.style.left,stage.style.top]).toEqual(['8px','4px']);
  expect(fireEvent.keyDown(box,{key:'Escape'})).toBe(false);
  expect(release).toHaveBeenCalledWith(7);
  fireEvent.pointerMove(box,{pointerId:7,clientX:12,clientY:5});
  fireEvent(box,new MouseEvent('pointermove',{bubbles:true}));
  expect([stage.style.left,stage.style.top]).toEqual(['0px','0px']);
  expect(fireEvent.keyDown(box,{key:'Escape'})).toBe(true);
  await act(async()=>{});
});
