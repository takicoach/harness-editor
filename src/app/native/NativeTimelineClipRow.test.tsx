/** @vitest-environment jsdom */
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,render} from '@testing-library/react';
import type {ComponentProps} from 'react';
import {NativeTimeline} from './NativeTimeline';
import {NativeTimelineClipRow,clipRowRenders} from './NativeTimelineClipRow';
import {trackLayoutInstalled} from './trackPlacement';
import {applySequenceCommand} from '../../core/sequence/commands';
import {fixture as mediaFixture} from '../../core/sequence/fixtures';
import {ScenePlan} from '../../core/sequence/scenePlan';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';

beforeEach(()=>{
  vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
  vi.stubGlobal('ResizeObserver',class{observe(){} disconnect(){}});
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const telop=(id:string,start:number):SequenceDocument['clips'][number]=>({id,trackId:'v',name:`字幕${id}`,startFrame:start,durationFrames:100,clock:{offset:r(0),rate:r(1),duration:r(100)},content:{kind:'telop',data:{text:id}}});
function fixture():SequenceDocument{return {schemaVersion:2,id:'doc',name:'rows',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:3000,
  background:'#000',assets:[],transcripts:[],transitions:[],ducking:{enabled:false,strength:'mid'},tracks:[{id:'v',kind:'visual',name:'字幕',enabled:true}],
  clips:[telop('c1',0),telop('c2',200),telop('c3',400),telop('c4',600)]};}
type Props=ComponentProps<typeof NativeTimeline>;
function setup(){
  const props:Props={projectId:'p',document:fixture(),waveform:'standard',frame:0,selected:[],range:null,tool:'select',zoom:1,snap:false,
    onSelect:vi.fn(),onRange:vi.fn(),onSeek:vi.fn(),onDrop:vi.fn(),onCommand:vi.fn(async()=>true)};
  const ui=render(<NativeTimeline {...props}/>);
  return {ui,props,rows:()=>ui.container.querySelectorAll('[data-native-clip-id]').length};
}

// 第3弾: 文書が変わっても、触っていないクリップの行は描き直さない（rebuild と手元適用が同じオブジェクトを保つ前提）。
it('does not re-render untouched clip rows when a command removes another clip',()=>{
  const t=setup();expect(t.rows()).toBe(4);
  const before=clipRowRenders.count;
  const next=applySequenceCommand(t.props.document,{type:'delete',clipIds:['c2']});
  expect(next.clips.find(c=>c.id==='c1')).toBe(t.props.document.clips.find(c=>c.id==='c1'));
  t.ui.rerender(<NativeTimeline {...t.props} document={next}/>);
  expect(t.rows()).toBe(3);
  expect(clipRowRenders.count-before).toBe(0);
});
it('re-renders only the rows whose own state changed',()=>{
  const t=setup();const before=clipRowRenders.count;
  t.ui.rerender(<NativeTimeline {...t.props} selected={['c3']}/>);
  expect(clipRowRenders.count-before).toBe(1);
  expect(t.ui.container.querySelector('[data-native-clip-id="c3"]')?.getAttribute('aria-pressed')).toBe('true');
});

it('keeps caption rows mounted without re-rendering them when the viewport scrolls',()=>{
  let scheduled: FrameRequestCallback | undefined;
  vi.stubGlobal('requestAnimationFrame',(run:FrameRequestCallback)=>{scheduled=run;return 1;});
  const t=setup();
  const timeline=t.ui.container.querySelector<HTMLElement>('.native-timeline')!;
  const caption=t.ui.container.querySelector<HTMLElement>('[data-native-clip-id="c1"]')!;
  Object.defineProperties(timeline,{
    clientWidth:{value:500},
    clientHeight:{value:160},
  });
  const scrollTo=(left:number)=>act(()=>{
    timeline.scrollLeft=left;
    timeline.dispatchEvent(new Event('scroll'));
    scheduled?.(0);
  });
  scrollTo(100);
  caption.focus();
  const before=clipRowRenders.count;
  scrollTo(200);
  expect(clipRowRenders.count-before).toBe(0);
  expect(t.rows()).toBe(4);
  expect(document.activeElement).toBe(caption);
});

it('keeps an offscreen clip accessible and draws its visible label as it approaches',()=>{
  let scheduled: FrameRequestCallback | undefined;
  vi.stubGlobal('requestAnimationFrame',(run:FrameRequestCallback)=>{scheduled=run;return 1;});
  const t=setup();
  const timeline=t.ui.container.querySelector<HTMLElement>('.native-timeline')!;
  Object.defineProperties(timeline,{clientWidth:{value:390},clientHeight:{value:220}});
  const doc={...t.props.document,clips:[...t.props.document.clips,telop('far',2100)]};
  t.ui.rerender(<NativeTimeline {...t.props} document={doc}/>);
  const scrollTo=(left:number)=>act(()=>{
    timeline.scrollLeft=left;
    timeline.dispatchEvent(new Event('scroll'));
    scheduled?.(0);
  });
  scrollTo(0);
  const far=t.ui.getByRole('button',{name:'字幕far 2100〜2200フレーム'});
  expect(far.querySelector('.native-clip-name')).toBeNull();
  expect(far.querySelector('.native-trim-start')).not.toBeNull();
  scrollTo(2040);
  expect(t.ui.getByRole('button',{name:'字幕far 2100〜2200フレーム'})).toBe(far);
  expect(far.querySelector('.native-clip-name')?.textContent).toBe('字幕far');
});

it.skipIf(!trackLayoutInstalled)('labels a constant rate in track edit, keeps timing warnings and honors hiding clip names',()=>{
  const t=setup(),document=mediaFixture();
  const video=document.clips.find(clip=>clip.content.kind==='video')!;
  if(video.content.kind!=='video')throw new Error('Video fixture required');
  const content=video.content;
  const draw=(rate:typeof content.rate,options:{reverse?:true;ramp?:true;hide?:true;mode?:'finish';harness?:true}={})=>{
    const clip={...video,content:{...content,rate,direction:options.reverse?'reverse' as const:undefined,
      rateRamp:options.ramp?{start:r(1),end:r(2),lengthFrames:60,offsetFrames:0}:undefined}};
    t.ui.rerender(<NativeTimeline {...t.props} document={{...document,clips:[clip]}} mode={options.mode??'edit'}
      chrome={options.harness?'harness':'track'} beforeFirstPicture
      display={{names:!options.hide,thumbnails:false,waveforms:false,markers:false}}/>);
    return t.ui.container.querySelector(`[data-native-clip-id="${video.id}"] .native-clip-name`);
  };
  expect(draw(r(6,5))?.textContent).toContain('120%');
  expect(draw(r(2,2))?.textContent).not.toContain('%');
  // 等速でない値を 100% と出さない（速度の入力欄と同じ 8 桁。そこでも丸まる差は「≈」で等速と分ける）。
  const row=()=>t.ui.container.querySelector(`[data-native-clip-id="${video.id}"]`);
  expect(draw(r(100001,100000))?.querySelector('[data-native-clip-speed]')?.textContent).toBe('100.001%');
  expect(row()?.getAttribute('aria-label')).toContain('速度 100.001%');
  expect(draw(r(99999999,100000000))?.querySelector('[data-native-clip-speed]')?.textContent).toBe('99.999999%');
  expect(draw(r(1e12+1,1e12))?.querySelector('[data-native-clip-speed]')?.textContent).toBe('≈100%');
  expect(row()?.getAttribute('aria-label')).toContain('速度 ≈100%');
  expect(draw(r(6,5),{hide:true})?.textContent).toBe('120%');
  expect(draw(r(6,5),{reverse:true})?.textContent).toContain('逆再生');
  expect(draw(r(6,5),{ramp:true})?.textContent).toContain('途中の速度変更');
  expect(draw(r(6,5),{harness:true})?.textContent).not.toContain('%');
  expect(draw(r(6,5),{mode:'finish'})?.textContent).not.toContain('%');
});

it('keeps the same waveform canvas when an active drag moves an audio clip outside the viewport',()=>{
  const doc=mediaFixture(),clip=doc.clips.find(item=>item.content.kind==='audio')!;
  const mock=vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
  try {
    const props:ComponentProps<typeof NativeTimelineClipRow>={clip,projectId:'drag',plan:new ScenePlan(doc),pixels:1,
      start:clip.startFrame,duration:clip.durationFrames,sourceShift:0,dragging:false,settling:false,selected:true,trial:false,muted:false,
      blocked:false,trackVisible:true,labelInView:true,viewLeft:0,viewWidth:500,waveHeight:22,displayGain:1,labelWidth:80,settlingZ:5,
      handlers:{pointerDown:vi.fn(),trimKey:vi.fn(),select:vi.fn(),volumeDown:vi.fn()}};
    const view=render(<NativeTimelineClipRow {...props}/>);
    const canvas=view.getByRole('img',{name:/音声波形/});
    view.rerender(<NativeTimelineClipRow {...props} start={1000} dragging/>);
    expect(view.getByRole('img',{name:/音声波形/})).toBe(canvas);
    view.rerender(<NativeTimelineClipRow {...props} start={1000}/>);
    expect(view.queryByRole('img',{name:/音声波形/})).toBeNull();
  } finally { mock.mockRestore(); }
});
