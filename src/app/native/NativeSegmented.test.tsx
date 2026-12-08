/** @vitest-environment jsdom */
// src/app/native/NativeSegmented.test.tsx
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NativeSegmented } from './NativeSegmented';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const items = [{ value: 'review', label: '確認' }, { value: 'edit', label: '編集' }, { value: 'finish', label: '仕上げ' }] as const;

it('tablist は aria-selected と aria-controls を持ち、選択中だけ Tab 停止点になる', () => {
  const view = render(<NativeSegmented role="tablist" label="左パネル" items={[{ value: 'projects', label: 'プロジェクト', controls: 'panel-projects' }, { value: 'materials', label: '素材', controls: 'panel-materials' }]} value="materials" onChange={() => {}} />);
  const tab = view.getByRole('tab', { name: '素材' });
  expect(tab.getAttribute('aria-selected')).toBe('true');
  expect(tab.getAttribute('aria-controls')).toBe('panel-materials');
  expect(tab.tabIndex).toBe(0);
  expect(view.getByRole('tab', { name: 'プロジェクト' }).tabIndex).toBe(-1);
});

it('group（ナビ）は素のボタンに aria-current=page を付ける', () => {
  const view = render(<NativeSegmented role="group" label="モード" items={items} value="edit" onChange={() => {}} />);
  expect(view.getByRole('button', { name: '編集' }).getAttribute('aria-current')).toBe('page');
  expect(view.getByRole('button', { name: '確認' }).getAttribute('aria-current')).toBeNull();
});

it('現在地の強調はボタン自身で切り替わり、選択を示す別の要素は持たない', () => {
  const onChange = vi.fn();
  const view = render(<NativeSegmented role="group" label="モード" items={items} value="review" onChange={onChange} />);
  const selected = () => [...view.container.querySelectorAll('[data-selected=true]')].map(button => button.textContent);
  expect(selected()).toEqual(['確認']);
  fireEvent.click(view.getByRole('button', { name: '仕上げ' }));
  expect(onChange).toHaveBeenCalledWith('finish');
  view.rerender(<NativeSegmented role="group" label="モード" items={items} value="finish" onChange={onChange} />);
  expect(selected()).toEqual(['仕上げ']);
  expect([...view.getByRole('group', { name: 'モード' }).children].map(child => child.tagName)).toEqual(['BUTTON', 'BUTTON', 'BUTTON']);
});

it('←→ と Home / End で選択が移り、イベントはワークスペースへ伝えない', () => {
  const onChange = vi.fn(), outer = vi.fn();
  window.addEventListener('keydown', outer);
  const view = render(<NativeSegmented role="radiogroup" label="工具" items={[{ value: 'select', label: '選択', key: 'V' }, { value: 'razor', label: '分割', key: 'C' }, { value: 'range', label: 'なぞってカット', key: 'B' }]} value="select" onChange={onChange} />);
  const first = view.getByRole('radio', { name: '選択' });   // M-5: キー文字はアクセシブル名に含めない
  expect(first.getAttribute('aria-checked')).toBe('true');
  expect(first.getAttribute('aria-keyshortcuts')).toBe('V');
  const kbd = view.container.querySelector('.native-key')!;
  expect(kbd.textContent).toBe('V'); expect(kbd.getAttribute('aria-hidden')).toBe('true');
  fireEvent.keyDown(first, { key: 'ArrowRight' }); expect(onChange).toHaveBeenLastCalledWith('razor');
  fireEvent.keyDown(first, { key: 'End' }); expect(onChange).toHaveBeenLastCalledWith('range');
  fireEvent.keyDown(first, { key: 'ArrowLeft' }); expect(onChange).toHaveBeenLastCalledWith('range');
  expect(outer).not.toHaveBeenCalled();
  fireEvent.click(first); expect(onChange).toHaveBeenCalledTimes(3);
  window.removeEventListener('keydown', outer);
});

it('group（ナビ）は roving tabindex にせず、全ボタンが通常の Tab 停止点になる', () => {
  const view = render(<NativeSegmented role="group" label="モード" items={items} value="edit" onChange={() => {}} />);
  expect(view.getByRole('button', { name: '確認' }).tabIndex).toBe(0);
  expect(view.getByRole('button', { name: '編集' }).tabIndex).toBe(0);
  expect(view.getByRole('button', { name: '仕上げ' }).tabIndex).toBe(0);
});


