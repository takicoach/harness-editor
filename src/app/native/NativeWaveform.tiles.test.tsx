/** @vitest-environment jsdom */
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,render,waitFor} from '@testing-library/react';
import {NativeWaveform} from './NativeWaveform';
import {ScenePlan} from '../../core/sequence/scenePlan';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';
import {putWaveformTile,resetWaveformTiles} from './waveformCache';
import {waveformTileViewport} from './timelineTiles';

// タイムラインを滑らかにする 段階 1-5: 波形はタイル（ズームの段階 × タイル番号）で取り、送っても手元のタイルは取り直さない。
vi.mock('../layout/useThemeValue',()=>({useThemeValue:()=> 'light'}));
beforeEach(()=>resetWaveformTiles());
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
function fixture(duration:number):SequenceDocument{return {
  schemaVersion:2,id:'wave-tiles',name:'wave',revision:0,fps:r(30),resolution:{width:640,height:360},sequenceEndFrame:duration,background:'#000000',
  ducking:{enabled:false,strength:'mid'},transitions:[],transcripts:[],tracks:[{id:'a',name:'audio',kind:'audio',enabled:true}],
  assets:[{id:'source',kind:'media',file:'public/source.wav',name:'source',fingerprint:'tiles',streams:[{index:0,kind:'audio',codec:'pcm',duration:r(600),sampleRate:48000,channels:2}]}],
  clips:[{id:'audio',name:'audio',trackId:'a',startFrame:0,durationFrames:duration,clock:{offset:r(0),rate:r(1),duration:r(duration)},
    content:{kind:'audio',assetId:'source',streamIndex:0,rate:r(1),sourceIn:r(0),role:'music',loop:true,settings:{gainDb:0,muted:false,fadeInFrames:0,fadeOutFrames:0}}}],
};}
function setup(duration=18000){
  const fillRect=vi.fn();vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({clearRect:vi.fn(),fillRect,fillStyle:''} as unknown as CanvasRenderingContext2D);
  const asked:Array<{startFrame:number;frameCount:number;bins:number}>=[];
  const fetcher=vi.fn(async(input:string)=>{
    const q=new URL(input,'http://localhost').searchParams,n=(key:string)=>Number(q.get(key));
    const request={assetId:q.get('asset'),streamIndex:n('stream'),rate:r(n('rateNum'),n('rateDen')),sourceIn:r(n('sourceInNum'),n('sourceInDen')),fps:r(n('fpsNum'),n('fpsDen')),startFrame:n('startFrame'),frameCount:n('frameCount'),clipFrames:n('clipFrames'),bins:n('bins'),loop:q.get('loop')==='1'};
    asked.push({startFrame:request.startFrame,frameCount:request.frameCount,bins:request.bins});
    return {ok:true,json:async()=>({version:1,precision:'prepared-pcm-sample-floor',sampleRate:48000,sourceSampleCount:192000,request,bins:Array.from({length:request.bins},()=>({peak:.75,rms:.5,samples:1600}))})};
  });vi.stubGlobal('fetch',fetcher);
  const document=fixture(duration);
  const props={projectId:'test',clip:document.clips[0]!,plan:new ScenePlan(document),height:20,displayGain:1,sourceOffsetFrames:0,displayDuration:duration};
  return {props,fillRect,fetcher,asked};
}
const at=(scroll:number)=>waveformTileViewport(0,18000,8,scroll,2800,132)!;

it('asks for the visible tiles once (neighbours in one request) and keeps them while scrolling inside the same tiles',async()=>{
  const {props,asked,fillRect}=setup(),view=render(<NativeWaveform {...props} viewport={at(28600)}/>);
  await waitFor(()=>expect(view.getByRole('img').getAttribute('data-native-waveform')).toBe('ready'));
  // 89〜97 番のタイル（40 コマ・320 分割）: 2400 分割の上限で 7 枚と 2 枚の 2 要求。
  expect(asked).toEqual([{startFrame:3560,frameCount:280,bins:2240},{startFrame:3840,frameCount:80,bins:640}]);
  const painted=fillRect.mock.calls.length;expect(painted).toBeGreaterThan(0);
  view.rerender(<NativeWaveform {...props} viewport={at(28620)}/>);
  expect(view.getByRole('img').getAttribute('data-native-waveform')).toBe('ready');
  await new Promise(done=>setTimeout(done,200));
  expect(asked).toHaveLength(2);expect(fillRect.mock.calls.length).toBe(painted);
});

