/** @vitest-environment jsdom */
import {act,cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {applySequenceCommand} from '../../core/sequence/commands';
import {finishCutBands} from '../../core/sequence/finishCutBands';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';
import {NativeFinishGapLayer,type NativeFinishGapLayerProps} from './NativeFinishGapLayer';
import {GAP_CLOSE_HINT} from './finishGapPlans';
import {readFileSync} from 'node:fs';

const rangeCalls=vi.hoisted(()=>({count:0}));
vi.mock('./finishGapPlans',async original=>{
 const real=await original<typeof import('./finishGapPlans')>();
 return {...real,finishGapEdgeRange:(...args:Parameters<typeof real.finishGapEdgeRange>)=>{rangeCalls.count++;return real.finishGapEdgeRange(...args);}};
});

beforeEach(()=>{
 vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId:number;constructor(type:string,init:PointerEventInit){super(type,init);this.pointerId=init.pointerId??1;}});
 HTMLElement.prototype.setPointerCapture=vi.fn();HTMLElement.prototype.releasePointerCapture=vi.fn();HTMLElement.prototype.hasPointerCapture=()=>false;
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});

const settings={gainDb:0,muted:false,fadeInFrames:0,fadeOutFrames:0};
const asset=(id:string)=>({id,kind:'media' as const,name:id,file:`${id}.mp4`,fingerprint:id,streams:[{index:0,kind:'video' as const,codec:'h264',duration:r(10),frameRate:r(30),width:320,height:180},{index:1,kind:'audio' as const,codec:'aac',duration:r(10),sampleRate:48000,channels:2}]});
function empty():SequenceDocument{return {schemaVersion:2,id:'layer',name:'空きの層',revision:5,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:0,background:'#000',
 assets:[asset('take'),asset('take2')],tracks:[{id:'v',kind:'visual',name:'映像',enabled:true},{id:'a',kind:'audio',name:'原音',enabled:true}],clips:[],transcripts:[],transitions:[],ducking:{enabled:false,strength:'mid'}};}
/** 1 行＝リンクした映像と原音の 1 組 [素材のコマ, 置く位置, 長さ]。窓は素材全体（300 コマ）。 */
function lane(rows:[number,number,number][],source='take',d=empty()):SequenceDocument{
 for(const [from,start,duration] of rows){
  const n=d.clips.length/2,clock={offset:r(from),rate:r(1),duration:r(300)},link=`${source}-link-${n}`;
  d.clips.push({id:`${source}-v${n}`,name:'映像',trackId:'v',startFrame:start,durationFrames:duration,linkGroupId:link,continuationGroupId:`${source}-v`,clock,content:{kind:'video',assetId:source,streamIndex:0,sourceIn:r(from,30),rate:r(1)}},
   {id:`${source}-a${n}`,name:'原音',trackId:'a',startFrame:start,durationFrames:duration,linkGroupId:link,continuationGroupId:`${source}-a`,clock:structuredClone(clock),content:{kind:'audio',assetId:source,streamIndex:1,sourceIn:r(from,30),rate:r(1),role:'speech',loop:false,settings}});
 }
 d.sequenceEndFrame=Math.max(0,...d.clips.map(c=>c.startFrame+c.durationFrames));return d;
}
const trimmed=()=>applySequenceCommand(lane([[0,0,90],[90,90,210]]),{type:'trim',clipId:'take-v0',edge:'end',frame:80});
const expected=(d:SequenceDocument)=>({documentId:d.id,revision:d.revision});
function setup(document:SequenceDocument,overrides:Partial<NativeFinishGapLayerProps>={}){
 const onCommand=vi.fn<NativeFinishGapLayerProps['onCommand']>(async()=>true);
 /** タイムラインの画面に固定された知らせ（moveNotice）の代わり。層は知らせを自分では描かず、ここへ渡す（最終レビュー Important 1）。 */
 let shown='';const notice={show:vi.fn((text:string)=>{shown=text;}),drop:vi.fn((text:string)=>{if(shown===text)shown='';})};
 const props:NativeFinishGapLayerProps={document,bands:finishCutBands(document,'v'),zoom:2,busy:false,toDisplay:frame=>frame,onCommand,notice,...overrides};
 const view=render(<NativeFinishGapLayer {...props}/>);
 const handle=(name:'空きの左の端'|'空きの右の端')=>view.getByRole('slider',{name});
 /** キーを 1 回押し、送り終わって端が押せる状態に戻るまで待つ。 */
 const press=async(name:'空きの左の端'|'空きの右の端',key:string)=>{fireEvent.keyDown(handle(name),{key});await waitFor(()=>expect(handle(name).getAttribute('aria-disabled')).toBe('false'));};
 return {props,view,onCommand,handle,press,notice:()=>shown,setNotice:(text:string)=>{shown=text;},refresh:(next:Partial<NativeFinishGapLayerProps>)=>view.rerender(<NativeFinishGapLayer {...props} {...next}/>)};
}

