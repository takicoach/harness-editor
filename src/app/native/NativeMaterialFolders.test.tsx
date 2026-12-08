/** @vitest-environment jsdom */
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {NativeMaterialFolders} from './NativeMaterialFolders';

afterEach(cleanup);

it('名前だけを編集したフォームは、別画面で変更された親を送り直さない',async()=>{
  const parents=[{id:'a',name:'撮影'},{id:'b',name:'編集'}];
  const onSave=vi.fn(async()=>false);
  const show=(parentId:string)=> <NativeMaterialFolders folders={[...parents,{id:'child',name:'旧名',parentId}]}
    assets={[]} icons={false} disabled={false} empty={null} renderAsset={()=>null} onSave={onSave} onMove={()=>{}}/>;
  const view=render(show('a'));
  fireEvent.click(view.getByRole('button',{name:'旧名の名前・親フォルダを変更'}));
  view.rerender(show('b'));
  fireEvent.change(view.getByRole('textbox',{name:'フォルダ名'}),{target:{value:'新名'}});
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'確定'})));
  expect(onSave).toHaveBeenCalledWith('child',{name:'新名',expectedName:'旧名'});
});

it('保存で消える空白やUnicode表記の差は改名として送らない',async()=>{
  const parents=[{id:'a',name:'撮影'},{id:'b',name:'編集'}];
  const onSave=vi.fn(async()=>false);
  const show=(name:string)=><NativeMaterialFolders folders={[...parents,{id:'child',name,parentId:'a'}]}
    assets={[]} icons={false} disabled={false} empty={null} renderAsset={()=>null} onSave={onSave} onMove={()=>{}}/>;
  const view=render(show('Café'));
  fireEvent.click(view.getByRole('button',{name:'Caféの名前・親フォルダを変更'}));
  view.rerender(show('録音'));
  fireEvent.change(view.getByRole('textbox',{name:'フォルダ名'}),{target:{value:'Cafe\u0301 '}});
  fireEvent.change(view.getByRole('combobox',{name:'親フォルダ'}),{target:{value:'b'}});
  await act(async()=>fireEvent.click(view.getByRole('button',{name:'確定'})));
  expect(onSave).toHaveBeenCalledWith('child',{parentId:'b',expectedParentId:'a'});
});
