/** @vitest-environment jsdom */
import {cleanup,fireEvent,render,within} from '@testing-library/react';
import {afterEach,beforeEach,expect,it} from 'vitest';
import {NativeEditButtonSettings} from './NativeEditButtonSettings';
import {parseEditButtons, toolSlots} from '../layout/editButtonLayout';

const key = 'sme-edit-style-v1';
beforeEach(()=>localStorage.clear());
afterEach(()=>{cleanup();localStorage.clear();});

it('keeps focus on the same direction control when the item reaches the end', () => {
  const view = render(<NativeEditButtonSettings/>);
  const list = within(view.getByRole('list',{name:'プログラムモニター',hidden:true}));
  const move = list.getByRole('button',{name:'開始点を設定を上へ',hidden:true});
  move.focus();
  fireEvent.click(move);
  expect(document.activeElement).toBe(move);
  expect(move.getAttribute('aria-disabled')).toBe('true');
  const saved = localStorage.getItem(key);
  fireEvent.click(move);
  expect(localStorage.getItem(key)).toBe(saved);
});

it('asks before resetting all three lists and leaves the settings intact on cancel', () => {
  const view = render(<NativeEditButtonSettings/>);
  const list = within(view.getByRole('list',{name:'プログラムモニター',hidden:true}));
  fireEvent.click(list.getByRole('button',{name:'開始点を設定を上へ',hidden:true}));
  const custom = localStorage.getItem(key);
  const reset = view.getByRole('button',{name:'既定の並びに戻す'});
  fireEvent.click(reset);
  expect(localStorage.getItem(key)).toBe(custom);
  const confirmation = () => within(view.getByRole('group',{name:'既定の並びに戻す確認'}));
  fireEvent.click(confirmation().getByRole('button',{name:'キャンセル'}));
  expect(document.activeElement).toBe(reset);
  expect(localStorage.getItem(key)).toBe(custom);
  fireEvent.click(reset);
  fireEvent.click(confirmation().getByRole('button',{name:'3つの欄を戻す'}));
  expect(JSON.parse(localStorage.getItem(key)!).buttons.program[0].id).toBe('find-similar');
  expect(document.activeElement).toBe(reset);
});

it('explains an unsupported order and enables editing after the confirmed reset', () => {
  const stored = {v:2, style:'track', buttons:['future-order'], future:true};
  localStorage.setItem(key, JSON.stringify(stored));
  const view = render(<NativeEditButtonSettings/>);
  const notice = 'この並びは別の版で保存されています。既定に戻すと並び替えられます。';
  expect(view.getByText(notice)).toBeTruthy();
  expect(view.queryAllByRole('list',{hidden:true})).toHaveLength(0);

  const reset = view.getByRole('button',{name:'既定の並びに戻す'});
  fireEvent.click(reset);
  const confirmation = () => within(view.getByRole('group',{name:'既定の並びに戻す確認'}));
  fireEvent.click(confirmation().getByRole('button',{name:'キャンセル'}));
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual(stored);
  fireEvent.click(reset);
  fireEvent.click(confirmation().getByRole('button',{name:'3つの欄を戻す'}));
  expect(view.queryByText(notice)).toBeNull();
  const list = within(view.getByRole('list',{name:'プログラムモニター',hidden:true}));
  fireEvent.click(list.getByRole('button',{name:'開始点を設定を上へ',hidden:true}));
  const {buttons,...saved} = JSON.parse(localStorage.getItem(key)!);
  expect(saved).toEqual({v:2, style:'track', future:true});
  expect(buttons.program.slice(0,3).map(({id}: {id:string}) => id)).toEqual(['find-similar','mark-in','marker']);
});

it('omits preparing rows and preserves their saved settings and positions when reordering', () => {
  const pending = {id:'find-similar', visible:false};
  localStorage.setItem(key, JSON.stringify({v:2, style:'track', buttons:{program:[
    {id:'marker', visible:true}, pending, {id:'mark-in', visible:true},
  ]}}));
  const view = render(<NativeEditButtonSettings/>);
  const list = (name: string) => within(view.getByRole('list',{name,hidden:true}));
  expect(list('プログラムモニター').queryByRole('checkbox',{name:'似た場面を探す',hidden:true})).toBeNull();
  expect(list('素材プレビュー').queryByRole('checkbox',{name:'マーカーを追加',hidden:true})).toBeNull();
  expect(list('工具欄').queryByRole('checkbox',{name:'ペン',hidden:true})).toBeNull();
  fireEvent.click(list('プログラムモニター').getByRole('button',{name:'開始点を設定を上へ',hidden:true}));
  expect(JSON.parse(localStorage.getItem(key)!).buttons.program.slice(0,3)).toEqual([
    {id:'mark-in', visible:true}, pending, {id:'marker', visible:true},
  ]);
  expect(localStorage.length).toBe(1);
  expect(localStorage.key(0)).toBe(key);
});

it('束ねる前の並びと表示設定を読み、枠を動かしても元の ID と別の版の項目を保つ', () => {
  const unknown = {id:'future-tool',visible:false,extra:true};
  const rows = [{id:'range',visible:true}, {id:'select',visible:true}, unknown,
    {id:'razor',visible:false}, {id:'rate-stretch',visible:false}, {id:'shape',visible:true}];
  localStorage.setItem(key, JSON.stringify({v:1,style:'track',buttons:{tools:rows}}));
  const view = render(<NativeEditButtonSettings/>);
  const list = within(view.getByRole('list',{name:'工具欄',hidden:true}));
  const groups = () => Array.from(view.getByRole('list',{name:'工具欄',hidden:true}).querySelectorAll('li > strong'), node=>node.textContent);
  expect(groups().indexOf('分割')).toBeLessThan(groups().indexOf('選択'));
  const split = within(list.getByRole('group',{name:'分割',hidden:true}));
  expect((split.getByRole('checkbox',{name:'分割',hidden:true}) as HTMLInputElement).checked).toBe(false);
  const move = list.getByRole('button',{name:'分割を下へ',hidden:true});
  fireEvent.click(move);
  const saved = JSON.parse(localStorage.getItem(key)!).buttons;
  expect(saved.tools).toContainEqual(unknown);
  expect(saved.tools).toContainEqual({id:'rate-stretch',visible:false});
  const slots = toolSlots(parseEditButtons(saved).tools);
  expect(slots.find(({slot})=>slot.id==='split')?.members).toEqual([{id:'range',visible:true},{id:'razor',visible:false}]);
  expect(slots.find(({slot})=>slot.id==='shape')?.members).toHaveLength(6);
});