it('draws the red where the gap is, with both ends as sliders and no empty part (§4.2)',()=>{
 const h=setup(trimmed()),reds=h.view.container.querySelectorAll<HTMLElement>('.native-finish-gap-red');
 expect(reds).toHaveLength(1);expect(reds[0]!.style.left).toBe(`${132+80*2}px`);expect(reds[0]!.style.width).toBe('20px');
 expect(h.view.container.querySelectorAll('.native-finish-gap-empty')).toHaveLength(0);expect(h.view.queryByRole('button',{name:'詰める'})).toBeNull();
 expect(h.handle('空きの左の端').getAttribute('aria-valuenow')).toBe('80');expect(h.handle('空きの右の端').getAttribute('aria-valuenow')).toBe('90');
});
it('places the red on the display axis, after bands inserted earlier',()=>{
 const h=setup(trimmed(),{toDisplay:frame=>frame>=50?frame+30:frame});
 expect(h.view.container.querySelector<HTMLElement>('.native-finish-gap-red')!.style.left).toBe(`${132+110*2}px`);
});
it('sends one plain trim per arrow key, and End/Home pull to the end of the red, against the current revision',async()=>{
 const d=trimmed(),h=setup(d);
 await h.press('空きの左の端','ArrowRight');expect(h.onCommand).toHaveBeenLastCalledWith({type:'trim',clipId:'take-v0',edge:'end',frame:81},expected(d));
 await h.press('空きの左の端','End');expect(h.onCommand).toHaveBeenLastCalledWith({type:'trim',clipId:'take-v0',edge:'end',frame:90},expected(d));
 await h.press('空きの右の端','Home');expect(h.onCommand).toHaveBeenLastCalledWith({type:'trim',clipId:'take-v1',edge:'start',frame:80},expected(d));
 h.onCommand.mockClear();fireEvent.keyDown(h.handle('空きの左の端'),{key:'Home'});   // 赤の始まり＝今の位置
 expect(h.onCommand).not.toHaveBeenCalled();
});
it('drags the left end, clamps it to the red and commits once on release',async()=>{
 const d=trimmed(),h=setup(d),left=h.handle('空きの左の端');
 fireEvent.pointerDown(left,{button:0,pointerId:7,clientX:300});fireEvent.pointerMove(left,{pointerId:7,clientX:310});
 expect(left.getAttribute('aria-valuenow')).toBe('85');expect(h.onCommand).not.toHaveBeenCalled();
 fireEvent.pointerMove(left,{pointerId:7,clientX:400});expect(left.getAttribute('aria-valuenow')).toBe('90');
 fireEvent.pointerUp(left,{pointerId:7,clientX:400});
 await waitFor(()=>expect(h.onCommand).toHaveBeenCalledTimes(1));
 expect(h.onCommand).toHaveBeenCalledWith({type:'trim',clipId:'take-v0',edge:'end',frame:90},expected(d));
});
it('drops a drag when the document changes, without sending',()=>{
 const d=trimmed(),h=setup(d);
 fireEvent.pointerDown(h.handle('空きの左の端'),{button:0,pointerId:7,clientX:300});fireEvent.pointerMove(h.handle('空きの左の端'),{pointerId:7,clientX:310});
 const next={...d,revision:d.revision+1};h.refresh({document:next,bands:finishCutBands(next,'v')});
 fireEvent.pointerUp(h.handle('空きの左の端'),{pointerId:7,clientX:310});expect(h.onCommand).not.toHaveBeenCalled();
});
it('drops a drag on Escape, without sending',()=>{
 const h=setup(trimmed()),left=h.handle('空きの左の端');
 fireEvent.pointerDown(left,{button:0,pointerId:7,clientX:300});fireEvent.pointerMove(left,{pointerId:7,clientX:310});
 fireEvent.keyDown(left,{key:'Escape'});expect(left.getAttribute('aria-valuenow')).toBe('80');
 fireEvent.pointerUp(left,{pointerId:7,clientX:310});expect(h.onCommand).not.toHaveBeenCalled();
});
// 最終レビュー Minor 1: 準備（入力中の字幕・数値の書き込み）で版が進んでも、黙って戻らない。命令は準備の後に読んだ文書から作り直すので、その版で送る。
it('sends against the revision read after preparing, when preparing moved the revision (final review minor 1)',async()=>{
 const d=trimmed(),prepared={...d,revision:d.revision+1};let release!:(ok:boolean)=>void;
 const h=setup(d,{prepare:()=>new Promise<boolean>(resolve=>{release=resolve;}),readDocument:()=>prepared});
 fireEvent.keyDown(h.handle('空きの左の端'),{key:'ArrowRight'});
 await waitFor(()=>expect(release).toBeTypeOf('function'));
 await act(async()=>{release(true);});
 await waitFor(()=>expect(h.onCommand).toHaveBeenCalledTimes(1));
 expect(h.onCommand).toHaveBeenCalledWith({type:'trim',clipId:'take-v0',edge:'end',frame:81},expected(prepared));
});
it('sends nothing if the document read after preparing is another document',async()=>{
 const d=trimmed(),h=setup(d,{prepare:async()=>true,readDocument:()=>({...d,id:'other'})});
 fireEvent.keyDown(h.handle('空きの左の端'),{key:'ArrowRight'});
 await waitFor(()=>expect(h.handle('空きの左の端').getAttribute('aria-disabled')).toBe('false'));
 expect(h.onCommand).not.toHaveBeenCalled();
});
it('keeps a refusal through the revision its own preparing made, and drops it on a later change from elsewhere (final review minor 1)',async()=>{
 const d=trimmed(),gone={...applySequenceCommand(d,{type:'trim',clipId:'take-v0',edge:'end',frame:90}),revision:d.revision+1};
 const h=setup(d,{prepare:async()=>true,readDocument:()=>gone});
 fireEvent.keyDown(h.handle('空きの左の端'),{key:'ArrowRight'});
 await waitFor(()=>expect(h.notice()).toBe('空きが変わりました。選び直してください'));
 h.refresh({document:gone,bands:finishCutBands(gone,'v')});   // 準備の書き込みが届いた描画
 expect(h.notice()).toBe('空きが変わりました。選び直してください');expect(h.onCommand).not.toHaveBeenCalled();
 const later={...gone,revision:gone.revision+1};h.refresh({document:later,bands:finishCutBands(later,'v')});
 expect(h.notice()).toBe('');
});
it('does nothing while busy',()=>{
 const h=setup(trimmed(),{busy:true});
 expect(h.handle('空きの左の端').tabIndex).toBe(-1);fireEvent.keyDown(h.handle('空きの左の端'),{key:'ArrowRight'});expect(h.onCommand).not.toHaveBeenCalled();
});
it('closes the empty part with the planned bundle (§4.6)',async()=>{
 const d=lane([[30,350,90]],'take2',lane([[0,0,270]])),h=setup(d);
 expect(h.view.container.querySelectorAll('.native-finish-gap-empty')).toHaveLength(1);
 fireEvent.click(h.view.getByRole('button',{name:'詰める'}));
 await waitFor(()=>expect(h.onCommand).toHaveBeenCalledTimes(1));
 expect(h.onCommand.mock.calls[0]![0]).toEqual({type:'batch',commands:[{type:'trim',clipId:'take-v0',edge:'end',frame:300},{type:'trim',clipId:'take2-v1',edge:'start',frame:320},{type:'ripple-delete',startFrame:270,endFrame:350}]});
});
it('explains the refusal when music crosses the gap, and sends nothing (§4.6, decision 3)',()=>{
 const d=lane([[30,350,90]],'take2',lane([[0,0,270]]));d.tracks.push({id:'bgm',kind:'audio',name:'BGM',enabled:true});
 d.assets.push({id:'song',kind:'media',name:'song',file:'song.mp3',fingerprint:'s',streams:[{index:0,kind:'audio',codec:'mp3',duration:r(20),sampleRate:48000,channels:2}]});
 d.clips.push({id:'song',name:'曲',trackId:'bgm',startFrame:0,durationFrames:440,clock:{offset:r(0),rate:r(1),duration:r(600)},content:{kind:'audio',assetId:'song',streamIndex:0,sourceIn:r(0),rate:r(1),role:'music',loop:false,settings}});
 const h=setup(d);fireEvent.click(h.view.getByRole('button',{name:'詰める'}));
 expect(h.notice()).toContain(GAP_CLOSE_HINT);expect(h.view.queryByRole('alert')).toBeNull();expect(h.onCommand).not.toHaveBeenCalled();
});
it('shows a closed empty gap as a marker that reopens it (§4.3)',async()=>{
 const d=applySequenceCommand(lane([[0,330,300]],'take2',lane([[0,0,300]])),{type:'ripple-delete',startFrame:300,endFrame:330});
 const entry=d.cutArchive!.entries[0]!,h=setup(d);
 const marker=h.view.getByRole('button',{name:'詰めた空き 30 コマ（押すと開け直す）'});expect(marker.style.left).toBe(`${132+300*2}px`);
 fireEvent.click(marker);
 await waitFor(()=>expect(h.onCommand).toHaveBeenCalledWith({type:'restore-cut',entryId:entry.id},expected(d)));
});
// 段 1 からの申し送り (a): 1 つの空きに赤が 2 片（途中の素材をほかの流れが生きて使う）。重ねずに、それぞれの位置に描く。
it('draws two reds of one gap each in its own place, with the live reuse between them left empty (hand-off a)',()=>{
 const d=lane([[95,300,10]],'take',lane([[0,0,80],[120,120,180]]));
 for(const c of d.clips.slice(4)){c.id=c.id.replace('take','reuse');c.continuationGroupId=c.continuationGroupId!.replace('take','reuse');c.linkGroupId='reuse-link';}
 const h=setup(d),reds=[...h.view.container.querySelectorAll<HTMLElement>('.native-finish-gap-red')];
 expect(reds.map(red=>[red.style.left,red.style.width])).toEqual([[`${132+80*2}px`,'30px'],[`${132+105*2}px`,'30px']]);
 expect([...h.view.container.querySelectorAll<HTMLElement>('.native-finish-gap-empty')].map(e=>e.style.left)).toEqual([`${132+95*2}px`]);
 expect(h.handle('空きの左の端').getAttribute('aria-valuemax')).toBe('95');expect(h.handle('空きの右の端').getAttribute('aria-valuemin')).toBe('105');
});
// 段 1 からの申し送り (b): 位置が決まらない詰めた跡（frame: null）は描かない。
it('draws no marker for a closed gap whose place is unknown (hand-off b)',()=>{
 const d=trimmed(),bands={...finishCutBands(d,'v'),traces:[{entryId:'lost',frame:null,durationFrames:12}]};
 const h=setup(d,{bands});
 expect(h.view.container.querySelectorAll('.native-finish-gap-trace')).toHaveLength(0);
});
// Task 9 のレビューからの申し送り (i): Home／End は、引ける範囲（隣のクリップの手前まで）の端へ飛ぶ。
it('jumps Home/End to the range that stops before another clip on the linked track (hand-off i)',async()=>{
 const d=trimmed();
 d.assets.push({id:'pop',kind:'media',name:'pop',file:'pop.wav',fingerprint:'p',streams:[{index:0,kind:'audio',codec:'pcm',duration:r(1),sampleRate:48000,channels:2}]});
 d.clips.push({id:'pop',name:'効果音',trackId:'a',startFrame:84,durationFrames:4,clock:{offset:r(0),rate:r(1),duration:r(30)},content:{kind:'audio',assetId:'pop',streamIndex:0,sourceIn:r(0),rate:r(1),role:'effect',loop:false,settings}});
 const h=setup(d);
 await h.press('空きの左の端','End');expect(h.onCommand).toHaveBeenLastCalledWith({type:'trim',clipId:'take-v0',edge:'end',frame:84},expected(d));
 await h.press('空きの右の端','Home');expect(h.onCommand).toHaveBeenLastCalledWith({type:'trim',clipId:'take-v1',edge:'start',frame:88},expected(d));
 h.onCommand.mockClear();fireEvent.keyDown(h.handle('空きの左の端'),{key:'ArrowRight'});fireEvent.keyDown(h.handle('空きの右の端'),{key:'Home'});
 await waitFor(()=>expect(h.handle('空きの左の端').getAttribute('aria-disabled')).toBe('false'));
 expect(h.onCommand.mock.calls).toEqual([[{type:'trim',clipId:'take-v0',edge:'end',frame:81},expected(d)]]);   // 右は送り中なので受けない
});
// Task 9 のレビューからの申し送り (ii): 命令づくりが投げても画面は落ちず、知らせに出す。
it('shows the error of a plan that throws, keeps the layer drawn and sends nothing (hand-off ii)',()=>{
 const d=lane([[30,350,90]],'take2',lane([[0,0,270]])),stale=finishCutBands(d,'v');
 const moved=applySequenceCommand(d,{type:'trim',clipId:'take-v0',edge:'end',frame:260});
 const h=setup(moved,{bands:stale});   // 古い空き: 左のクリップがもう空きに接していない
 fireEvent.click(h.view.getByRole('button',{name:'詰める'}));
 expect(h.notice()).toBe('空きが変わりました。選び直してください');
 expect(h.view.getByRole('button',{name:'詰める'})).toBeTruthy();expect(h.onCommand).not.toHaveBeenCalled();
});
it('shows the error when the gap is gone in the document read after preparing, and sends nothing (hand-off ii)',async()=>{
 const d=trimmed(),gone={...applySequenceCommand(d,{type:'trim',clipId:'take-v0',edge:'end',frame:90}),revision:d.revision};
 const h=setup(d,{prepare:async()=>true,readDocument:()=>gone});
 fireEvent.keyDown(h.handle('空きの左の端'),{key:'ArrowRight'});
 await waitFor(()=>expect(h.notice()).toBe('空きが変わりました。選び直してください'));
 expect(h.onCommand).not.toHaveBeenCalled();expect(h.handle('空きの左の端').getAttribute('aria-disabled')).toBe('false');
});

