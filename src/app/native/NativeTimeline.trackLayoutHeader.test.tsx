/** @vitest-environment jsdom */
// src/app/native/NativeTimeline.trackLayoutHeader.test.tsx
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import type {ComponentProps} from 'react';
import {NativeTimeline} from './NativeTimeline';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';
import {labDocument,withMusic,withV2,withBrollAudio,withoutMain,layout,throughServer} from './editing/__fixtures__/lab';
import {timelineMetrics} from './timelineLayout';
import {ALL_LOCKED_NOTICE,keptMoveNotice,keptSplitNotice} from './editing/lockAdjust';
import {checkLockedCommands} from './editing/trackLock';
import type {SequenceCommand} from '../../core/sequence/commands';
import {buildMediaPlacement,buildLibraryPlacement,libraryTemplateTrack,MOTION_TRACK_NAME} from './library/placement';

beforeEach(()=>{
  localStorage.clear();
  Object.defineProperty(document,'elementFromPoint',{configurable:true,value:()=>null});
  vi.stubGlobal('ResizeObserver',class{observe(){} disconnect(){}});
  vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId:number;constructor(type:string,init:PointerEventInit={}){super(type,init);this.pointerId=init.pointerId??1;}});
  HTMLElement.prototype.setPointerCapture=vi.fn();HTMLElement.prototype.releasePointerCapture=vi.fn();
  HTMLElement.prototype.hasPointerCapture=()=>true;
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
/** 文書の順 v1 映像・a1 原音・v2 字幕・a2 BGM（ミュート中）。画面の順は 字幕・映像・原音・BGM。 */
function headerDoc():SequenceDocument{
  const doc=withMusic(labDocument());
  doc.tracks=[{id:'v1',kind:'visual',name:'映像',enabled:true},{id:'a1',kind:'audio',name:'原音',enabled:true},{id:'v2',kind:'visual',name:'字幕',enabled:true},{id:'a2',kind:'audio',name:'BGM',enabled:false}];
  doc.clips.push({id:'cap',trackId:'v2',name:'字幕A',startFrame:0,durationFrames:90,clock:{offset:r(0),rate:r(1),duration:r(90)},content:{kind:'telop',data:{text:'A'}}});
  return doc;
}
type Props=ComponentProps<typeof NativeTimeline>;
function setup(extra:Partial<Props>={}){
  const props:Props={projectId:'p',document:headerDoc(),waveform:'standard',frame:0,selected:[],range:null,tool:'select',zoom:1,snap:false,
    onSelect:vi.fn(),onRange:vi.fn(),onSeek:vi.fn(),onDrop:vi.fn(),onCommand:vi.fn(async()=>true),chrome:'track',...extra};
  const ui=render(<NativeTimeline {...props}/>),scroller=ui.getByLabelText('タイムライン');
  scroller.getBoundingClientRect=()=>({left:0,right:1000,top:0,bottom:300,width:1000,height:300,x:0,y:0,toJSON(){}});
  const rows=()=>[...ui.container.querySelectorAll<HTMLElement>('[data-native-track]')];
  return {ui,props,rows};
}

