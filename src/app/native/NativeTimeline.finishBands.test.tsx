/** @vitest-environment jsdom */
import {cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativeTimeline} from './NativeTimeline';
import {applySequenceCommand} from '../../core/sequence/commands';
import type {SequenceClip,SequenceDocument} from '../../core/sequence/model';
import {readFileSync} from 'node:fs';
import {rational as r} from '../../core/sequence/time';
import {GAP_CLOSE_HINT} from './finishGapPlans';
const {film,wave}=vi.hoisted(()=>({film:vi.fn(()=>[]),wave:vi.fn(()=>({samples:null,failed:false}))}));
vi.mock('../timeline/useFilmstrip',()=>({useFilmstrip:film,STRIP_THUMB_PX:80}));
vi.mock('../audio/useWaveformSamples',()=>({useWaveformSamples:wave}));
beforeEach(()=>{
 vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId:number;constructor(type:string,init:PointerEventInit){super(type,init);this.pointerId=init.pointerId??1;}});
 vi.stubGlobal('requestAnimationFrame',vi.fn(()=>1));vi.stubGlobal('cancelAnimationFrame',vi.fn());
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 HTMLElement.prototype.setPointerCapture=vi.fn();HTMLElement.prototype.releasePointerCapture=vi.fn();HTMLElement.prototype.hasPointerCapture=()=>false;
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});

const settings={gainDb:0,muted:false,fadeInFrames:0,fadeOutFrames:0};
/** 主トラック v-main（V1）に分割した映像と原音、上の段 v2（V2）に長い映像。v-main の 80-90 は選択ツールで端を引いた空き。 */
function finishDoc():SequenceDocument{
 const clock=(offset:number)=>({offset:r(offset),rate:r(1),duration:r(300)});
 const pair=(n:number,from:number,start:number,duration:number):SequenceClip[]=>[
  {id:`v${n}`,name:'映像',trackId:'v-main',startFrame:start,durationFrames:duration,linkGroupId:`l${n}`,continuationGroupId:'take-v',clock:clock(from),content:{kind:'video',assetId:'take',streamIndex:0,sourceIn:r(from,30),rate:r(1)}},
  {id:`a${n}`,name:'原音',trackId:'a-main',startFrame:start,durationFrames:duration,linkGroupId:`l${n}`,continuationGroupId:'take-a',clock:clock(from),content:{kind:'audio',assetId:'take',streamIndex:1,sourceIn:r(from,30),rate:r(1),role:'speech',loop:false,settings}}];
 const d:SequenceDocument={schemaVersion:2,id:'finish-bands',name:'帯',revision:4,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:300,background:'#000',
  assets:[{id:'take',kind:'media',name:'take',file:'take.mp4',fingerprint:'t',streams:[{index:0,kind:'video',codec:'h264',duration:r(10),frameRate:r(30),width:320,height:180},{index:1,kind:'audio',codec:'aac',duration:r(10),sampleRate:48000,channels:2}]}],
  tracks:[{id:'v-main',kind:'visual',name:'メイン',enabled:true},{id:'v2',kind:'visual',name:'上',enabled:true},{id:'a-main',kind:'audio',name:'原音',enabled:true}],
  clips:[...pair(0,0,0,90),...pair(1,90,90,210),
   {id:'over',name:'上',trackId:'v2',startFrame:0,durationFrames:300,clock:clock(0),content:{kind:'video',assetId:'take',streamIndex:0,sourceIn:r(0),rate:r(1)}}],
  transcripts:[],transitions:[],ducking:{enabled:false,strength:'mid'}};
 return applySequenceCommand(d,{type:'trim',clipId:'v0',edge:'end',frame:80});
}
const withoutOver=(d:SequenceDocument):SequenceDocument=>({...d,clips:d.clips.filter(c=>c.id!=='over')});
function renderFinish(document:SequenceDocument,extra:Record<string,unknown>={}){
 const onCommand=vi.fn(async()=>true),onCutCommand=vi.fn(async()=>true);
 const props={projectId:'p',sessionId:'s',document,waveform:'standard' as const,frame:0,selected:[],range:null,tool:'select' as const,zoom:2,snap:false,mode:'finish',
  activeCutId:null,onSelect:vi.fn(),onRange:vi.fn(),onSeek:vi.fn(),onDrop:vi.fn(),onCommand,onCutCommand,onSelectCut:vi.fn(),...extra};
 const ui=render(<NativeTimeline {...props}/>);
 return {ui,onCommand,onCutCommand,props};
}

