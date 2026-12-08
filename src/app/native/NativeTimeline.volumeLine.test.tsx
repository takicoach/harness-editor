/** @vitest-environment jsdom */
// src/app/native/NativeTimeline.volumeLine.test.tsx
import { trackLayoutInstalled } from './trackPlacement';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import {Profiler,type ComponentProps} from 'react';
import {NativeTimeline} from './NativeTimeline';
import {clipRowRenders} from './NativeTimelineClipRow';
import type {SequenceCommand} from '../../core/sequence/commands';
import {rational as r} from '../../core/sequence/time';
import {labDocument,layout,throughServer,withMusic} from './editing/__fixtures__/lab';

// 端のスクロールの試験のために描画フレームを手で進める（NativeTimeline.chrome.test.tsx と同じ）
let frames:Map<number,FrameRequestCallback>,serial:number;
beforeEach(()=>{
  localStorage.clear();frames=new Map();serial=0;
  vi.stubGlobal('requestAnimationFrame',(fn:FrameRequestCallback)=>{frames.set(++serial,fn);return serial;});
  vi.stubGlobal('cancelAnimationFrame',(id:number)=>frames.delete(id));
  vi.stubGlobal('ResizeObserver',class{observe(){} disconnect(){}});
  vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId:number;constructor(type:string,init:PointerEventInit={}){super(type,init);this.pointerId=init.pointerId??1;}});
  HTMLElement.prototype.setPointerCapture=vi.fn();HTMLElement.prototype.releasePointerCapture=vi.fn();
  HTMLElement.prototype.hasPointerCapture=()=>true;
  Object.defineProperty(document,'elementFromPoint',{configurable:true,value:()=>null});
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
function advance(count=1){for(let i=0;i<count;i++)act(()=>{const queued=[...frames.values()];frames.clear();queued.forEach(fn=>fn((serial+1)*16.667));});}
type Props=ComponentProps<typeof NativeTimeline>;
/** 文書の順 v1 映像（a-v・b-v）・a1 原音（a-a・b-a、0 dB）・a2 音楽（music、−12 dB、0〜1200）。段は既定 40、見出し 204、1 コマ 1px。 */
function setup(extra:Partial<Props>={}){
  const props:Props={projectId:'p',document:withMusic(labDocument()),waveform:'standard',frame:0,selected:[],range:null,tool:'select',zoom:1,snap:false,
    onSelect:vi.fn(),onRange:vi.fn(),onSeek:vi.fn(),onDrop:vi.fn(),onCommand:vi.fn(async()=>true),chrome:'track',...extra};
  const ui=render(<NativeTimeline {...props}/>),scroller=ui.getByLabelText('タイムライン');
  Object.defineProperties(scroller,{clientWidth:{configurable:true,value:1000},clientHeight:{configurable:true,value:300},scrollWidth:{configurable:true,value:4000},scrollHeight:{configurable:true,value:600}});
  scroller.getBoundingClientRect=()=>({left:0,right:1000,top:0,bottom:300,width:1000,height:300,x:0,y:0,toJSON(){}});
  /** そのクリップの音量の線のつかめる帯（無ければ null）。 */
  const band=(clipId:string)=>ui.container.querySelector<HTMLElement>(`[data-native-clip-id="${clipId}"] .native-ptl-volume`);
  return {ui,props,scroller,band};
}