it('番号は映像が下から V1・V2、音声が上から A1・A2。名前は番号の右に出す',()=>{
  const t=setup();
  expect(t.rows().map(row=>row.querySelector('.native-ptl-target')?.textContent)).toEqual(['V2','V1','A1','A2']);
  expect(t.rows().map(row=>row.querySelector('.native-track-name')?.textContent)).toEqual(['字幕','映像','原音','BGM']);
});
it('番号の箱は見出しの先頭のボタン。押すと onToggleTarget に段の id を渡し、命令・再生位置・選択は変えない。targets の段は押した表示（設計 §4(a)(c)）',async()=>{
  const onToggleTarget=vi.fn(),t=setup({targets:new Set(['v1','a1']),onToggleTarget});
  expect(t.rows().map(row=>{const box=row.querySelector<HTMLElement>('.native-ptl-target')!;return [box.tagName,box.previousElementSibling?.className==='native-ptl-lock',box.getAttribute('aria-pressed')];}))
    .toEqual([['BUTTON',true,'false'],['BUTTON',true,'true'],['BUTTON',true,'true'],['BUTTON',true,'false']]);
  const v2=t.ui.getByRole('button',{name:'字幕を対象にする'});expect(v2.title).toBe('対象（再生位置で切る・つなぎ目へ移る・前後を詰める・リフトで使う段）');
  await act(async()=>{fireEvent.click(v2,{detail:1});});expect(onToggleTarget).toHaveBeenCalledWith('v2');
  expect(t.props.onCommand).not.toHaveBeenCalled();expect(t.props.onSeek).not.toHaveBeenCalled();expect(t.props.onSelect).not.toHaveBeenCalled();
});
it('ダブルクリックは 1 回と数え（2 回目の click を数えない。未決 U7）、キーボードで押した時（detail 0）は数える。応答待ち・試し中でも押せる（設計 §4(c)）',async()=>{
  const onToggleTarget=vi.fn(),t=setup({busy:true,editLocked:true,onToggleTarget}),box=t.ui.getByRole('button',{name:'原音を対象にする'}) as HTMLButtonElement;
  expect(box.disabled).toBe(false);
  await act(async()=>{fireEvent.click(box,{detail:1});fireEvent.click(box,{detail:2});fireEvent.click(box,{detail:0});});
  expect(onToggleTarget.mock.calls).toEqual([['a1'],['a1']]);
});
it('監査のフォーカス外しの的（設計 §6）は、track-only でも左上の時刻の欄。押しても対象・命令・再生位置は変わらない',async()=>{
  const onToggleTarget=vi.fn(),t=setup({chrome:'track-only',onToggleTarget}),corner=t.ui.container.querySelector<HTMLElement>('.native-ptl-corner, .native-track-label > .native-track-name')!;expect(corner.classList.contains('native-ptl-corner')).toBe(true);
  await act(async()=>{fireEvent.pointerDown(corner,{button:0,buttons:1,pointerId:1,clientX:60,clientY:10});fireEvent.click(corner);});
  expect(onToggleTarget).not.toHaveBeenCalled();expect(t.props.onCommand).not.toHaveBeenCalled();expect(t.props.onSeek).not.toHaveBeenCalled();
});
it('イン〜アウトの帯: Track 系では塗りを対象の段の行にだけ置く（未決 U14）。帯そのもの（位置・データ属性）は今のまま。Harness の見出しでは行を置かない',()=>{
  const t=setup({inOut:{startFrame:60,endFrame:151},targets:new Set(['v1','a1']),targetsTouched:true}),band=t.ui.container.querySelector<HTMLElement>('.native-inout')!;
  expect([band.dataset.nativeInoutStart,band.dataset.nativeInoutEnd,band.style.width]).toEqual(['60','151','91px']);
  const rows=[...band.querySelectorAll<HTMLElement>('.native-inout-row')];
  expect(rows.map(row=>[row.dataset.nativeInoutTrack,row.style.height])).toEqual([['v1','40px'],['a1','40px']]);
  expect(parseFloat(rows[1]!.style.top)-parseFloat(rows[0]!.style.top)).toBe(46); // 映像の段 41（区切り込み）＋映像と音声の間の帯 5
  t.ui.rerender(<NativeTimeline {...t.props} targetsTouched={false}/>); // 触るまでは前と同じ全段の塗り（行も属性も置かない）
  expect([t.ui.container.querySelectorAll('.native-inout-row').length,t.ui.container.querySelector('.native-inout')!.hasAttribute('data-native-inout-rows')]).toEqual([0,false]);
  t.ui.rerender(<NativeTimeline {...t.props} targets={new Set()}/>);
  expect([t.ui.container.querySelectorAll('.native-inout-row').length,!!t.ui.container.querySelector('.native-inout')]).toEqual([0,true]);
  t.ui.rerender(<NativeTimeline {...t.props} chrome="harness"/>);
  expect(t.ui.container.querySelectorAll('.native-inout-row')).toHaveLength(0);
});
it('track-only: 段が 60 未満なら名前を出さず、設定を広げて 60 以上になったら出す',()=>{
  const t=setup({chrome:'track-only'});
  expect(t.ui.container.querySelectorAll('.native-track-name')).toHaveLength(0);
  t.ui.rerender(<NativeTimeline {...t.props} trackHeight={72}/>);
  expect(t.ui.container.querySelectorAll('.native-track-name')).toHaveLength(4);
});
it('目（映像）と M（音声）は今のトラックの有効／無効の命令を送る',async()=>{
  const t=setup();
  await act(async()=>{fireEvent.click(t.ui.getByRole('button',{name:'映像を表示'}));});
  expect(t.props.onCommand).toHaveBeenLastCalledWith({type:'set-track-enabled',trackId:'v1',enabled:false});
  const mute=t.ui.getByRole('button',{name:'BGMをミュート'});
  expect(mute.getAttribute('aria-pressed')).toBe('true');expect(mute.textContent).toBe('M');
  expect(t.ui.getByRole('button',{name:'映像を表示'}).getAttribute('aria-pressed')).toBe('true');
  await act(async()=>{fireEvent.click(mute);});
  expect(t.props.onCommand).toHaveBeenLastCalledWith({type:'set-track-enabled',trackId:'a2',enabled:true});
});
it('マウスを載せた時の道具（上下移動・色・削除）と高さのつまみは Harness と同じ物を残す',()=>{
  const t=setup();
  for(const name of ['映像を上へ移動','映像を下へ移動','映像の色','映像を削除'])expect(t.ui.getByRole('button',{name})).toBeTruthy();
  expect(t.ui.getByRole('separator',{name:'映像のトラック高さ'})).toBeTruthy();
});
it('左上は再生位置の時刻（時:分:秒:コマ）。押しても再生位置を動かさない',()=>{
  const t=setup({frame:95});
  const corner=t.ui.container.querySelector<HTMLElement>('.native-ruler-label')!;
  expect(corner.querySelector('.native-ptl-timecode')?.textContent).toBe('00:00:03:05');
  expect(corner.textContent).not.toContain('トラック');
  fireEvent.pointerDown(corner,{button:0,buttons:1,pointerId:1,clientX:20,clientY:10});
  expect(t.props.onSeek).not.toHaveBeenCalled();
});
it('Harness の見出しと左上（「トラック」）は今のまま',()=>{
  const t=setup({chrome:'harness'});
  expect(t.ui.container.querySelector('.native-ruler-label')?.textContent).toBe('トラック');
  expect(t.ui.container.querySelector('.native-ptl-header')).toBeNull();
  expect(t.ui.container.querySelector('[data-kind=solo]')).toBeNull();
  expect(t.rows()[0]!.querySelector('.native-track-label')!.firstElementChild!.className).toBe('native-track-actions');
});
it('S（ソロ）は音声の段だけ M の右に出す。押すと onToggleSolo にトラックの id を渡し、文書の命令は送らない。solo にある段は押した表示（設計 §6・§13-5）',async()=>{
  const onToggleSolo=vi.fn(),t=setup({solo:new Set(['a2']),onToggleSolo});
  expect(t.rows().map(row=>[...row.querySelectorAll<HTMLElement>('.native-ptl-toggle')].map(button=>button.dataset.kind))).toEqual([['eye'],['eye'],['mute','solo'],['mute','solo']]);
  expect(t.rows().map(row=>row.querySelector('.native-ptl-header')!.classList.contains('native-ptl-audio'))).toEqual([false,false,true,true]);
  const a1=t.ui.getByRole('button',{name:'原音のソロ'}),a2=t.ui.getByRole('button',{name:'BGMのソロ'});
  expect([a1.textContent,a1.getAttribute('aria-pressed'),a1.title]).toEqual(['S','false','ソロ']);
  expect([a2.getAttribute('aria-pressed'),a2.title]).toEqual(['true','ソロを解除']);
  await act(async()=>{fireEvent.click(a1);});
  expect(onToggleSolo).toHaveBeenLastCalledWith('a1');
  expect(t.props.onCommand).not.toHaveBeenCalled();
});
it('S は応答待ち・試し中（M が押せない時）でも押せる（文書を変えないため。未決 U5 の仮の値）',async()=>{
  const onToggleSolo=vi.fn(),t=setup({busy:true,editLocked:true,onToggleSolo});
  expect((t.ui.getByRole('button',{name:'BGMをミュート'}) as HTMLButtonElement).disabled).toBe(true);
  const button=t.ui.getByRole('button',{name:'BGMのソロ'}) as HTMLButtonElement;
  expect(button.disabled).toBe(false);
  await act(async()=>{fireEvent.click(button);});
  expect(onToggleSolo).toHaveBeenCalledWith('a2');
});
it('ソロを押せない印が真なら S は押せず、title で理由を出す。ソロの状態（aria-pressed）は残り、M は影響を受けない。偽に戻れば押せる',async()=>{
  const onToggleSolo=vi.fn(),t=setup({solo:new Set(['a2']),soloDisabled:true,onToggleSolo});
  const a1=t.ui.getByRole('button',{name:'原音のソロ'}) as HTMLButtonElement,a2=t.ui.getByRole('button',{name:'BGMのソロ'}) as HTMLButtonElement;
  expect([a1.disabled,a2.disabled]).toEqual([true,true]);
  expect(a2.getAttribute('aria-pressed')).toBe('true');
  expect(a1.title).toMatch(/試聴|試し/);expect(a2.title).toMatch(/試聴|試し/);
  await act(async()=>{fireEvent.click(a1);});
  expect(onToggleSolo).not.toHaveBeenCalled();
  t.ui.rerender(<NativeTimeline {...t.props} solo={new Set(['a2'])} soloDisabled={false} onToggleSolo={onToggleSolo}/>);
  expect((t.ui.getByRole('button',{name:'原音のソロ'}) as HTMLButtonElement).disabled).toBe(false);
  expect(t.ui.getByRole('button',{name:'BGMのソロ'}).title).toBe('ソロを解除');
});
it('M・S・目はマウスで押してもフォーカスを残さない（残すと :focus-within で道具が出て名前の幅が詰まる）。キーボードの操作は妨げない',async()=>{
  const onToggleSolo=vi.fn(),t=setup({onToggleSolo});
  for(const name of ['原音のソロ','BGMをミュート','映像を表示','原音を対象にする']){
    const button=t.ui.getByRole('button',{name}) as HTMLButtonElement,row=button.closest<HTMLElement>('[data-native-track]')!;
    // ブラウザの動き: mousedown が取り消されなければボタンにフォーカスが移る
    if(fireEvent.mouseDown(button))button.focus();
    expect(row.contains(document.activeElement)).toBe(false);
    expect(document.activeElement).not.toBe(button);
    // キーボードでフォーカスした時は残る（取り消さない）
    button.focus();
    expect(row.contains(document.activeElement)).toBe(true);
    button.blur();
  }
  await act(async()=>{fireEvent.click(t.ui.getByRole('button',{name:'原音のソロ'}));});
  expect(onToggleSolo).toHaveBeenCalledWith('a1');
});
it('鍵は見出しの先頭（番号の箱の左）。押すと onToggleLock に段の id を渡し、命令は送らない。応答待ち・試し中でも押せる（設計 §4(b)(c)）',async()=>{
  const onToggleLock=vi.fn(),t=setup({busy:true,editLocked:true,locked:new Set(['a1']),onToggleLock});
  expect(t.rows().map(row=>{const lock=row.querySelector<HTMLElement>('.native-ptl-lock')!;return [lock.parentElement!.firstElementChild===lock,lock.nextElementSibling?.className,lock.getAttribute('aria-pressed')];}))
    .toEqual([[true,'native-ptl-target','false'],[true,'native-ptl-target','false'],[true,'native-ptl-target','true'],[true,'native-ptl-target','false']]);
  const lock=t.ui.getByRole('button',{name:'字幕をロック'}) as HTMLButtonElement;
  expect([lock.disabled,lock.title,t.ui.getByRole('button',{name:'原音をロック'}).title]).toEqual([false,'ロック（この画面の手作業の編集を止めます。開き直すと外れます。AI の編集・無音カットには効きません）','ロックを外す']);
  await act(async()=>{fireEvent.click(lock);});expect(onToggleLock).toHaveBeenCalledWith('v2');expect(t.props.onCommand).not.toHaveBeenCalled();
});
it('ロック中の段: 見出しに data-locked、目・M・S は押せない（ほかの段は押せる）。時間の領域に斜線を 1 本の段にだけ重ねる',()=>{
  const t=setup({locked:new Set(['a1'])}),row=t.rows()[2]!,disabled=(name:string)=>(t.ui.getByRole('button',{name}) as HTMLButtonElement).disabled;
  expect([row.querySelector<HTMLElement>('.native-ptl-header')!.dataset.locked,disabled('原音をミュート'),disabled('原音のソロ'),disabled('BGMをミュート'),disabled('BGMのソロ')]).toEqual(['',true,true,false,false]);
  expect([row.querySelector('.native-ptl-lock-stripes')?.getAttribute('aria-hidden'),t.ui.container.querySelectorAll('.native-ptl-lock-stripes').length]).toEqual(['true',1]);
});
it('ロック中の段のクリップは、押しても引いても Enter でも、選ばれず再生位置も動かず命令も送らない（H13-R6）。鍵の無い段は今どおり Enter で選べる',async()=>{
  const t=setup({locked:new Set(['a1'])}),clip=t.ui.container.querySelector<HTMLElement>('[data-native-clip-id="a-a"]')!;
  await act(async()=>{fireEvent.pointerDown(clip,{button:0,buttons:1,pointerId:1,clientX:100,clientY:60});fireEvent.pointerMove(window,{buttons:1,pointerId:1,clientX:160,clientY:60});fireEvent.pointerUp(window,{pointerId:1,clientX:160,clientY:60});fireEvent.keyDown(clip,{key:'Enter'});});
  expect([t.props.onSelect,t.props.onSeek,t.props.onCommand].map(fn=>vi.mocked(fn).mock.calls.length)).toEqual([0,0,0]);
  await act(async()=>{fireEvent.keyDown(t.ui.container.querySelector<HTMLElement>('[data-native-clip-id="a-v"]')!,{key:'Enter'});});
  expect(t.props.onSelect).toHaveBeenCalledWith(['a-v']);
});
it('Harness の見出しには鍵も斜線も出ず、locked を渡しても今どおり押せる（設計 §4(d)）',()=>{
  const t=setup({chrome:'harness',locked:new Set(['a1'])});
  expect([t.ui.container.querySelectorAll('.native-ptl-lock,.native-ptl-lock-stripes').length,(t.ui.getByRole('button',{name:'原音を無効にする'}) as HTMLButtonElement).disabled]).toEqual([0,false]);
});
const pressVolume=async(t:ReturnType<typeof setup>,clipId:string)=>{
  const band=t.ui.container.querySelector<HTMLElement>(`[data-native-clip-id="${clipId}"] .native-ptl-volume`)!;
  await act(async()=>{fireEvent.pointerDown(band,{button:0,buttons:1,pointerId:1,clientX:100,clientY:60});fireEvent.pointerMove(window,{buttons:1,pointerId:1,clientX:100,clientY:80});fireEvent.pointerUp(window,{pointerId:1,clientX:100,clientY:80});});
};
it('ロック中の段の音量の線は、つかめない（選択も命令も無い）。鍵の無い段の線は今どおりつかめる',async()=>{
  const t=setup({locked:new Set(['a1'])});await pressVolume(t,'a-a');
  expect([t.props.onSelect,t.props.onCommand].map(fn=>vi.mocked(fn).mock.calls.length)).toEqual([0,0]);
  await pressVolume(t,'music');expect(t.props.onSelect).toHaveBeenCalledWith(['music']);
});
it('ロック中の段の端のつまみは、矢印キーで動かず命令を送らず、キーは親へ通さない。鍵の無い段は今どおり動く（M-3）',async()=>{
  const t=setup({locked:new Set(['a1'])}),outer=vi.fn();document.body.addEventListener('keydown',outer);
  const edge=(id:string)=>t.ui.container.querySelector<HTMLElement>(`[data-native-clip-id="${id}"] .native-trim-end`)!;
  await act(async()=>{fireEvent.keyDown(edge('a-a'),{key:'ArrowRight'});});
  expect([vi.mocked(t.props.onCommand).mock.calls.length,outer.mock.calls.length]).toEqual([0,0]);
  await act(async()=>{fireEvent.keyDown(edge('a-v'),{key:'ArrowRight'});});
  expect(vi.mocked(t.props.onCommand).mock.calls.length).toBe(1);document.body.removeEventListener('keydown',outer);
});
it('ロック中の段は、分割の工具で押しても切れない。鍵の無い段は今どおり切れる',async()=>{
  const t=setup({locked:new Set(['a1']),tool:'razor'}),cut=async(id:string)=>{await act(async()=>{fireEvent.pointerDown(t.ui.container.querySelector<HTMLElement>(`[data-native-clip-id="${id}"]`)!,{button:0,buttons:1,pointerId:1,clientX:300,clientY:60});fireEvent.pointerUp(window,{pointerId:1,clientX:300,clientY:60});});};
  await cut('a-a');expect(t.props.onCommand).not.toHaveBeenCalled();
  await cut('a-v');expect(t.props.onCommand).toHaveBeenCalled();
});
it('空の段でもロック中なら削除ボタンは押せない',()=>{
  const doc=headerDoc();doc.tracks.push({id:'v3',kind:'visual',name:'空き',enabled:true});
  const t=setup({document:doc,locked:new Set(['v3'])}),del=(name:string)=>(t.ui.getByRole('button',{name}) as HTMLButtonElement).disabled;
  expect([del('空きを削除')]).toEqual([true]);
  t.ui.unmount();const open=setup({document:doc});expect((open.ui.getByRole('button',{name:'空きを削除'}) as HTMLButtonElement).disabled).toBe(false);
});
it('ロック中の目・M・S は押せない理由が title に出る（M-4）',()=>{
  const t=setup({locked:new Set(['a1'])}),title=(name:string)=>t.ui.getByRole('button',{name}).title;
  expect([title('原音をミュート'),title('原音のソロ')].map(x=>x.includes('ロック中'))).toEqual([true,true]);
  expect(title('BGMをミュート').includes('ロック中')).toBe(false);
});

