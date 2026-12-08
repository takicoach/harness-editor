/** @vitest-environment jsdom */
import {expect,it} from 'vitest';
import {PRESS_MOVE_THRESHOLD_PX,abortPress,beginPress,endPress,modifiersOf,movePress,startDrag} from './previewPress';

const none={alt:false,shift:false,meta:false};
const pressed=()=>beginPress({pointerId:1,point:{x:100,y:100},modifiers:none,insideSelectedFrame:false,pressedClipId:'a'});

it('stays a click below 3px and crosses exactly once at 3px',()=>{
  expect(PRESS_MOVE_THRESHOLD_PX).toBe(3);
  const a=movePress(pressed(),1,{x:102,y:102})!;expect(a.crossed).toBe(false);expect(a.state.moved).toBe(false); // 2.83px
  const b=movePress(a.state,1,{x:103,y:100})!;expect(b.crossed).toBe(true);expect(b.state.moved).toBe(true);
  const c=movePress(b.state,1,{x:110,y:100})!;expect(c.crossed).toBe(false);
  expect(endPress(a.state,1,{x:102,y:102},none)!.gesture).toBe('click');
});

it('does not turn back into a click after moving back to the start',()=>{
  const moved=movePress(pressed(),1,{x:110,y:100})!.state;
  const back=movePress(moved,1,{x:100,y:100})!.state;
  expect(endPress(back,1,{x:100,y:100},none)!.gesture).toBe('drag');
});

it('ignores other pointers and takes the modifiers at release',()=>{
  expect(movePress(pressed(),2,{x:200,y:200})).toBeNull();
  expect(endPress(pressed(),2,{x:100,y:100},none)).toBeNull();
  expect(endPress(pressed(),1,{x:100,y:100},{alt:true,shift:false,meta:false})!.state.modifiers.alt).toBe(true);
});

it('cancels only a drag that has started; before picking it does nothing',()=>{
  expect(abortPress(pressed())).toBe('ignore');
  expect(abortPress(movePress(pressed(),1,{x:120,y:100})!.state)).toBe('ignore');
  expect(abortPress(startDrag(movePress(pressed(),1,{x:120,y:100})!.state))).toBe('cancel-drag');
});

it('reads modifiers from a real keyboard-modified pointer event',()=>{
  const event=new MouseEvent('pointerdown',{altKey:true,shiftKey:false,metaKey:true});
  expect(modifiersOf(event)).toEqual({alt:true,shift:false,meta:true});
});
