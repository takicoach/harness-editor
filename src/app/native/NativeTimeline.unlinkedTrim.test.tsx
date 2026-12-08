/** @vitest-environment jsdom */
import { trackLayoutInstalled } from './trackPlacement';
import {readFileSync} from 'node:fs';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import type {ComponentProps} from 'react';
import {NativeTimeline,RIPPLE_NOTICE} from './NativeTimeline';
import {parseSequence,serializeSequence} from '../../core/sequence/validate';
import {F0} from '../../core/sequence/rippleScope.fixture';
import {applySequenceCommand} from '../../core/sequence/commands';
beforeEach(()=>{
  vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
  vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId:number;constructor(type:string,init:PointerEventInit={}){super(type,init);this.pointerId=init.pointerId??1;}});
  HTMLElement.prototype.setPointerCapture=vi.fn();HTMLElement.prototype.releasePointerCapture=vi.fn();HTMLElement.prototype.hasPointerCapture=()=>true;
  Object.defineProperty(document,'elementFromPoint',{configurable:true,value:()=>null});
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
type Props=ComponentProps<typeof NativeTimeline>;
const old=()=>parseSequence(readFileSync('src/core/sequence/__fixtures__/ownership-v1-documents/cut.json','utf8'));
function setup(extra:Partial<Props>={}){
  const props:Props={projectId:'p',sessionId:'s',document:old(),waveform:'standard',frame:10,selected:[],range:{startFrame:5,endFrame:15,trackId:'a'},tool:'select',zoom:2,snap:false,ripple:false,
    mode:'edit',chrome:'track',onSelect:vi.fn(),onRange:vi.fn(),onSeek:vi.fn(),onDrop:vi.fn(),onCommand:vi.fn(async()=>true),...extra};
  const ui=render(<NativeTimeline {...props}/>),scroller=ui.getByLabelText('タイムライン');
  Object.defineProperties(scroller,{clientWidth:{configurable:true,value:1000},clientHeight:{configurable:true,value:300},scrollWidth:{configurable:true,value:4000}});
  scroller.getBoundingClientRect=()=>({left:0,right:1000,top:0,bottom:300,width:1000,height:300,x:0,y:0,toJSON(){}});
  return {ui,props,handle:ui.getAllByRole('button',{name:'原音の終了位置を調整'})[0]!,refresh:()=>ui.rerender(<NativeTimeline {...props}/>)};
}
const drag=(node:Element)=>{fireEvent.pointerDown(node,{button:0,buttons:1,pointerId:1,clientX:264,clientY:100});fireEvent.pointerMove(window,{buttons:1,pointerId:1,clientX:244,clientY:100});};
const up=()=>fireEvent.pointerUp(window,{button:0,pointerId:1,clientX:244,clientY:100});
it.skipIf(!trackLayoutInstalled).each(['key','pointer'] as const)('uses the real ownership preflight for an explicitly unlinked %s trim',async entrance=>{
  const h=setup({unlinkedTrim:true}),before=serializeSequence(h.props.document);
  if(entrance==='key')await act(async()=>fireEvent.keyDown(h.handle,{key:'ArrowLeft'}));
  else{drag(h.handle);await act(async()=>up());}
  expect(h.props.onCommand).not.toHaveBeenCalled();expect(h.props.onSeek).not.toHaveBeenCalled();expect(h.props.onRange).not.toHaveBeenCalled();expect(h.props.onSelect).not.toHaveBeenCalled();
  expect(h.ui.getByRole('status').textContent).toContain(RIPPLE_NOTICE.ownership);expect(serializeSequence(h.props.document)).toBe(before);
});
it.skipIf(!trackLayoutInstalled).each([undefined,false,true])('preserves the ordinary default and explicitly opts in only when flag=%s',async unlinkedTrim=>{
  const d=F0(),h=setup({document:d,unlinkedTrim});await act(async()=>fireEvent.keyDown(h.handle,{key:'ArrowLeft'}));
  const operation=vi.mocked(h.props.onCommand).mock.calls[0]![0];expect(operation).toEqual({type:'trim',clipId:'a1',edge:'end',frame:119,...(unlinkedTrim?{linked:false}:{})});
  if(operation.type==='undo'||operation.type==='redo')throw new Error('trim required');
  const out=applySequenceCommand(d,operation);expect(out.clips.find(c=>c.id==='a1')!.durationFrames).toBe(119);
  expect(out.clips.find(c=>c.id==='v1')!.durationFrames).toBe(unlinkedTrim?120:119);
});
it.each([{mode:'finish'},{chrome:'harness'},{tool:'roll'}] as const)('does not change key trim outside the opted-in trim context: %j',async context=>{
  const h=setup({document:F0(),unlinkedTrim:true,...context});await act(async()=>fireEvent.keyDown(h.handle,{key:'ArrowLeft'}));
  expect(vi.mocked(h.props.onCommand).mock.calls[0]![0]).toEqual({type:'trim',clipId:'a1',edge:'end',frame:119});
});
it.skipIf(!trackLayoutInstalled).each(['flag','project','session','document','mode','chrome','source','trial'] as const)('retires a pending pointer trim when %s changes',async changed=>{
  const h=setup({document:F0(),unlinkedTrim:true});drag(h.handle);
  if(changed==='flag')h.props.unlinkedTrim=false;
  if(changed==='project')h.props.projectId='another';
  if(changed==='session')h.props.sessionId='another';
  if(changed==='document')h.props.document={...h.props.document,id:'another'};
  if(changed==='mode')h.props.mode='finish';
  if(changed==='chrome')h.props.chrome='harness';
  if(changed==='source')h.props.cutSourceActive=true;
  if(changed==='trial')h.props.editLocked=true;
  h.refresh();await act(async()=>up());expect(h.props.onCommand).not.toHaveBeenCalled();
});
it.skipIf(!trackLayoutInstalled).each(['false','throw','409','context','success'] as const)('updates opt-in pointer selection/range only after actual success: %s',async result=>{
  let settle!:(ok:boolean)=>void;
  const pending=new Promise<boolean>(resolve=>{settle=resolve;});
  const onCommand=vi.fn(async()=>{
    if(result==='throw')throw new Error('dispatch failed');
    if(result==='409')throw Object.assign(new Error('revision conflict'),{status:409});
    return pending;
  });
  const h=setup({document:F0(),unlinkedTrim:true,onCommand});drag(h.handle);await act(async()=>up());
  expect(onCommand).toHaveBeenCalledOnce();expect(h.props.onSelect).not.toHaveBeenCalled();expect(h.props.onRange).not.toHaveBeenCalled();
  if(result==='context'){h.props.sessionId='other-session';h.refresh();}
  await act(async()=>settle(result!=='false'));
  expect(h.props.onSelect).toHaveBeenCalledTimes(result==='success'?1:0);expect(h.props.onRange).toHaveBeenCalledTimes(result==='success'?1:0);
  if(result==='success')expect(h.props.onRange).toHaveBeenCalledWith(null);
});
