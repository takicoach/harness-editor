/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { defaultEditButtons } from '../layout/editButtonLayout';
import { rational } from '../../core/sequence/time';
import { NativeSourceTransport, type NativeSourceTransportHandle } from './NativeSourceTransport';

afterEach(cleanup);

it('uses the same source marks for both entry points and only pauses after a successful edit', async () => {
  const video = document.createElement('video');
  Object.defineProperty(video, 'duration', { value: 10 });
  video.pause = vi.fn();
  const onEdit = vi.fn(async () => true), ref = createRef<NativeSourceTransportHandle>();
  const view = render(<NativeSourceTransport ref={ref} media={video} fps={rational(30)} buttons={defaultEditButtons('source')}
    onEdit={onEdit} onError={vi.fn()} onPreparing={vi.fn()} onSettings={vi.fn()}/>);
  video.currentTime = 2;
  fireEvent.click(view.getByRole('button', { name: '開始点を設定' }));
  video.currentTime = 5;
  fireEvent.click(view.getByRole('button', { name: '終了点を設定' }));
  for (const [mode, label] of [['insert', 'インサート'], ['overwrite', '上書き']] as const) {
    onEdit.mockResolvedValueOnce(false);
    await act(async () => { expect(ref.current?.place(mode)).toBe(true); });
    expect(video.pause).not.toHaveBeenCalled();
    const range = { inSeconds: rational(2), outSeconds: rational(151, 30), marked:true };
    expect(onEdit).toHaveBeenLastCalledWith(mode, range);
    await act(async () => { fireEvent.click(view.getByRole('button', { name: label })); });
    expect(onEdit).toHaveBeenLastCalledWith(mode, range);
    expect(video.pause).toHaveBeenCalledTimes(1);
    vi.mocked(video.pause).mockClear();
  }
  expect(onEdit).toHaveBeenCalledTimes(4);
});

it('explains which marks are required before fitting a source to the program range',()=>{
  const video=document.createElement('video');
  Object.defineProperty(video,'duration',{value:5});
  video.pause=vi.fn();
  const props={media:video,fps:rational(30),buttons:defaultEditButtons('source'),onEdit:vi.fn(async()=>true),
    onError:vi.fn(),onPreparing:vi.fn(),onSettings:vi.fn()};
  const view=render(<NativeSourceTransport {...props} canFit={false}/>);
  const fit=(edit:string)=>view.getByRole('button',{name:`範囲の長さに合わせて${edit}`}) as HTMLButtonElement;
  const edits=['インサート','上書き'];
  for(const edit of edits){
    expect(fit(edit).disabled).toBe(true);
    expect(fit(edit).getAttribute('aria-description')).toBe('プログラムの開始点と終了点を設定してください。');
    expect(fit(edit).getAttribute('data-tooltip')).toBe('プログラムの開始点と終了点を設定してください。');
  }
  view.rerender(<NativeSourceTransport {...props} canFit/>);
  for(const edit of edits){
    expect(fit(edit).getAttribute('aria-description')).toBe('素材の開始点と終了点を設定してください。');
    expect(fit(edit).getAttribute('data-tooltip')).toBe('素材の開始点と終了点を設定してください。');
  }
  fireEvent.click(view.getByRole('button',{name:'開始点を設定'}));
  video.currentTime=1;
  fireEvent.click(view.getByRole('button',{name:'終了点を設定'}));
  for(const edit of edits){
    expect(fit(edit).disabled).toBe(false);
    expect(fit(edit).hasAttribute('aria-description')).toBe(false);
    expect(fit(edit).getAttribute('data-tooltip')).toBe(`範囲の長さに合わせて${edit}`);
  }
  fireEvent.click(fit('インサート'));
  expect(props.onEdit).toHaveBeenCalledWith('fit-insert',expect.objectContaining({marked:true}));
});