const LABEL=timelineMetrics('track').labelWidth,statusText=(t:ReturnType<typeof setup>)=>t.ui.container.querySelector('[role=status]')?.textContent;
const dragAv=async(t:ReturnType<typeof setup>,from:number)=>{const clip=t.ui.container.querySelector<HTMLElement>('[data-native-clip-id="a-v"]')!;
  await act(async()=>{fireEvent.pointerDown(clip,{button:0,buttons:1,pointerId:1,clientX:from,clientY:60});fireEvent.pointerMove(window,{buttons:1,pointerId:1,clientX:from+30,clientY:60});fireEvent.pointerUp(window,{button:0,pointerId:1,clientX:from+30,clientY:60});});};
it('原音がロック中なら、映像を引いても映像だけを動かし、残したことを知らせる（H10-5・U11）。鍵が無ければ今の命令のまま',async()=>{
  const t=setup({locked:new Set(['a1'])});await dragAv(t,LABEL+300);
  expect(t.props.onCommand).toHaveBeenCalledExactlyOnceWith({type:'move',clipIds:['a-v'],deltaFrames:30,linked:false});expect(statusText(t)).toBe(keptMoveNotice(['原音']));
  cleanup();const plain=setup();await dragAv(plain,LABEL+300);
  expect(vi.mocked(plain.props.onCommand).mock.calls[0]![0]).not.toHaveProperty('linked');expect(plain.props.onCommand).toHaveBeenCalledExactlyOnceWith({type:'move',clipIds:['a-v'],deltaFrames:30});
});
it('分割の工具も同じ: 原音がロック中なら映像だけを切る',async()=>{
  const t=setup({tool:'razor',locked:new Set(['a1'])});
  await act(async()=>{fireEvent.pointerDown(t.ui.container.querySelector('[data-native-clip-id="a-v"]')!,{button:0,buttons:1,pointerId:1,clientX:LABEL+300,clientY:60});});
  expect(t.props.onCommand).toHaveBeenCalledExactlyOnceWith({type:'split',clipIds:['a-v'],frame:300,linked:false});expect(statusText(t)).toBe(keptSplitNotice(['原音']));
});
it('ロック中の段へ落とすと、印も行き先も同じ種類の上の段へ移る（映像 V1 → 字幕 V2。H10-6）。鍵が無ければ落とした段',()=>{
  for(const [locked,expected] of [[new Set(['v1']),'v2'],[new Set<string>(),'v1']] as const){
    const t=setup({locked}),row=t.ui.container.querySelector('[data-native-track="v1"]')!;
    const dispatch=(type:string)=>{const event=new MouseEvent(type,{bubbles:true,clientX:LABEL+400,clientY:60});Object.defineProperty(event,'dataTransfer',{value:{types:['application/x-harness-asset'],getData:()=>'clipA'}});fireEvent(row,event);};
    dispatch('dragstart');dispatch('dragover');
    expect(t.ui.container.querySelector('.native-asset-drop-marker')?.closest('[data-native-track]')?.getAttribute('data-native-track')).toBe(expected);
    dispatch('drop');expect(t.props.onDrop).toHaveBeenCalledExactlyOnceWith('clipA',400,expected);cleanup();
  }
});
it('ロック中の段の行に data-locked（カーソルは通常の矢印: U25）。Harness の配置では鍵を渡しても今の命令のまま（設計 §4(d)）',async()=>{
  const t=setup({locked:new Set(['a1'])});expect(t.rows().map(row=>row.dataset.locked??null)).toEqual([null,null,'',null]);cleanup();
  const h=setup({chrome:'harness',locked:new Set(['a1'])});await dragAv(h,timelineMetrics('harness').labelWidth+300);
  expect(h.props.onCommand).toHaveBeenCalledExactlyOnceWith({type:'move',clipIds:['a-v'],deltaFrames:30});expect(h.rows().every(row=>row.dataset.locked===undefined)).toBe(true);
});

