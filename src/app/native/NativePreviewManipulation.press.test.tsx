/** @vitest-environment jsdom */
import {createRef,type ComponentProps} from 'react';
import {act,cleanup,render} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativePreviewManipulation,type NativeManipulationHandle,type PreviewPlacementCommit} from './NativePreviewManipulation';
import type {SequenceDocument} from '../../core/sequence/model';
import type {RenderedSceneGeometry} from '../../preview/native/renderGeometry';
import {rational as r} from '../../core/sequence/time';
import {DEFAULT_MAIN_LAYOUT} from '../../core/mainLayout';

beforeEach(()=>vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const pointer=(target:EventTarget,type:string,x:number,y:number,init:MouseEventInit={})=>{const event=new MouseEvent(type,{bubbles:true,button:0,clientX:x,clientY:y,...init});Object.defineProperty(event,'pointerId',{value:1});target.dispatchEvent(event);};
function setup(selected:string[]=['video'],prepare:()=>Promise<boolean>=async()=>true){
  const document:SequenceDocument={schemaVersion:2,id:'doc',name:'t',revision:1,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:100,background:'#000000',assets:[],
    tracks:[{id:'v',name:'映像',kind:'visual',enabled:true}],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'},
    clips:[{id:'video',name:'映像',trackId:'v',startFrame:0,durationFrames:100,clock:{offset:r(0),rate:r(1),duration:r(100)},content:{kind:'video',assetId:'a',streamIndex:0},visual:{layout:{...DEFAULT_MAIN_LAYOUT,scale:.5},opacity:1,keyframes:[]}}]} as unknown as SequenceDocument;
  const geometry:RenderedSceneGeometry={documentId:'doc',revision:1,frame:10,resolution:document.resolution,videos:[{clipId:'video',source:{displayWidth:320,displayHeight:180,sampleAspectRatio:1,rotation:0},
    fittedSize:{width:320,height:180},transform:{x:0,y:0,scale:.5,rotation:0,flipH:false,flipV:false,opacity:1},bounds:{x:80,y:45,width:160,height:90,rotation:0},transition:false,animated:false}]};
  const stage=window.document.createElement('div');stage.getBoundingClientRect=()=>({x:0,y:0,left:0,top:0,right:320,bottom:180,width:320,height:180,toJSON(){return {};}});
  const ref=createRef<NativeManipulationHandle>(),commands:PreviewPlacementCommit[]=[];
  const props={document,frame:10,geometry,stage:{current:stage},selected,disabled:false,externalBusy:false,readDocument:()=>document,prepare,pause:vi.fn(),onBusy:()=>{},
    render:async()=>geometry,commit:async(change:PreviewPlacementCommit)=>{commands.push(change);return true;},commitShape:async()=>true,onFrameClick:vi.fn()};
  const outer=vi.fn();
  const view=render(<div onPointerDown={outer}><NativePreviewManipulation ref={ref} {...props} deferFramePress/></div>);
  return {view,ref,commands,outer,props,rerender:(next:Partial<ComponentProps<typeof NativePreviewManipulation>>)=>view.rerender(<div onPointerDown={outer}><NativePreviewManipulation ref={ref} {...props} {...next} deferFramePress/></div>)};
}

const frame=(test:ReturnType<typeof setup>)=>{const polygon=test.view.getByLabelText('選択した映像を移動');Object.defineProperty(polygon,'setPointerCapture',{value:()=>{}});return polygon;};
const phase=(test:ReturnType<typeof setup>)=>test.view.container.querySelector('svg')!.dataset.nativeManipulation;
const settled=async()=>act(async()=>{await new Promise(resolve=>setTimeout(resolve,0));});

it('starts the move at a plain press inside the selected frame, as before the stage pick: preparing, then dragging, and keeps it from the outer stage',async()=>{
  let release!:(ok:boolean)=>void;
  const test=setup(['video'],()=>new Promise<boolean>(resolve=>{release=resolve;}));
  await act(async()=>pointer(frame(test),'pointerdown',160,90));
  expect(test.outer).not.toHaveBeenCalled();
  expect(phase(test)).toBe('preparing');
  await act(async()=>{release(true);await Promise.resolve();});
  expect(phase(test)).toBe('dragging');
  await act(async()=>test.ref.current!.flush());
});

it.each([['alt',{altKey:true}],['shift',{shiftKey:true}],['meta',{metaKey:true}]] as const)('hands a press with %s inside the selected frame to the outer stage without starting a move',async(_name,keys)=>{
  const test=setup();
  await act(async()=>pointer(frame(test),'pointerdown',160,90,keys));
  expect(test.outer).toHaveBeenCalledOnce();
  expect(phase(test)).toBe('idle');
});

it('does not move the frame under 3px, saves nothing on release, and hands the click back to the outer stage once idle',async()=>{
  const test=setup(),temporary:Array<{x:number}>=[];
  test.rerender({render:async(document:SequenceDocument|null,provisional:boolean)=>{if(document&&provisional)temporary.push(document.clips[0]!.visual!.layout.position);return test.props.geometry;}});
  await act(async()=>pointer(frame(test),'pointerdown',160,90));
  expect(phase(test)).toBe('dragging');
  await act(async()=>pointer(window,'pointermove',162,91));
  expect(temporary.length).toBeGreaterThan(0); // 仮の描画が 1 回以上あり、その全部で位置が動いていない
  expect(temporary.every(position=>position.x===0)).toBe(true);
  expect(test.props.onFrameClick).not.toHaveBeenCalled();
  await act(async()=>pointer(window,'pointerup',162,91));
  await settled();
  expect(test.commands).toHaveLength(0);
  expect(phase(test)).toBe('idle');
  expect(test.props.onFrameClick).toHaveBeenCalledExactlyOnceWith({x:160,y:90});
});

it('hands a release before the drag starts back as a click when it stayed under 3px',async()=>{
  let release!:(ok:boolean)=>void;
  const test=setup(['video'],()=>new Promise<boolean>(resolve=>{release=resolve;}));
  await act(async()=>pointer(frame(test),'pointerdown',160,90));
  await act(async()=>pointer(window,'pointerup',161,90));
  await act(async()=>{release(true);});await settled();
  expect(test.commands).toHaveLength(0);
  expect(test.props.onFrameClick).toHaveBeenCalledExactlyOnceWith({x:160,y:90});
  // クリックは外枠が選ぶ処理に回すので、「ボタンを離したため…」は出さない（外枠の案内を隠さない）。
  expect(test.view.queryByRole('status')).toBeNull();
});

it('moves by the whole distance from the press point once the pointer passes 3px',async()=>{
  const test=setup();
  await act(async()=>pointer(frame(test),'pointerdown',160,90));
  await act(async()=>{pointer(window,'pointermove',161,90);pointer(window,'pointermove',170,90);});
  await act(async()=>pointer(window,'pointerup',170,90));
  await settled();
  expect(test.commands).toHaveLength(1);
  expect(test.commands[0]!.changes[0]!.visual.layout.position.x).toBeCloseTo(10*2/320,12);
  expect(test.props.onFrameClick).not.toHaveBeenCalled();
});

it('stays a move after passing 3px even when brought back near the press point',async()=>{
  const test=setup();test.rerender({snapEnabled:false}); // 1px は中央線へ吸着して元へ戻るので、吸着を切って距離だけを見る
  await act(async()=>pointer(frame(test),'pointerdown',160,90));
  await act(async()=>{pointer(window,'pointermove',170,90);pointer(window,'pointermove',161,90);});
  await act(async()=>pointer(window,'pointerup',161,90));
  await settled();
  expect(test.commands).toHaveLength(1);
  expect(test.commands[0]!.changes[0]!.visual.layout.position.x).toBeCloseTo(1*2/320,12);
  expect(test.props.onFrameClick).not.toHaveBeenCalled();
});

it('does not hand an Esc-cancelled press back as a click',async()=>{
  const test=setup();
  await act(async()=>pointer(frame(test),'pointerdown',160,90));
  await act(async()=>{window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));});
  await act(async()=>pointer(window,'pointerup',160,90));
  await settled();
  expect(test.commands).toHaveLength(0);
  expect(test.props.onFrameClick).not.toHaveBeenCalled();
});

