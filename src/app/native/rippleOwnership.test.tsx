/** @vitest-environment jsdom */
import {act,cleanup,fireEvent,render,renderHook,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {historicalWithNewN} from '../../core/sequence/rippleOwnershipO4.fixture';
import {parseSequence,serializeSequence} from '../../core/sequence/validate';
import {SequenceError} from '../../core/sequence/errors';
import {scopedRipplePlan,scopedTrimPlan,checkRippleDependency} from './editing/rippleLockPlan';
import * as plans from './editing/rippleLockPlan';
import {useNativeSession} from './useNativeSession';
import {NativeTimeline,RIPPLE_NOTICE} from './NativeTimeline';
import {nativeRequest,NativeApiError} from './api';
import {forgetRemembered} from './localApply';
vi.mock('../eventBus',()=>({useEventChannel:()=>{}}));
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();forgetRemembered();});
const notice='過去の完成尺の所有元を特定できないため、この役割変更はできません';
const old=()=>parseSequence(readFileSync('src/core/sequence/__fixtures__/ownership-v1-documents/cut.json','utf8'));
const register={type:'register-native-speed' as const,groupId:'g',mainClipIds:['v1'],mainAudioBindings:[{audioClipId:'a1',providerId:'v1'}]};

it('O4-U01 zero-lock planning rejects old C without clearing marks or preparing a seek',()=>{
  const document=historicalWithNewN(),bytes=serializeSequence(document),plan={command:register,clearMarks:true,seekTo:20};
  expect(()=>checkRippleDependency(document,register)).toThrow(SequenceError);
  expect(scopedRipplePlan(document,plan,new Set())).toEqual({notice});
  expect(plan).toEqual({command:register,clearMarks:true,seekTo:20});expect(serializeSequence(document)).toBe(bytes);
});
it('O4-U02 the actual ordinary fallback of a registered ripple trim keeps ownership refusal',()=>{
  const document=old(),bytes=serializeSequence(document);
  const result=scopedTrimPlan(document,{type:'trim',clipId:'a1',edge:'end',frame:20,ripple:true,linked:false},new Set());
  expect(result).toMatchObject({kind:'reject',reason:'ownership',targets:expect.arrayContaining([expect.any(String)])});
  expect(serializeSequence(document)).toBe(bytes);
});
it.each(['execute','executeAt'] as const)('O4-U03 %s with empty locks never sends refused ownership or changes the current snapshot',async method=>{
  const document=historicalWithNewN(),bytes=serializeSequence(document),sent:string[]=[];
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{const path=new URL(url,'http://localhost').pathname;sent.push(path);return {ok:true,status:200,json:async()=>({sessionId:'s',document,savedRevision:document.revision,savedContentHash:'saved',dirty:false,canUndo:false,canRedo:false,replayed:false})};}));
  const view=renderHook(()=>useNativeSession('p',false));await waitFor(()=>expect(view.result.current.state).not.toBeNull());sent.length=0;
  const initial=view.result.current.state;let result:unknown;
  await act(async()=>{result=method==='execute'?await view.result.current.execute(register,()=>true):await view.result.current.executeAt(register,{sessionId:'s',revision:document.revision});});
  expect(result).toBe(method==='execute'?false:'failed');expect(sent).toEqual([]);expect(view.result.current.error).toBe(notice);expect(view.result.current.state).toBe(initial);expect(serializeSequence(view.result.current.state!.document)).toBe(bytes);
});
it('O4-U04 keyboard trim stops before ordinary trim or seek when its preflight rejects ownership',async()=>{
  vi.stubGlobal('ResizeObserver',class{observe(){} disconnect(){}});
  vi.spyOn(plans,'scopedTrimPlan').mockReturnValue({kind:'reject',reason:'ownership',targets:['old-owner']});
  const document=old(),onCommand=vi.fn(async()=>true),onSeek=vi.fn(),onRange=vi.fn();
  const view=render(<NativeTimeline projectId="p" document={document} waveform="standard" frame={10} selected={[]} range={{startFrame:5,endFrame:15,trackId:'v'}} tool="select" zoom={1} snap={false} onSelect={vi.fn()} onRange={onRange} onSeek={onSeek} onDrop={vi.fn()} onCommand={onCommand}/>);
  await act(async()=>{fireEvent.keyDown(view.getAllByRole('button',{name:'原音の終了位置を調整'})[0]!,{key:'ArrowLeft'});});
  expect(onCommand).not.toHaveBeenCalled();expect(onSeek).not.toHaveBeenCalled();expect(onRange).not.toHaveBeenCalled();expect(view.getByRole('status').textContent).toContain(RIPPLE_NOTICE.ownership);
});
it('O4-U05 server fallback preserves the same code, targets and refusal notice',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:false,status:400,json:async()=>({code:'COMPLETION_OWNERSHIP_UNKNOWN',targets:['rco-old'],error:notice})})));
  await expect(nativeRequest('p','/command',{})).rejects.toMatchObject({code:'COMPLETION_OWNERSHIP_UNKNOWN',targets:['rco-old'],status:400,message:notice});
  expect(new NativeApiError(notice,400,'COMPLETION_OWNERSHIP_UNKNOWN',['rco-old']).message).toBe(notice);
});
