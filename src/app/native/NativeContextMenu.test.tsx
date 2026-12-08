/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NativeContextMenu, contextMenuOwnsKey, contextMenuPosition } from './NativeContextMenu';
import { baseOfChord } from './keymap/keys';

afterEach(cleanup);

it('opens on the inner side of the viewport edges and clamps a large menu', () => {
  expect(contextMenuPosition({x:790,y:590},{width:200,height:180},{width:800,height:600})).toEqual({left:590,top:410});
  expect(contextMenuPosition({x:5,y:5},{width:900,height:700},{width:800,height:600})).toEqual({left:8,top:8});
});

it('skips unavailable entries and supports arrow keys, Enter and Escape', () => {
  const dismiss = vi.fn(), copy = vi.fn(), paste = vi.fn(), remove = vi.fn();
  const view = render(<NativeContextMenu label="クリップの操作" point={{x:40,y:50}} onDismiss={dismiss}
    items={[{label:'コピー',run:copy},{label:'貼り付け',run:paste,disabled:true},{label:'削除',run:remove}]}/>);
  const first = view.getByRole('menuitem',{name:'コピー'}), last = view.getByRole('menuitem',{name:'削除'});
  expect(document.activeElement).toBe(first);
  expect(view.getByRole('menuitem',{name:'貼り付け'})).toHaveProperty('disabled',true);
  fireEvent.keyDown(first,{key:'ArrowDown'});
  expect(document.activeElement).toBe(last);
  fireEvent.keyDown(last,{key:'Enter'});
  expect(remove).toHaveBeenCalledOnce();
  expect(paste).not.toHaveBeenCalled();
  expect(dismiss).toHaveBeenLastCalledWith(true);
  fireEvent.keyDown(last,{key:'Escape',isComposing:true});
  expect(dismiss).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(last,{key:'Escape'});
  expect(dismiss).toHaveBeenCalledTimes(2);
});

it('dismisses on an outside pointer press', () => {
  const dismiss = vi.fn();
  render(<NativeContextMenu label="操作" point={{x:0,y:0}} onDismiss={dismiss} items={[{label:'項目',run:vi.fn()}]}/>);
  fireEvent.pointerDown(document.body);
  expect(dismiss).toHaveBeenCalledWith(false);
});

it('reserves menu navigation and activation even when an item shortcut matches', () => {
  const select = vi.fn(), shortcut = vi.fn(), dismiss = vi.fn();
  const view = render(<NativeContextMenu label="素材の操作" point={{x:0,y:0}} onDismiss={dismiss}
    items={[{label:'開始点',run:select},{label:'終了点',run:shortcut,matchesShortcut:()=>true}]}/>);
  const start = view.getByRole('menuitem',{name:'開始点'}), end = view.getByRole('menuitem',{name:'終了点'});
  fireEvent.keyDown(start,{key:'Enter'});
  expect(select).toHaveBeenCalledOnce();
  expect(shortcut).not.toHaveBeenCalled();
  fireEvent.keyDown(start,{key:'ArrowDown'});
  expect(document.activeElement).toBe(end);
  for (const key of [' ', 'Escape', 'Tab']) fireEvent.keyDown(end,{key,shiftKey:true});
  expect(shortcut).not.toHaveBeenCalled();
  fireEvent.keyDown(end,{key:'u'});
  expect(shortcut).toHaveBeenCalledOnce();
});

it('identifies saved bindings that cannot be shown as menu shortcuts', () => {
  for (const chord of ['Enter', 'Shift+Escape', 'Mod+Tab', 'Space', 'ArrowDown', 'End']) {
    expect(contextMenuOwnsKey(baseOfChord(chord))).toBe(true);
  }
  for (const chord of ['I', 'O', 'Shift+U', 'ArrowLeft', 'ArrowRight']) {
    expect(contextMenuOwnsKey(baseOfChord(chord))).toBe(false);
  }
});

it('exposes the configured shortcut without including the hint in the menu item name', () => {
  const view=render(<NativeContextMenu label="操作" point={{x:0,y:0}} onDismiss={vi.fn()}
    items={[{label:'コピーする',shortcut:'⌘C',ariaShortcut:'Meta+C',run:vi.fn()}]}/>);
  const item=view.getByRole('menuitem',{name:/^コピーする$/});
  expect(item.getAttribute('aria-keyshortcuts')).toBe('Meta+C');
  expect(item.querySelector('kbd[aria-hidden=true]')?.textContent).toBe('⌘C');
});

it('dismisses for wheel input and when a scroll container moves', () => {
  const dismiss = vi.fn();
  const view=render(<><div aria-label="viewport"/><NativeContextMenu label="操作" point={{x:0,y:0}} onDismiss={dismiss} items={[{label:'項目',run:vi.fn()}]}/></>);
  fireEvent.wheel(document.body);
  fireEvent.scroll(view.getByLabelText('viewport'));
  expect(dismiss.mock.calls).toEqual([[false],[false]]);
});

it('keeps a timeline menu open for a queued scroll event at its opening position', () => {
  const scrollAnchor = document.createElement('div');
  document.body.appendChild(scrollAnchor);
  try {
    scrollAnchor.scrollLeft = 140;
    scrollAnchor.scrollTop = 210;
    const dismiss = vi.fn();
    render(<NativeContextMenu label="クリップの操作" point={{x:100,y:100}} scrollAnchor={scrollAnchor}
      onDismiss={dismiss} items={[{label:'ゲインを調整する',run:vi.fn()}]}/>);
    fireEvent.scroll(scrollAnchor);
    expect(dismiss).not.toHaveBeenCalled();
    scrollAnchor.scrollTop += 1;
    fireEvent.scroll(scrollAnchor);
    expect(dismiss).toHaveBeenCalledWith(false);
  } finally {
    scrollAnchor.remove();
  }
});