it('shuttles the source in both directions, pauses, and steps with the source transport only',async()=>{
  const video=document.createElement('video');
  Object.defineProperty(video,'duration',{value:10});
  let paused=true;
  Object.defineProperty(video,'paused',{get:()=>paused});
  video.play=vi.fn(async()=>{paused=false;video.dispatchEvent(new Event('play'));});
  video.pause=vi.fn(()=>{paused=true;video.dispatchEvent(new Event('pause'));});
  const onPlay=vi.fn(),ref=createRef<NativeSourceTransportHandle>();
  render(<NativeSourceTransport ref={ref} media={video} fps={rational(30)} buttons={defaultEditButtons('source')}
    onEdit={vi.fn(async()=>true)} onError={vi.fn()} onPreparing={vi.fn()} onSettings={vi.fn()} onReversePlay={onPlay}/>);
  video.currentTime=5;
  await act(async()=>ref.current!.shuttle('l',false,4));
  expect(video.playbackRate).toBe(1);
  await act(async()=>ref.current!.shuttle('l',false,4));
  expect(video.playbackRate).toBe(2);
  act(()=>ref.current!.stop());
  expect(video.paused).toBe(true);
  act(()=>ref.current!.seekBy(1));
  expect(video.currentTime).toBeCloseTo(151/30,8);

  let tick:FrameRequestCallback|undefined;
  const schedule=vi.spyOn(window,'requestAnimationFrame').mockImplementation(callback=>{tick=callback;return 42;});
  const cancel=vi.spyOn(window,'cancelAnimationFrame').mockImplementation(()=>{tick=undefined;});
  try {
    const then=performance.now();
    act(()=>ref.current!.shuttle('j',false,4));
    expect(onPlay).toHaveBeenCalledTimes(1);
    expect(video.paused).toBe(true);
    expect(tick).toBeDefined();
    act(()=>tick?.(then+240));
    expect(video.currentTime).toBeLessThan(151/30);
    act(()=>ref.current!.stop());
    expect(cancel).toHaveBeenCalledWith(42);
    expect(tick).toBeUndefined();
  } finally { schedule.mockRestore(); cancel.mockRestore(); }
});

it('uses X to mark the whole source',()=>{
  const video=document.createElement('video');
  Object.defineProperty(video,'duration',{value:10});
  const ref=createRef<NativeSourceTransportHandle>();
  const view=render(<NativeSourceTransport ref={ref} media={video} fps={rational(30)} buttons={defaultEditButtons('source')}
    onEdit={vi.fn(async()=>true)} onError={vi.fn()} onPreparing={vi.fn()} onSettings={vi.fn()}/>);
  act(()=>{expect(ref.current!.keyAction('mark-clip',false)).toBe(true);});
  expect(view.getByLabelText('素材の範囲').textContent).toBe('イン 0 · アウト 299');
});

it('keeps Home and End in the source and explains missing source marks',()=>{
  const video=document.createElement('video');
  Object.defineProperty(video,'duration',{value:10});
  const ref=createRef<NativeSourceTransportHandle>();
  const view=render(<NativeSourceTransport ref={ref} media={video} fps={rational(30)} buttons={defaultEditButtons('source')}
    onEdit={vi.fn(async()=>true)} onError={vi.fn()} onPreparing={vi.fn()} onSettings={vi.fn()}/>);
  const goIn=view.getByRole('button',{name:'開始点へ移動'}),goOut=view.getByRole('button',{name:'終了点へ移動'});
  expect(goIn.getAttribute('aria-description')).toBe('素材の開始点を設定してください。');
  expect(goOut.getAttribute('aria-description')).toBe('素材の終了点を設定してください。');
  act(()=>{expect(ref.current!.keyAction('go-end',false)).toBe(true);});
  expect(video.currentTime).toBeCloseTo(299/30,8);
  act(()=>{expect(ref.current!.keyAction('go-start',false)).toBe(true);});
  expect(video.currentTime).toBe(0);
  fireEvent.click(view.getByRole('button',{name:'開始点を設定'}));
  expect(goIn).toHaveProperty('disabled',false);
  expect(goIn.hasAttribute('aria-description')).toBe(false);
});