/** 主の記録なし、BGM と映像／原音がリンクした B ロールを含む案件。 */
const projectDoc=()=>withBrollAudio(withoutMain(withV2(withMusic(labDocument()))));
const cutClip=async(t:ReturnType<typeof setup>,id='a-v')=>{
  await act(async()=>{fireEvent.pointerDown(t.ui.container.querySelector(`[data-native-clip-id="${id}"]`)!,{button:0,buttons:1,pointerId:1,clientX:LABEL+300,clientY:60});});
};
const dragClip=async(t:ReturnType<typeof setup>,id:string,from:number,targetTrack?:string)=>{
  if(targetTrack)Object.defineProperty(document,'elementFromPoint',{configurable:true,value:()=>t.ui.container.querySelector(`[data-native-track="${targetTrack}"]`)});
  const clip=t.ui.container.querySelector(`[data-native-clip-id="${id}"]`)!;
  await act(async()=>{
    fireEvent.pointerDown(clip,{button:0,buttons:1,pointerId:1,clientX:from,clientY:60});
    fireEvent.pointerMove(window,{buttons:1,pointerId:1,clientX:from+30,clientY:60});
    fireEvent.pointerUp(window,{button:0,pointerId:1,clientX:from+30,clientY:60});
  });
};
/** 実際に UI が送った命令を共通の検査と同じ受け口で通し、閉じた段を丸ごと照合する。 */
function confirmed(t:ReturnType<typeof setup>,locks:ReadonlySet<string>){
  const command=vi.mocked(t.props.onCommand).mock.calls[0]![0] as SequenceCommand,doc=t.props.document;
  expect(checkLockedCommands(doc,[command],locks)).toBeNull();
  const result=throughServer(doc,command);
  expect(result.restoredByOneUndo).toBe(true);
  for(const id of locks){
    expect(layout(result.after,id)).toEqual(layout(doc,id));
    expect(result.after.clips.filter(c=>c.trackId===id)).toEqual(doc.clips.filter(c=>c.trackId===id));
  }
  return result.after;
}
it('横移動で元段を指す実マウス入力でも、3本リンクの開いた映像と音楽を元の段のまま動かす',async()=>{
  const doc=projectDoc();
  // +30 の移動先を空ける。隣の映像との衝突に判定を左右させない。
  doc.clips=doc.clips.filter(c=>c.id!=='b-v'&&c.id!=='b-a');
  doc.clips.find(c=>c.id==='music')!.linkGroupId='link-a';
  const locks=new Set(['a1']),t=setup({document:doc,locked:locks});
  await dragClip(t,'a-v',LABEL+300,'v1');
  expect(t.props.onCommand).toHaveBeenCalledExactlyOnceWith({type:'move',clipIds:['a-v','music'],deltaFrames:30,linked:false});
  const after=confirmed(t,locks);
  expect(after.clips.find(c=>c.id==='a-v')).toMatchObject({trackId:'v1',startFrame:30});
  expect(after.clips.find(c=>c.id==='music')).toMatchObject({trackId:'a2',startFrame:30});
  expect(after.clips.find(c=>c.id==='a-a')).toEqual(doc.clips.find(c=>c.id==='a-a'));
  expect(statusText(t)).toBe(keptMoveNotice(['A1']));
});
it('マウスの調整後も共通の検査を通る: 原音を残して末尾の映像だけを移動し、B ロールは原音を残して切る',async()=>{
  const doc=projectDoc(),moveLocks=new Set(['a1']),t=setup({document:doc,locked:moveLocks});
  await dragClip(t,'b-v',LABEL+1300);
  expect(t.props.onCommand).toHaveBeenCalledExactlyOnceWith({type:'move',clipIds:['b-v'],deltaFrames:30,linked:false});
  expect(layout(confirmed(t,moveLocks),'v1')).toEqual([[0,1200,0],[1230,2430,0]]);
  expect(statusText(t)).toBe(keptMoveNotice(['A1']));cleanup();
  const splitLocks=new Set(['a3']),b=setup({document:doc,tool:'razor',locked:splitLocks});
  await cutClip(b,'overlay');
  expect(b.props.onCommand).toHaveBeenCalledExactlyOnceWith({type:'split',clipIds:['overlay'],frame:300,linked:false});
  expect(layout(confirmed(b,splitLocks),'v2')).toEqual([[100,300,0],[300,700,200]]);
  expect(statusText(b)).toBe(keptSplitNotice(['A3']));
});
it('縦に移すときは開いたリンク相手も残し、掴んだ映像だけ移す（U24）',async()=>{
  const doc=projectDoc();doc.tracks.push({id:'v3',name:'移動先',kind:'visual',enabled:true});
  doc.clips.find(c=>c.id==='music')!.linkGroupId='link-a';
  const locks=new Set(['a1']),t=setup({document:doc,locked:locks});await dragClip(t,'a-v',LABEL+300,'v3');
  expect(t.props.onCommand).toHaveBeenCalledExactlyOnceWith({type:'move',clipIds:['a-v'],deltaFrames:30,trackId:'v3',linked:false});
  const after=confirmed(t,locks);expect(layout(after,'v3')).toEqual([[30,1230,0]]);expect(layout(after,'a2')).toEqual(layout(doc,'a2'));
});
it.each(['move','split'] as const)('%s の部分実行の知らせは成功後だけ出し、false・例外なら出さない',async(kind)=>{
  for(const outcome of [true,false,new Error('共通の検査で編集を止めました')]){
    let settle!:(value:boolean)=>void,reject!:(reason:Error)=>void;
    const onCommand=vi.fn(()=>new Promise<boolean>((resolve,fail)=>{settle=resolve;reject=fail;}));
    const t=setup({document:projectDoc(),locked:new Set(['a1']),tool:kind==='split'?'razor':'select',onCommand});
    if(kind==='split')await cutClip(t);else await dragClip(t,'b-v',LABEL+1300);
    expect(onCommand).toHaveBeenCalledTimes(1);expect(statusText(t)??'').toBe('');
    await act(async()=>{if(outcome instanceof Error)reject(outcome);else settle(outcome);});
    const success=kind==='split'?keptSplitNotice(['A1']):keptMoveNotice(['A1']);
    if(outcome===true)expect(statusText(t)).toBe(success);
    else {expect(statusText(t)).not.toBe(success);expect(statusText(t)??'').toBe(outcome instanceof Error?outcome.message:'');}
    cleanup();
  }
});
it('引いている間に対象が全てロックされたら命令は送らず、何も変えていないことを知らせる',async()=>{
  const t=setup(),clip=t.ui.container.querySelector('[data-native-clip-id="a-v"]')!;
  fireEvent.pointerDown(clip,{button:0,buttons:1,pointerId:1,clientX:LABEL+300,clientY:60});
  t.ui.rerender(<NativeTimeline {...t.props} locked={new Set(['v1','a1'])}/>);
  await act(async()=>{fireEvent.pointerMove(window,{buttons:1,pointerId:1,clientX:LABEL+330,clientY:60});fireEvent.pointerUp(window,{button:0,pointerId:1,clientX:LABEL+330,clientY:60});});
  expect(t.props.onCommand).not.toHaveBeenCalled();expect(statusText(t)).toBe(ALL_LOCKED_NOTICE);
});
const dragDrop=(t:ReturnType<typeof setup>,trackId:string,kind:'asset'|'library',key:string)=>{
  const row=t.ui.container.querySelector(`[data-native-track="${trackId}"]`)!;
  return (type:string)=>{const event=new MouseEvent(type,{bubbles:true,clientX:timelineMetrics(t.props.chrome??'harness').labelWidth+400,clientY:60});
    Object.defineProperty(event,'dataTransfer',{value:{types:[kind==='asset'?'application/x-harness-asset':'application/x-harness-library-item'],getData:()=>key}});fireEvent(row,event);};
};
it('原音をロックして効果音を落とす時、直下に全編の BGM があれば印も配置先もそこへ出さず（重なるため）、空いた段があればそこへ。無ければ印なしで段選びへ任せる',()=>{
  for(const spare of [false,true]){
    const doc=headerDoc(),locks=new Set(['a1']);
    if(spare)doc.tracks.push({id:'a3',kind:'audio',name:'空き',enabled:true});
    const t=setup({document:doc,locked:locks}),dispatch=dragDrop(t,'a1','asset','clipA');
    dispatch('dragstart');dispatch('dragover');
    const marked=t.ui.container.querySelector('.native-asset-drop-marker')?.closest<HTMLElement>('[data-native-track]')?.dataset.nativeTrack;
    expect(marked).toBe(spare?'a3':undefined);
    dispatch('drop');expect(vi.mocked(t.props.onDrop).mock.calls).toEqual([['clipA',400,spare?'a3':undefined,...(spare?[]:['audio'])]]);
    cleanup();
  }
});
it('素材置場の効果音・BGM も、尺（libraryDuration）が分かれば重なる段へは逃がさない',()=>{
  const doc=headerDoc(),locks=new Set(['a1']),onLibraryDrop=vi.fn(),t=setup({document:doc,locked:locks,onLibraryDrop,libraryDuration:()=>600}),dispatch=dragDrop(t,'a1','library','se:x');
  dispatch('dragstart');dispatch('dragover');expect(t.ui.container.querySelector('.native-asset-drop-marker')).toBeNull();
  dispatch('drop');expect(onLibraryDrop).toHaveBeenCalledExactlyOnceWith('se:x',400,undefined,'audio');
});
it('素材置場も印と配置先を揃え、後ろに開いた段がなければ印なしで段選びへ任せる',()=>{
  for(const kind of ['asset','library'] as const)for(const allVisualLocked of [false,true]){
    const doc=headerDoc(),locks=new Set(allVisualLocked?['v1','v2']:['v1']),onLibraryDrop=vi.fn();
    const t=setup({document:doc,locked:locks,onLibraryDrop}),dispatch=dragDrop(t,'v1',kind,'clipA');
    dispatch('dragstart');dispatch('dragover');
    const expected=allVisualLocked?undefined:'v2';
    expect(t.ui.container.querySelector('.native-asset-drop-marker')?.closest<HTMLElement>('[data-native-track]')?.dataset.nativeTrack).toBe(expected);
    dispatch('drop');const calls=vi.mocked(kind==='asset'?t.props.onDrop:onLibraryDrop).mock.calls;
    expect(calls).toEqual([['clipA',400,expected]]);
    const result=buildMediaPlacement(doc,doc.assets[0]!,400,calls[0]![2],{locked:locks},()=>crypto.randomUUID());
    if('error' in result)throw new Error(result.error);
    const command={type:'batch' as const,commands:result.commands};expect(checkLockedCommands(doc,[command],locks)).toBeNull();
    const inserted=result.commands.find(c=>c.type==='insert')!;expect(inserted.type).toBe('insert');
    if(inserted.type==='insert'){
      expect(locks.has(inserted.clips[0]!.trackId)).toBe(false);
      if(expected)expect(inserted.clips[0]!.trackId).toBe(expected);
      else expect(result.commands.some(c=>c.type==='add-track')).toBe(true);
    }
    cleanup();
  }
});