it('after a scroll into new tiles only the missing ones are asked for, and the kept ones are drawn at once',async()=>{
  const {props,asked,fillRect}=setup(),view=render(<NativeWaveform {...props} viewport={at(28600)}/>);
  await waitFor(()=>expect(view.getByRole('img').getAttribute('data-native-waveform')).toBe('ready'));
  asked.length=0;fillRect.mockClear();
  // 640px（2 枚）右へ: 91〜99 番。91〜97 番は手元にある。
  view.rerender(<NativeWaveform {...props} viewport={at(29240)}/>);
  expect(view.getByRole('img').getAttribute('data-native-waveform')).toBe('loading');
  expect(fillRect.mock.calls.length).toBeGreaterThan(0);expect(view.queryByText('波形を準備中…')).toBeNull();
  await waitFor(()=>expect(view.getByRole('img').getAttribute('data-native-waveform')).toBe('ready'));
  expect(asked).toEqual([{startFrame:3920,frameCount:80,bins:640}]);
});

it('a tile already fetched by another stage is not reused after a zoom (the stage is part of the key)',async()=>{
  const {props,asked}=setup(),view=render(<NativeWaveform {...props} viewport={at(28600)}/>);
  await waitFor(()=>expect(view.getByRole('img').getAttribute('data-native-waveform')).toBe('ready'));
  asked.length=0;
  view.rerender(<NativeWaveform {...props} viewport={waveformTileViewport(0,18000,8*1.2,28600*1.2,1600,132)!}/>);
  await waitFor(()=>expect(view.getByRole('img').getAttribute('data-native-waveform')).toBe('ready'));
  expect(asked.length).toBeGreaterThan(0);expect(asked.every(request=>request.frameCount%33===0&&request.bins%317===0)).toBe(true);
});

it('a failed tile shows the retry button without asking again by itself; pressing it asks again',async()=>{
  const {props,fetcher}=setup();
  fetcher.mockImplementationOnce(async()=>({ok:false,status:500,json:async()=>({error:'こわれた'})}) as never);
  const view=render(<NativeWaveform {...props} viewport={waveformTileViewport(0,120,8,0,1600,132)!}/>);
  await waitFor(()=>expect(view.getByRole('img').getAttribute('data-native-waveform')).toBe('error'));
  await new Promise(done=>setTimeout(done,250));expect(fetcher).toHaveBeenCalledTimes(1);
  view.getByRole('button',{name:'audioの波形を再読み込み'}).click();
  await waitFor(()=>expect(view.getByRole('img').getAttribute('data-native-waveform')).toBe('ready'));
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('when one batch arrives and another fails, the failed rest is not asked again by itself; the retry button asks again',async()=>{
  const {props,fetcher,asked}=setup(),fine=fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async(input:string)=>new URL(input,'http://localhost').searchParams.get('startFrame')==='3840'
    ?({ok:false,status:500,json:async()=>({error:'こわれた'})}) as never:fine(input));
  const view=render(<NativeWaveform {...props} projectId="partial-failure" viewport={at(28600)}/>);
  await waitFor(()=>expect(view.getByRole('img').getAttribute('data-native-waveform')).toBe('error'));
  await new Promise(done=>setTimeout(done,300));
  expect(fetcher).toHaveBeenCalledTimes(2);
  fetcher.mockImplementation(fine);
  view.getByRole('button',{name:'audioの波形を再読み込み'}).click();
  await waitFor(()=>expect(view.getByRole('img').getAttribute('data-native-waveform')).toBe('ready'));
  expect(fetcher).toHaveBeenCalledTimes(3);expect(asked.at(-1)).toEqual({startFrame:3840,frameCount:80,bins:640});
});

it('tiles a mounted waveform is showing stay drawn when the shared LRU evicts them (no blank, no second request)',async()=>{
  const {props,fetcher,fillRect}=setup(),view=render(<NativeWaveform {...props} projectId="evicted" viewport={at(28600)}/>);
  await waitFor(()=>expect(view.getByRole('img').getAttribute('data-native-waveform')).toBe('ready'));
  expect(fetcher).toHaveBeenCalledTimes(2);
  for(let i=0;i<600;i++)putWaveformTile(`other-${i}`,[]);
  fillRect.mockClear();
  view.rerender(<NativeWaveform {...props} projectId="evicted" displayGain={2} viewport={at(28600)}/>);
  expect(view.getByRole('img').getAttribute('data-native-waveform')).toBe('ready');
  expect(fillRect.mock.calls.filter(([,,,height])=>height>0).length).toBeGreaterThan(0);
  await new Promise(done=>setTimeout(done,250));expect(fetcher).toHaveBeenCalledTimes(2);
});
