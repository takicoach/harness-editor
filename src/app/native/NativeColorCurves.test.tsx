/** @vitest-environment jsdom */
import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NativeColorCurves } from './NativeColorCurves';

afterEach(cleanup);

it('switches the exposed curve with the keyboard and maps clicks over a rectangular plot',async()=>{
  const onEdit=vi.fn<ComponentProps<typeof NativeColorCurves>['onEdit']>().mockResolvedValue(true);
  const view=render(<NativeColorCurves inline disabled={false} onEdit={onEdit}/>);
  const luma=view.getByRole('radio',{name:'明るさ'});
  fireEvent.keyDown(luma,{key:'ArrowRight'});
  const red=view.getByRole('radio',{name:'赤'});
  expect(red.getAttribute('aria-checked')).toBe('true');
  expect(document.activeElement).toBe(red);
  const plot=view.getByRole('img',{name:'赤のカーブ'});
  expect(plot.getAttribute('preserveAspectRatio')).toBe('none');
  vi.spyOn(plot,'getBoundingClientRect').mockReturnValue(new DOMRect(10,20,300,120));
  await act(async()=>fireEvent(plot,new MouseEvent('pointerdown',{bubbles:true,button:0,clientX:160,clientY:50})));
  expect(onEdit).toHaveBeenCalledExactlyOnceWith('red',[{x:0,y:0},{x:50,y:75},{x:100,y:100}]);
});

it('copies an edited curve to another channel through one edit',async()=>{
  const red=[{x:0,y:0},{x:42,y:60},{x:100,y:100}],onEdit=vi.fn<ComponentProps<typeof NativeColorCurves>['onEdit']>().mockResolvedValue(true);
  const view=render(<NativeColorCurves curves={{red}} disabled={false} onEdit={onEdit}/>);
  const channel=view.getByLabelText('チャンネル');
  const paste=()=>view.getByRole('button',{name:'カーブを貼り付け'});
  expect(paste()).toHaveProperty('disabled',true);
  fireEvent.change(channel,{target:{value:'red'}});
  fireEvent.click(view.getByRole('button',{name:'カーブをコピー'}));
  expect(onEdit).not.toHaveBeenCalled();
  expect(paste()).toHaveProperty('disabled',true);
  fireEvent.change(channel,{target:{value:'blue'}});
  await act(async()=>{fireEvent.click(paste());});
  expect(onEdit).toHaveBeenCalledExactlyOnceWith('blue',red);
  expect(onEdit.mock.calls[0]![1]).not.toBe(red);
});