// Task 10 のレビュー Important 1: 跡の印は幅 0 の細い印。文字は出さず、説明は title と読み上げの名前に。
it('draws a closed-gap trace as a thin mark without text, explained by title and name (review I-1)',()=>{
 const d=applySequenceCommand(lane([[0,330,300]],'take2',lane([[0,0,300]])),{type:'ripple-delete',startFrame:300,endFrame:330}),h=setup(d);
 const marker=h.view.getByRole('button',{name:'詰めた空き 30 コマ（押すと開け直す）'});
 expect(marker.textContent).toBe('');expect(marker.getAttribute('title')).toBe('詰めた空き 30 コマ（押すと開け直す）');
 expect(h.view.container.querySelector<HTMLElement>('.native-finish-gap-trace-line')!.style.left).toBe(`${132+300*2}px`);
 // jsdom は CSS を読まないので、当たりを段の下端（クリップの下の余白 5px）だけに限る規則を文面で固定する（実画面の数値はレポート）
 const css=readFileSync('src/app/native/native-restoration.css','utf8');
 expect(css).toMatch(/\.native-finish-gap-trace \{[^}]*bottom:0;height:5px;width:10px;margin-left:-5px/);
 expect(css).toMatch(/\.native-finish-gap-trace-line \{[^}]*pointer-events:none/);
});
// Important 2: 端の当たりは赤の側だけ（クリップの端の当たり .native-trim と重ねない）。赤が 8px 未満ならキーボードだけ。
it('keeps both edge hit areas inside the red, never over the clip (review I-2)',()=>{
 const h=setup(trimmed()),left=h.handle('空きの左の端'),right=h.handle('空きの右の端');
 expect([left.style.left,left.style.width]).toEqual([`${132+80*2}px`,'8px']);
 expect([right.style.left,right.style.width]).toEqual([`${132+90*2-8}px`,'8px']);
 expect(left.classList.contains('is-keyboard-only')).toBe(false);
});
it('splits a narrow red between its two edges, and leaves a red under 8px to the keyboard (review I-2)',async()=>{
 const half=setup(trimmed(),{zoom:0.5}).handle('空きの左の端');   // 赤 10 コマ × 0.5 = 5px（8px 未満）
 expect(half.classList.contains('is-keyboard-only')).toBe(true);
 cleanup();
 const d=trimmed(),h=setup(d,{zoom:1.2}),left=h.handle('空きの左の端'),right=h.handle('空きの右の端');   // 赤 12px を 2 つの端で 6px ずつ
 expect([left.style.width,right.style.width]).toEqual(['6px','6px']);expect(left.classList.contains('is-keyboard-only')).toBe(false);
 cleanup();
 const k=setup(trimmed(),{zoom:0.5});await k.press('空きの左の端','ArrowRight');
 expect(k.onCommand).toHaveBeenLastCalledWith({type:'trim',clipId:'take-v0',edge:'end',frame:81},expected(d));
});
// Important 3: 引いている最中、赤の中で「クリップがここまで伸びる／縮む」が見える。離す・Esc・断られた時に残らない。
/** 送りは非同期（Promise の後）なので、送っていない事は一巡待ってから確かめる。 */
const settle=()=>act(async()=>{await new Promise(resolve=>setTimeout(resolve,0));});
const previewOf=(h:ReturnType<typeof setup>)=>{const p=h.view.container.querySelector<HTMLElement>('.native-finish-gap-preview'),red=h.view.container.querySelector<HTMLElement>('.native-finish-gap-red');
 return {preview:p&&[p.style.left,p.style.width],red:red&&[red.style.left,red.style.width],dragging:!!h.view.container.querySelector('.native-finish-gap-handle.is-dragging')};};
