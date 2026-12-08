import {afterEach,expect,it,vi} from 'vitest';
import {NativeApiError,openNativeSequence} from './api';

// 案件を開く時の文書の受け取りは 1 回（2026-11-18）。文書が無い案件だけ null（移行の案内）、ほかの失敗は今までどおり投げる。
afterEach(()=>vi.unstubAllGlobals());
const reply=(status:number,body:unknown)=>vi.fn(async(_url:string,_init?:RequestInit)=>({ok:status<400,status,json:async()=>body}));

it('開く時は /session を印（missingOk）付きで 1 回だけ呼び、文書を GET で先に読まない',async()=>{
  const fetch=reply(200,{sessionId:'s',document:{id:'d'}});vi.stubGlobal('fetch',fetch);
  expect(await openNativeSequence('p')).toEqual({sessionId:'s',document:{id:'d'}});
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0]![0]).toBe('/api/sequence/session?id=p');
  expect(fetch.mock.calls[0]![1]?.method).toBe('POST');expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body))).toEqual({missingOk:true});
});
it('新形式の文書が無い（{ document: null }）時は null',async()=>{
  vi.stubGlobal('fetch',reply(200,{document:null}));
  expect(await openNativeSequence('p')).toBeNull();
});
it('失敗（案件が無い・壊れた文書・外部での変更）は投げる',async()=>{
  for(const [status,body] of [[404,{error:'案件が見つかりません'}],[422,{error:'文書が壊れています'}],[409,{error:'外部で変更されています',code:'REVISION_CONFLICT'}]] as const){
    vi.stubGlobal('fetch',reply(status,body));
    await expect(openNativeSequence('p')).rejects.toBeInstanceOf(NativeApiError);
  }
});