it.skipIf(!trackLayoutInstalled)('Track 系では音声クリップだけに音量の線を出す。高さは実測の表（段 40 の範囲は段の上から 19〜30 の 11px。設計 §7・計画の「実測」）',()=>{
  const t=setup();
  // 帯の top = 線の上端（段の上から）− 2（クリップの top 1＋縁 1）− 3（線の上のつかめる幅）。0 dB → 23 → 18px、−12 dB → 26 → 21px
  expect([t.band('a-a')!.style.top,t.band('b-a')!.style.top,t.band('music')!.style.top]).toEqual(['18px','18px','21px']);
  expect([t.band('a-v'),t.band('b-v')]).toEqual([null,null]);
  expect(t.ui.container.querySelectorAll('.native-ptl-volume')).toHaveLength(3);
  expect(t.band('music')!.getAttribute('aria-hidden')).toBe('true');
  expect(t.band('music')!.querySelectorAll(':scope > i')).toHaveLength(1);
});
it.skipIf(!trackLayoutInstalled)('+12 dB と −60 dB は範囲の端の近く。段を広げる（設定 72 → 段 64）と範囲も広がる',()=>{
  const doc=withMusic(labDocument());
  for(const clip of doc.clips)if(clip.content.kind==='audio')clip.content.settings.gainDb=clip.id==='music'?-60:12;
  const t=setup({document:doc});
  expect([t.band('a-a')!.style.top,t.band('music')!.style.top]).toEqual(['15px','25px']); // 段 40: 20 → 15、30 → 25
  t.ui.rerender(<NativeTimeline {...t.props} trackHeight={72}/>);
  expect([t.band('a-a')!.style.top,t.band('music')!.style.top]).toEqual(['16px','48px']); // 段 64: 21 → 16、53 → 48
});
it('Harness の配置（仕上げタブもいつも Harness の見た目）には線を出さない（設計 §1・§12）',()=>{
  expect(setup({chrome:'harness'}).ui.container.querySelector('.native-ptl-volume')).toBeNull();
});

const downAt=(node:Element,y:number,x=300)=>fireEvent.pointerDown(node,{button:0,buttons:1,pointerId:1,clientX:x,clientY:y});
const moveTo=(y:number,x=300)=>fireEvent.pointerMove(window,{buttons:1,pointerId:1,clientX:x,clientY:y});
const upAt=(y:number,x=300)=>fireEvent.pointerUp(window,{button:0,pointerId:1,clientX:x,clientY:y});
const tip=(t:ReturnType<typeof setup>)=>t.ui.container.querySelector<HTMLElement>('[data-native-volume-tip]');
const sent=(props:Props)=>vi.mocked(props.onCommand).mock.calls.map(call=>call[0]);
it.skipIf(!trackLayoutInstalled)('adds, drags and deletes a point on the Track volume line',async()=>{
  const t=setup({mode:'edit'}),band=t.band('a-a')!;
  fireEvent.pointerDown(band,{button:0,buttons:1,pointerId:1,clientX:304,clientY:100,metaKey:true});
  await act(async()=>upAt(100,304));
  const add=throughServer(t.props.document,sent(t.props)[0] as SequenceCommand);
  expect(add.after.clips.find(clip=>clip.id==='a-a')?.content).toMatchObject({volumeCurve:[{at:100,level:1}]});
  t.ui.rerender(<NativeTimeline {...t.props} document={add.after}/>);
  const point=t.ui.getByRole('button',{name:/音量の点/});
  downAt(point,100,304);moveTo(93,324);
  await act(async()=>upAt(93,324));
  const move=throughServer(add.after,sent(t.props)[1] as SequenceCommand);
  expect(move.after.clips.find(clip=>clip.id==='a-a')?.content).toMatchObject({volumeCurve:[{at:120,level:expect.any(Number)}]});
  t.ui.rerender(<NativeTimeline {...t.props} document={move.after}/>);
  await act(async()=>fireEvent.keyDown(t.ui.getByRole('button',{name:/音量の点/}),{key:'Delete'}));
  const removed=throughServer(move.after,sent(t.props)[2] as SequenceCommand);
  expect(removed.after.clips.find(clip=>clip.id==='a-a')?.content).not.toHaveProperty('volumeCurve');
  expect([add.restoredByOneUndo,move.restoredByOneUndo,removed.restoredByOneUndo]).toEqual([true,true,true]);
});
/** 音楽のクリップの音量だけを替えた update-clip（インスペクターと同じ形）。 */
const musicVolume=(props:Props,gainDb:number)=>{
  const music=props.document.clips.find(clip=>clip.id==='music')!;
  if(music.content.kind!=='audio')throw new Error('音楽のクリップが音声ではない');
  return {type:'update-clip',clipId:'music',patch:{content:{...music.content,settings:{...music.content.settings,gainDb}}}};
};

