/** @vitest-environment jsdom */
import {cleanup,renderHook} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {useAiFocus} from './useAiFocus';
import type {AiScreen} from '../shared/aiFocus';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const screen=(playheadSec:number):AiScreen=>({projectId:'p',projectName:'p',mode:'video',target:null,playheadSec,selection:[],materials:''} as AiScreen);

it('送る時に live があれば、最後の描画の画面ではなく今の画面（再生中の今の位置）を送る',()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>new Response('{}')));
  let now=1.5;
  const {result}=renderHook(()=>useAiFocus(screen(0),()=>screen(now)));
  expect(result.current.beat().screen?.playheadSec).toBe(1.5);
  now=7.2;
  expect(result.current.beat().screen?.playheadSec).toBe(7.2);
  // 描き直しの値（screen）は変えない
  expect(result.current.screen?.playheadSec).toBe(0);
});

it('live が無ければ最後の描画の画面を送る（今までどおり）',()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>new Response('{}')));
  const {result}=renderHook(()=>useAiFocus(screen(3)));
  expect(result.current.beat().screen?.playheadSec).toBe(3);
});