it('value=null ではどのボタンも選択状態にせず、停止点を先頭に置く',()=>{
  const view=render(<NativeSegmented role="tablist" label="右パネル" items={[{value:'a',label:'A'},{value:'b',label:'B'}]} value={null} onChange={()=>{}}/>);
  expect(view.getAllByRole('tab').every(node=>node.getAttribute('aria-selected')==='false')).toBe(true);
  expect(view.getByRole('tab',{name:'A'}).tabIndex).toBe(0);
  expect(view.getByRole('tab',{name:'B'}).tabIndex).toBe(-1);
});

it('value=null からの矢印は端から動き出す（ArrowLeft が末尾の 1 つ手前へ飛ばない。Task 8 Minor）',()=>{
  const items=[{value:'a',label:'A'},{value:'b',label:'B'},{value:'c',label:'C'}];
  const right=vi.fn(),left=vi.fn();
  const rightView=render(<NativeSegmented role="tablist" label="右パネル" items={items} value={null} onChange={right}/>);
  fireEvent.keyDown(rightView.getByRole('tab',{name:'A'}),{key:'ArrowRight'});
  expect(right).toHaveBeenCalledWith('a');            // 停止点の先頭から 1 つ目へ
  cleanup();
  const leftView=render(<NativeSegmented role="tablist" label="右パネル" items={items} value={null} onChange={left}/>);
  fireEvent.keyDown(leftView.getByRole('tab',{name:'A'}),{key:'ArrowLeft'});
  expect(left).toHaveBeenCalledWith('c');             // 末尾へ回り込む（'b' ではない）
});

it('縦向きは ↑ ↓ で移動して選び、← → は扱わない（ワークスペースのコマ送りへ流す）', () => {
  const onChange = vi.fn();
  const view = render(<NativeSegmented orientation="vertical" label="工具" items={items} value="edit" onChange={onChange} />);
  expect(view.getByRole('radiogroup', { name: '工具' }).getAttribute('aria-orientation')).toBe('vertical');
  fireEvent.keyDown(view.getByRole('radio', { name: '編集' }), { key: 'ArrowDown' });
  expect(onChange).toHaveBeenLastCalledWith('finish');
  fireEvent.keyDown(view.getByRole('radio', { name: '編集' }), { key: 'ArrowUp' });
  expect(onChange).toHaveBeenLastCalledWith('review');
  onChange.mockClear();
  const right = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
  view.getByRole('radio', { name: '編集' }).dispatchEvent(right);
  expect(onChange).not.toHaveBeenCalled();
  expect(right.defaultPrevented).toBe(false);
});

it('縦向きはマウスで押してもフォーカスを持たない（押す前にフォーカスがあれば外す）。Tab で入った後の ↑ ↓ は従来どおり', () => {
  const onChange = vi.fn();
  const view = render(<NativeSegmented orientation="vertical" label="工具" items={items} value="edit" onChange={onChange} />);
  const press = view.getByRole('radio', { name: '仕上げ' }), down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
  press.dispatchEvent(down); fireEvent.click(press);
  expect(down.defaultPrevented).toBe(true); expect(onChange).toHaveBeenLastCalledWith('finish');
  const current = view.getByRole('radio', { name: '編集' }); current.focus();
  fireEvent.mouseDown(press);
  expect(document.activeElement).not.toBe(current); expect(view.getByRole('radiogroup', { name: '工具' }).contains(document.activeElement)).toBe(false);
  current.focus(); fireEvent.keyDown(current, { key: 'ArrowDown' });
  expect(onChange).toHaveBeenLastCalledWith('finish'); expect(document.activeElement).toBe(view.getByRole('radio', { name: '仕上げ' }));
});

it('横向きはマウスで押した時のフォーカスの扱いを変えない', () => {
  const view = render(<NativeSegmented label="工具" items={items} value="edit" onChange={() => {}} />);
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
  view.getByRole('radio', { name: '仕上げ' }).dispatchEvent(down);
  expect(down.defaultPrevented).toBe(false);
});

it('横向き（既定）は aria-orientation を付けず、↓ では選択を動かさない', () => {
  const onChange = vi.fn();
  const view = render(<NativeSegmented label="工具" items={items} value="edit" onChange={onChange} />);
  expect(view.getByRole('radiogroup', { name: '工具' }).hasAttribute('aria-orientation')).toBe(false);
  fireEvent.keyDown(view.getByRole('radio', { name: '編集' }), { key: 'ArrowDown' });
  expect(onChange).not.toHaveBeenCalled();
});