it('ロックした段へのモーションの印は、混雑を避けた実配置の段へ出す。新規段なら印を出さず段選びへ渡す',()=>{
  for(const reuse of [true,false]){
    const doc=headerDoc(),locks=new Set(['v1']),item={key:'tpl:p:1',packId:'p',template:1,name:'モーション',group:'g',use:'',preview:'',sample:'見本',durationSec:7};
    doc.clips.find(c=>c.id==='cap')!.startFrame=400;
    if(reuse)doc.tracks.push({id:'motion',name:MOTION_TRACK_NAME,kind:'visual',enabled:true});
    const asset={id:'component',kind:'component' as const,file:'c.mjs',name:'部品',fingerprint:'f',streams:[],textStyleCatalog:{source:'installed' as const,entries:[{id:1,name:'モーション'}]}};
    doc.assets.push(asset);
    const onLibraryDrop=vi.fn(),resolveLibraryDropTrack=vi.fn((key:string,at:number,trackId?:string)=>{
      expect(key).toBe(item.key);return libraryTemplateTrack(doc,item,at,trackId,locks);
    });
    const t=setup({document:doc,locked:locks,onLibraryDrop,resolveLibraryDropTrack}),dispatch=dragDrop(t,'v1','library',item.key);
    dispatch('dragstart');dispatch('dragover');
    const marked=t.ui.container.querySelector('.native-asset-drop-marker')?.closest<HTMLElement>('[data-native-track]')?.dataset.nativeTrack;
    expect(marked).toBe(reuse?'motion':undefined);dispatch('drop');
    expect(onLibraryDrop).toHaveBeenCalledExactlyOnceWith(item.key,400,reuse?'motion':undefined);
    const result=buildLibraryPlacement(doc,asset,{kind:'template',item},400,onLibraryDrop.mock.calls[0]![2],undefined,locks);
    if('error' in result)throw new Error(result.error);
    const command={type:'batch' as const,commands:result.commands};expect(checkLockedCommands(doc,[command],locks)).toBeNull();
    const after=throughServer(doc,command,[],{libraryPlacement:true}).after,placed=after.clips.find(c=>c.id===result.selectId)!;
    if(marked)expect(placed.trackId).toBe(marked);else expect(doc.tracks.some(track=>track.id===placed.trackId)).toBe(false);
    expect(after.clips.find(c=>c.id==='cap')).toEqual(doc.clips.find(c=>c.id==='cap'));cleanup();
  }
});
it('鍵なしと Harness は素材置場の新しい候補解決を呼ばず、従来の印と段を保つ',()=>{
  for(const extra of [{locked:new Set<string>()},{chrome:'harness' as const,locked:new Set(['v1'])}]){
    const resolveLibraryDropTrack=vi.fn(()=>undefined),onLibraryDrop=vi.fn(),t=setup({...extra,resolveLibraryDropTrack,onLibraryDrop}),dispatch=dragDrop(t,'v1','library','tpl:p:1');
    dispatch('dragstart');dispatch('dragover');expect(t.ui.container.querySelector('.native-asset-drop-marker')?.closest<HTMLElement>('[data-native-track]')?.dataset.nativeTrack).toBe('v1');
    dispatch('drop');expect(onLibraryDrop).toHaveBeenCalledExactlyOnceWith('tpl:p:1',400,'v1');expect(resolveLibraryDropTrack).not.toHaveBeenCalled();cleanup();
  }
});

it('dragstart で素材置場の key が未捕捉なら印を出さず、drop の実 key で同じ候補解決を行う',()=>{
  const onLibraryDrop=vi.fn(),resolveLibraryDropTrack=vi.fn(()=>'v2'),t=setup({locked:new Set(['v1']),onLibraryDrop,resolveLibraryDropTrack}),dispatch=dragDrop(t,'v1','library','tpl:external');
  const start=new Event('dragstart');Object.defineProperty(start,'dataTransfer',{value:{types:['application/x-harness-library-item'],getData:()=>''}});fireEvent(window,start);
  dispatch('dragover');expect(t.ui.container.querySelector('.native-asset-drop-marker')).toBeNull();expect(resolveLibraryDropTrack).not.toHaveBeenCalled();
  dispatch('drop');expect(resolveLibraryDropTrack).toHaveBeenCalledExactlyOnceWith('tpl:external',400,'v2');
  expect(onLibraryDrop).toHaveBeenCalledExactlyOnceWith('tpl:external',400,'v2');
});
