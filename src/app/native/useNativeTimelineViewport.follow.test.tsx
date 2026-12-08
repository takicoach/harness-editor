/** @vitest-environment jsdom */
// src/app/native/useNativeTimelineViewport.follow.test.tsx
import {useRef,useState} from 'react';
import {act,cleanup,render} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {useNativeTimelineViewport} from './useNativeTimelineViewport';

const WIDTH=1000,TOTAL=868,TAIL=300,GUTTER=204,FRAME=500;
interface Probe {element:HTMLDivElement|null;zoom:number;scrollLeft:number;setZoom?:(zoom:number)=>void}
function Host({playing,followTimeArea,probe}:{playing:boolean;followTimeArea:boolean;probe:Probe}) {
  const scroller=useRef<HTMLDivElement>(null),[zoom,setZoom]=useState(4);
  probe.zoom=zoom;probe.setZoom=setZoom;
  useNativeTimelineViewport({scroller,zoom,frame:FRAME,playing,busy:false,projectId:'p',documentId:'d',totalFrames:TOTAL,gutter:GUTTER,followTimeArea,
    onZoomChange:setZoom,dragging:false,hoverEdgeScroll:false,pointer:()=>null,onDragScroll(){},cancel(){}});
  return <div ref={element=>{
    (scroller as {current:HTMLDivElement|null}).current=element;
    if(element&&probe.element!==element){
      probe.element=element;
      Object.defineProperty(element,'clientWidth',{configurable:true,get:()=>WIDTH});
      Object.defineProperty(element,'scrollWidth',{configurable:true,get:()=>GUTTER+(TOTAL+TAIL)*probe.zoom});
      Object.defineProperty(element,'scrollLeft',{configurable:true,get:()=>probe.scrollLeft,set:v=>{probe.scrollLeft=v;}});
    }
  }}/>;
}
beforeEach(()=>{vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});vi.stubGlobal('requestAnimationFrame',vi.fn(()=>1));vi.stubGlobal('cancelAnimationFrame',vi.fn());});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

it.each([
  // 追加の編集配置系（設計 §13-3）: 再生位置（内容の 204＋500×4）が、時間の領域（1000−204）の 45% の所＝画面の左から 204＋358.2 に来る
  [true,FRAME*4-.45*(WIDTH-GUTTER)],
  // Harness（既定）: 今のまま、窓全体（1000）の 45%
  [false,GUTTER+FRAME*4-.45*WIDTH],
] as const)('再生中の追従（followTimeArea=%s）の横のスクロール',(followTimeArea,expected)=>{
  const probe:Probe={element:null,zoom:0,scrollLeft:0};
  const view=render(<Host playing={false} followTimeArea={followTimeArea} probe={probe}/>);
  act(()=>{probe.setZoom!(4);});
  view.rerender(<Host playing followTimeArea={followTimeArea} probe={probe}/>);
  expect(probe.zoom).toBe(4);
  expect(probe.scrollLeft).toBeCloseTo(expected,6);
});