it('puts the finish band on the main track, not the top video track, and names it (§3.4)',()=>{
 const {ui,onCommand,onCutCommand}=renderFinish(finishDoc());
 const main=ui.container.querySelector('[data-native-track="v-main"]')!,upper=ui.container.querySelector('[data-native-track="v2"]')!;
 expect(main.classList.contains('native-track-with-cuts')).toBe(true);expect(upper.classList.contains('native-track-with-cuts')).toBe(false);
 expect(main.querySelector('.native-finish-band-track')?.textContent).toBe('帯: V1');
 expect(onCommand).not.toHaveBeenCalled();expect(onCutCommand).not.toHaveBeenCalled();   // 開いただけでは何も送らない
});
it('draws no red band for a standalone closed-gap trace (§4.3)',()=>{
 const d=finishDoc();d.clips=d.clips.filter(c=>c.id!=='over');   // 上の段が掛かると詰めた記録に片が入り、跡にならない
 const closed=applySequenceCommand(d,{type:'ripple-delete',startFrame:80,endFrame:90});
 expect(closed.cutArchive!.entries[0]!.clips).toEqual([]);
 const {ui}=renderFinish(closed);expect(ui.container.querySelector('.tl-cut')).toBeNull();
});
it('hides the band-track tag while the track tools show, so the 3-column header never wraps',()=>{
 // jsdom は CSS を読まないので、効く規則を文面で固定する（実画面の数値は Task 8 修正レポートの実測）。
 const css=readFileSync('src/app/native/native-restoration.css','utf8');
 expect(css).toMatch(/\.native-track:hover \.native-finish-band-track,\s*\.native-track:focus-within \.native-finish-band-track\s*\{display:none\}/);
});
it('draws the red inside the gap on the band row and sends a plain trim through the cut command (§4.2)',async()=>{
 // 上の段 over は同じ素材の 80-90 を使っているので、v-main の空きに戻せる素材が無い（§3.3 の差し引き）。赤を出すために外す。
 const d=withoutOver(finishDoc()),{ui,onCutCommand,onCommand}=renderFinish(d);
 const main=ui.container.querySelector('[data-native-track="v-main"]')!;
 expect(main.querySelectorAll('.native-finish-gap-red')).toHaveLength(1);
 fireEvent.keyDown(ui.getByRole('slider',{name:'空きの左の端'}),{key:'ArrowRight'});
 await waitFor(()=>expect(onCutCommand).toHaveBeenCalledWith({type:'trim',clipId:'v0',edge:'end',frame:81},{documentId:d.id,revision:d.revision}));
 expect(onCommand).not.toHaveBeenCalled();
});
it('shows the reasons for cuts that cannot be shown in one line (§4.1)',()=>{
 const d=finishDoc();for(const c of d.clips)delete c.linkGroupId;
 const {ui}=renderFinish(d);
 expect(ui.getByRole('note').textContent).toContain('赤く出せない切り口が 1 か所あります（リンクなしの映像 1）');
 expect(ui.container.querySelector('.native-finish-gap-red')).toBeNull();
});
it('does not draw the gap layer outside the finish tab, and cannot be pulled while reviewing the cut-inclusive playback',()=>{
 const edit=renderFinish(finishDoc(),{mode:'edit'});expect(edit.ui.container.querySelector('.native-finish-gap-layer')).toBeNull();edit.ui.unmount();
 const review=renderFinish(withoutOver(finishDoc()),{onDisplaySeek:vi.fn()});
 expect(review.ui.getByRole('slider',{name:'空きの左の端'}).tabIndex).toBe(-1);
});
// 最終レビュー Important 1: 空きの層が断った時の知らせは、層の中の箱ではなく、タイムラインの画面に固定された知らせ（横に送っても見え、押しても素通り）に出す。
it('shows a refusal of the gap layer in the fixed timeline notice, not as a box inside the layer (final review I-1)',()=>{
 const d=withoutOver(finishDoc());
 for(const c of d.clips)if(c.id==='v1'||c.id==='a1')c.startFrame+=30;   // 空き 80-120: 赤 80-90・灰色 90-120
 d.sequenceEndFrame=330;d.tracks.push({id:'bgm',kind:'audio',name:'BGM',enabled:true});
 d.assets.push({id:'song',kind:'media',name:'song',file:'song.mp3',fingerprint:'s',streams:[{index:0,kind:'audio',codec:'mp3',duration:r(20),sampleRate:48000,channels:2}]});
 d.clips.push({id:'song',name:'曲',trackId:'bgm',startFrame:0,durationFrames:330,clock:{offset:r(0),rate:r(1),duration:r(600)},content:{kind:'audio',assetId:'song',streamIndex:0,sourceIn:r(0),rate:r(1),role:'music',loop:false,settings}});
 const {ui,onCutCommand}=renderFinish(d);
 fireEvent.click(ui.getByRole('button',{name:'詰める'}));
 const fixed=ui.container.querySelector<HTMLElement>('.native-timeline > [role=status]')!;
 expect(fixed.textContent).toContain(GAP_CLOSE_HINT);expect(fixed.style.position).toBe('sticky');expect(fixed.style.pointerEvents).toBe('none');
 // 段の名前の列（sticky）の下に文の頭が隠れないよう、仕上げタブでは段の名前の右から出す（追加の編集配置の知らせと同じ置き方）
 expect(fixed.querySelector<HTMLElement>(':scope > span')!.style.marginLeft).toBe('132px');
 expect(ui.container.querySelector('.native-finish-gap-layer [role=alert], .native-finish-gap-layer p')).toBeNull();
 expect(onCutCommand).not.toHaveBeenCalled();
 // 次の操作（空きの端の矢印）で消える
 fireEvent.keyDown(ui.getByRole('slider',{name:'空きの左の端'}),{key:'ArrowRight'});
 expect(fixed.textContent).toBe('');
});
// 最終レビュー Minor 4: 案内の行は 1 行（あふれは省略）で、横に送っても段の名前の右に見える。行の高さ（34px）は変えない。
it('keeps the notice line on one line, beside the label even when scrolled sideways (final review minor 4)',()=>{
 const d=finishDoc();for(const c of d.clips)delete c.linkGroupId;
 const {ui}=renderFinish(d),text=ui.getByRole('note').querySelector<HTMLElement>(':scope > span')!;
 expect(text.style.left).toBe('138px');expect(text.getAttribute('title')).toBe(text.textContent);
 const css=readFileSync('src/app/native/native-restoration.css','utf8');
 expect(css).toMatch(/\.native-finish-band-notice>span \{[^}]*position:sticky;[^}]*overflow:hidden;[^}]*text-overflow:ellipsis;[^}]*white-space:nowrap/);
 expect(css).not.toMatch(/\.native-finish-band-notice \{[^}]*padding-left/);
});
