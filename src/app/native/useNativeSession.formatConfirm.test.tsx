/** @vitest-environment jsdom */
import {act,cleanup,renderHook,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {applySequenceCommandDetailed,type SequenceCommand} from '../../core/sequence/commands';
import {useNativeSession} from './useNativeSession';
import {forgetRemembered} from './localApply';
import {labDocument,withMusic,withoutMain} from './editing/__fixtures__/lab';
vi.mock('../eventBus',()=>({useEventChannel:()=>{}}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();forgetRemembered();localStorage.clear();});
const hashOf=(text:string)=>bytesToHex(sha256(new TextEncoder().encode(text)));
/** 動画から作った形（版 2）。サーバーは受けた命令を同じ核で適用する。送られた命令の数を数える。 */
function setup(locks:string[],project='p'){
  const initial=withoutMain(withMusic(labDocument()));let server=initial;let sent=0;
  const session={sessionId:'one',savedRevision:0,savedContentHash:'saved',canUndo:true,canRedo:false,dirty:true,replayed:false};
  vi.stubGlobal('fetch',vi.fn(async(url:string,options?:RequestInit)=>{
    const body=options?.body?JSON.parse(String(options.body)) as Record<string,unknown>:{},route=new URL(url,'http://localhost').pathname.replace('/api/sequence','');
    const reply=(value:unknown)=>({ok:true,status:200,json:async()=>value});
    if(route==='/command'){
      sent++;const before=server;const applied=applySequenceCommandDetailed(server,body.command as SequenceCommand);server=applied.document;
      return reply({...session,executionId:body.executionId,appliedRevision:server.revision,changed:applied.document!==before,contentHash:hashOf(applied.content)});
    }
    return reply({...session,document:server});
  }));
  const view=renderHook(({id})=>useNativeSession(id,false,{current:new Set(locks)}),{initialProps:{id:project}});
  return {view,sent:()=>sent,doc:()=>server,reset:()=>{server=initial;},setServer:(next:typeof initial)=>{server=next;}};
}
const lockedDelete=(doc:ReturnType<typeof labDocument>):SequenceCommand=>({type:'ripple-delete',startFrame:30,endFrame:60,preserveTrackIds:doc.tracks.filter(t=>t.id==='a2').map(t=>t.id)});
const ready=async(h:ReturnType<typeof setup>)=>{await waitFor(()=>expect(h.view.result.current.state).not.toBeNull());return h.view.result.current.state!.document;};
const start=(h:ReturnType<typeof setup>,command:SequenceCommand)=>{let result:Promise<boolean>|undefined;act(()=>{result=h.view.result.current.execute(command);});return result!;};
const answer=async(h:ReturnType<typeof setup>,proceed:boolean)=>{await waitFor(()=>expect(h.view.result.current.formatPrompt).not.toBeNull());await act(async()=>{h.view.result.current.formatPrompt!.resolve(proceed);});};

it('版 2 が版 3 になる命令は、送る前に確認を出す。やめると何も送らず、文書も知らせも変えない',async()=>{
  const h=setup(['a2']);const before=await ready(h);
  expect(applySequenceCommandDetailed(before,lockedDelete(before)).document.schemaVersion).toBe(3);
  const result=start(h,lockedDelete(before));
  await waitFor(()=>expect(h.view.result.current.formatPrompt).not.toBeNull());
  expect(h.sent()).toBe(0);
  await answer(h,false);
  expect([await result,h.sent(),h.view.result.current.state!.document,h.view.result.current.error,h.view.result.current.lockNotice,h.view.result.current.committedUnverified(),h.view.result.current.busy,h.view.result.current.formatPrompt]).toEqual([false,0,before,null,null,false,false,null]);
  // 「やめた」は呼び手が読める印として残り、次の実行が始まると消える（失敗の文を出さない入口がこれを見る）
  expect(h.view.result.current.declined()).toBe(true);
  await act(async()=>{await h.view.result.current.execute({type:'set-track-enabled',trackId:'a2',enabled:true} as SequenceCommand);});
  expect(h.view.result.current.declined()).toBe(false);
});
it('続けると送られ、同じ案件では 2 回目に聞かない。保存の鍵は増やさない',async()=>{
  const h=setup(['a2']);const before=await ready(h);
  const first=start(h,lockedDelete(before));await answer(h,true);
  expect([await first,h.sent(),h.view.result.current.state!.document.schemaVersion]).toEqual([true,1,3]);
  // 取り消しで版 2 に戻った状態（文書だけ版 2 の物に差し替える）
  const v3=h.view.result.current.state!;
  const restored={...before,revision:v3.document.revision+1};h.setServer(restored);
  act(()=>{h.view.result.current.accept({...v3,document:restored});});
  expect(h.view.result.current.state!.document.schemaVersion).toBe(2);
  let again=false;await act(async()=>{again=await h.view.result.current.execute(lockedDelete(h.view.result.current.state!.document));});
  expect([again,h.view.result.current.formatPrompt,localStorage.length]).toEqual([true,null,0]);
});
it('案件を替えると、その案件で初めての時にまた聞く',async()=>{
  const h=setup(['a2']);const before=await ready(h);
  const first=start(h,lockedDelete(before));await answer(h,true);await first;
  h.reset();h.view.rerender({id:'q'});const next=await waitFor(()=>{const d=h.view.result.current.state?.document;expect(d?.schemaVersion).toBe(2);return d!;});
  void start(h,lockedDelete(next));
  await waitFor(()=>expect(h.view.result.current.formatPrompt).not.toBeNull());
  await answer(h,false);
});
it('鍵を閉じていない時・版 3 にならない命令・既に版 3 の文書では出さない（今までどおり送る）',async()=>{
  const none=setup([]);const doc=await ready(none);
  let ok=false;await act(async()=>{ok=await none.view.result.current.execute(lockedDelete(doc));});
  expect([ok,none.sent(),none.view.result.current.formatPrompt]).toEqual([true,1,null]);
  cleanup();
  const plain=setup(['a2']);await ready(plain);
  await act(async()=>{ok=await plain.view.result.current.execute({type:'set-track-enabled',trackId:'a2',enabled:true} as SequenceCommand);});
  expect([ok,plain.view.result.current.formatPrompt,plain.view.result.current.state!.document.schemaVersion]).toEqual([true,null,2]);
});
it('確認を出す前に写しの名前をサーバーに聞き、窓に渡す。聞けない時は名前なしで確認を出す',async()=>{
  const h=setup(['a2']);const before=await ready(h);
  const base=globalThis.fetch as unknown as (url:string,options?:RequestInit)=>Promise<unknown>;
  const asked:string[]=[];let fail=false;
  vi.stubGlobal('fetch',vi.fn(async(url:string,options?:RequestInit)=>{
    if(new URL(url,'http://localhost').pathname==='/api/sequence/format3-copy-name'){
      asked.push(new URL(url,'http://localhost').searchParams.get('id')??'');
      if(fail)throw new Error('offline');
      return {ok:true,status:200,json:async()=>({name:'project.v2.before-format3.json'})};
    }
    return base(url,options);
  }));
  const first=start(h,lockedDelete(before));
  await waitFor(()=>expect(h.view.result.current.formatPrompt).not.toBeNull());
  expect([asked,h.view.result.current.formatPrompt!.copyName,h.sent()]).toEqual([['p'],'project.v2.before-format3.json',0]);
  await answer(h,false);expect(await first).toBe(false);
  fail=true;
  const second=start(h,lockedDelete(before));
  await waitFor(()=>expect(h.view.result.current.formatPrompt).not.toBeNull());
  expect(h.view.result.current.formatPrompt!.copyName).toBeNull();
  await answer(h,false);expect(await second).toBe(false);
});
