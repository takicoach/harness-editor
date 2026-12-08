/** @vitest-environment jsdom */
import {cleanup,fireEvent,render,within} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {AssetRow} from './AssetRow';
afterEach(cleanup);

const setup=(patch:Partial<Parameters<typeof AssetRow>[0]>={})=>{
  const run={save:vi.fn(),place:vi.fn(),remove:vi.fn(),trash:vi.fn(),select:vi.fn(),activate:vi.fn()};
  const props:Parameters<typeof AssetRow>[0]={
    assetId:'a1',name:'ロゴ.png',kindIcon:'image',meta:'画像',usageCount:0,selected:false,draggable:true,
    onSelect:run.select,onActivate:run.activate,onDragStart:vi.fn(),
    quick:[
      {label:'ロゴ.pngを素材置場に保存',tip:'素材置場に保存',icon:'archive',className:'native-asset-save',run:run.save},
      {label:'ロゴ.pngを再生位置に置く',tip:'再生位置に置く',icon:'plus',className:'native-asset-place',run:run.place},
    ],
    menu:()=>[
      {label:'素材置場に保存',icon:'archive',run:run.save},
      {label:'案件から外す',icon:'remove',run:run.remove},
      {label:'ゴミ箱へ移す',icon:'trash',divider:true,run:run.trash},
    ],
    ...patch,
  };
  return {view:render(<AssetRow {...props}/>),run};
};

it('1 行: 種類のアイコン・名前・2 行目。使っていない素材には札を出さない',()=>{
  const {view}=setup();
  const row=view.container.querySelector('[data-native-asset-id="a1"]')!;
  expect(row.querySelector('.native-asset-body strong')?.textContent).toBe('ロゴ.png');
  expect(row.querySelector('.native-asset-meta')?.textContent).toBe('画像');
  expect(row.querySelector('.native-asset-thumb svg.ui-icon')).not.toBeNull();
  expect(view.queryByRole('img',{name:/箇所で使用中/})).toBeNull();
  expect(view.queryByText(/箇所で使用中$/)).toBeNull();
});
it('使っている場所の数は等幅の札（ツールチップ「n 箇所で使用中」）',()=>{
  const {view}=setup({usageCount:3});
  const badge=view.getByRole('img',{name:'3 箇所で使用中'});
  expect(badge.textContent).toBe('3');
  expect(badge.getAttribute('data-tooltip')).toBe('3 箇所で使用中');
});
it('画像はサムネを出し、読めたら 2 行目に大きさを足す。読めなければ種類のアイコンへ戻す',()=>{
  const {view}=setup({thumbSrc:'/thumb.png'});
  const img=view.container.querySelector('.native-asset-thumb img') as HTMLImageElement;
  Object.defineProperty(img,'naturalWidth',{value:512});Object.defineProperty(img,'naturalHeight',{value:256});
  fireEvent.load(img);
  expect(view.container.querySelector('.native-asset-meta')?.textContent).toBe('画像 · 512×256');
  fireEvent.error(img);
  expect(view.container.querySelector('.native-asset-thumb img')).toBeNull();
});
it('右のアイコン（素材置場に保存・再生位置に置く）は名前つきのボタンで、押すとその操作だけをする',()=>{
  const {view,run}=setup();
  const place=view.getByRole('button',{name:'ロゴ.pngを再生位置に置く'});
  expect(place.getAttribute('data-tooltip')).toBe('再生位置に置く');
  fireEvent.click(place);
  fireEvent.click(view.getByRole('button',{name:'ロゴ.pngを素材置場に保存'}));
  expect(run.place).toHaveBeenCalledOnce();expect(run.save).toHaveBeenCalledOnce();expect(run.select).not.toHaveBeenCalled();
});
it('「…」でメニューが開き（区切りの後にゴミ箱）、項目を押すとその操作をして閉じる',()=>{
  const {view,run}=setup();
  const more=view.getByRole('button',{name:'ロゴ.pngのその他の操作'});
  expect(more.getAttribute('aria-haspopup')).toBe('menu');
  fireEvent.click(more);
  expect(more.getAttribute('aria-expanded')).toBe('true');
  const menu=within(view.getByRole('menu',{name:'ロゴ.pngの操作'}));
  expect(menu.getAllByRole('menuitem').map(item=>item.textContent)).toEqual(['素材置場に保存','案件から外す','ゴミ箱へ移す']);
  expect(menu.getByRole('menuitem',{name:'ゴミ箱へ移す'}).hasAttribute('data-divider')).toBe(true);
  expect(menu.getByRole('menuitem',{name:'案件から外す'}).querySelector('svg.ui-icon')).not.toBeNull();
  fireEvent.click(menu.getByRole('menuitem',{name:'案件から外す'}));
  expect(run.remove).toHaveBeenCalledOnce();
  expect(view.queryByRole('menu')).toBeNull();
});
it('右クリックで行を選び、同じメニューを開く。Esc で閉じる',()=>{
  const {view,run}=setup();
  const row=view.container.querySelector('[data-native-asset-id="a1"]')!;
  expect(fireEvent.contextMenu(row,{clientX:40,clientY:50})).toBe(false);
  expect(run.select).toHaveBeenCalledOnce();
  fireEvent.keyDown(view.getByRole('menu'),{key:'Escape'});
  expect(view.queryByRole('menu')).toBeNull();
  expect(row.classList.contains('is-menu-open')).toBe(false);
});
it('押すと選ぶ、ダブルクリックで置く。選んだ行は is-selected',()=>{
  const {view,run}=setup({selected:true});
  const main=view.container.querySelector('.native-asset')!;
  fireEvent.click(main);fireEvent.doubleClick(main);
  expect(run.select).toHaveBeenCalled();expect(run.activate).toHaveBeenCalledOnce();
  expect(view.container.querySelector('.native-asset-row')!.classList.contains('is-selected')).toBe(true);
});
it('上の追加の帯から来た時は「再生位置に置く」を強調する',()=>{
  const {view}=setup({quick:[{label:'ロゴ.pngを再生位置に置く',tip:'再生位置に置く',icon:'plus',className:'native-asset-place',highlight:true,run:vi.fn()}]});
  expect(view.getByRole('button',{name:'ロゴ.pngを再生位置に置く'}).getAttribute('data-native-highlight')).toBe('on');
});
