/** @vitest-environment jsdom */
import {useRef,useState} from 'react';
import {act,cleanup,render} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {isTimelineToolZoomScroll,useNativeTimelineViewport,type NativeTimelineViewport} from './useNativeTimelineViewport';
import {nativeFitZoom} from './nativeFitZoom';
import {startZoomStretch,stretchZoom,zoomStretchScrollLeft,type ZoomStretch} from '../timeline/timelineScroll';

const WIDTH=1000,TOTAL=868,TAIL=300;
interface Probe {element:HTMLDivElement|null;zoom:number;scrollLeft:number;setZoom?:(zoom:number)=>void;viewport?:NativeTimelineViewport}
function Host({gutter,probe,initialZoom,frame=0}:{gutter:number;probe:Probe;initialZoom:number;frame?:number}) {
  const scroller=useRef<HTMLDivElement>(null),[zoom,setZoom]=useState(initialZoom);
  probe.zoom=zoom;probe.setZoom=setZoom;
  probe.viewport=useNativeTimelineViewport({scroller,zoom,frame,playing:false,busy:false,projectId:'p',documentId:'d',totalFrames:TOTAL,gutter,
    onZoomChange:setZoom,dragging:false,hoverEdgeScroll:false,pointer:()=>null,onDragScroll(){},cancel(){}});
  return <div ref={element=>{
    (scroller as {current:HTMLDivElement|null}).current=element;
    if(element&&probe.element!==element){
      probe.element=element;
      Object.defineProperty(element,'clientWidth',{configurable:true,get:()=>WIDTH});
      Object.defineProperty(element,'scrollWidth',{configurable:true,get:()=>gutterNow.value+(TOTAL+TAIL)*probe.zoom});
      Object.defineProperty(element,'scrollLeft',{configurable:true,get:()=>probe.scrollLeft,set:v=>{probe.scrollLeft=v;}});
    }
  }}/>;
}
const gutterNow={value:0};
beforeEach(()=>{vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});vi.stubGlobal('requestAnimationFrame',vi.fn(()=>1));vi.stubGlobal('cancelAnimationFrame',vi.fn());});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

it('recognizes only the pending scroll notification at the zoom tool position',()=>{
  const probe:Probe={element:null,zoom:0,scrollLeft:0};
  gutterNow.value=204;
  render(<Host gutter={204} probe={probe} initialZoom={2}/>);
  const scroller=probe.element!;
  const pending: boolean[]=[];
  const classify=(event:Event)=>pending.push(isTimelineToolZoomScroll(event));
  scroller.addEventListener('scroll',classify,true);
  act(()=>probe.viewport!.zoomAt(3,400,400));
  expect(probe.scrollLeft).toBeGreaterThan(0);
  scroller.dispatchEvent(new Event('scroll'));
  scroller.dispatchEvent(new Event('scroll'));
  act(()=>probe.viewport!.zoomAt(4,400,400));
  scroller.scrollTop=20;
  scroller.dispatchEvent(new Event('scroll'));
  expect(pending).toEqual([true,false,false]);
});

it('keeps the left-edge frame when a layout switch (gutter change) lifts the zoom to the new floor',()=>{
  const probe:Probe={element:null,zoom:0,scrollLeft:0},track=204,harness=132;
  const trackFloor=nativeFitZoom(TOTAL,WIDTH,track)!,harnessFloor=nativeFitZoom(TOTAL,WIDTH,harness)!;
  expect(harnessFloor).toBeGreaterThan(trackFloor);
  gutterNow.value=track;
  const view=render(<Host gutter={track} probe={probe} initialZoom={trackFloor}/>);
  act(()=>{probe.scrollLeft=100;});
  const leftFrameBefore=probe.scrollLeft/probe.zoom;
  gutterNow.value=harness;
  view.rerender(<Host gutter={harness} probe={probe} initialZoom={trackFloor}/>);
  expect(probe.zoom).toBeCloseTo(harnessFloor,6);
  expect(Math.abs(probe.scrollLeft/probe.zoom-leftFrameBefore)*probe.zoom).toBeLessThanOrEqual(1);
});

