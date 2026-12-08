/** @vitest-environment jsdom */
// Canvas text measurement is unavailable in this scoped jsdom harness, including module initialization.
vi.hoisted(()=>{HTMLCanvasElement.prototype.getContext=()=>null;});
// src/app/native/NativeTimeline.trackLayout.test.tsx
import { NO_TARGET_OVERRIDES } from './editing/trackTargets';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import type {ComponentProps} from 'react';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {NativeTimeline} from './NativeTimeline';
import {applySequenceCommand,type SequenceCommand} from '../../core/sequence/commands';
import type {SequenceDocument} from '../../core/sequence/model';
import {labDocument,layout} from './editing/__fixtures__/lab';
import {NO_MARKS,markIn,markOut,markedRange} from './trackEditing/inOut';
import {timelineMetrics} from './timelineLayout';
import {planLift} from './trackEditing/rangeOps';
import {ROLL_LIMIT_NOTICE} from './trackEditing/rollOps';

beforeEach(()=>{
  vi.stubGlobal('ResizeObserver',class{observe(){} disconnect(){}});
  vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId:number;constructor(type:string,init:PointerEventInit={}){super(type,init);this.pointerId=init.pointerId??1;}});
  HTMLElement.prototype.setPointerCapture=vi.fn();HTMLElement.prototype.releasePointerCapture=vi.fn();
  HTMLElement.prototype.hasPointerCapture=()=>true;
  Object.defineProperty(document,'elementFromPoint',{configurable:true,value:()=>null});
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});

const split600=()=>applySequenceCommand(labDocument(),{type:'split',clipIds:['a-v'],frame:600});
const lifted=():SequenceDocument=>{const plan=planLift(labDocument(),markedRange(markOut(markIn(NO_MARKS,60),150),2400),new Set(['v1','a1']),NO_TARGET_OVERRIDES);if(!plan||'notice' in plan)throw new Error('リフトを組めない');return applySequenceCommand(labDocument(),plan.command);};
type Props=ComponentProps<typeof NativeTimeline>;
function setup(extra:Partial<Props>={}){
  const props:Props={projectId:'p',document:split600(),waveform:'standard',frame:0,selected:[],range:null,tool:'select',zoom:1,snap:false,
    onSelect:vi.fn(),onRange:vi.fn(),onSeek:vi.fn(),onDrop:vi.fn(),onCommand:vi.fn(async()=>true),...extra};
  const ui=render(<NativeTimeline {...props}/>),scroller=ui.getByLabelText('タイムライン');
  Object.defineProperties(scroller,{clientWidth:{configurable:true,value:1000},clientHeight:{configurable:true,value:300},scrollWidth:{configurable:true,value:4000}});
  scroller.getBoundingClientRect=()=>({left:0,right:1000,top:0,bottom:300,width:1000,height:300,x:0,y:0,toJSON(){}});
  const pick=(selector:string)=>{const node=ui.container.querySelector(selector);if(!node)throw new Error(`${selector} が無い`);return node;};
  return {ui,props,pick};
}
/** この試験は chrome を渡さない（Harness の見出し）。押す位置の計算だけ配置の計算を読む（答えの '192px' などは直書きのまま。計画書 D12）。 */
const HARNESS_LABEL=timelineMetrics('harness').labelWidth;
const down=(node:Element,x:number)=>fireEvent.pointerDown(node,{button:0,buttons:1,pointerId:1,clientX:x,clientY:60});
const move=(x:number)=>fireEvent.pointerMove(window,{buttons:1,pointerId:1,clientX:x,clientY:60});
const up=(x:number)=>fireEvent.pointerUp(window,{button:0,pointerId:1,clientX:x,clientY:60});
/** onCommand に渡った最初の命令を文書へ当てる（命令の形ではなく編集後の並びで判定する）。 */
const applied=(props:Props)=>applySequenceCommand(props.document,vi.mocked(props.onCommand).mock.calls[0]![0] as SequenceCommand);

