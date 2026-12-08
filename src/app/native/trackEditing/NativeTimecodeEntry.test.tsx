/** @vitest-environment jsdom */
// src/app/native/trackEditing/NativeTimecodeEntry.test.tsx
import {cleanup,fireEvent,render} from '@testing-library/react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {NativeTimecodeEntry,parseEntry} from './NativeTimecodeEntry';

afterEach(()=>cleanup());
const mount=(endFrame=2400)=>{
  const onSeek=vi.fn();
  const view=render(<NativeTimecodeEntry frame={0} fps={30} endFrame={endFrame} onSeek={onSeek}><output aria-label="再生位置">00:00:00</output></NativeTimecodeEntry>);
  fireEvent.click(view.getByRole('button',{name:'再生位置を入力'}));
  return {onSeek,view,input:view.getByRole('textbox',{name:'再生位置（時:分:秒:コマ）'}) as HTMLInputElement};
};

describe('書式（追加）',()=>{
  it('全角の数字・コロンも読む（IME オンのまま）',()=>{
    expect(parseEntry('１：００：１０：００',30)).toBe(108300);expect(parseEntry('１０００',30)).toBe(300);
  });
  it('空文字・負の値は null',()=>{expect(parseEntry('',30)).toBeNull();expect(parseEntry('  ',30)).toBeNull();expect(parseEntry('-5',30)).toBeNull();});
  it('ちょうど末尾（at === endFrame）は動かない。1 コマ前は動く',()=>{
    const {onSeek,view,input}=mount(2400);
    fireEvent.change(input,{target:{value:'00:01:20:00'}});fireEvent.keyDown(input,{key:'Enter'});
    expect(view.getByRole('alert').textContent).toBe('最後のコマは 00:01:19:29 です');expect(onSeek).not.toHaveBeenCalled();
    fireEvent.change(input,{target:{value:'00:01:19:29'}});fireEvent.keyDown(input,{key:'Enter'});
    expect(onSeek).toHaveBeenCalledWith(2399);
  });
  it('isComposing:false でも keyCode 229 の Enter では確定しない（Safari）',()=>{
    const {onSeek,input}=mount();
    fireEvent.change(input,{target:{value:'00:00:05:00'}});
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',keyCode:229,isComposing:false,bubbles:true,cancelable:true}));
    expect(onSeek).not.toHaveBeenCalled();expect(input.isConnected).toBe(true);
  });
});

describe('書式',()=>{
  it('時:分:秒:コマ・数字だけ（右詰め）・秒・コマを読む',()=>{
    expect(parseEntry('00:01:00:00',30)).toBe(1800);expect(parseEntry('10000',30)).toBe(1800);expect(parseEntry('500',30)).toBe(150);
    expect(parseEntry('1.5',30)).toBe(45);expect(parseEntry('1800f',30)).toBe(1800);
  });
  it('読めない値・コマが fps 以上の値は null',()=>{expect(parseEntry('abc',30)).toBeNull();expect(parseEntry('30',30)).toBeNull();});
});

describe('入力欄',()=>{
  it.each(['01:00:00:00','01000000'])('reads %s in the displayed drop-frame mode', value=>{
    const onSeek=vi.fn();
    const view=render(<NativeTimecodeEntry frame={107892} fps={30000/1001} dropFrame endFrame={108100} onSeek={onSeek}>再生位置</NativeTimecodeEntry>);
    fireEvent.click(view.getByRole('button',{name:'再生位置を入力'}));
    const input=view.getByRole('textbox');
    expect(input).toHaveProperty('value','01:00:00;00');
    fireEvent.change(input,{target:{value}});
    fireEvent.keyDown(input,{key:'Enter'});
    expect(onSeek).toHaveBeenCalledWith(107892);
  });
  it('opens with the displayed drop-frame time and seeks to the exact same frame',()=>{
    const onSeek=vi.fn();
    const view=render(<NativeTimecodeEntry frame={1800} fps={30000/1001} dropFrame endFrame={3000} onSeek={onSeek}>再生位置</NativeTimecodeEntry>);
    fireEvent.click(view.getByRole('button',{name:'再生位置を入力'}));
    const input=view.getByRole('textbox');
    expect(input).toHaveProperty('value','00:01:00;02');
    fireEvent.keyDown(input,{key:'Enter'});
    expect(onSeek).toHaveBeenCalledWith(1800);
  });
  it('押すと今の位置が入った入力欄になり、Enter で移ってボタンに戻る',()=>{
    const {onSeek,view,input}=mount();
    expect(input.value).toBe('00:00:00:00');
    fireEvent.change(input,{target:{value:'00:00:05:00'}});fireEvent.keyDown(input,{key:'Enter'});
    expect(onSeek).toHaveBeenCalledWith(150);
    expect(view.getByRole('button',{name:'再生位置を入力'})).toBeTruthy();
  });
  it('読めない値・尺より後ろは理由を出して動かない。Esc で取り消す',()=>{
    const {onSeek,view,input}=mount(2400);
    fireEvent.change(input,{target:{value:'abc'}});fireEvent.keyDown(input,{key:'Enter'});
    expect(view.getByRole('alert').textContent).toContain('時:分:秒:コマ');
    fireEvent.change(input,{target:{value:'00:01:30:00'}});fireEvent.keyDown(input,{key:'Enter'});
    expect(view.getByRole('alert').textContent).toBe('最後のコマは 00:01:19:29 です');
    fireEvent.keyDown(input,{key:'Escape'});
    expect(onSeek).not.toHaveBeenCalled();expect(view.getByRole('button',{name:'再生位置を入力'})).toBeTruthy();
  });
});

describe('キーとフォーカス',()=>{
  it('Esc は window のバブル段のリスナーへ流れない（本物の KeyboardEvent で確かめる。キャプチャ段は対象外）',()=>{
    const {input}=mount();
    const esc=new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true});
    const onWindow=vi.fn();window.addEventListener('keydown',onWindow);
    input.dispatchEvent(esc);window.removeEventListener('keydown',onWindow);
    expect(onWindow).not.toHaveBeenCalled();expect(esc.defaultPrevented).toBe(true);
  });
  it('変換中の Enter では確定しない',()=>{
    const {onSeek,input}=mount();
    fireEvent.change(input,{target:{value:'00:00:05:00'}});
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true}));
    expect(onSeek).not.toHaveBeenCalled();expect(input.isConnected).toBe(true);
  });
  it('確定・取り消しの後はフォーカスがボタンに戻る',()=>{
    const {view,input}=mount();
    fireEvent.change(input,{target:{value:'00:00:05:00'}});fireEvent.keyDown(input,{key:'Enter'});
    expect(document.activeElement).toBe(view.getByRole('button',{name:'再生位置を入力'}));
    fireEvent.click(view.getByRole('button',{name:'再生位置を入力'}));
    fireEvent.keyDown(view.getByRole('textbox',{name:'再生位置（時:分:秒:コマ）'}),{key:'Escape'});
    expect(document.activeElement).toBe(view.getByRole('button',{name:'再生位置を入力'}));
  });
});