it('does not move scrollLeft on a layout switch that leaves the zoom above the floor',()=>{
  const probe:Probe={element:null,zoom:0,scrollLeft:0};
  gutterNow.value=204;
  const view=render(<Host gutter={204} probe={probe} initialZoom={4}/>);
  act(()=>{probe.setZoom!(4);});act(()=>{probe.scrollLeft=500;});
  gutterNow.value=132;
  view.rerender(<Host gutter={132} probe={probe} initialZoom={4}/>);
  expect(probe.zoom).toBe(4);expect(probe.scrollLeft).toBe(500);
});

// ズームの伸び縮み（段階 1-6）。伸び縮みの間の scrollWidth は transform で中身の倍率ぶん変わる（ブラウザと同じに模す）。
interface StretchProbe extends Probe {shown:number;applied:ZoomStretch[]}
const STRETCH_GUTTER=100,STRETCH_FRAME=500;
function StretchHost({probe,initialZoom,shortFrames}:{probe:StretchProbe;initialZoom:number;shortFrames?:number}) {
  // shortFrames: 画面に収まる短いタイムライン（中身は名前欄 + max(800, コマ数×ズーム)。要素の scrollWidth は画面の幅より小さくならない）。
  const contentWidthAt=shortFrames===undefined?undefined:(zoom:number)=>STRETCH_GUTTER+Math.max(800,shortFrames*zoom);
  const scroller=useRef<HTMLDivElement>(null),[zoom,setZoom]=useState(initialZoom);
  probe.zoom=zoom;probe.setZoom=setZoom;
  const [stretch]=useState(()=>({apply(state:ZoomStretch){probe.applied.push(state);probe.shown=state.zoom/state.from;},clear(){probe.shown=1;}}));
  useNativeTimelineViewport({scroller,zoom,frame:STRETCH_FRAME,liveFrame:()=>STRETCH_FRAME,playing:false,busy:false,projectId:'p',documentId:'d',totalFrames:TOTAL,gutter:STRETCH_GUTTER,
    onZoomChange:setZoom,dragging:false,hoverEdgeScroll:false,pointer:()=>null,onDragScroll(){},cancel(){},stretch,...(contentWidthAt?{contentWidthAt}:{})});
  return <div ref={element=>{
    (scroller as {current:HTMLDivElement|null}).current=element;
    if(element&&probe.element!==element){
      probe.element=element;
      Object.defineProperty(element,'clientWidth',{configurable:true,get:()=>WIDTH});
      Object.defineProperty(element,'scrollWidth',{configurable:true,get:()=>contentWidthAt?Math.max(WIDTH,contentWidthAt(probe.zoom)*probe.shown):STRETCH_GUTTER+(TOTAL+TAIL)*probe.zoom*probe.shown});
      Object.defineProperty(element,'scrollLeft',{configurable:true,get:()=>probe.scrollLeft,set:v=>{probe.scrollLeft=v;}});
    }
  }}/>;
}
const pinch=(probe:StretchProbe,deltaY:number,clientX:number)=>act(()=>{probe.element!.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,ctrlKey:true,deltaY,clientX}));});
const openStretch=(zoom:number,shortFrames?:number)=>{
  const probe:StretchProbe={element:null,zoom:0,scrollLeft:0,shown:1,applied:[]};
  render(<StretchHost probe={probe} initialZoom={zoom} shortFrames={shortFrames}/>);act(()=>{probe.setZoom!(zoom);});
  return probe;
};
const baseView=(zoom:number,scrollLeft:number)=>({gutter:STRETCH_GUTTER,scrollLeft,clientWidth:WIDTH,scrollWidth:STRETCH_GUTTER+(TOTAL+TAIL)*zoom});

