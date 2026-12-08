/** @vitest-environment jsdom */
import {cleanup,render} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativeTimeline} from './NativeTimeline';
import {applySequenceCommand} from '../../core/sequence/commands';
import type {SequenceClip,SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';
import {readFileSync} from 'node:fs';
const {film,wave}=vi.hoisted(()=>({film:vi.fn(()=>[]),wave:vi.fn(()=>({samples:null,failed:false}))}));
vi.mock('../timeline/useFilmstrip',()=>({useFilmstrip:film,STRIP_THUMB_PX:80,MAX_THUMBS:0}));
vi.mock('../audio/useWaveformSamples',()=>({useWaveformSamples:wave}));
beforeEach(()=>{
 vi.stubGlobal('PointerEvent',class extends MouseEvent{pointerId:number;constructor(type:string,init:PointerEventInit){super(type,init);this.pointerId=init.pointerId??1;}});
 vi.stubGlobal('requestAnimationFrame',vi.fn(()=>1));vi.stubGlobal('cancelAnimationFrame',vi.fn());
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 HTMLElement.prototype.setPointerCapture=vi.fn();HTMLElement.prototype.releasePointerCapture=vi.fn();HTMLElement.prototype.hasPointerCapture=()=>false;
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
 // 候補は見えている幅の中だけ描く。jsdom の幅 0 のままだと 1 つも描かれないので、マウント時の測定に幅を渡す。
 vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(4000);
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});

const settings={gainDb:0,muted:false,fadeInFrames:0,fadeOutFrames:0};
/** 映像と原音 300 コマ。30-60 を詰めてカット済み（仕上げでは赤い帯として 30 コマ分が差し込まれて見える）。 */
function cutDoc():SequenceDocument{
 const clock={offset:r(0),rate:r(1),duration:r(300)};
 const clips:SequenceClip[]=[
  {id:'v',name:'映像',trackId:'v-main',startFrame:0,durationFrames:300,linkGroupId:'l',clock,content:{kind:'video',assetId:'take',streamIndex:0,sourceIn:r(0),rate:r(1)}},
  {id:'a',name:'原音',trackId:'a-main',startFrame:0,durationFrames:300,linkGroupId:'l',clock,content:{kind:'audio',assetId:'take',streamIndex:1,sourceIn:r(0),rate:r(1),role:'speech',loop:false,settings}}];
 const d:SequenceDocument={schemaVersion:2,id:'silence-finish',name:'無音',revision:1,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:300,background:'#000',
  assets:[{id:'take',kind:'media',name:'take',file:'take.mp4',fingerprint:'t',streams:[{index:0,kind:'video',codec:'h264',duration:r(10),frameRate:r(30),width:320,height:180},{index:1,kind:'audio',codec:'aac',duration:r(10),sampleRate:48000,channels:2}]}],
  tracks:[{id:'v-main',kind:'visual',name:'メイン',enabled:true},{id:'a-main',kind:'audio',name:'原音',enabled:true}],
  clips,transcripts:[],transitions:[],ducking:{enabled:false,strength:'mid'}};
 return applySequenceCommand(d,{type:'ripple-delete',startFrame:30,endFrame:60});
}
function draw(mode:'edit'|'finish',frame:number,silenceCandidates=[{startFrame:100,endFrame:130}]){
 const props={projectId:'p',sessionId:'s',document:cutDoc(),waveform:'standard' as const,frame,selected:[],range:null,tool:'select' as const,zoom:2,snap:false,mode,
  activeCutId:null,onSelect:vi.fn(),onRange:vi.fn(),onSeek:vi.fn(),onDrop:vi.fn(),onCommand:vi.fn(async()=>true),onCutCommand:vi.fn(async()=>true),onSelectCut:vi.fn(),
  silenceCandidates};
 const ui=render(<NativeTimeline {...props}/>);
 const left=(selector:string)=>{const element=ui.container.querySelector<HTMLElement>(selector);expect(element,selector).not.toBeNull();return Number.parseFloat(element!.style.left);};
 const candidates=ui.container.querySelectorAll<HTMLElement>('[data-native-track="a-main"] .native-silence-candidate');
 return {ui,left,candidates};
}

it('draws a silence candidate at the finish display position, after the red band of an earlier cut',()=>{
 const finish=draw('finish',100);
 expect(finish.ui.container.querySelector('.tl-cut')).not.toBeNull();   // 前提: 先のカットが仕上げで帯として見えている
 expect(finish.candidates).toHaveLength(1);
 // 再生位置（生の 100 コマ → 表示の 130 コマ）と同じ横位置に候補の頭が来る。生のコマのまま描くと 30 コマ分左へずれる。
 const finishHead=finish.left('.native-playhead');
 expect(finish.left('[data-native-track="a-main"] .native-silence-candidate')).toBeCloseTo(finishHead,3);
 cleanup();
 const edit=draw('edit',100);
 expect(edit.left('[data-native-track="a-main"] .native-silence-candidate')).toBeCloseTo(edit.left('.native-playhead'),3);
 expect(finishHead).toBeGreaterThan(edit.left('.native-playhead'));   // 帯の 30 コマ分だけ右
});

/** 生のコマ at を仕上げの表示に置いた時の横位置（再生位置の線で測る）。 */
function headAt(at:number){const view=draw('finish',at,[]);const x=view.left('.native-playhead');cleanup();return x;}
const box=(element:HTMLElement)=>({left:Number.parseFloat(element.style.left),width:Number.parseFloat(element.style.width)});

it('splits a candidate that crosses an earlier cut into two pieces on either side of the red band',()=>{
 const at20=headAt(20),at30=headAt(30),at31=headAt(31),pixels=at31-at30;
 const view=draw('finish',0,[{startFrame:20,endFrame:40}]);
 const pieces=[...view.candidates].map(box);
 expect(pieces).toHaveLength(2);
 expect(pieces[0]!.left).toBeCloseTo(at20,3);expect(pieces[0]!.width).toBeCloseTo(10*pixels,3);   // 帯の手前の 20-30
 expect(pieces[1]!.left).toBeCloseTo(at30,3);expect(pieces[1]!.width).toBeCloseTo(10*pixels,3);   // 帯の後ろ（生の 30 ＝ 表示の 60）から 30-40
 expect(pieces[1]!.left-(pieces[0]!.left+pieces[0]!.width)).toBeCloseTo(30*pixels,3);              // 間に帯の 30 コマ
});
it('keeps a candidate that runs past the end of the sequence attached to the end, without a gap or overlap',()=>{
 const at250=headAt(250),at251=headAt(251),pixels=at251-at250;
 const view=draw('finish',0,[{startFrame:250,endFrame:290}]);   // 詰めた後の終わりは 270
 const pieces=[...view.candidates].map(box).sort((a,b)=>a.left-b.left);
 expect(pieces.length).toBeGreaterThan(0);
 expect(pieces[0]!.left).toBeCloseTo(at250,3);
 for(let i=1;i<pieces.length;i++)expect(pieces[i]!.left).toBeCloseTo(pieces[i-1]!.left+pieces[i-1]!.width,3);
 expect(pieces.reduce((sum,p)=>sum+p.width,0)).toBeCloseTo(40*pixels,3);
});
it('draws the candidate and the archived-audio frames with solid lines, never dashed or dotted (owner rule)',()=>{
 const rule=(file:string,selector:string)=>{const css=readFileSync(new URL(file,import.meta.url),'utf8'),at=css.indexOf(selector+'{')>=0?css.indexOf(selector+'{'):css.indexOf(selector+' {');expect(at,selector).toBeGreaterThanOrEqual(0);return css.slice(at,css.indexOf('}',at));};
 for(const [file,selector] of [['./native-silence-cut.css','.native-silence-candidate'],['./native.css','.native-archived-audio']] as const)expect(rule(file,selector)).not.toMatch(/dashed|dotted/);
});
