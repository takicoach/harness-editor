/** @vitest-environment jsdom */
import {describe,it,expect,beforeEach,afterEach,vi} from 'vitest';
import {NativePreviewBridge} from './previewBridge';
import {PREVIEW_WEBGL2_UNAVAILABLE} from './previewError';
import type {ScenePlan} from '../../core/sequence/scenePlan';

// `reload()` mounts a brand-new <iframe> element whose contentWindow is a fresh
// jsdom Window with no `harnessNative*` globals (nothing in the render page
// actually runs in this environment). Mocking `contentWindow` on the frame
// *after* awaiting `reload()`/the constructor is too late — the ready-poll
// inside the bridge would never observe it and would hang until its own
// 30s timeout. So we intercept `document.createElement('iframe')` and stamp
// the mock content window on each frame the instant it is created, before the
// bridge ever starts polling it.
function stubIframes(makers:Array<()=>Record<string,unknown>>){
  const original=document.createElement.bind(document);
  let call=0;
  return vi.spyOn(document,'createElement').mockImplementation((tag:string,...rest:unknown[])=>{
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const el=(original as any)(tag,...(rest as []));
    if(tag==='iframe'){
      const make=makers[Math.min(call,makers.length-1)]??readyWindow;call++;
      Object.defineProperty(el,'contentWindow',{configurable:true,value:make()});
    }
    return el;
  });
}

const readyWindow=()=>({harnessNativeReady:true,harnessNativeDispose:vi.fn(),harnessNativeClear:vi.fn()});
const webglFailure=()=>({harnessNativeError:PREVIEW_WEBGL2_UNAVAILABLE,harnessNativeDispose:vi.fn()});

