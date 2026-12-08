/** @vitest-environment jsdom */
import {afterEach,it,expect,vi} from 'vitest';
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import {NumberField,TextField,ColorField,SelectField,CheckField,InspectorDraftContext,TrackNumberFields} from './NativeInspectorFields';
afterEach(cleanup);
it('holds an uncommitted numeric draft without moving focus while read only',async()=>{
  const onCommit=vi.fn(()=>true);
  const field=(readOnly:boolean)=><NumberField label="位置" value={25} min={0} max={100} onCommit={onCommit} readOnly={readOnly}/>;
  const view=render(field(false));
  const input=view.getByRole('spinbutton',{name:'位置'}) as HTMLInputElement;
  input.focus();
  fireEvent.change(input,{target:{value:'35'}});
  view.rerender(field(true));
  expect(document.activeElement).toBe(input);
  expect(input.readOnly).toBe(true);
  fireEvent.keyDown(input,{key:'Enter'});
  expect(onCommit).not.toHaveBeenCalled();
  expect(input.value).toBe('35');
  view.rerender(field(false));
  await act(async()=>fireEvent.blur(input));
  expect(onCommit).toHaveBeenCalledWith(35);
});
it('shares numeric and slider drafts and commits a drag only once on release',async()=>{
  const values:number[]=[],view=render(<NumberField label="不透明度" value={100} min={0} max={100} onCommit={v=>{values.push(v);return true;}}/>);
  const slider=view.getByRole('slider',{name:'不透明度を調整'}),number=view.getByRole('spinbutton',{name:'不透明度'});
  fireEvent.change(slider,{target:{value:'42'}});expect((number as HTMLInputElement).value).toBe('42');expect(values).toEqual([]);
  await act(async()=>{fireEvent.pointerUp(slider);fireEvent.blur(slider);});expect(values).toEqual([42]);
});
it('cancels a slider draft with Escape before a save or tab switch',async()=>{
  const values:number[]=[],view=render(<NumberField label="位置" value={0} min={-100} max={100} onCommit={v=>{values.push(v);return true;}}/>);
  const slider=view.getByRole('slider',{name:'位置を調整'});slider.focus();fireEvent.change(slider,{target:{value:'30'}});
  fireEvent.keyDown(slider,{key:'Escape'});expect(values).toEqual([]);expect((view.getByRole('spinbutton') as HTMLInputElement).value).toBe('0');
});
const deferred=()=>{let resolve!:(value:boolean)=>void;const promise=new Promise<boolean>(done=>{resolve=done;});return {promise,resolve};};
it('keeps a newer numeric draft while the previous commit is accepted',async()=>{
  const first=deferred(),onCommit=()=>first.promise;
  const view=render(<NumberField label="位置" value={0} onCommit={onCommit}/>),input=view.getByLabelText('位置') as HTMLInputElement;
  fireEvent.change(input,{target:{value:'10'}});fireEvent.blur(input);
  input.focus();fireEvent.change(input,{target:{value:'20'}});
  view.rerender(<NumberField label="位置" value={10} onCommit={onCommit}/>);
  await act(async()=>first.resolve(true));expect(input.value).toBe('20');expect(document.activeElement).toBe(input);
});
it('records a second explicit commit of the same pending value even if the first is rejected',async()=>{
  const first=deferred(),values:number[]=[];
  const view=render(<NumberField label="位置" value={0} onCommit={value=>{values.push(value);return values.length===1?first.promise:Promise.resolve(true);}}/>),input=view.getByLabelText('位置') as HTMLInputElement;
  fireEvent.change(input,{target:{value:'55'}});fireEvent.blur(input);
  fireEvent.change(input,{target:{value:'5'}});fireEvent.change(input,{target:{value:'55'}});fireEvent.blur(input);
  await act(async()=>first.resolve(false));expect(values).toEqual([55,55]);expect(input.value).toBe('55');
});
it('does not send rounded unchanged values or Escape cancellation',async()=>{
  const values:number[]=[],view=render(<NumberField label="位置" value={1/3} onCommit={value=>{values.push(value);}}/>),input=view.getByLabelText('位置') as HTMLInputElement;
  input.focus();fireEvent.blur(input);fireEvent.change(input,{target:{value:'8'}});fireEvent.keyDown(input,{key:'Escape'});fireEvent.blur(input);
  expect(values).toEqual([]);expect(input.value).toBe('0.333333');
});
it.each(['text','color'] as const)('preserves new %s draft across an old rejection and retries it',async kind=>{
  const first=deferred(),values:string[]=[],initial=kind==='text'?'old':'#000000',one=kind==='text'?'first':'#111111',two=kind==='text'?'second':'#222222';
  const onCommit=(value:string)=>{values.push(value);return values.length===1?first.promise:Promise.resolve(true);};
  const view=render(kind==='text'?<TextField value={initial} onCommit={onCommit}/>:<ColorField label="色" value={initial} onCommit={onCommit}/>),input=view.getByLabelText(kind==='text'?'テキスト':'色') as HTMLInputElement;
  fireEvent.change(input,{target:{value:one}});fireEvent.blur(input);input.focus();fireEvent.change(input,{target:{value:two}});
  await act(async()=>first.resolve(false));expect(input.value).toBe(two);expect(document.activeElement).toBe(input);
  await act(async()=>fireEvent.blur(input));expect(values).toEqual([one,two]);
});
it('keeps a native select optimistic while pending and restores the confirmed value on rejection',async()=>{
  const first=deferred(),view=render(<SelectField label="形" value="rect" onCommit={()=>first.promise}><option value="rect">四角</option><option value="ellipse">楕円</option></SelectField>),select=view.getByLabelText('形') as HTMLSelectElement;
  select.focus();fireEvent.change(select,{target:{value:'ellipse'}});expect(select.value).toBe('ellipse');
  await act(async()=>first.resolve(false));expect(select.value).toBe('rect');expect(document.activeElement).toBe(select);
});
it('preserves two rapid checkbox toggles while the first save is pending',async()=>{
  const first=deferred(),second=deferred(),values:boolean[]=[],dirty:boolean[]=[];
  const view=render(<InspectorDraftContext.Provider value={(_,value)=>dirty.push(value)}><CheckField label="反転" value={false} onCommit={value=>{values.push(value);return values.length===1?first.promise:second.promise;}}/></InspectorDraftContext.Provider>),input=view.getByLabelText('反転') as HTMLInputElement;
  fireEvent.click(input);expect(input.checked).toBe(true);fireEvent.click(input);expect(input.checked).toBe(false);expect(values).toEqual([true,false]);expect(dirty.at(-1)).toBe(false);
  await act(async()=>first.resolve(true));expect(input.checked).toBe(false);await act(async()=>second.resolve(true));expect(input.checked).toBe(false);
});
it('reconciles the latest failed commit even when callbacks settle out of order',async()=>{
  const first=deferred(),second=deferred(),values:number[]=[];
  const view=render(<NumberField label="位置" value={0} onCommit={value=>{values.push(value);return values.length===1?first.promise:second.promise;}}/>),input=view.getByLabelText('位置') as HTMLInputElement;
  fireEvent.change(input,{target:{value:'10'}});fireEvent.blur(input);fireEvent.change(input,{target:{value:'20'}});fireEvent.blur(input);
  await act(async()=>second.resolve(false));await act(async()=>first.resolve(true));expect(input.value).toBe('0');
});
it('keeps a newer numeric draft when an older commit is rejected, then allows retry',async()=>{
  const first=deferred(),values:number[]=[];
  const view=render(<NumberField label="位置" value={0} onCommit={value=>{values.push(value);return values.length===1?first.promise:Promise.resolve(true);}}/>),input=view.getByLabelText('位置') as HTMLInputElement;
  fireEvent.change(input,{target:{value:'10'}});fireEvent.blur(input);input.focus();fireEvent.change(input,{target:{value:'20'}});
  await act(async()=>first.resolve(false));expect(input.value).toBe('20');
  await act(async()=>fireEvent.blur(input));expect(values).toEqual([10,20]);expect(input.value).toBe('20');
});
// M-5': 変換中の Esc は「変換の取り消し」で、下書きを捨てる操作ではない（日本語入力で下書きが巻き戻るバグ）。
it('keeps the draft when Escape arrives while the IME is composing',()=>{
  const values:number[]=[],view=render(<NumberField label="位置" value={0} min={-100} max={100} onCommit={v=>{values.push(v);return true;}}/>);
  const input=view.getByRole('spinbutton',{name:'位置'}) as HTMLInputElement;
  input.focus();fireEvent.change(input,{target:{value:'30'}});
  fireEvent.keyDown(input,{key:'Escape',isComposing:true});
  expect(input.value).toBe('30');                                   // 変換中なので下書きは残る
  expect(document.activeElement).toBe(input);                       // blur もしない
  fireEvent.keyDown(input,{key:'Escape'});
  expect(input.value).toBe('0');                                    // 存在検査: 変換していない Esc では戻る
  expect(values).toEqual([]);
});
// M-8: TextField（textarea）でも同じ保証を固定する。長文の下書きが変換中の Esc で巻き戻らないこと。
it('TextField（textarea）も変換中の Escape では下書きを残す',()=>{
  const values:string[]=[],view=render(<TextField value="元の文" onCommit={v=>{values.push(v);return true;}}/>);
  const input=view.getByLabelText('テキスト') as HTMLTextAreaElement;
  input.focus();fireEvent.change(input,{target:{value:'書きかけの文'}});
  fireEvent.keyDown(input,{key:'Escape',isComposing:true});
  expect(input.value).toBe('書きかけの文');                          // 変換中なので下書きは残る
  expect(document.activeElement).toBe(input);                       // blur もしない
  fireEvent.keyDown(input,{key:'Escape'});
  expect(input.value).toBe('元の文');                                // 存在検査: 変換していない Esc では戻る
  expect(values).toEqual([]);
});
// 範囲外の数は上下限に丸めて確定する（旧 main-video-layout:62・color-grade:136 の native 版。カラーの「明るさ」などの ±100 もこの欄）。
// 下書きのまま弾くのではなく、丸めた値を 1 回だけ渡し、欄の表示も丸めた値になる。
it('上限を超えた数を Enter で確定すると、上限に丸めて確定する',async()=>{
  const values:number[]=[],view=render(<NumberField label="明るさ" value={0} min={-100} max={100} onCommit={v=>{values.push(v);return true;}}/>);
  const input=view.getByRole('spinbutton',{name:'明るさ'}) as HTMLInputElement;
  input.focus();fireEvent.change(input,{target:{value:'150'}});
  expect(input.value).toBe('150');                                  // 存在検査: 範囲外の下書きが欄に入っている
  await act(async()=>{fireEvent.keyDown(input,{key:'Enter'});});
  expect(values).toEqual([100]);
  expect(input.value).toBe('100');
  expect(document.activeElement).not.toBe(input);                   // Enter で確定して欄を離れる
});
it('下限を下回った数を欄の外へ移って確定すると、下限に丸めて確定する',async()=>{
  const values:number[]=[],view=render(<NumberField label="明るさ" value={0} min={-100} max={100} onCommit={v=>{values.push(v);return true;}}/>);
  const input=view.getByRole('spinbutton',{name:'明るさ'}) as HTMLInputElement;
  input.focus();fireEvent.change(input,{target:{value:'-250.5'}});
  await act(async()=>{fireEvent.blur(input);});
  expect(values).toEqual([-100]);
  expect(input.value).toBe('-100');
});
it('片側だけ範囲がある欄は、その側だけ丸め、もう一方は入れた数のまま確定する',async()=>{
  const values:number[]=[],view=render(<NumberField label="大きさ（%）" value={100} min={10} onCommit={v=>{values.push(v);return true;}}/>);
  const input=view.getByRole('spinbutton',{name:'大きさ（%）'}) as HTMLInputElement;
  input.focus();fireEvent.change(input,{target:{value:'3'}});
  await act(async()=>{fireEvent.blur(input);});
  input.focus();fireEvent.change(input,{target:{value:'900'}});
  await act(async()=>{fireEvent.blur(input);});
  expect(values).toEqual([10,900]);
  expect(input.value).toBe('900');
});