it.skipIf(!trackLayoutInstalled)('線を上へ 3px 引いて離すと、音量の命令を 1 回だけ出す（段 40: −12 dB の線 26 → 23 の位置の −1.0 dB）。クリップを選び、位置と再生位置は動かさない（設計 §7・§13-10）',async()=>{
  const t=setup();
  downAt(t.band('music')!,100);
  expect(t.props.onSelect).toHaveBeenLastCalledWith(['music']);
  moveTo(99);moveTo(97);
  await act(async()=>upAt(97));
  expect(sent(t.props)).toEqual([musicVolume(t.props,-1)]);
  expect(t.props.onSeek).not.toHaveBeenCalled();
  // 画面と同じ受け口を通して当てる: 並びは変わらず、取り消し 1 回で戻る
  const {after,restoredByOneUndo}=throughServer(t.props.document,sent(t.props)[0] as SequenceCommand);
  expect([layout(after,'a1'),layout(after,'a2')]).toEqual([layout(t.props.document,'a1'),layout(t.props.document,'a2')]);
  expect(restoredByOneUndo).toBe(true);
});
it.skipIf(!trackLayoutInstalled)('引いている間は線が付いてきて、つかんだ横位置・線の高さの上に dB の札（小数 1 桁）を出す。クリップは半透明にせず、移動の札も出さない。離すと札は消える（計画の「実測」・未決 U2）',async()=>{
  const t=setup();
  downAt(t.band('music')!,100);
  expect(tip(t)).toBeNull();
  moveTo(97);
  // −1.0 dB → 段の上から 23 → クリップの中 21 → 帯 18
  expect(t.band('music')!.style.top).toBe('18px');
  // 札: 横はつかんだ x（見出し 204 ＋ 96 コマ × 1px）、縦は音楽の段の上端 117（目盛り 30 ＋ 映像 41 ＋ 間の帯 5 ＋ 原音 41）＋ 線 23
  expect([tip(t)!.textContent,tip(t)!.style.left,tip(t)!.style.top]).toEqual(['-1.0 dB','300px','140px']);
  expect(t.ui.container.querySelector<HTMLElement>('[data-native-clip-id="music"]')!.style.opacity).toBe('');
  expect(t.ui.container.querySelectorAll('.native-drag-tooltip')).toHaveLength(1);
  await act(async()=>upAt(97));
  expect(tip(t)).toBeNull();
});
it.skipIf(!trackLayoutInstalled)('離してから新しい文書が届くまで、線は離した高さのまま（元の高さ 21px は一度も描かない）。届いた後は文書の音量で描く',async()=>{
  let settle:(ok:boolean)=>void=()=>{};
  const t=setup({onCommand:vi.fn(()=>new Promise<boolean>(resolve=>{settle=resolve;}))});
  downAt(t.band('music')!,100);moveTo(97);
  const band=t.band('music')!;
  expect(band.style.top).toBe('18px');
  // 帯の style の書き換えを全部記録する（最後の値だけでなく、途中の描画で元の高さに戻っていないかを見る）
  const history:string[]=[];
  const observer=new MutationObserver(records=>{for(const record of records)history.push(record.oldValue??'');});
  observer.observe(band,{attributes:true,attributeFilter:['style'],attributeOldValue:true});
  await act(async()=>upAt(97));
  expect(t.band('music')).toBe(band);
  expect(band.style.top).toBe('18px');
  const {after}=throughServer(t.props.document,sent(t.props)[0] as SequenceCommand);
  t.ui.rerender(<NativeTimeline {...t.props} document={after}/>);
  expect(band.style.top).toBe('18px');
  await act(async()=>settle(true));
  history.push(...observer.takeRecords().map(record=>record.oldValue??''));observer.disconnect();
  expect(history.filter(value=>value.includes('top: 21px'))).toEqual([]);
  expect(band.style.top).toBe('18px');
});
it.skipIf(!trackLayoutInstalled)('命令が通らなければ、線は元の高さ（−12 dB → 帯 21px）に戻る',async()=>{
  const t=setup({onCommand:vi.fn(async()=>false)});
  downAt(t.band('music')!,100);moveTo(97);
  await act(async()=>upAt(97));
  expect(t.band('music')!.style.top).toBe('21px');
});
it.skipIf(!trackLayoutInstalled)('引いている間に Esc で取り消すと、命令を出さず線も元の高さに戻り、札も消える（設計 §13-10）',async()=>{
  const t=setup();
  downAt(t.band('music')!,100);moveTo(97);
  expect(t.band('music')!.style.top).toBe('18px');
  fireEvent.keyDown(window,{key:'Escape'});
  await act(async()=>upAt(97));
  expect(t.props.onCommand).not.toHaveBeenCalled();
  expect(t.band('music')!.style.top).toBe('21px');
  expect(tip(t)).toBeNull();
});
it.skipIf(!trackLayoutInstalled)('引いている途中の pointercancel は、命令を出さず線も元の高さに戻り、札も消える',async()=>{
  const t=setup();
  downAt(t.band('music')!,100);moveTo(97);
  expect(t.band('music')!.style.top).toBe('18px');
  fireEvent.pointerCancel(window,{pointerId:1,clientX:300,clientY:97});
  await act(async()=>upAt(97));
  expect(t.props.onCommand).not.toHaveBeenCalled();
  expect(t.band('music')!.style.top).toBe('21px');
  expect(tip(t)).toBeNull();
});
it.skipIf(!trackLayoutInstalled)('引いている途中に文書の版（revision）が変わったら操作を取り消し、離しても命令を出さない。線は文書の音量の高さ',async()=>{
  const t=setup();
  downAt(t.band('music')!,100);moveTo(97);
  expect(t.band('music')!.style.top).toBe('18px');
  const document=t.props.document;
  t.ui.rerender(<NativeTimeline {...t.props} document={{...document,revision:document.revision+1}}/>);
  await act(async()=>upAt(97));
  expect(t.props.onCommand).not.toHaveBeenCalled();
  expect(t.band('music')!.style.top).toBe('21px');
  expect(tip(t)).toBeNull();
});
it.skipIf(!trackLayoutInstalled)('引いている間、音量が変わらない動き（横だけ・同じ値のまま）では画面全体を描き直さない。値が変わった時だけ描き直す',()=>{
  let commits=0;
  const props:Props={projectId:'p',document:withMusic(labDocument()),waveform:'standard',frame:0,selected:[],range:null,tool:'select',zoom:1,snap:false,
    onSelect:vi.fn(),onRange:vi.fn(),onSeek:vi.fn(),onDrop:vi.fn(),onCommand:vi.fn(async()=>true),chrome:'track'};
  const ui=render(<Profiler id="timeline" onRender={()=>{commits++;}}><NativeTimeline {...props}/></Profiler>);
  const scroller=ui.getByLabelText('タイムライン');
  Object.defineProperties(scroller,{clientWidth:{configurable:true,value:1000},clientHeight:{configurable:true,value:300},scrollWidth:{configurable:true,value:4000},scrollHeight:{configurable:true,value:600}});
  scroller.getBoundingClientRect=()=>({left:0,right:1000,top:0,bottom:300,width:1000,height:300,x:0,y:0,toJSON(){}});
  const music=ui.container.querySelector<HTMLElement>('[data-native-clip-id="music"] .native-ptl-volume')!;
  downAt(music,100);moveTo(97);
  const settled=commits;
  moveTo(97,310);moveTo(97,320);
  expect(commits).toBe(settled);
  moveTo(96,320);
  expect(commits).toBeGreaterThan(settled);
});

