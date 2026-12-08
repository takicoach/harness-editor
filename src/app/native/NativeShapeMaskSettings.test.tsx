/** @vitest-environment jsdom */
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {useState} from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {DEFAULT_MAIN_LAYOUT} from '../../core/mainLayout';
import type {ClipVisual,VisualMask} from '../../core/sequence/model';
import {activeVisualMasks,setVisualMasks} from '../../core/sequence/visualMask';
import {NativeShapeMaskSettings} from './NativeShapeMaskSettings';

afterEach(cleanup);
const primary:VisualMask={kind:'rect',x:.75,y:.25,width:.25,height:.5,feather:0};
const middle:VisualMask={...primary,kind:'ellipse',x:.25};
const last:VisualMask={...primary,x:.45};
function setup(wait:Promise<boolean>){
  const initial:ClipVisual={layout:DEFAULT_MAIN_LAYOUT,opacity:1,keyframes:[]};
  setVisualMasks(initial,[primary,middle,last]);
  let document=initial;
  const commits=vi.fn();
  function Harness(){
    const [visual,setVisual]=useState(initial);
    return <NativeShapeMaskSettings visual={visual} changeVisual={async change=>{
      commits();
      if(!await wait)return false;
      const next=structuredClone(document);
      try{change(next);}catch{return false;}
      document=next;setVisual(next);
      return true;
    }}/>;
  }
  render(<Harness/>);
  return {commits,active:()=>activeVisualMasks(document),
    replace:(masks:VisualMask[])=>{document=structuredClone(document);setVisualMasks(document,masks);}};
}

it.each([true,false])('keeps a repeated delete on its original target (accepted %s)',async accept=>{
  let resolve!:(accepted:boolean)=>void;
  const {commits,active}=setup(new Promise<boolean>(done=>{resolve=done;}));
  const remove=screen.getByRole('button',{name:'選んだ形を外す'}) as HTMLButtonElement;
  fireEvent.click(remove);
  expect(remove.disabled).toBe(true);
  expect((screen.getByRole('combobox',{name:'編集する形'}) as HTMLSelectElement).disabled).toBe(true);
  expect(screen.getByRole('status').textContent).toBe('切り抜きを保存中…');
  expect((screen.getByRole('spinbutton',{name:'上（%）'}) as HTMLInputElement).readOnly).toBe(true);
  const invert=screen.getByRole('checkbox',{name:'切り抜きを反転'}) as HTMLInputElement;
  expect(invert.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(invert);
  fireEvent.click(remove);
  expect(commits).toHaveBeenCalledTimes(1);
  await act(async()=>resolve(accept));
  await waitFor(()=>expect(remove.disabled).toBe(false));
  expect(screen.queryByRole('status')).toBeNull();
  expect(invert.getAttribute('aria-disabled')).toBeNull();
  expect(active()).toEqual(accept?[middle,last]:[primary,middle,last]);
});

it('rejects a queued delete when the set of shapes changes before it runs',async ()=>{
  let resolve!:(accepted:boolean)=>void;
  const {active,replace}=setup(new Promise<boolean>(done=>{resolve=done;}));
  const remove=screen.getByRole('button',{name:'選んだ形を外す'}) as HTMLButtonElement;
  fireEvent.click(remove);
  replace([middle,last]);
  await act(async()=>resolve(true));
  await waitFor(()=>expect(remove.disabled).toBe(false));
  expect(active()).toEqual([middle,last]);
});

it('shows the clamped bound even if it matches the current saved value',()=>{
  const {commits,active}=setup(Promise.resolve(true));
  const left=screen.getByRole('spinbutton',{name:'左（%）'}) as HTMLInputElement;
  fireEvent.change(left,{target:{value:'90'}});
  fireEvent.blur(left);
  expect(left.value).toBe('75');
  expect(commits).not.toHaveBeenCalled();
  expect(active()[0]!.x).toBe(.75);
});

it('keeps a mask draft when external changes block edits and the field loses focus',()=>{
  const visual:ClipVisual={layout:DEFAULT_MAIN_LAYOUT,opacity:1,keyframes:[]};
  setVisualMasks(visual,[primary,middle,last]);
  const changeVisual=vi.fn(async()=>false);
  const settings=(externalChange:boolean)=><NativeShapeMaskSettings
    visual={visual} changeVisual={changeVisual} externalChange={externalChange}/>;
  const view=render(settings(false));
  const top=screen.getByRole('spinbutton',{name:'上（%）'}) as HTMLInputElement;
  fireEvent.change(top,{target:{value:'35'}});
  view.rerender(settings(true));
  fireEvent.blur(top);
  expect(top.readOnly).toBe(true);
  expect(top.value).toBe('35');
  expect(changeVisual).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'切り抜きの入力を取り消す'}));
  expect((screen.getByRole('spinbutton',{name:'上（%）'}) as HTMLInputElement).value).toBe('25');
  expect(screen.queryByRole('button',{name:'切り抜きの入力を取り消す'})).toBeNull();
  expect(changeVisual).not.toHaveBeenCalled();
});
