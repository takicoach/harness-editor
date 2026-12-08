/** @vitest-environment jsdom */
import {createRef} from 'react';
import {cleanup,render,waitFor,act} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativePreview,type NativePreviewHandle,type NativePreviewPickBindings} from './NativePreview';
import type {NativeManipulationBindings} from './NativePreviewManipulation';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';
import {AI_PICK_NOTICE,LOCKED_PICK_NOTICE,TRIAL_PICK_NOTICE} from './previewPick';

const calls=vi.hoisted(()=>({order:[] as string[],beginMove:[] as unknown[],props:null as null|Record<string,unknown>}));
vi.mock('./NativePreviewManipulation',async original=>{
  const actual=await original<typeof import('./NativePreviewManipulation')>();
  const {forwardRef,useImperativeHandle}=await import('react');
  return {...actual,NativePreviewManipulation:forwardRef<unknown,Record<string,unknown>>((props,ref)=>{
    calls.props=props;
    useImperativeHandle(ref,()=>({flush:async()=>true,restore:async()=>true,cancel:()=>{calls.order.push('cancel');},whenSelected:async()=>true,
      beginMove:async(input:unknown)=>{calls.order.push('beginMove');calls.beginMove.push(input);return true;}}));
    // 選択中の枠（多角形）だけを置く。本物の枠の層は素の押下を自分で始めるが、ここでは押下を止めないので、
    // 枠の層が断った時（保存中・操作中）と ⌥・Shift・⌘ の押下（外枠へ通す）の経路を試せる。
    // 角は枠の層が断った時（保存中・欄の試し表示中）と同じく、押下を止めずに外枠へ通す。
    return <svg data-native-manipulation="idle"><polygon aria-label="選択した物を移動" points="100,100 200,100 200,140 100,140"/>
      <rect aria-label="左上を拡縮" x={94} y={94} width={12} height={12}/></svg>;
  })};
});
vi.mock('../../preview/native/previewBridge',()=>({NativePreviewBridge:class {
  serial=0;
  async render(plan:{document:SequenceDocument},frame:number){this.serial++;return {documentId:plan.document.id,revision:plan.document.revision,frame,resolution:plan.document.resolution,videos:[]};}
  drawSerial(){return this.serial;}
  measureHits(request:Record<string,unknown>){return {...request,resolution:{width:320,height:180},viewport:{left:0,top:0,width:320,height:180},
    items:[{clipId:'a',kind:'telop',hit:{x:100,y:100,width:100,height:40},scaleBox:{x:100,y:100,width:100,height:40}}]};}
  dispose(){}clear(){}
}}));
vi.mock('../../preview/native/audioTransport',()=>({NativeAudioTransport:class {
  sample=0;isPlaying=false;constructor(readonly context:{sampleRate:number}){}
  async prime(){}seek(sample:number){this.sample=sample;}currentSample(){return this.sample;}presentationSample(){return this.sample;}
  async play(){this.isPlaying=true;}pause(){this.isPlaying=false;}dispose(){this.pause();}
}}));
const doc:SequenceDocument={schemaVersion:2,id:'pick',name:'検証',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:300,background:'#000000',assets:[],
  tracks:[{id:'v2',kind:'visual',name:'字幕',enabled:true}],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'},
  clips:[{id:'a',name:'字幕',trackId:'v2',startFrame:0,durationFrames:300,clock:{offset:r(0),rate:r(1),duration:r(300)},content:{kind:'telop',data:{text:'字幕'}}}]} as SequenceDocument;
