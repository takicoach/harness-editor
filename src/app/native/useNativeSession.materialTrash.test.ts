/** @vitest-environment jsdom */
import {act,cleanup,renderHook,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {useNativeSession} from './useNativeSession';

/**
 * 素材のゴミ箱の「復元」: ファイルを戻すのと文書へ入れるのはサーバーの 1 回の要求（/asset-trash/restore）。
 * 画面はいまの編集版と実行 ID を付けて送り、返った状態をそのまま受け取る（登録を後追いしない）。断られたら理由を返す。
 */
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const session=(revision:number,assets:unknown[]=[])=>({sessionId:'s',document:{schemaVersion:2,id:'d',name:'x',revision,fps:{num:30,den:1},resolution:{width:320,height:180},sequenceEndFrame:0,background:'#000',
  clips:[],tracks:[],assets,transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}},savedRevision:0,savedContentHash:'h',canUndo:false,canRedo:false,dirty:revision>0});
const effect={id:'media-1',kind:'media',file:'.harness/assets/a.wav',name:'効果音.wav',fingerprint:'a',streams:[]};
function setup(reply:{status:number;json:unknown}){
  const sent:Array<Record<string,unknown>>=[];
  vi.stubGlobal('fetch',vi.fn(async(url:string,options?:RequestInit)=>{
    const route=new URL(url,'http://localhost').pathname.replace('/api/sequence','');
    if(route==='/asset-trash/restore'){sent.push(JSON.parse(String(options?.body)));return {ok:reply.status<400,status:reply.status,json:async()=>reply.json};}
    return {ok:true,status:200,json:async()=>session(3)};
  }));
  return {sent,view:renderHook(()=>useNativeSession('p'))};
}
it('復元はいまの版と実行 ID を付けて送り、返った状態（素材が入った版）をそのまま受け取る',async()=>{
  const h=setup({status:200,json:{...session(4,[effect]),assetId:'media-1',executionId:'x',appliedRevision:4,changed:true,replayed:false}});
  await waitFor(()=>expect(h.view.result.current.state).not.toBeNull());
  let result;await act(async()=>{result=await h.view.result.current.restoreFromTrash('entry-1');});
  expect(result).toEqual({ok:true,assetId:'media-1'});
  expect(h.sent).toEqual([{sessionId:'s',expectedRevision:3,executionId:expect.any(String),entryId:'entry-1'}]);
  expect(h.view.result.current.state?.document.revision).toBe(4);
  expect(h.view.result.current.state?.document.assets.map(asset=>asset.id)).toEqual(['media-1']);
});
it('断られたら理由を返し、共有のエラーにも書かず、文書は変わらない',async()=>{
  const h=setup({status:409,json:{error:'「効果音.wav」を文書へ入れられなかったため、ゴミ箱に戻しました（編集内容が更新されています）。もう一度「復元」を押してください'}});
  await waitFor(()=>expect(h.view.result.current.state).not.toBeNull());
  let result;await act(async()=>{result=await h.view.result.current.restoreFromTrash('entry-1');});
  expect(result).toEqual({ok:false,message:'「効果音.wav」を文書へ入れられなかったため、ゴミ箱に戻しました（編集内容が更新されています）。もう一度「復元」を押してください'});
  expect(h.view.result.current.error).toBeNull();
  expect(h.view.result.current.state?.document.revision).toBe(3);
});