describe('NativePreviewBridge.reload',()=>{
  let container:HTMLElement;
  beforeEach(()=>{container=document.createElement('div');document.body.append(container);});
  afterEach(()=>{container.remove();vi.restoreAllMocks();});

  it('iframe を作り直し、src の id と preview=1 を保つ',async()=>{
    stubIframes([readyWindow,readyWindow]);
    const bridge=new NativePreviewBridge(container,'p1');
    const before=container.querySelector('iframe') as HTMLIFrameElement;
    await bridge.reload();
    const after=container.querySelector('iframe') as HTMLIFrameElement;
    expect(after).not.toBe(before);
    expect(container.querySelectorAll('iframe')).toHaveLength(1);
    expect(new URL(after.src,'http://localhost').searchParams.get('id')).toBe('p1');
    expect(new URL(after.src,'http://localhost').searchParams.get('preview')).toBe('1');
  });

  it('dispose 済みなら作り直さず、明示エラーで拒否する',async()=>{
    stubIframes([readyWindow]);
    const bridge=new NativePreviewBridge(container,'p1');
    bridge.dispose();
    await expect(bridge.reload()).rejects.toThrow('プレビューは閉じられています');
  });

  it('起動に失敗した iframe は捨て、失敗を投げる',async()=>{
    stubIframes([readyWindow,()=>({harnessNativeError:'描画に失敗しました',harnessNativeDispose:vi.fn()})]);
    const bridge=new NativePreviewBridge(container,'p1');
    await expect(bridge.reload()).rejects.toThrow('描画に失敗しました');
  });

  const plan={document:{resolution:{width:32,height:32},revision:1,sequenceEndFrame:1}} as ScenePlan;
  const draw=(bridge:NativePreviewBridge)=>bridge.render(plan,0,false,()=>true);
  // The bridge allocates a placeholder before mounting its first iframe.
  const stubMountedFrames=(makers:Array<()=>Record<string,unknown>>)=>stubIframes([readyWindow,...makers]);

  it('retries initial WebGL2 unavailability once and renders the requested frame',async()=>{
    const render=vi.fn(async()=>{
      const frame=container.querySelector('iframe')!;
      expect([frame.width,frame.height]).toEqual(['32','32']);
      return null;
    }),failed=webglFailure();
    stubMountedFrames([()=>failed,()=>({...readyWindow(),harnessNativePreviewPlan:render})]);
    const bridge=new NativePreviewBridge(container,'p1');
    await expect(draw(bridge)).resolves.toBeUndefined();
    expect(failed.harnessNativeDispose).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll('iframe')).toHaveLength(1);
    bridge.dispose();
  });

  it('uses the latest resolution on the first recovered draw',async()=>{
    const render=vi.fn(async()=>{
      const frame=container.querySelector('iframe')!;
      expect([frame.width,frame.height,container.style.width,container.style.height]).toEqual(['1920','1080','1920px','1080px']);
      return null;
    });
    const waiting={harnessNativeReady:false,harnessNativePreviewPlan:render};
    stubMountedFrames([webglFailure,()=>waiting]);
    const bridge=new NativePreviewBridge(container,'p1');
    let isOldCurrent=true;
    const old=bridge.render(plan,0,false,()=>isOldCurrent);
    await vi.waitFor(()=>expect(container.querySelector('iframe')?.contentWindow).toBe(waiting));
    isOldCurrent=false;
    const latest={document:{...plan.document,resolution:{width:1920,height:1080}}} as ScenePlan;
    const current=bridge.render(latest,0,false,()=>true);
    waiting.harnessNativeReady=true;
    await Promise.all([old,current]);
    expect(render).toHaveBeenCalledTimes(1);
    bridge.dispose();
  });

  it('keeps the WebGL2 error after one failed retry and still allows a manual reload',async()=>{
    const frames=stubMountedFrames([webglFailure,webglFailure,readyWindow]);
    const bridge=new NativePreviewBridge(container,'p1');
    await expect(draw(bridge)).rejects.toThrow(PREVIEW_WEBGL2_UNAVAILABLE);
    expect(frames).toHaveBeenCalledTimes(3);
    await bridge.reload();
    expect(frames).toHaveBeenCalledTimes(4);
    bridge.dispose();
  });

  it.each(['other error','thumbnail','disposed','manual'] as const)('does not retry a superseded or irrelevant startup: %s',async mode=>{
    const failed=mode==='other error'?{harnessNativeError:'素材が見つかりません'}:webglFailure();
    const frames=stubMountedFrames([()=>failed,readyWindow]);
    const bridge=new NativePreviewBridge(container,'p1',undefined,mode==='thumbnail'?'thumbnail':undefined);
    const drawing=draw(bridge);
    if(mode==='disposed')bridge.dispose();
    if(mode==='manual')await bridge.reload();
    await expect(drawing).rejects.toThrow(failed.harnessNativeError);
    expect(frames).toHaveBeenCalledTimes(mode==='manual'?3:2);
    bridge.dispose();
  });

  it.each(['leave','switch'] as const)('ignores in-flight automatic startup after %s',async mode=>{
    const lateRender=vi.fn(async()=>null);
    const waiting={harnessNativeReady:false,harnessNativePreviewPlan:lateRender,harnessNativeDispose:vi.fn()};
    stubMountedFrames([webglFailure,()=>waiting,readyWindow,readyWindow]);
    const old=new NativePreviewBridge(container,'p1');
    const pending=expect(draw(old)).rejects.toThrow('プレビューは閉じられています');
    await vi.waitFor(()=>expect(container.querySelector('iframe')?.contentWindow).toBe(waiting));
    old.dispose();
    const next=mode==='switch' ? new NativePreviewBridge(container,'p2') : undefined;
    waiting.harnessNativeReady=true;
    await pending;
    expect(lateRender).not.toHaveBeenCalled();
    expect(waiting.harnessNativeDispose).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll('iframe')).toHaveLength(next?1:0);
    if(next) expect(new URL(container.querySelector('iframe')!.src).searchParams.get('id')).toBe('p2');
    next?.dispose();
  });
});
