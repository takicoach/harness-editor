/** @vitest-environment jsdom */
import {act,cleanup,renderHook,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import type {SequenceCommand} from '../../core/sequence/commands';
import type {SequenceDocument} from '../../core/sequence/model';
import {F0,scopedCut} from '../../core/sequence/rippleScope.fixture';
import {forgetRemembered} from './localApply';
import {checkRippleDependency} from './editing/rippleLockPlan';
import {NO_LOCKS} from './editing/trackLock';
import {useNativeSession} from './useNativeSession';

/**
 * C2 M6: 送る前の依存の確かめ（checkRippleDependency）は、記録もロックも無い時は核を当てない。
 * 記録がある時も、同じ文書へ同じ命令を当てるのは 1 回だけ（画面の確かめ・送信の直前・照合で使い回す）。
 */
const clientApplications=vi.hoisted(()=>({count:0}));
vi.mock('../../core/sequence/commands',async original=>{
  const real=await original<typeof import('../../core/sequence/commands')>();
  return {...real,
    applySequenceCommand:(...args:Parameters<typeof real.applySequenceCommand>)=>{clientApplications.count++;return real.applySequenceCommand(...args);},
    applySequenceCommandDetailed:(...args:Parameters<typeof real.applySequenceCommandDetailed>)=>{clientApplications.count++;return real.applySequenceCommandDetailed(...args);}};
});
vi.mock('../eventBus',()=>({useEventChannel:()=>{}}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();forgetRemembered();clientApplications.count=0;});
const hashOf=(text:string)=>bytesToHex(sha256(new TextEncoder().encode(text)));

/** サーバーの代わり。命令は本物の核（数えない方）で適用し、内容ハッシュだけを返す。 */
async function setup(initial:SequenceDocument){
  const real=await vi.importActual<typeof import('../../core/sequence/commands')>('../../core/sequence/commands');
  let server=initial;
  const session={sessionId:'one',savedRevision:0,savedContentHash:'saved',canUndo:true,canRedo:false,dirty:true,replayed:false};
  vi.stubGlobal('fetch',vi.fn(async(url:string,options?:RequestInit)=>{
    const body=options?.body?JSON.parse(String(options.body)) as Record<string,unknown>:{},route=new URL(url,'http://localhost').pathname.replace('/api/sequence','');
    const reply=(value:unknown)=>({ok:true,status:200,json:async()=>value});
    if(route==='/command'){const applied=real.applySequenceCommandDetailed(server,body.command as SequenceCommand);server=applied.document;
      return reply({...session,executionId:body.executionId,appliedRevision:server.revision,changed:true,contentHash:hashOf(applied.content)});}
    return reply({...session,document:server});
  }));
  const view=renderHook(()=>useNativeSession('p',false,{current:NO_LOCKS}));
  await waitFor(()=>expect(view.result.current.state).not.toBeNull());
  return view;
}
const split:SequenceCommand={type:'split',clipIds:['music'],frame:90};

it('記録もロックも無い文書: 確かめは核を当てず、送信後の照合の 1 回だけ（第 3 段 d の前と同じ）',async()=>{
  const view=await setup(F0());
  clientApplications.count=0;
  checkRippleDependency(view.result.current.state!.document,split);
  expect(clientApplications.count).toBe(0);
  await act(async()=>{expect(await view.result.current.execute(split)).toBe(true);});
  expect(clientApplications.count).toBe(1);
});
it('記録がある文書: 画面の確かめ・送信の直前・照合で、同じ命令を同じ文書へ当てるのは 1 回',async()=>{
  const recorded=scopedCut(F0(),30,60,['bgm']);
  expect(recorded.rippleCompletion).toBeDefined();
  const view=await setup(recorded);
  clientApplications.count=0;
  checkRippleDependency(view.result.current.state!.document,split);
  await act(async()=>{expect(await view.result.current.execute(split)).toBe(true);});
  expect(clientApplications.count).toBe(1);
});