it('shows how far the clip grows while dragging into the red, and clears it on release (review I-3)',async()=>{
 const h=setup(trimmed()),left=h.handle('空きの左の端');
 fireEvent.pointerDown(left,{button:0,pointerId:7,clientX:300});fireEvent.pointerMove(left,{pointerId:7,clientX:310});
 expect(previewOf(h)).toEqual({preview:[`${132+80*2}px`,'10px'],red:[`${132+85*2}px`,'10px'],dragging:true});
 fireEvent.pointerMove(left,{pointerId:7,clientX:290});   // 縮める: 赤がクリップの尻へ広がる
 expect(previewOf(h)).toEqual({preview:null,red:[`${132+75*2}px`,'30px'],dragging:true});
 fireEvent.pointerUp(left,{pointerId:7,clientX:290});
 expect(previewOf(h)).toEqual({preview:null,red:[`${132+80*2}px`,'20px'],dragging:false});
 await waitFor(()=>expect(h.onCommand).toHaveBeenCalledTimes(1));
});
it('drops the drag on Escape even when the focus is elsewhere, but not while composing (review minor)',async()=>{
 const h=setup(trimmed()),left=h.handle('空きの左の端');
 fireEvent.pointerDown(left,{button:0,pointerId:7,clientX:300});fireEvent.pointerMove(left,{pointerId:7,clientX:310});
 fireEvent.keyDown(document.body,{key:'Escape',isComposing:true});expect(previewOf(h).dragging).toBe(true);
 fireEvent.keyDown(document.body,{key:'Escape'});expect(previewOf(h)).toEqual({preview:null,red:[`${132+80*2}px`,'20px'],dragging:false});
 fireEvent.pointerUp(left,{pointerId:7,clientX:310});await settle();expect(h.onCommand).not.toHaveBeenCalled();
});
it('drops the drag when the window loses focus (review minor)',async()=>{
 const h=setup(trimmed()),left=h.handle('空きの左の端');
 fireEvent.pointerDown(left,{button:0,pointerId:7,clientX:300});fireEvent.pointerMove(left,{pointerId:7,clientX:310});
 expect(previewOf(h).dragging).toBe(true);act(()=>{window.dispatchEvent(new Event('blur'));});expect(previewOf(h).dragging).toBe(false);
 fireEvent.pointerUp(left,{pointerId:7,clientX:310});await settle();expect(h.onCommand).not.toHaveBeenCalled();
});
it('leaves no preview after a refused trim, and clears the notice on the next change of the document or the next operation (review I-3, minor)',async()=>{
 const d=trimmed(),h=setup(d,{onCommand:vi.fn(async()=>false)}),left=h.handle('空きの左の端');
 fireEvent.pointerDown(left,{button:0,pointerId:7,clientX:300});fireEvent.pointerMove(left,{pointerId:7,clientX:310});fireEvent.pointerUp(left,{pointerId:7,clientX:310});
 await waitFor(()=>expect(h.notice()).toContain('空きを直せませんでした'));
 expect(previewOf(h)).toEqual({preview:null,red:[`${132+80*2}px`,'20px'],dragging:false});
 const next={...d,revision:d.revision+1};h.refresh({document:next,bands:finishCutBands(next,'v'),onCommand:vi.fn(async()=>false)});
 expect(h.notice()).toBe('');
 fireEvent.keyDown(h.handle('空きの左の端'),{key:'ArrowRight'});
 await waitFor(()=>expect(h.notice()).not.toBe(''));
 fireEvent.pointerDown(h.handle('空きの左の端'),{button:0,pointerId:8,clientX:300});expect(h.notice()).toBe('');
 expect(h.view.queryByRole('alert')).toBeNull();
});
// 最終レビュー Important 1: 層の中に知らせの箱を出さない（クリップと端を覆わない）。ほかの知らせは、文書が変わっても層が消さない。層が消える時は自分の知らせだけ片付ける。
it('draws no notice box of its own, leaves notices of others alone, and takes its own notice away when it goes (final review I-1)',()=>{
 const d=lane([[30,350,90]],'take2',lane([[0,0,270]])),stale=finishCutBands(d,'v');
 const moved=applySequenceCommand(d,{type:'trim',clipId:'take-v0',edge:'end',frame:260});
 const h=setup(moved,{bands:stale});
 fireEvent.click(h.view.getByRole('button',{name:'詰める'}));
 expect(h.notice()).toBe('空きが変わりました。選び直してください');
 expect(h.view.container.querySelector('.native-finish-gap-layer [role=alert], .native-finish-gap-layer p')).toBeNull();
 h.view.unmount();expect(h.notice()).toBe('');
 cleanup();
 const other=setup(trimmed());other.setNotice('ほかの知らせ');
 const next={...trimmed(),revision:trimmed().revision+1};other.refresh({document:next,bands:finishCutBands(next,'v')});
 expect(other.notice()).toBe('ほかの知らせ');
});
it('gives each gap its own names when there are several (review minor)',()=>{
 const d=lane([[0,0,80],[90,90,80],[180,180,80]]),h=setup(applySequenceCommand(applySequenceCommand(d,{type:'trim',clipId:'take-v0',edge:'end',frame:70}),{type:'trim',clipId:'take-v1',edge:'end',frame:160}));
 const names=h.view.getAllByRole('slider').map(s=>s.getAttribute('aria-label'));
 expect(new Set(names).size).toBe(names.length);expect(names[0]).toMatch(/^空きの左の端（1 か所目の空き）$/);
});
// Task 11 の懸念: 再生中の描き直しのたびに、空きごとの端の範囲を計算し直さない。
it('does not recompute the edge ranges when it is redrawn with the same document and bands (task 11 concern)',()=>{
 const rows:[number,number,number][]=Array.from({length:31},(_,i)=>[i*9,i*9,6]);
 const d=lane(rows),bands=finishCutBands(d,'v');expect(bands.gaps).toHaveLength(30);
 const h=setup(d,{bands});rangeCalls.count=0;
 for(let frame=0;frame<60;frame++)h.refresh({toDisplay:at=>at+0*frame});
 console.info(`finishGapEdgeRange calls over 60 redraws of 30 gaps: ${rangeCalls.count}`);
 expect(rangeCalls.count).toBe(0);
});
// 最終レビュー Minor 2: 段 2 では詰めても残りの素材は出ない（差し込む赤は段 3）。入りきらない事だけを言う。
it('says the rest of the material does not fit the gap, not that closing shows it (final review minor 2)',()=>{
 const d=applySequenceCommand(trimmed(),{type:'move',clipIds:['take-v1'],deltaFrames:-5}),h=setup(d);
 const red=h.view.container.querySelector<HTMLElement>('.native-finish-gap-red')!;
 expect(red.textContent).toBe('ほか 5 コマの素材は、この空きに入りきりません');expect(red.title).toContain('ほか 5 コマの素材は、この空きに入りきりません');
 expect(h.view.container.textContent).not.toContain('詰めると出ます');
});
// 最終レビュー Minor 3: 灰色がボタンより狭い時は、ボタンをマウスの当たりから外す（右の赤の端・右のクリップを覆わない）。キーボードと読み上げでは届く。
it('keeps the close button off the pointer when the empty part is narrower than the button, still reachable by keyboard (final review minor 3)',async()=>{
 const d=lane([[30,350,90]],'take2',lane([[0,0,270]]));   // 灰色 300-320（20 コマ）
 const narrow=setup(d,{zoom:2}),button=narrow.view.getByRole('button',{name:'詰める'});   // 40px
 expect(button.classList.contains('is-keyboard-only')).toBe(true);expect(button.tabIndex).toBe(0);
 fireEvent.click(button);await waitFor(()=>expect(narrow.onCommand).toHaveBeenCalledTimes(1));
 cleanup();
 const wide=setup(d,{zoom:4});   // 80px
 expect(wide.view.getByRole('button',{name:'詰める'}).classList.contains('is-keyboard-only')).toBe(false);
 const css=readFileSync('src/app/native/native-restoration.css','utf8');
 expect(css).toMatch(/\.native-finish-gap-close\.is-keyboard-only \{[^}]*opacity:0;[^}]*pointer-events:none/);
 expect(css).toMatch(/\.native-finish-gap-close\.is-keyboard-only:focus-visible \{[^}]*opacity:1/);
});