it.skipIf(!trackLayoutInstalled)('押しただけ・縦 2px まで・横に動かしただけでは、線も動かず命令も出さない。縦に 3px 動かすと音量が変わる（実測の遊び 3px。横は数えない。未決 U2）',async()=>{
  const t=setup();
  downAt(t.band('music')!,100);moveTo(102);
  expect([t.band('music')!.style.top,tip(t)]).toEqual(['21px',null]);
  await act(async()=>upAt(102));
  downAt(t.band('music')!,100);moveTo(100,360);
  expect([t.band('music')!.style.top,tip(t)]).toEqual(['21px',null]);
  await act(async()=>upAt(100,360));
  expect(t.props.onCommand).not.toHaveBeenCalled();
  downAt(t.band('music')!,100);moveTo(103);
  expect(t.band('music')!.style.top).toBe('24px'); // −41.6 dB → 段の上から 29 → 帯 24
  await act(async()=>upAt(103));
  expect(sent(t.props)).toEqual([musicVolume(t.props,-41.6)]);
});
it.skipIf(!trackLayoutInstalled)('音量は −60〜+12 に収める（上へ 30px → 12.0、下へ 100px → −60.0）',async()=>{
  const t=setup();
  downAt(t.band('music')!,100);moveTo(70);
  expect(tip(t)!.textContent).toBe('12.0 dB');
  await act(async()=>upAt(70));
  downAt(t.band('music')!,100);moveTo(200);
  expect(tip(t)!.textContent).toBe('-60.0 dB');
  await act(async()=>upAt(200));
  expect(sent(t.props)).toEqual([musicVolume(t.props,12),musicVolume(t.props,-60)]);
});
it.skipIf(!trackLayoutInstalled)('段を広げると範囲も広がる（段 64 の範囲は 35px: 下へ 8px で −12 から −33.3。段 40 の範囲 11px なら下へ 4px で −60 に届く）',async()=>{
  const t=setup({trackHeight:72});
  downAt(t.band('music')!,100);moveTo(108);
  await act(async()=>upAt(108));
  expect(sent(t.props)).toEqual([musicVolume(t.props,-33.3)]);
});
it.skipIf(!trackLayoutInstalled)('選択工具の時だけつかめる。分割の工具では線は表示だけで、帯を押すと今の分割になる（未決 U3）',async()=>{
  expect(setup().band('music')!.dataset.volumeGrab).toBe('true');
  cleanup();
  const t=setup({tool:'razor'});
  expect(t.band('music')!.dataset.volumeGrab).toBeUndefined();
  await act(async()=>{downAt(t.band('music')!,100);});
  expect(sent(t.props)).toEqual([{type:'split',clipIds:['music'],frame:96}]);
});
it.skipIf(!trackLayoutInstalled)('試し差し替え中は線をつかまずに知らせる（クリップの端と同じ）。応答待ちの間はつかまない（未決 U3）',async()=>{
  const onEditLocked=vi.fn();
  let t=setup({editLocked:true,onEditLocked});
  downAt(t.band('music')!,100);moveTo(97);await act(async()=>upAt(97));
  expect(onEditLocked).toHaveBeenCalledTimes(1);
  expect([vi.mocked(t.props.onCommand).mock.calls.length,vi.mocked(t.props.onSelect).mock.calls.length]).toEqual([0,0]);
  expect(t.band('music')!.style.top).toBe('21px');
  cleanup();
  t=setup({busy:true});
  downAt(t.band('music')!,100);moveTo(97);await act(async()=>upAt(97));
  expect(t.props.onCommand).not.toHaveBeenCalled();
  expect(t.band('music')!.style.top).toBe('21px');
});
it.skipIf(!trackLayoutInstalled)('線を引いている間は端のスクロールを起こさない（対照: 同じ位置でクリップを動かすと送る）',async()=>{
  const t=setup();
  t.scroller.scrollLeft=500;
  downAt(t.ui.container.querySelector('[data-native-clip-id="music"]')!,100,600);moveTo(100,214);advance(3);
  expect(t.scroller.scrollLeft).toBeLessThan(500);
  fireEvent.keyDown(window,{key:'Escape'});await act(async()=>upAt(100,214));
  t.scroller.scrollLeft=500;
  // 縦 8px: 線の遊び 3px もクリップの移動の遊びも越える（線の配線が無いとクリップの移動になって送る）
  downAt(t.band('music')!,100,214);moveTo(108,214);advance(3);
  expect(t.scroller.scrollLeft).toBe(500);
  fireEvent.keyDown(window,{key:'Escape'});await act(async()=>upAt(108,214));
});
it.skipIf(!trackLayoutInstalled)('引いている間に描き直すクリップの行は、引いているクリップだけ（ほかの行は描き直さない）',()=>{
  const t=setup();
  downAt(t.band('music')!,100);
  const before=clipRowRenders.count;
  moveTo(97);moveTo(96); // 帯 18px → 17px（−1.0 → +2.1 dB）
  expect(clipRowRenders.count-before).toBe(2);
});

