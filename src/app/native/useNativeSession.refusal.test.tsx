/** @vitest-environment jsdom */
import {act,cleanup,renderHook,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {F0} from '../../core/sequence/rippleScope.fixture';
import {useNativeSession} from './useNativeSession';
import {forgetRemembered} from './localApply';
vi.mock('../eventBus',()=>({useEventChannel:()=>{}}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();forgetRemembered();});
it('ロック中の段とのつながりで断った時の知らせは、名前とロックを外す案内つきの利用者の言葉（内部の言葉を出さない）',async()=>{
  const posts:string[]=[];
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{posts.push(new URL(url,'http://localhost').pathname);return {ok:true,status:200,json:async()=>({sessionId:'one',savedRevision:0,savedContentHash:'saved',canUndo:false,canRedo:false,dirty:false,replayed:false,document:F0()})};}));
  const h=renderHook(()=>useNativeSession('p',false,{current:new Set(['t','bgm'])}));await waitFor(()=>expect(h.result.current.state).not.toBeNull());
  let ok;await act(async()=>{ok=await h.result.current.execute({type:'ripple-delete',startFrame:30,endFrame:60,preserveTrackIds:['t','bgm']});});
  expect([ok,h.result.current.error,posts.some(p=>p.endsWith('/command'))]).toEqual([false,'ロック中の字幕のクリップ「字幕」とつながっているクリップ「原音」があるため、この編集はできません。字幕のロックを外してから、もう一度操作してください。',false]);
});
it('鍵が無い時にサーバーが依存で断っても、核の内部の言葉は出さず、ロックを外す案内も出さず、次にする事を 1 つ添える',async()=>{
  const doc=F0(),names=doc.clips.slice(0,2).map(c=>c.name);
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
    const route=new URL(url,'http://localhost').pathname;
    if(route.endsWith('/command'))return {ok:false,status:400,json:async()=>({error:'時間編集しない段の参照を維持できません',code:'PROTECTED_DEPENDENCY',targets:doc.clips.slice(0,2).map(c=>c.id)})};
    return {ok:true,status:200,json:async()=>({sessionId:'one',savedRevision:0,savedContentHash:'saved',canUndo:false,canRedo:false,dirty:false,replayed:false,document:doc})};
  }));
  const h=renderHook(()=>useNativeSession('p',false,{current:new Set<string>()}));await waitFor(()=>expect(h.result.current.state).not.toBeNull());
  let ok;await act(async()=>{ok=await h.result.current.execute({type:'ripple-delete',startFrame:30,endFrame:60});});
  expect([ok,h.result.current.error]).toEqual([false,`クリップ「${names[0]}」「${names[1]}」がつながっているため、この編集はできません。位置か範囲を変えて、もう一度操作してください。`]);
});
