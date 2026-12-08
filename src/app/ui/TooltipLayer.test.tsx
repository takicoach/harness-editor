/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { KeyCombo, TOOLTIP_DELAY_MS, TooltipLayer, placeTooltip, splitKeys } from './TooltipLayer';

beforeEach(() => vi.useFakeTimers());
afterEach(() => { cleanup(); vi.useRealTimers(); });

const tip = () => document.querySelector<HTMLElement>('.ui-tooltip');

function setup() {
  return render(<>
    <TooltipLayer />
    <button type="button" aria-label="設定" data-tooltip="設定" data-shortcut="⌘ ,">S</button>
    <button type="button" aria-label="閉じる" data-tooltip="閉じる"><span data-inner="">x</span></button>
    <button type="button">ふつう</button>
  </>);
}

it('乗せて 600ms で出る（その前は出ない）', () => {
  const view = setup();
  expect(TOOLTIP_DELAY_MS).toBe(600);
  fireEvent.mouseOver(view.getByText('S'));
  act(() => { vi.advanceTimersByTime(599); });
  expect(tip()).toBeNull();
  act(() => { vi.advanceTimersByTime(1); });
  expect(tip()?.getAttribute('role')).toBe('tooltip');
  expect(tip()?.querySelector('.ui-tooltip-text')?.textContent).toBe('設定');
});

it('子要素に乗せても親の data-tooltip を出し、外へ出ると消える', () => {
  const view = setup();
  const inner = view.container.querySelector('[data-inner]')!;
  fireEvent.mouseOver(inner);
  act(() => { vi.advanceTimersByTime(600); });
  expect(tip()?.textContent).toBe('閉じる');
  fireEvent.mouseOut(inner, { relatedTarget: inner.parentElement });
  expect(tip()).not.toBeNull();
  fireEvent.mouseOut(inner.parentElement!, { relatedTarget: document.body });
  expect(tip()).toBeNull();
});

it('出る前に離れたら出ない', () => {
  const view = setup();
  const button = view.getByText('S');
  fireEvent.mouseOver(button);
  act(() => { vi.advanceTimersByTime(300); });
  fireEvent.mouseOut(button, { relatedTarget: document.body });
  act(() => { vi.advanceTimersByTime(600); });
  expect(tip()).toBeNull();
});

it('キーボードで移った時はすぐ出て、焦点が離れると消える', () => {
  const view = setup();
  fireEvent.keyDown(document.body, { key: 'Tab' });
  const button = view.getByText('S');
  act(() => { button.focus(); });
  expect(tip()?.querySelector('.ui-tooltip-text')?.textContent).toBe('設定');
  act(() => { button.blur(); });
  expect(tip()).toBeNull();
});

it('マウスで押して焦点が移った時は出さない', () => {
  const view = setup();
  const button = view.getByText('S');
  fireEvent.pointerDown(button);
  act(() => { button.focus(); });
  expect(tip()).toBeNull();
});

it('data-shortcut はキーの札で添える', () => {
  const view = setup();
  fireEvent.mouseOver(view.getByText('S'));
  act(() => { vi.advanceTimersByTime(600); });
  const keys = [...tip()!.querySelectorAll('kbd.ui-kbd')].map(node => node.textContent);
  expect(keys).toEqual(['⌘', ',']);
});

it('Esc・押下で消える', () => {
  const view = setup();
  const button = view.getByText('S');
  fireEvent.mouseOver(button);
  act(() => { vi.advanceTimersByTime(600); });
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(tip()).toBeNull();
  fireEvent.mouseOver(view.getByText('x'));
  act(() => { vi.advanceTimersByTime(600); });
  expect(tip()).not.toBeNull();
  fireEvent.pointerDown(view.getByText('x'));
  expect(tip()).toBeNull();
});

it('data-tooltip の無い要素では出ない', () => {
  const view = setup();
  fireEvent.mouseOver(view.getByText('ふつう'));
  act(() => { vi.advanceTimersByTime(1000); });
  expect(tip()).toBeNull();
});

it('keeps an opted-in keyboard tooltip through scroll, but still dismisses on wheel or Escape',()=>{
  const view=render(<><TooltipLayer/><button data-tooltip="インサート" data-tooltip-live="">配置</button></>);
  const button=view.getByRole('button');
  const focus=()=>{fireEvent.keyDown(document,{key:'Tab'});act(()=>button.focus());};
  focus();
  fireEvent.scroll(document);
  expect(tip()?.textContent).toBe('インサート');
  fireEvent.wheel(button,{deltaY:20});
  expect(tip()).toBeNull();
  act(()=>button.blur());
  focus();
  fireEvent.keyDown(button,{key:'Escape'});
  fireEvent.scroll(document);
  expect(tip()).toBeNull();
});

it('refreshes an opted-in tooltip when its description changes under the pointer',async()=>{
  const view=render(<><TooltipLayer/><button data-tooltip="開始点を設定してください" data-tooltip-live="">移動</button></>);
  const button=view.getByRole('button');
  fireEvent.mouseOver(button);
  act(()=>vi.advanceTimersByTime(600));
  expect(tip()?.textContent).toBe('開始点を設定してください');
  await act(async()=>button.setAttribute('data-tooltip','開始点へ移動'));
  expect(tip()?.textContent).toBe('開始点へ移動');
  fireEvent.scroll(document);
  expect(tip()).toBeNull();
});

it('2 つ置いても層は 1 つだけ働く', () => {
  const view = render(<><TooltipLayer /><TooltipLayer /><button type="button" data-tooltip="一つ">a</button></>);
  fireEvent.mouseOver(view.getByText('a'));
  act(() => { vi.advanceTimersByTime(600); });
  expect(document.querySelectorAll('.ui-tooltip').length).toBe(1);
});

it('場所: 既定は下、入らなければ反対側へ、端からはみ出さない', () => {
  const viewport = { width: 800, height: 600 };
  const size = { width: 100, height: 24 };
  const below = placeTooltip({ left: 350, top: 100, right: 450, bottom: 124, width: 100, height: 24 }, size, 'bottom', viewport);
  expect(below).toEqual({ left: 350, top: 130, side: 'bottom' });
  const flipped = placeTooltip({ left: 350, top: 570, right: 450, bottom: 594, width: 100, height: 24 }, size, 'bottom', viewport);
  expect(flipped.side).toBe('top');
  expect(flipped.top).toBe(540);
  const clamped = placeTooltip({ left: 0, top: 100, right: 20, bottom: 120, width: 20, height: 20 }, size, 'bottom', viewport);
  expect(clamped.left).toBe(4);
  const right = placeTooltip({ left: 0, top: 100, right: 40, bottom: 140, width: 40, height: 40 }, size, 'right', viewport);
  expect(right).toEqual({ left: 46, top: 108, side: 'right' });
});

it('KeyCombo は文字列を空白で区切ってキーの札にする', () => {
  expect(splitKeys('⌘ ⇧ E')).toEqual(['⌘', '⇧', 'E']);
  const view = render(<KeyCombo keys="⌘ /" />);
  expect([...view.container.querySelectorAll('kbd.ui-kbd')].map(node => node.textContent)).toEqual(['⌘', '/']);
  const list = render(<KeyCombo keys={['⌘', 'K']} />);
  expect(list.container.querySelectorAll('.ui-kbd-combo kbd').length).toBe(2);
});