it.each([['+10',10],['-5',-5],['-50',-50],['=-5',null],['＋１２．５',12.5],['－５０．２５',-50.25],['−５',-5],['＋１２３．５',100],['－２３０',-100],['101',100],['-101',-100]] as const)('位置の欄に符号付きの絶対値を入れる (%s)', async (entry, expected) => {
  const onCommit=vi.fn();
  const view=render(<TrackNumberFields.Provider value><NumberField label="横位置（%）" value={20} min={-100} max={100} onCommit={onCommit}/></TrackNumberFields.Provider>);
  const input=view.getByRole('spinbutton',{name:'横位置（%）'}) as HTMLInputElement;
  input.focus();
  fireEvent.change(input,{target:{value:entry}});
  await act(async()=>fireEvent.keyDown(input,{key:'Enter'}));
  expect(onCommit.mock.calls).toEqual(expected===null?[]:[[expected]]);
  expect(input.value).toBe(String(expected??20));
});

it.each([false,true])('scrubs a the optional layout number and can cancel the gesture with Escape (%s)', async canceled => {
  const onCommit=vi.fn();
  const view=render(<TrackNumberFields.Provider value><NumberField label="位置" value={20} step={2} onCommit={onCommit}/></TrackNumberFields.Provider>);
  const input=view.getByRole('spinbutton',{name:'位置'}) as HTMLInputElement;
  Object.assign(input,{setPointerCapture:vi.fn(),hasPointerCapture:()=>true,releasePointerCapture:vi.fn()});
  fireEvent.pointerDown(input,{pointerId:2,button:0,clientX:100});
  fireEvent.pointerMove(input,{pointerId:2,clientX:120});
  expect(input.value).toBe('30');
  expect(onCommit).not.toHaveBeenCalled();
  if(canceled)fireEvent.keyDown(input,{key:'Escape'});
  await act(async()=>fireEvent.pointerUp(input,{pointerId:2,clientX:120}));
  expect(input.value).toBe(canceled?'20':'30');
  expect(onCommit.mock.calls).toEqual(canceled?[]:[[30]]);
});

