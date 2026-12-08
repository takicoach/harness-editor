/** @vitest-environment jsdom */
import {act,cleanup,renderHook,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {applySequenceCommandDetailed,type SequenceCommand} from '../../core/sequence/commands';
import {useNativeSession} from './useNativeSession';
import {answerFormatConfirm} from './editing/__fixtures__/answerFormat';
import {forgetRemembered} from './localApply';
import {lockedChangedAfterNotice} from './editing/trackLock';
import {labDocument,withMusic,withoutMain} from './editing/__fixtures__/lab';
vi.mock('../eventBus',()=>({useEventChannel:()=>{}}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();forgetRemembered();});
const hashOf=(text:string)=>bytesToHex(sha256(new TextEncoder().encode(text)));
const COMMITTED='編集は反映されました。結果が予想と違うため、最新の状態を読み直しました。内容を確かめ、違っていれば取り消し（⌘Z）で戻してください。';
/** 動画から作った形（主の記録なし・BGM の a2）。サーバーは受けた命令を同じ核で適用する。mode は照合の食い違い方。 */
function setup(mode:'wrong-execution-id'|'ignores-scope'|'honest'){
  const initial=withoutMain(withMusic(labDocument()));let server=initial;let refreshes=0;
  const session={sessionId:'one',savedRevision:0,savedContentHash:'saved',canUndo:true,canRedo:false,dirty:true,replayed:false};
  vi.stubGlobal('fetch',vi.fn(async(url:string,options?:RequestInit)=>{
    const body=options?.body?JSON.parse(String(options.body)) as Record<string,unknown>:{},route=new URL(url,'http://localhost').pathname.replace('/api/sequence','');
    const reply=(value:unknown)=>({ok:true,status:200,json:async()=>value});
    if(route==='/command'){
      const sent=body.command as SequenceCommand&{preserveTrackIds?:string[]};
      const {preserveTrackIds:_ids,...ignored}=sent as {preserveTrackIds?:string[]}&SequenceCommand;
      const before=server;const applied=applySequenceCommandDetailed(server,mode==='ignores-scope'?ignored as SequenceCommand:sent);server=applied.document;
      return reply({...session,executionId:mode==='wrong-execution-id'?'another':body.executionId,appliedRevision:server.revision,changed:applied.document!==before,contentHash:hashOf(applied.content)});
    }
    if(route==='/session/status')refreshes++;
    return reply({...session,document:server});
  }));
  const view=renderHook(()=>answerFormatConfirm(useNativeSession('p',false,{current:new Set(['a2'])})));
  return {view,refreshes:()=>refreshes,doc:()=>server};
}
const command=(doc:ReturnType<typeof labDocument>):SequenceCommand=>({type:'ripple-delete',startFrame:30,endFrame:60,preserveTrackIds:doc.tracks.filter(t=>t.id==='a2').map(t=>t.id)});
it('確定済みで照合できなかった時は、確定した事を伝える 1 つの知らせを出し、確定済みと区別して返す（ロックの段は動いていない）',async()=>{
  const h=setup('wrong-execution-id');await waitFor(()=>expect(h.view.result.current.state).not.toBeNull());
  const before=h.view.result.current.state!.document;let ok;
  await act(async()=>{ok=await h.view.result.current.execute(command(before));});
  expect([ok,h.view.result.current.committedUnverified(),h.view.result.current.error,h.view.result.current.lockNotice?.message,h.refreshes(),h.view.result.current.state!.document.revision]).toEqual([false,true,null,COMMITTED,1,h.doc().revision]);
});
it('読み直した文書でロック中の段が変わっていた時は、ロックの知らせだけを出す',async()=>{
  const h=setup('ignores-scope');await waitFor(()=>expect(h.view.result.current.state).not.toBeNull());
  const before=h.view.result.current.state!.document;let ok;
  await act(async()=>{ok=await h.view.result.current.execute(command(before));});
  const name=before.tracks.find(t=>t.id==='a2')!.name;
  expect([ok,h.view.result.current.committedUnverified(),h.view.result.current.error,h.view.result.current.lockNotice?.message]).toEqual([false,true,null,lockedChangedAfterNotice([name])]);
});
it('次の操作が始まると、確定済みの印と知らせは消える',async()=>{
  const h=setup('wrong-execution-id');await waitFor(()=>expect(h.view.result.current.state).not.toBeNull());
  const before=h.view.result.current.state!.document;
  await act(async()=>{await h.view.result.current.execute(command(before));});
  await act(async()=>{await h.view.result.current.execute({type:'set-track-enabled',trackId:'a2',enabled:true} as SequenceCommand);});
  expect([h.view.result.current.committedUnverified(),h.view.result.current.lockNotice]).toEqual([false,null]);
});
it('核が何もしなかった（版が進まない）時は成功のまま返し、何も変わらなかった事を区別して返す。次の操作で戻る',async()=>{
  const h=setup('honest');await waitFor(()=>expect(h.view.result.current.state).not.toBeNull());
  const before=h.view.result.current.state!.document;let ok;
  await act(async()=>{ok=await h.view.result.current.execute({type:'ripple-delete',startFrame:300,endFrame:310,preserveTrackIds:before.tracks.map(t=>t.id)});});
  expect([ok,h.view.result.current.unchanged(),h.view.result.current.state!.document.revision]).toEqual([true,true,before.revision]);
  await act(async()=>{ok=await h.view.result.current.execute(command(before));});
  expect([ok,h.view.result.current.unchanged()]).toEqual([true,false]);
});