it('Harness の見出し（132px）: イン〜アウトの帯を印の位置に描く（zoom 1 = 1 コマ 1px）',()=>{
  const t=setup({inOut:{startFrame:60,endFrame:151}});
  const band=t.pick('.native-inout') as HTMLElement;
  expect(band.dataset.nativeInoutStart).toBe('60');expect(band.dataset.nativeInoutEnd).toBe('151');
  expect(band.style.left).toBe('192px');expect(band.style.width).toBe('91px');
});
it('イン〜アウトの帯は再生ヘッドより下に描く（イン点に再生ヘッドがあっても帯の縁が線を覆わない）',()=>{
  const css=readFileSync(resolve(__dirname,'native.css'),'utf8');
  const z=(selector:string)=>Number(new RegExp(`^\\${selector} \\{[^}]*z-index:(\\d+)`,'m').exec(css)?.[1]);
  expect(z('.native-playhead')).toBe(4);expect(z('.native-inout')).toBeLessThan(z('.native-playhead'));
});
it('印が無ければ帯を描かない',()=>{expect(setup().ui.container.querySelector('.native-inout')).toBeNull();});
it('Track 配置（selectGaps）: 隙間を押すと隙間を選び、再生位置は動かさない',()=>{
  const t=setup({document:lifted(),selectGaps:true});
  down(t.pick('[data-native-track="v1"]'),HARNESS_LABEL+100);
  expect(t.props.onRange).toHaveBeenCalledWith({startFrame:60,endFrame:151,trackId:'v1',gap:true});
  expect(t.props.onSeek).not.toHaveBeenCalled();
});
it('ロック中の段の隙間は選べない（選べると ⌫ でほかの段だけが詰まる）。再生位置も動かさない。鍵が無ければ選べる',()=>{
  const label=timelineMetrics('track').labelWidth;
  const t=setup({document:lifted(),selectGaps:true,chrome:'track',locked:new Set(['v1'])});
  down(t.pick('[data-native-track="v1"]'),label+100);
  expect(t.props.onRange).not.toHaveBeenCalled();expect(t.props.onSeek).not.toHaveBeenCalled();
  cleanup();const open=setup({document:lifted(),selectGaps:true,chrome:'track',locked:new Set(['a1'])});
  down(open.pick('[data-native-track="v1"]'),label+100);
  expect(open.props.onRange).toHaveBeenCalledWith(expect.objectContaining({trackId:'v1',gap:true}));
});
it('selectGaps が無ければ隙間を押しても従来どおり再生位置を動かす',()=>{
  const t=setup({document:lifted()});
  down(t.pick('[data-native-track="v1"]'),HARNESS_LABEL+100);
  expect(t.props.onRange).not.toHaveBeenCalledWith(expect.objectContaining({gap:true}));
  expect(t.props.onSeek).toHaveBeenCalled();
});
it('隙間の選択には「カット」ボタンを出さない（なぞった範囲には出す）',()=>{
  expect(setup({document:lifted(),range:{startFrame:60,endFrame:151,trackId:'v1',gap:true}}).ui.queryByRole('button',{name:/カット/})).toBeNull();
  cleanup();
  expect(setup({document:lifted(),range:{startFrame:60,endFrame:151,trackId:'v1'}}).ui.queryByRole('button',{name:/カット/})).not.toBeNull();
});
it('詰めて調整: 600 の右端を 30 コマ縮めると後ろが詰まる（映像と音声）',async()=>{
  const t=setup({tool:'ripple',ripple:true});
  down(t.pick('[data-native-clip-id="a-v"] .native-trim-end'),732);move(702);await act(async()=>up(702));
  const after=applied(t.props),expected=[[0,570,0],[570,1170,600],[1170,2370,0]];
  expect(layout(after,'v1')).toEqual(expected);expect(layout(after,'a1')).toEqual(expected);
});
/** clipA の素材を 600 コマ（20 秒）に縮め、主トラックの他の印（hold / silence）を付けて [0,570) にした文書。素材の終わりまであと 30 コマ。 */
const heldNearEnd=():SequenceDocument=>{
  const doc=structuredClone(labDocument());
  for(const stream of doc.assets.find(a=>a.id==='clipA')!.streams)stream.duration={num:20,den:1};
  for(const c of doc.clips)if(c.content.kind==='video')c.content.endBehavior='hold';else if(c.content.kind==='audio')c.content.endBehavior='silence';
  doc.clips=doc.clips.filter(c=>c.id.startsWith('a-'));doc.sequenceEndFrame=600;
  for(const c of doc.clips)c.durationFrames=570;
  return doc;
};
it('詰めて調整: stopAtMediaEnd（Track 配置の編集タブ）では、素材の終わりより先へ引いても素材の終わり（600）で止まる',async()=>{
  const t=setup({tool:'ripple',ripple:true,stopAtMediaEnd:true,document:heldNearEnd()});
  down(t.pick('[data-native-clip-id="a-v"] .native-trim-end'),702);move(762);await act(async()=>up(762));
  expect(layout(applied(t.props),'v1')).toEqual([[0,600,0]]);
});
it('詰めて調整: Harness 配置（stopAtMediaEnd 無し）は今までどおり素材の終わりを越えて延ばせる（最後の絵を止める）',async()=>{
  const t=setup({tool:'ripple',ripple:true,document:heldNearEnd()});
  down(t.pick('[data-native-clip-id="a-v"] .native-trim-end'),702);move(762);await act(async()=>up(762));
  expect(layout(applied(t.props),'v1')).toEqual([[0,630,0]]);
});
it('選択工具の端のドラッグ: stopAtMediaEnd（Track 配置の編集タブ）では素材の終わり（600）で止まる。Harness 配置は今までどおり越えて延びる（630）',async()=>{
  for(const [extra,expected] of [[{stopAtMediaEnd:true},600],[{},630]] as const){
    const t=setup({tool:'select',ripple:false,document:heldNearEnd(),...extra});
    down(t.pick('[data-native-clip-id="a-v"] .native-trim-end'),702);move(762);await act(async()=>up(762));
    expect(layout(applied(t.props),'v1')).toEqual([[0,expected,0]]);
    cleanup();
  }
});
it('端のボタンの → キー: stopAtMediaEnd では素材の終わりで止まって何も送らない（選択・詰めて調整・つなぎ目を動かす）。Harness 配置は延ばす',()=>{
  const atEnd=():SequenceDocument=>{const doc=heldNearEnd();for(const c of doc.clips)c.durationFrames=600;doc.sequenceEndFrame=600;return doc;};
  for(const tool of ['select','ripple','roll'] as const){
    const t=setup({tool,ripple:false,document:atEnd(),stopAtMediaEnd:true});
    fireEvent.keyDown(t.pick('[data-native-clip-id="a-v"] .native-trim-end'),{key:'ArrowRight'});
    expect(t.props.onCommand).not.toHaveBeenCalled();
    cleanup();
  }
  const t=setup({tool:'roll',ripple:false,document:atEnd()});
  fireEvent.keyDown(t.pick('[data-native-clip-id="a-v"] .native-trim-end'),{key:'ArrowRight'});
  expect(layout(applied(t.props),'v1')).toEqual([[0,601,0]]);
});
it('詰めて調整・つなぎ目を動かす でクリップの中を押してドラッグしても動かさず、選ぶだけ',async()=>{
  for(const tool of ['ripple','roll'] as const){
    const t=setup({tool});
    down(t.pick('[data-native-clip-id="a-v"]'),300);move(350);await act(async()=>up(350));
    expect(t.props.onSelect).toHaveBeenCalledWith(['a-v']);expect(t.props.onCommand).not.toHaveBeenCalled();
    cleanup();
  }
});
it('つなぎ目を動かす: 600 のつなぎ目を 630 へ動かすと尺は変わらない（映像と音声）',async()=>{
  const t=setup({tool:'roll',ripple:false});
  down(t.pick('[data-native-clip-id="a-v"] .native-trim-end'),732);move(762);await act(async()=>up(762));
  const after=applied(t.props),expected=[[0,630,0],[630,1200,630],[1200,2400,0]];
  expect(layout(after,'v1')).toEqual(expected);expect(layout(after,'a1')).toEqual(expected);
  expect(after.sequenceEndFrame).toBe(2400);
});
it('つなぎ目を動かす: 隣のクリップを越える位置で離すと、命令は送らず理由を画面に出す',async()=>{
  const t=setup({tool:'roll',ripple:false});
  down(t.pick('[data-native-clip-id="a-v"] .native-trim-end'),732);move(1332);await act(async()=>up(1332));
  expect(t.props.onCommand).not.toHaveBeenCalled();
  expect(t.ui.getByText(ROLL_LIMIT_NOTICE)).toBeTruthy();
});
it('つなぎ目を動かす でつかんだまま選択工具へ移ると（タブはそのまま）、離しても確定しない',async()=>{
  const t=setup({tool:'roll',ripple:false,mode:'edit'});
  down(t.pick('[data-native-clip-id="a-v"] .native-trim-end'),732);move(762);
  t.ui.rerender(<NativeTimeline {...t.props} tool="select"/>);
  await act(async()=>up(762));
  expect(t.props.onCommand).not.toHaveBeenCalled();
});
it('つなぎ目を動かす でつかんだまま仕上げタブへ移ると（工具はそのまま）、離しても確定しない',async()=>{
  const t=setup({tool:'roll',ripple:false,mode:'edit'});
  down(t.pick('[data-native-clip-id="a-v"] .native-trim-end'),732);move(762);
  t.ui.rerender(<NativeTimeline {...t.props} mode="finish"/>);
  await act(async()=>up(762));
  expect(t.props.onCommand).not.toHaveBeenCalled();
});
it('試し差し替え中（editLocked）は つなぎ目を動かす で端をつかめず、知らせるだけ',async()=>{
  const onEditLocked=vi.fn(),t=setup({tool:'roll',ripple:false,editLocked:true,onEditLocked});
  down(t.pick('[data-native-clip-id="a-v"] .native-trim-end'),732);move(762);await act(async()=>up(762));
  expect(onEditLocked).toHaveBeenCalled();expect(t.props.onCommand).not.toHaveBeenCalled();
});
it('詰めて調整を使えない時（rippleUnavailable）は端をつかませず、理由を出す（ふつうのトリムに落とさない）',async()=>{
  const reason='無音の確認中は詰めて調整を使えません',t=setup({tool:'ripple',ripple:false,rippleUnavailable:reason});
  down(t.pick('[data-native-clip-id="a-v"] .native-trim-end'),732);move(702);await act(async()=>up(702));
  expect(t.props.onCommand).not.toHaveBeenCalled();expect(t.ui.getByText(reason)).toBeTruthy();
  fireEvent.keyDown(t.pick('[data-native-clip-id="a-v"] .native-trim-end'),{key:'ArrowLeft'});
  expect(t.props.onCommand).not.toHaveBeenCalled();
});
it('rippleUnavailable は詰めて調整の工具の時だけ効く（選択工具の端はふつうに動く）',async()=>{
  const t=setup({tool:'select',ripple:false,rippleUnavailable:'無音の確認中は詰めて調整を使えません'});
  down(t.pick('[data-native-clip-id="a-v"] .native-trim-end'),732);move(702);await act(async()=>up(702));
  expect(t.props.onCommand).toHaveBeenCalledTimes(1);
});