it('still starts a corner resize at the press itself',async()=>{
  const test=setup(),corner=test.view.getByLabelText('映像の右下を拡縮');Object.defineProperty(corner,'setPointerCapture',{value:()=>{}});
  await act(async()=>pointer(corner,'pointerdown',240,135));
  expect(test.outer).not.toHaveBeenCalled();
  expect(test.view.container.querySelector('svg')!.dataset.nativeManipulation).toBe('dragging');
  await act(async()=>test.ref.current!.flush());
});

it('resizes from a corner without the 3px wait',async()=>{
  const test=setup(),corner=test.view.getByLabelText('映像の右下を拡縮');Object.defineProperty(corner,'setPointerCapture',{value:()=>{}});
  await act(async()=>pointer(corner,'pointerdown',240,135));
  await act(async()=>{pointer(window,'pointermove',242,136);pointer(window,'pointerup',242,136);});
  await settled();
  expect(test.commands).toHaveLength(1);
  expect(test.props.onFrameClick).not.toHaveBeenCalled();
});

it('begins a move from the press point, follows the latest pointer, and commits one command',async()=>{
  const test=setup();
  await act(async()=>expect(await test.ref.current!.beginMove({pointerId:1,start:{x:160,y:90},last:{x:192,y:108},snap:false})).toBe(true));
  expect(test.view.container.querySelector('svg')!.dataset.nativeManipulation).toBe('dragging');
  await act(async()=>pointer(window,'pointerup',192,108));
  await act(async()=>{await Promise.resolve();});
  expect(test.commands).toHaveLength(1);
  const position=test.commands[0]!.changes[0]!.visual.layout.position;
  expect(position.x).toBeCloseTo(32*2/320,12);expect(position.y).toBeCloseTo(18*2/180,12);
});

it('waits until the layer receives the new selection, or gives up',async()=>{
  const test=setup([]);
  const waiting=test.ref.current!.whenSelected(['video'],500);
  test.rerender({selected:['video']});
  expect(await waiting).toBe(true);
  expect(await test.ref.current!.whenSelected(['other'],20)).toBe(false);
});

it('shows the outer notice when it has none of its own',()=>{
  const test=setup();test.rerender({externalNotice:'鍵のかかった段の物は選べません。'});
  expect(test.view.getByRole('status').textContent).toBe('鍵のかかった段の物は選べません。');
});