it('伸び縮みの続きは、transform で変わった scrollWidth ではなく伸び縮みの前の幅で計算する（右端で縮めても確定の時に跳ばない）',()=>{
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
  try{
    const probe=openStretch(4),view=baseView(4,0),end=view.scrollWidth-WIDTH;
    act(()=>{probe.scrollLeft=end;});
    pinch(probe,40,600);pinch(probe,40,600);
    const first=stretchZoom(startZoomStretch(4),end+600,1/1.2,{...view,scrollLeft:end});
    const second=stretchZoom(first,end+600,1/1.2,{...view,scrollLeft:end});
    expect(probe.applied).toHaveLength(2);
    expect(probe.applied[1]!.shift).toBeCloseTo(second.shift,6);
    act(()=>{vi.advanceTimersByTime(150);});
    expect(probe.zoom).toBeCloseTo(second.zoom,9);
    expect(probe.scrollLeft).toBeCloseTo(zoomStretchScrollLeft(second,{...view,scrollLeft:end}),6);
  }finally{vi.useRealTimers();}
});

it('画面に収まる短いタイムラインを拡大する伸び縮みは、無い送り幅を見せない（確定の送り量 0 と同じ見た目）',()=>{
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
  try{
    const probe=openStretch(2,300);
    pinch(probe,-100*Math.log(1.2),500);
    // 送り量 0 のまま 0 秒が名前欄の右端に留まる: shift = 名前欄 × (1 − 1.2)。
    expect(probe.applied[0]!.zoom).toBeCloseTo(2.4,9);expect(probe.applied[0]!.shift).toBeCloseTo(STRETCH_GUTTER*(1-1.2),6);
    act(()=>{vi.advanceTimersByTime(150);});
    expect(probe.zoom).toBeCloseTo(2.4,9);expect(probe.scrollLeft).toBe(0);expect(probe.shown).toBe(1);
  }finally{vi.useRealTimers();}
});

it('伸び縮みの途中に外（キー・欄）からズームが来たら、伸び縮みを確定した見た目の配置を基準に当てる（伸び縮み前へ跳ばない）',()=>{
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
  try{
    const probe=openStretch(2);act(()=>{probe.scrollLeft=600;});
    pinch(probe,-40,300);
    const state=probe.applied[0]!,view=baseView(2,600);
    act(()=>{probe.setZoom!(3);});
    const left=zoomStretchScrollLeft(state,view),content=STRETCH_GUTTER+STRETCH_FRAME*state.zoom;
    expect(content-left).toBeGreaterThanOrEqual(STRETCH_GUTTER);expect(content-left).toBeLessThanOrEqual(WIDTH);
    expect(probe.scrollLeft).toBeCloseTo(STRETCH_GUTTER+(content-STRETCH_GUTTER)*(3/state.zoom)-(content-left),6);
    expect(probe.shown).toBe(1);
    // 伸び縮みは終わっている（止まった後の確定でズームを上書きしない）
    act(()=>{vi.advanceTimersByTime(300);});expect(probe.zoom).toBe(3);
  }finally{vi.useRealTimers();}
});

it('伸び縮みの途中のキー入力は、キーの処理より先に伸び縮みを確定する（キーのズームが伸び縮み前の倍率から計算されない）。修飾キーだけでは確定しない',()=>{
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
  try{
    const probe=openStretch(2);act(()=>{probe.scrollLeft=600;});
    pinch(probe,-40,300);
    act(()=>{window.dispatchEvent(new KeyboardEvent('keydown',{key:'Control',bubbles:true}));});
    expect(probe.zoom).toBe(2);
    let seen=0;const read=()=>{seen=probe.zoom;};window.addEventListener('keydown',read);
    try{act(()=>{window.dispatchEvent(new KeyboardEvent('keydown',{key:'=',bubbles:true}));});}finally{window.removeEventListener('keydown',read);}
    expect(seen).toBeCloseTo(2.4,9);expect(probe.shown).toBe(1);
  }finally{vi.useRealTimers();}
});
