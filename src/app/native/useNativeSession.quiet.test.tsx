/** @vitest-environment jsdom */
import {act,cleanup,renderHook,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {useNativeSession} from './useNativeSession';
import type {NativeSession} from './api';
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
function setup(reply:{status:number;json:unknown}){
 const state:NativeSession={sessionId:'session-a',document:{schemaVersion:2,id:'a',name:'x',revision:9,fps:{num:30,den:1},resolution:{width:640,height:360},sequenceEndFrame:0,background:'#000',clips:[],tracks:[],assets:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}},savedRevision:9,savedContentHash:'h',dirty:false,canUndo:true,canRedo:false};
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
  const route=new URL(url,'http://localhost').pathname;
  if(route.endsWith('/command'))return {ok:false,status:reply.status,json:async()=>reply.json};
  return {ok:true,json:async()=>structuredClone(state)};
 }));
 return renderHook(()=>useNativeSession('p'));
}
const refusal={status:400,json:{error:'転換の途中では分割できません',code:'TRANSITION_INTERSECTION',targets:[]}};
it('quiet が真を返した失敗は共有のエラーに書かず、code 付きの失敗を quiet へ渡す',async()=>{
  const view=setup(refusal);await waitFor(()=>expect(view.result.current.state).not.toBeNull());
  const seen:unknown[]=[];let ok;
  await act(async()=>{ok=await view.result.current.execute({type:'undo'},error=>{seen.push(error);return true;});});
  expect(ok).toBe(false);expect((seen[0] as {code?:string}).code).toBe('TRANSITION_INTERSECTION');expect(view.result.current.error).toBeNull();
});
it('quiet が無ければ従来どおり共有のエラーに書く',async()=>{
  const view=setup(refusal);await waitFor(()=>expect(view.result.current.state).not.toBeNull());
  await act(async()=>{await view.result.current.execute({type:'undo'});});
  expect(view.result.current.error).toContain('転換');
});
