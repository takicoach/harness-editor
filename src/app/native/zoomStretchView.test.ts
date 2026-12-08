/** @vitest-environment jsdom */
import {afterEach,expect,it} from 'vitest';
import {ZoomStretchView} from './zoomStretchView';
import {startZoomStretch} from '../timeline/timelineScroll';

afterEach(()=>{document.body.innerHTML='';});

function setup() {
  document.body.innerHTML=`<div class="native-timeline-content">
    <div class="native-ruler"><span style="left:200px">0:10</span><button class="native-scene-fade-join" style="left:300px"></button></div>
    <div class="native-track"><div class="native-clip" style="left:150px;width:120px"><span class="native-clip-name" style="color:red">章ラベル 03 ロック</span></div></div>
  </div>`;
  const content=document.querySelector<HTMLElement>('.native-timeline-content')!;
  const scales=new Map<HTMLElement,number|null>();
  const view=new ZoomStretchView(()=>({content,gutter:132,edge(){},lineScale:(element,scale)=>scales.set(element,scale)}));
  return {content,view,scales,
    name:content.querySelector<HTMLElement>('.native-clip-name')!,
    tick:content.querySelector<HTMLElement>('.native-ruler>span')!,
    join:content.querySelector<HTMLElement>('.native-scene-fade-join')!};
}

it('伸び縮みの間、クリップ名・目盛りの数字・▼の文字は大きさを保つ（位置だけ動く）。外すと元の style に戻る',()=>{
  const {content,view,scales,name,tick,join}=setup();
  view.apply({...startZoomStretch(2),zoom:1},0);// 0.5 倍に縮める
  expect(content.style.transform).toBe('matrix(0.5, 0, 0, 1, 0, 0)');
  for(const element of [name,tick,join]){
    expect(element.style.transform.startsWith('scaleX(2)')).toBe(true);
    expect(element.style.transformOrigin).toBe('0 0');
  }
  for(const element of [tick,join])expect(scales.get(element)).toBe(0.5);
  view.apply({...startZoomStretch(2),zoom:3},0);// 同じ伸び縮みのまま 1.5 倍へ
  expect(name.style.transform).toBe(`scaleX(${1/1.5})`);
  view.clear(0);
  for(const element of [name,tick,join]){
    expect(element.style.transform).toBe('');
    expect(element.style.transformOrigin).toBe('');
  }
  for(const element of [tick,join])expect(scales.get(element)).toBeNull();
  expect(scales.has(name)).toBe(false);
  expect(name.style.color).toBe('red');
});

it('伸び縮みの途中の描き直しで新しく現れた文字も大きさを保ち、消えた文字は手放す',()=>{
  const {content,view,name}=setup();
  view.apply({...startZoomStretch(2),zoom:1},0);
  name.remove();
  const added=document.createElement('span');added.className='native-clip-name';
  content.querySelector('.native-clip')!.append(added);
  view.apply({...startZoomStretch(2),zoom:1.5},0);
  expect(added.style.transform).toBe(`scaleX(${2/1.5})`);
  expect(name.style.transform).toBe('');
});
