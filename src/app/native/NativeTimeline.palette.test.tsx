/** @vitest-environment jsdom */
// src/app/native/NativeTimeline.palette.test.tsx
import { trackLayoutInstalled } from './trackPlacement';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import type {ComponentProps} from 'react';
import {NativeTimeline} from './NativeTimeline';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';
import {labDocument,withMusic} from './editing/__fixtures__/lab';

beforeEach(()=>{
  localStorage.clear();
  vi.stubGlobal('ResizeObserver',class{observe(){} disconnect(){}});
  vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId:number;constructor(type:string,init:PointerEventInit={}){super(type,init);this.pointerId=init.pointerId??1;}});
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
/** v1 映像（映像クリップ）・a1（音声）・a2「効果音」・v2「字幕」（文字だけ）。 */
function paletteDoc():SequenceDocument{
  const doc=withMusic(labDocument());
  doc.tracks=[...doc.tracks.map(track=>track.id==='a2'?{...track,name:'効果音'}:track),{id:'v2',kind:'visual',name:'字幕',enabled:true}];
  doc.clips.push({id:'cap',trackId:'v2',name:'字幕A',startFrame:0,durationFrames:90,clock:{offset:r(0),rate:r(1),duration:r(90)},content:{kind:'telop',data:{text:'A'}}});
  return doc;
}
type Props=ComponentProps<typeof NativeTimeline>;
function setup(extra:Partial<Props>={}){
  const props:Props={projectId:'p',document:paletteDoc(),waveform:'standard',frame:0,selected:[],range:null,tool:'select',zoom:1,snap:false,
    onSelect:vi.fn(),onRange:vi.fn(),onSeek:vi.fn(),onDrop:vi.fn(),onCommand:vi.fn(async()=>true),...extra};
  const ui=render(<NativeTimeline {...props}/>),scroller=ui.getByLabelText('タイムライン');
  scroller.getBoundingClientRect=()=>({left:0,right:1000,top:0,bottom:300,width:1000,height:300,x:0,y:0,toJSON(){}});
  return {ui,rows:()=>[...ui.container.querySelectorAll<HTMLElement>('[data-native-track]')]};
}
const menuNames=(t:ReturnType<typeof setup>)=>{fireEvent.click(t.ui.getByRole('button',{name:'V1の色'}));return t.ui.getAllByRole('menuitemradio').map(item=>item.getAttribute('aria-label'));};

it.skipIf(!trackLayoutInstalled)('Track 系は各段に役割の色の名前（data-accent）を付ける。役割の決め方は今のまま',()=>{
  const t=setup({chrome:'track'});
  expect(Object.fromEntries(t.rows().map(row=>[row.dataset.nativeTrack,row.dataset.accent]))).toEqual({v2:'telop',v1:'video',a1:'bgm',a2:'se'});
});
it('Harness は data-accent を付けない',()=>{
  expect(setup().rows().map(row=>row.dataset.accent)).toEqual([undefined,undefined,undefined,undefined]);
});
it('色のメニューの名前: 追加の編集配置系は色の名前だけ、Harness は今の名前（設計 §13-9）',()=>{
  if(trackLayoutInstalled){
    expect(menuNames(setup({chrome:'track'}))).toEqual(['青','紫','マゼンタ','黄土','ローズ','青緑','藍','緑','橙']);cleanup();
  }
  expect(menuNames(setup())).toEqual(['青（字幕）','紫（章・タイトル）','ローズ（注釈）','橙（画像・背景）','赤紫（図形）','青緑','灰（映像）','緑（原音・BGM）','黄（効果音）']);
});

it('Harness は段ごとに種類の面と縁の色（--tone-face／--tone-edge）を渡し、地の塗りに使う段の下端を中身に渡す。横の送り量は中身に書かない（読む要素だけに書く。タイムラインを滑らかにする 段階 1-1）',()=>{
  const t=setup();
  expect(Object.fromEntries(t.rows().map(row=>[row.dataset.nativeTrack,[row.style.getPropertyValue('--tone-face'),row.style.getPropertyValue('--tone-edge')]]))).toEqual({
    v2:['var(--tone-telop-face)','var(--tone-telop-edge)'],v1:['var(--tone-video-face)','var(--tone-video-edge)'],
    a1:['var(--tone-bgm-face)','var(--tone-bgm-edge)'],a2:['var(--tone-se-face)','var(--tone-se-edge)']});
  const content=t.ui.container.querySelector<HTMLElement>('.native-timeline-content')!;
  expect(content.style.getPropertyValue('--tone-rows-bottom')).toMatch(/^\d+px$/);
  expect(content.style.getPropertyValue('--tone-scroll-left')).toBe('');
});
it('Harness は横に送ると、送り量を段にだけ、名前欄の下の切り幅を時間軸の描画にだけ書く（中身・クリップの中身には書かない。段階 1-1）',()=>{
  let scheduled: FrameRequestCallback | undefined;
  vi.stubGlobal('requestAnimationFrame',(run:FrameRequestCallback)=>{scheduled=run;return 1;});
  const t=setup(),scroller=t.ui.getByLabelText('タイムライン');
  const content=t.ui.container.querySelector<HTMLElement>('.native-timeline-content')!;
  act(()=>{ scroller.scrollLeft=120; scroller.dispatchEvent(new Event('scroll')); scheduled?.(0); });
  expect(t.rows().map(row=>row.style.getPropertyValue('--tone-scroll-left'))).toEqual(['120px','120px','120px','120px']);
  expect(content.querySelector<HTMLElement>('.native-ruler')!.style.getPropertyValue('--tone-scroll-left')).toBe('120px');
  const clip=content.querySelector<HTMLElement>('[data-native-clip-id="cap"]')!;
  expect(clip.style.getPropertyValue('--tone-clip-left')).not.toBe('');
  expect(content.style.getPropertyValue('--tone-scroll-left')).toBe('');
  expect([...clip.querySelectorAll<HTMLElement>('*')].filter(el=>/--tone-(clip|scroll)-left/.test(el.getAttribute('style')??''))).toEqual([]);
  expect(content.querySelector<HTMLElement>('.native-track-label')!.getAttribute('style')??'').not.toMatch(/--tone-(clip|scroll)-left/);
});
it.skipIf(!trackLayoutInstalled)('Track 系の段には --tone-* を渡さない（トラック配置は範囲外）',()=>{
  const t=setup({chrome:'track'});
  expect(t.rows().map(row=>row.style.getPropertyValue('--tone-face'))).toEqual(['','','','']);
  expect(t.ui.container.querySelector<HTMLElement>('.native-timeline-content')!.style.getPropertyValue('--tone-rows-bottom')).toBe('');
});
