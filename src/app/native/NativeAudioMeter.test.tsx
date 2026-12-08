/** @vitest-environment jsdom */
// src/app/native/NativeAudioMeter.test.tsx
import {Profiler} from 'react';
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {NativeAudioMeter} from './NativeAudioMeter';
import type {StereoPeak} from '../../preview/native/audioTransport';

let frames=new Map<number,FrameRequestCallback>(),nextId=0;
beforeEach(()=>{
  frames=new Map();nextId=0;
  vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>{frames.set(++nextId,callback);return nextId;});
  vi.stubGlobal('cancelAnimationFrame',(id:number)=>{frames.delete(id);});
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
/** 予約されているコマを、時刻 now（ミリ秒）で 1 回ずつ進める。 */
const step=(now:number)=>act(()=>{const pending=[...frames.values()];frames.clear();for(const callback of pending)callback(now);});
type View=ReturnType<typeof render>;
const cover=(view:View,channel:'left'|'right')=>view.container.querySelector<HTMLElement>(`.native-audio-meter-bar[data-channel=${channel}] > .native-audio-meter-cover`)!;
const line=(view:View,channel:'left'|'right')=>view.container.querySelector<HTMLElement>(`.native-audio-meter-bar[data-channel=${channel}] > .native-audio-meter-peak`)!;
const clip=(view:View,channel:'left'|'right')=>view.container.querySelector<HTMLButtonElement>(`.native-audio-meter-clip[data-channel=${channel}]`)!;
const percent=(value:string)=>Number.parseFloat(value);
/** 最大値の線の bottom は `calc(P% - 1px)`（線の太さ 1 の分だけ下げ、0 dBFS でも棒の内側に残す）。P を返す。 */
const lineAt=(view:View,channel:'left'|'right')=>{const match=/^calc\(([\d.]+)% - 1px\)$/.exec(line(view,channel).style.bottom);if(!match)throw new Error(`bottom の形が違う: ${line(view,channel).style.bottom}`);return Number.parseFloat(match[1]!);};
/** 振幅 peak の時に棒の上を覆う割合（%）。設計 §7: 目盛りは dB に対して直線（0〜−60）。式を試験に直接書く。 */
const coverFor=(peak:number)=>100*(1-(20*Math.log10(peak)+60)/60);

describe('音声メーター（設計 §3・§7・§13-6）',()=>{
  it('同じ値が続く間は DOM へ書かない（style・data 属性の書き込みそのものを数える）。値が変わった時だけ書く',()=>{
    let level:StereoPeak={left:.5,right:.25};
    const view=render(<NativeAudioMeter playing={true} read={()=>level}/>);
    step(1000);
    let writes=0;
    // 部品が書く先の style を包み、代入そのものを数える（同じ値の代入は MutationObserver に記録が付かないため）
    for(const element of view.container.querySelectorAll<HTMLElement>('.native-audio-meter-cover,.native-audio-meter-peak')){
      const real=element.style,realData=element.dataset,count={set(target:object,key:string|symbol,value:unknown){writes++;return Reflect.set(target,key,value);}};
      Object.defineProperty(element,'style',{configurable:true,get:()=>new Proxy(real,count)});
      Object.defineProperty(element,'dataset',{configurable:true,get:()=>new Proxy(realData,count)});
    }
    step(1016);step(1032);
    expect(writes).toBe(0);
    level={left:.5,right:.5};
    step(1048);
    expect(writes).toBeGreaterThan(0);
  });
  it('目盛りの数字は上から 0, -6, …, -54、最下段は dB',()=>{
    const view=render(<NativeAudioMeter playing={false} read={()=>null}/>);
    expect([...view.container.querySelectorAll('.native-audio-meter-scale > span')].map(span=>span.textContent))
      .toEqual(['0','-6','-12','-18','-24','-30','-36','-42','-48','-54','dB']);
    expect(view.getByRole('group',{name:'音声メーター'})).toBeTruthy();
  });
  it('止まっている間は棒も最大値の線も出さず、読み口を呼ばない',()=>{
    const read=vi.fn(():StereoPeak=>({left:.5,right:.5}));
    const view=render(<NativeAudioMeter playing={false} read={read}/>);
    expect(frames.size).toBe(0);
    expect([cover(view,'left').style.height,cover(view,'right').style.height]).toEqual(['100%','100%']);
    expect([line(view,'left').dataset.shown,line(view,'right').dataset.shown]).toEqual(['false','false']);
    expect(read).not.toHaveBeenCalled();
  });
  it('再生中は毎コマ読み、棒の高さは dB に対して直線（−6 dB は上の約 10% を覆う・−60 dB 以下は全部覆う）',()=>{
    const read=vi.fn(():StereoPeak=>({left:.5,right:.001}));
    const view=render(<NativeAudioMeter playing read={read}/>);
    step(0);
    expect(percent(cover(view,'left').style.height)).toBeCloseTo(coverFor(.5),3);
    expect(percent(cover(view,'right').style.height)).toBeCloseTo(100,6);
    step(16);
    expect(read).toHaveBeenCalledTimes(2);
  });
  it('毎コマの描画で React の描き直しを起こさない（振り切れていない間）',()=>{
    const onRender=vi.fn();
    render(<Profiler id="meter" onRender={onRender}><NativeAudioMeter playing read={()=>({left:.5,right:.25})}/></Profiler>);
    const before=onRender.mock.calls.length;
    step(0);step(16);step(33);
    expect(onRender).toHaveBeenCalledTimes(before);
  });
  it('最大値の線は 1.5 秒保ち、その後は今の値の位置へ置き直す',()=>{
    let levels:StereoPeak={left:.5,right:.5};
    const view=render(<NativeAudioMeter playing read={()=>levels}/>);
    step(0);
    expect(line(view,'left').dataset.shown).toBe('true');
    expect(lineAt(view,'left')).toBeCloseTo(100-coverFor(.5),3);
    levels={left:.1,right:.1};
    step(1000);
    expect(percent(cover(view,'left').style.height)).toBeCloseTo(coverFor(.1),3);
    expect(lineAt(view,'left')).toBeCloseTo(100-coverFor(.5),3);
    step(1600);
    expect(lineAt(view,'left')).toBeCloseTo(100-coverFor(.1),3);
  });
  it('再生中でも読み口が null を返したコマは、止まっている時と同じ表示にする（固まらない）。値が戻れば描き直す',()=>{
    let levels:StereoPeak|null={left:.5,right:.5};
    const view=render(<NativeAudioMeter playing read={()=>levels}/>);
    step(0);
    expect(percent(cover(view,'left').style.height)).toBeCloseTo(coverFor(.5),3);
    expect(line(view,'left').dataset.shown).toBe('true');
    levels=null;
    step(16);
    for(const channel of ['left','right'] as const){
      expect(cover(view,channel).style.height).toBe('100%');
      expect(line(view,channel).dataset.shown).toBe('false');
    }
    levels={left:.5,right:.5};
    step(33);
    expect(percent(cover(view,'left').style.height)).toBeCloseTo(coverFor(.5),3);
    expect(line(view,'left').dataset.shown).toBe('true');
  });
  it('0 dBFS で振り切れの印が点き、止めても残り、押すと消える',()=>{
    const view=render(<NativeAudioMeter playing read={()=>({left:1,right:.2})}/>);
    step(0);
    expect([clip(view,'left').dataset.clipped,clip(view,'right').dataset.clipped]).toEqual(['true','false']);
    view.rerender(<NativeAudioMeter playing={false} read={()=>({left:1,right:.2})}/>);
    expect(clip(view,'left').dataset.clipped).toBe('true');
    expect(clip(view,'left').getAttribute('aria-label')).toBe('左の振り切れの印を消す');
    fireEvent.click(clip(view,'left'));
    expect(clip(view,'left').dataset.clipped).toBe('false');
  });
  it('0 dBFS の最大値の線は棒の内側に残る（線の下端が棒の上端より 1px 下。外へ出て切れない）',()=>{
    const view=render(<NativeAudioMeter playing read={()=>({left:1,right:1})}/>);
    step(0);
    expect(line(view,'left').style.bottom).toBe('calc(100% - 1px)');
  });
  it('振り切れの印: キーボードで押してもフォーカスは外れず、マウスで押した時だけ外す。点いていない時は押しても何も起きないと読み上げる',()=>{
    const view=render(<NativeAudioMeter playing read={()=>({left:1,right:.2})}/>);
    step(0);
    const left=clip(view,'left'),right=clip(view,'right');
    expect(right.getAttribute('aria-disabled')).toBe('true');
    expect(right.getAttribute('aria-label')).toBe('右の振り切れの印（点いていない）');
    expect(left.getAttribute('aria-disabled')).toBeNull();
    left.focus();
    fireEvent.click(left,{detail:0});
    expect(document.activeElement).toBe(left);
    expect(left.getAttribute('aria-disabled')).toBe('true');
    step(16);
    expect(left.dataset.clipped).toBe('true');
    fireEvent.click(left,{detail:1});
    expect(left.dataset.clipped).toBe('false');
    expect(document.activeElement).not.toBe(left);
  });
  it('止めると棒と線を消し、次のコマを予約しない（読み口も呼ばない）',()=>{
    const read=vi.fn(():StereoPeak=>({left:.5,right:.5}));
    const view=render(<NativeAudioMeter playing read={read}/>);
    step(0);
    view.rerender(<NativeAudioMeter playing={false} read={read}/>);
    expect(frames.size).toBe(0);
    expect(cover(view,'left').style.height).toBe('100%');
    expect(line(view,'left').dataset.shown).toBe('false');
    step(50);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