const manipulation:NativeManipulationBindings={selected:[],disabled:false,externalBusy:false,readDocument:()=>doc,onBusy:()=>{},prepare:async()=>true,commit:async()=>true,commitShape:async()=>true};
const pointer=(target:EventTarget,type:string,x:number,y:number,init:MouseEventInit={})=>{const event=new MouseEvent(type,{bubbles:true,button:0,clientX:x,clientY:y,...init});Object.defineProperty(event,'pointerId',{value:1});target.dispatchEvent(event);};
beforeEach(()=>{
  calls.order=[];calls.beginMove=[];calls.props=null;
  vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  vi.stubGlobal('AudioContext',class {sampleRate=48000;resume(){}async close(){}});
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const lineDoc={...doc,clips:[{...doc.clips[0]!,content:{kind:'shape',data:{kind:'line',x1:.3,y1:.5,x2:.7,y2:.5,color:'#ffffff',thickness:'medium'}}}]} as SequenceDocument;
function setup(over:Partial<NativePreviewPickBindings>={},source:SequenceDocument=doc){
  const pick:NativePreviewPickBindings={selected:()=>[],locks:()=>new Set<string>(),admission:()=>({select:true,drag:true,notice:null}),
    flush:vi.fn(async()=>{calls.order.push('flush');return true;}),readDocument:()=>source,select:vi.fn(()=>{calls.order.push('select');}),clear:vi.fn(),...over};
  const element=(selected:string[],withPick=true)=><NativePreview projectId="pick" document={source} onFrame={()=>{}} bypassLut={false} manipulation={{...manipulation,selected}} pick={withPick?pick:undefined}/>;
  const view=render(element([]));
  return {pick,view,stage:()=>view.container.querySelector('.native-preview-stage')!,rerender:(selected:string[],withPick=true)=>act(()=>{view.rerender(element(selected,withPick));})};
}
const ready=async(view:ReturnType<typeof render>)=>waitFor(()=>expect((view.getByLabelText('再生') as HTMLButtonElement).disabled).toBe(false));
const settleAll=async()=>act(async()=>{await new Promise(resolve=>setTimeout(resolve,30));});
/** 呼ばれた順に止めておき、試験から 1 件ずつ終わらせる flush。 */
const heldFlush=()=>{
  const pending:Array<(ok:boolean)=>void>=[];
  return {pending,flush:vi.fn(()=>new Promise<boolean>(resolve=>{calls.order.push('flush');pending.push(resolve);}))};
};

it('turns on the frame layer pick mode and takes its clicks back',async()=>{
  const test=setup();await ready(test.view);
  expect(calls.props?.deferFramePress).toBe(true);expect(typeof calls.props?.onFrameClick).toBe('function');
});

it('picks the front item at a click the frame layer hands back, after flushing inputs, without dragging',async()=>{
  const test=setup({selected:()=>['other']});await ready(test.view);
  await act(async()=>{(calls.props!.onFrameClick as (at:{x:number;y:number})=>void)({x:150,y:120});});
  await waitFor(()=>expect(test.pick.select).toHaveBeenCalledWith(['a']));
  expect(calls.order).toEqual(['flush','select']);
});

it('does nothing at a handed-back click on the selected item itself',async()=>{
  const test=setup({selected:()=>['a']});await ready(test.view);
  await act(async()=>{(calls.props!.onFrameClick as (at:{x:number;y:number})=>void)({x:150,y:120});});
  await settleAll();
  expect(test.pick.flush).toHaveBeenCalledOnce();expect(test.pick.select).not.toHaveBeenCalled();expect(test.pick.clear).not.toHaveBeenCalled();
});

it('selects the front item on a click under 3px, after flushing inputs, without dragging',async()=>{
  const test=setup();await ready(test.view);
  await act(async()=>{pointer(test.stage(),'pointerdown',150,120);pointer(window,'pointerup',152,121);});
  await waitFor(()=>expect(test.pick.select).toHaveBeenCalledWith(['a']));
  expect(calls.order).toEqual(['flush','select']);
});

it('selects and then moves an unselected item on a 3px drag, starting at the press point after the flush',async()=>{
  const test=setup();await ready(test.view);
  await act(async()=>{pointer(test.stage(),'pointerdown',150,120);});
  expect(test.pick.flush).not.toHaveBeenCalled(); // 未選択の物は、押しただけでは確定しない（3px か離すまで待つ）
  await act(async()=>{pointer(window,'pointermove',160,120);});
  await waitFor(()=>expect(calls.beginMove).toHaveLength(1));
  expect(calls.order).toEqual(['flush','select','beginMove']);
  expect(calls.beginMove[0]).toEqual({pointerId:1,start:{x:150,y:120},last:{x:160,y:120},snap:true});
});

it('starts flushing inputs at the press itself inside the selected frame, and moves only after 3px without a second flush',async()=>{
  const test=setup({selected:()=>['a']});await ready(test.view);
  await act(async()=>{pointer(test.view.getByLabelText('選択した物を移動'),'pointerdown',150,120);});
  expect(test.pick.flush).toHaveBeenCalledOnce();expect(calls.beginMove).toHaveLength(0);
  await act(async()=>{pointer(window,'pointermove',160,120);});
  await waitFor(()=>expect(calls.beginMove).toHaveLength(1));
  expect(test.pick.flush).toHaveBeenCalledOnce();
  expect(calls.order).toEqual(['flush','beginMove']); // 選択中の物を動かすので select は呼ばない（resolvePick の keep）
  expect(calls.beginMove[0]).toEqual({pointerId:1,start:{x:150,y:120},last:{x:160,y:120},snap:true});
});

it('clears only the clip selection on an empty click',async()=>{
  const test=setup();await ready(test.view);
  await act(async()=>{pointer(test.stage(),'pointerdown',10,10);pointer(window,'pointerup',10,10);});
  await waitFor(()=>expect(test.pick.clear).toHaveBeenCalledOnce());
  expect(test.pick.select).not.toHaveBeenCalled();
});

it('does not pick while saving, and does not even flush',async()=>{
  const test=setup({admission:()=>({select:false,notice:null})});await ready(test.view);
  await act(async()=>{pointer(test.stage(),'pointerdown',150,120);pointer(window,'pointerup',150,120);});
  await settleAll();
  expect(test.pick.flush).not.toHaveBeenCalled();expect(test.pick.select).not.toHaveBeenCalled();
});

it('picks but does not move while the AI is editing, and says why',async()=>{
  const test=setup({admission:()=>({select:true,drag:false,notice:AI_PICK_NOTICE})});await ready(test.view);
  await act(async()=>{pointer(test.stage(),'pointerdown',150,120);pointer(window,'pointermove',170,120);});
  await waitFor(()=>expect(calls.props?.externalNotice).toBe(AI_PICK_NOTICE));
  expect(test.pick.select).toHaveBeenCalledWith(['a']);expect(calls.beginMove).toHaveLength(0);
});

it('explains locked tracks and selects nothing',async()=>{
  const test=setup({locks:()=>new Set(['v2'])});await ready(test.view);
  await act(async()=>{pointer(test.stage(),'pointerdown',150,120);pointer(window,'pointerup',150,120);});
  await waitFor(()=>expect(calls.props?.externalNotice).toBe(LOCKED_PICK_NOTICE));
  expect(test.pick.select).not.toHaveBeenCalled();expect(test.pick.clear).not.toHaveBeenCalled();
});

it('does nothing when the pointer is cancelled before the pick is decided',async()=>{
  let release!:(ok:boolean)=>void;
  const test=setup({flush:vi.fn(()=>new Promise<boolean>(resolve=>{release=resolve;}))});await ready(test.view);
  await act(async()=>{pointer(test.stage(),'pointerdown',150,120);pointer(window,'pointermove',170,120);});
  await act(async()=>{pointer(window,'pointercancel',170,120);release(true);});
  await settleAll();
  expect(test.pick.select).not.toHaveBeenCalled();expect(calls.beginMove).toHaveLength(0);
});

// ここから下はブリーフの試験に足した、途中で状況が変わる場合の確認。

it('selects without moving when the pointer crosses 3px only at the release',async()=>{
  const test=setup();await ready(test.view);
  await act(async()=>{pointer(test.stage(),'pointerdown',150,120);pointer(window,'pointerup',170,120);});
  await waitFor(()=>expect(test.pick.select).toHaveBeenCalledWith(['a']));
  await settleAll();
  expect(calls.beginMove).toHaveLength(0);expect(calls.order).toEqual(['flush','select']);
});

it('lets a new press retire the pick of the previous press, so its late flush neither selects nor moves the new press',async()=>{
  const held=heldFlush();
  const test=setup({flush:held.flush});await ready(test.view);
  await act(async()=>{pointer(test.stage(),'pointerdown',150,120);pointer(window,'pointermove',170,120);pointer(window,'pointerup',170,120);});
  expect(held.pending).toHaveLength(1);
  // 前の押下の確定が終わる前に、同じポインターでもう一度押している
  await act(async()=>{pointer(test.stage(),'pointerdown',150,120);});
  await act(async()=>{held.pending[0]!(true);});
  await settleAll();
  expect(test.pick.select).not.toHaveBeenCalled();expect(calls.beginMove).toHaveLength(0);
});

it('does nothing after the preview is removed while the flush is still running',async()=>{
  const held=heldFlush();
  const test=setup({flush:held.flush});await ready(test.view);
  await act(async()=>{pointer(test.stage(),'pointerdown',150,120);pointer(window,'pointerup',150,120);});
  expect(held.pending).toHaveLength(1);
  test.view.unmount();
  await act(async()=>{held.pending[0]!(true);});
  await settleAll();
  expect(test.pick.select).not.toHaveBeenCalled();expect(test.pick.clear).not.toHaveBeenCalled();
});

it('keeps every press inert when no pick bindings are given',async()=>{
  const view=render(<NativePreview projectId="pick" document={doc} onFrame={()=>{}} bypassLut={false} manipulation={manipulation}/>);
  await ready(view);
  expect(calls.props?.deferFramePress).toBe(false);expect(calls.props?.externalNotice).toBeUndefined();
  const stage=view.container.querySelector('.native-preview-stage')!;
  const down=new MouseEvent('pointerdown',{bubbles:true,cancelable:true,button:0,clientX:150,clientY:120});Object.defineProperty(down,'pointerId',{value:1});
  await act(async()=>{stage.dispatchEvent(down);pointer(window,'pointermove',170,120);pointer(window,'pointerup',170,120);});
  await settleAll();
  expect(down.defaultPrevented).toBe(false);expect(calls.beginMove).toHaveLength(0);expect(calls.order).toEqual([]);
});

it('refuses to read hit regions while a same-revision reload of another session is still drawing',async()=>{
  const ref=createRef<NativePreviewHandle>();
  const view=render(<NativePreview ref={ref} projectId="pick" sessionId="s1" document={doc} onFrame={()=>{}} bypassLut={false} manipulation={manipulation}/>);
  await ready(view);
  expect(ref.current!.readHits()).not.toBeNull();
  // 同じ id・同じ版のまま、ディスクからの読み直しで別のセッションになった。描き直しが終わるまでは古い箱を返さない。
  act(()=>{view.rerender(<NativePreview ref={ref} projectId="pick" sessionId="s2" document={{...doc}} onFrame={()=>{}} bypassLut={false} manipulation={manipulation}/>);});
  expect(ref.current!.readHits()).toBeNull();
  await ready(view);
  expect(ref.current!.readHits()).not.toBeNull();
});

it('selects an unselected line on a 3px drag but never starts a box move, and shows no notice',async()=>{
  const test=setup({},lineDoc);await ready(test.view);
  await act(async()=>{pointer(test.stage(),'pointerdown',150,90);pointer(window,'pointermove',160,90);});
  await waitFor(()=>expect(test.pick.select).toHaveBeenCalledWith(['a']));
  await settleAll();
  expect(calls.beginMove).toHaveLength(0);expect(calls.order).toEqual(['flush','select']);expect(calls.props?.externalNotice||'').toBe('');
});

it('does nothing on a 3px drag over a selected line: no move, no notice, no flush',async()=>{
  const test=setup({selected:()=>['a']},lineDoc);await ready(test.view);
  await act(async()=>{pointer(test.stage(),'pointerdown',150,90);pointer(window,'pointermove',160,90);pointer(window,'pointerup',160,90);});
  await settleAll();
  expect(calls.beginMove).toHaveLength(0);expect(test.pick.flush).not.toHaveBeenCalled();expect(test.pick.select).not.toHaveBeenCalled();
  expect(calls.order).toEqual([]);expect(calls.props?.externalNotice||'').toBe('');
});

// Task 12: 配線の時に確かめた、枠の層が断った角の押下と、古い案内。

it('ignores a press on a corner the frame layer refused (saving, a field trial), so it never clears the selection',async()=>{
  const test=setup({selected:()=>['a'],admission:()=>({select:true,drag:false,notice:TRIAL_PICK_NOTICE})});await ready(test.view);
  // 角の 12px のうち、物の当たり領域（100〜200, 100〜140）の外側を押す
  const down=new MouseEvent('pointerdown',{bubbles:true,cancelable:true,button:0,clientX:96,clientY:96});Object.defineProperty(down,'pointerId',{value:1});
  await act(async()=>{test.view.getByLabelText('左上を拡縮').dispatchEvent(down);pointer(window,'pointerup',96,96);});
  await settleAll();
  expect(down.defaultPrevented).toBe(false);
  expect(test.pick.flush).not.toHaveBeenCalled();expect(test.pick.clear).not.toHaveBeenCalled();expect(test.pick.select).not.toHaveBeenCalled();
});

it('keeps the notice of its own pick, and drops it once the selection changes elsewhere',async()=>{
  const test=setup({admission:()=>({select:true,drag:false,notice:AI_PICK_NOTICE})});await ready(test.view);
  await act(async()=>{pointer(test.stage(),'pointerdown',150,120);pointer(window,'pointermove',170,120);pointer(window,'pointerup',170,120);});
  await waitFor(()=>expect(calls.props?.externalNotice).toBe(AI_PICK_NOTICE));
  test.rerender(['a']); // ワークスペースがこの押下の選択を反映した
  expect(calls.props?.externalNotice).toBe(AI_PICK_NOTICE);
  test.rerender([]); // タイムラインなど別の所で選択が変わった
  expect(calls.props?.externalNotice).toBeUndefined();
});

it('drops an old notice when the selection changes elsewhere or the pick is taken away',async()=>{
  const test=setup({locks:()=>new Set(['v2'])});await ready(test.view);
  await act(async()=>{pointer(test.stage(),'pointerdown',150,120);pointer(window,'pointerup',150,120);});
  await waitFor(()=>expect(calls.props?.externalNotice).toBe(LOCKED_PICK_NOTICE));
  test.rerender(['a']);
  expect(calls.props?.externalNotice).toBeUndefined();
  await act(async()=>{pointer(test.stage(),'pointerdown',150,120);pointer(window,'pointerup',150,120);});
  await waitFor(()=>expect(calls.props?.externalNotice).toBe(LOCKED_PICK_NOTICE));
  test.rerender(['a'],false); // 確認タブなどへ移って pick が外れた
  expect(calls.props?.externalNotice).toBeUndefined();
});