/** 字幕だけの段（短い字幕 300 本。幅の中央値 4px で、密度の帯になる条件を満たす）を足した文書。 */
function withCaptions(){
  const doc=withMusic(labDocument());
  doc.tracks.push({id:'cap',kind:'visual',name:'字幕',enabled:true});
  for(let i=0;i<300;i++)doc.clips.push({id:`cap-${i}`,name:`字幕${i}`,trackId:'cap',startFrame:i*6,durationFrames:4,clock:{offset:r(0),rate:r(1),duration:r(4)},content:{kind:'telop',data:{text:`${i}`}}});
  return doc;
}
it.skipIf(!trackLayoutInstalled)('混んだ字幕の段は、線を引いている間も密度の帯のまま。引いて 1 動きの描き直しは 1 行だけ（クリップを動かす対照では帯がほどける）',async()=>{
  const t=setup({document:withCaptions()});
  expect(t.ui.container.querySelectorAll('.native-density-lane')).toHaveLength(1);
  downAt(t.band('music')!,100);
  const before=clipRowRenders.count;
  moveTo(97);
  expect(t.ui.container.querySelectorAll('.native-density-lane')).toHaveLength(1);
  expect(t.ui.container.querySelectorAll('[data-native-clip-id^="cap-"]')).toHaveLength(0);
  expect(clipRowRenders.count-before).toBe(1);
  fireEvent.keyDown(window,{key:'Escape'});await act(async()=>upAt(97));
  // 対照: クリップを横へ動かすと帯がほどけて字幕のクリップが描かれる
  downAt(t.ui.container.querySelector('[data-native-clip-id="a-v"]')!,60,300);moveTo(60,340);
  expect(t.ui.container.querySelectorAll('.native-density-lane')).toHaveLength(0);
  expect(t.ui.container.querySelectorAll('[data-native-clip-id^="cap-"]').length).toBeGreaterThan(0);
  fireEvent.keyDown(window,{key:'Escape'});await act(async()=>upAt(60,340));
});
it.skipIf(!trackLayoutInstalled)('離した時の命令は、つかんだ時の写しではなく今の文書のクリップの content を土台に、音量だけを替える。今の文書に無い・音声でないクリップなら出さない',async()=>{
  const current=structuredClone(withMusic(labDocument()));
  const music=current.clips.find(clip=>clip.id==='music')!;
  if(music.content.kind!=='audio')throw new Error('音楽のクリップが音声ではない');
  music.content.settings.fadeInFrames=15; // つかんだ後に、別の項目が今の文書で変わっていた
  const t=setup({readDocument:()=>current});
  downAt(t.band('music')!,100);moveTo(97);
  await act(async()=>upAt(97));
  expect(sent(t.props)).toEqual([musicVolume({...t.props,document:current},-1)]);
  expect((sent(t.props)[0] as {patch:{content:{settings:{fadeInFrames:number}}}}).patch.content.settings.fadeInFrames).toBe(15);
  cleanup();
  const gone=structuredClone(current);gone.clips=gone.clips.filter(clip=>clip.id!=='music');
  const u=setup({readDocument:()=>gone});
  downAt(u.band('music')!,100);moveTo(97);await act(async()=>upAt(97));
  expect(u.props.onCommand).not.toHaveBeenCalled();
});