it.each(['pointerUp','lostPointerCapture'] as const)('keeps an interrupted read-only scrub draft after %s',end=>{
  const onCommit=vi.fn();
  const field=(readOnly:boolean)=><TrackNumberFields.Provider value>
    <NumberField label="位置" value={20} step={2} onCommit={onCommit} readOnly={readOnly}/>
  </TrackNumberFields.Provider>;
  const view=render(field(false));
  const input=view.getByRole('spinbutton',{name:'位置'}) as HTMLInputElement;
  Object.assign(input,{setPointerCapture:vi.fn(),hasPointerCapture:()=>true,releasePointerCapture:vi.fn()});
  fireEvent.pointerDown(input,{pointerId:2,button:0,clientX:100});
  fireEvent.pointerMove(input,{pointerId:2,clientX:120});
  expect(input.value).toBe('30');
  view.rerender(field(true));
  fireEvent[end](input,{pointerId:2,clientX:120});
  expect(input.value).toBe('30');
  expect(onCommit).not.toHaveBeenCalled();
  fireEvent.keyDown(input,{key:'Escape'});
  expect(input.value).toBe('20');
});

it('ignores pointer release outside a numeric drag', () => {
  const view=render(<TrackNumberFields.Provider value><NumberField label="位置" value={20} onCommit={vi.fn()}/></TrackNumberFields.Provider>);
  const input=view.getByRole('spinbutton',{name:'位置'}) as HTMLInputElement;
  const select=vi.spyOn(input,'select');
  fireEvent(input,new MouseEvent('pointerup',{bubbles:true}));
  expect(select).not.toHaveBeenCalled();
});
