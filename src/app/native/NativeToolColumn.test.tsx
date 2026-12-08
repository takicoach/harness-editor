/** @vitest-environment jsdom */
// src/app/native/NativeToolColumn.test.tsx
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NativeToolColumn } from './NativeToolColumn';

afterEach(() => { cleanup(); vi.useRealTimers(); });
const items = [
  { value: 'select', name:'選択', label: <span className="native-sr-only">選択</span>, shortcut: 'V', tip: '選択 V', key: 'V' },
  { value: 'razor', name:'分割', label: <span className="native-sr-only">分割</span>, shortcut: 'C', tip: '分割 C', key: 'C' },
  { value: 'range', name:'なぞってカット', label: <span className="native-sr-only">なぞってカット</span>, tip: 'なぞってカット' },
] as const;

it('工具を縦に並べ、割り当てのある工具だけキーを表示する（名前にキーを混ぜない）', () => {
  const view = render(<NativeToolColumn items={items} value="select" onChange={() => {}} />);
  const group = view.getByRole('radiogroup', { name: '工具' });
  expect(group.getAttribute('aria-orientation')).toBe('vertical');
  expect(group.closest('.native-tool-column')).toBeTruthy();
  const key = (name: string) => within(group).getByRole('radio', { name }).querySelector('kbd')?.textContent ?? null;
  expect(key('選択')).toBe('V'); expect(key('分割')).toBe('C');
  expect(view.queryByRole('radio', {name:'なぞってカット'})).toBeNull();
  expect(within(group).getByRole('radio', { name: '選択' }).getAttribute('aria-keyshortcuts')).toBe('V');
});

it('押した工具を親へ渡し、選択中の工具は aria-checked', () => {
  const onChange = vi.fn();
  const view = render(<NativeToolColumn items={items} value="razor" onChange={onChange} />);
  expect(view.getByRole('radio', { name: '分割' }).getAttribute('aria-checked')).toBe('true');
  const split = view.getByRole('radio', { name: '分割' });
  act(() => split.focus());
  fireEvent.keyDown(split, {key:'F10',shiftKey:true});
  fireEvent.click(view.getByRole('menuitemradio', { name: 'なぞってカット' }));
  expect(onChange).toHaveBeenCalledWith('range');
  view.rerender(<NativeToolColumn items={items} value="range" onChange={onChange} />);
  expect(view.getByRole('radio', {name:'なぞってカット'})).toBe(split);
});

it('フォーカスで body に吹き出しを出し、スクロールで閉じる', () => {
  const view = render(<NativeToolColumn items={items} value="razor" onChange={() => {}} />);
  const button = view.getByRole('radio',{name:'分割'});
  act(() => button.focus());
  const tooltip = view.getByRole('tooltip');
  expect(tooltip.parentElement).toBe(document.body);
  expect(tooltip.textContent).toContain('分割 C');
  expect(tooltip.textContent).toContain('なぞってカット');
  fireEvent.scroll(window);
  expect(view.queryByRole('tooltip')).toBeNull();
});

it('450ms の長押しで開き、押し終わっても別の道具を実行しない', () => {
  vi.useFakeTimers();
  const onChange = vi.fn();
  const view = render(<NativeToolColumn items={items} value="select" onChange={onChange}/>);
  const split = view.getByRole('radio',{name:'分割'});
  fireEvent.pointerDown(split,{button:0,clientX:5,clientY:5});
  act(() => vi.advanceTimersByTime(449));
  expect(view.queryByRole('menu')).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  expect(view.getByRole('menu')).toBeTruthy();
  fireEvent.pointerUp(split);
  fireEvent.click(split);
  expect(onChange).not.toHaveBeenCalled();
});

it('右クリックで選んだ道具とキーで選んだ道具を枠が記憶する', () => {
  const onChange = vi.fn();
  const element = (value: 'select'|'razor'|'range') => <NativeToolColumn items={items} value={value} onChange={onChange}/>;
  const view = render(element('select'));
  fireEvent.contextMenu(view.getByRole('radio',{name:'分割'}));
  fireEvent.click(view.getByRole('menuitemradio',{name:'なぞってカット'}));
  expect(view.getByRole('radio',{name:'なぞってカット'})).toBeTruthy();
  view.rerender(element('razor'));
  view.rerender(element('select'));
  expect(view.getByRole('radio',{name:'分割'})).toBeTruthy();
});

it('右端の吹き出しは左へ開き、窓内に収まり、Esc で閉じる', () => {
  const rect = (left: number, top: number, width: number, height: number) => ({
    x:left,y:top,left,top,width,height,right:left+width,bottom:top+height,toJSON:()=>({}),
  });
  const measure = vi.spyOn(Element.prototype,'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.getAttribute('role')==='tooltip') return rect(0,0,150,60);
    return rect(innerWidth-32,innerHeight-26,24,24);
  });
  try {
    const view = render(<NativeToolColumn items={items} value="razor" onChange={()=>{}}/>);
    act(() => view.getByRole('radio',{name:'分割'}).focus());
    const tooltip = view.getByRole('tooltip');
    expect(tooltip.style.left).toBe(`${innerWidth-190}px`);
    expect(tooltip.style.top).toBe(`${innerHeight-68}px`);
    fireEvent.keyDown(window,{key:'Escape',isComposing:true});
    expect(view.getByRole('tooltip')).toBe(tooltip);
    fireEvent.keyDown(window,{key:'Escape'});
    expect(view.queryByRole('tooltip')).toBeNull();
  } finally {
    measure.mockRestore();
  }
});
