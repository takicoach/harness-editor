/**
 * OSS 利用者報告（2026-09-30）: 「映像の復号がタイムアウトしました」は読み込み・復号待ち・
 * 完了待ちのどこで止まっても同じ文言で、元の動画と軽量版のどちらを読んでいたかも分からず、
 * 報告から原因を切り分けられなかった。段階と読込元を文言に出す。
 */
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {DECODE_PROGRESS_TIMEOUT_MS,Mp4FrameSource,httpByteSource,type ByteSource} from './mp4FrameSource';
import {rational as r} from '../../core/sequence/time';

type Mode='stalled'|'flush-stalled'|'working';
let mode:Mode='stalled';
const sources:Mp4FrameSource[]=[];
const decoders:FakeDecoder[]=[];
class FakeDecoder extends EventTarget {
  state='unconfigured';decodeQueueSize=0;
  constructor(readonly callbacks:VideoDecoderInit){super();decoders.push(this);}
  configure(){this.state='configured';}
  decode(chunk:EncodedVideoChunk){
    this.decodeQueueSize++;
    if(mode==='working'){
      queueMicrotask(()=>{
        this.decodeQueueSize--;
        this.callbacks.output({timestamp:chunk.timestamp,codedWidth:2,codedHeight:2,close(){},clone(){return this;}} as unknown as VideoFrame);
        this.dispatchEvent(new Event('dequeue'));
      });
      return;
    }
    if(mode==='stalled')return;
    // 出力を溜めたまま（並べ替え待ち）受け付けだけ進め、完了待ち（flush）で止まる復号器。
    queueMicrotask(()=>{this.decodeQueueSize--;this.dispatchEvent(new Event('dequeue'));});
  }
  flush(){return new Promise<void>(()=>{});}
  close(){this.state='closed';}
}
const microtasks=async()=>{for(let i=0;i<16;i++)await Promise.resolve();};
function source(bytes:Partial<ByteSource>={},count=3){
  const samples=Array.from({length:count},(_,i)=>({timestamp:Math.round(i/30*1e6),identity:{sample:i,pts:r(i,30),duration:r(1,30)},sample:{is_sync:i===0,offset:i*4,size:4,duration:1,timescale:30}}));
  const Constructor=Mp4FrameSource as unknown as new(bytes:ByteSource,config:VideoDecoderConfig,samples:unknown[],budget:number)=>Mp4FrameSource;
  const value=new Constructor({size:count*4,read:async(start,end)=>new ArrayBuffer(end-start),...bytes},{codec:'avc1.42001e'},samples,32);
  sources.push(value);return value;
}
async function timeoutMessage(value:Mp4FrameSource):Promise<string>{
  const work=value.acquire(r(0)).then(()=>'',(error:Error)=>error.message);
  await microtasks();await vi.advanceTimersByTimeAsync(DECODE_PROGRESS_TIMEOUT_MS);
  return work;
}
beforeEach(()=>{
  vi.useFakeTimers();mode='stalled';decoders.length=0;
  vi.stubGlobal('VideoDecoder',FakeDecoder);
  vi.stubGlobal('EncodedVideoChunk',class {constructor(init:EncodedVideoChunkInit){Object.assign(this,init);}});
});
afterEach(()=>{for(const value of sources.splice(0))value.dispose();vi.useRealTimers();vi.unstubAllGlobals();});

it('読み込みで止まったら「読み込み」と読込元（元の動画）を出す',async()=>{
  const message=await timeoutMessage(source({origin:'original',read:()=>new Promise(()=>{})}));
  expect(message).toContain('映像の読み込みがタイムアウトしました');
  expect(message).toContain('元の動画');
});
it('復号器が進まなければ「復号」と読込元（軽量版）を出す',async()=>{
  const message=await timeoutMessage(source({origin:'proxy'}));
  expect(message).toContain('映像の復号がタイムアウトしました');
  expect(message).toContain('軽量版');
  expect(message).not.toContain('読み込み');
});
it('完了待ち（flush）で止まれば「完了待ち」と出す',async()=>{
  mode='flush-stalled';
  const message=await timeoutMessage(source({origin:'original'}));
  expect(message).toContain('映像の復号の完了待ちがタイムアウトしました');
});
it('読込元が分からない配信（旧サーバー・書き出し）では括弧書きを付けない',async()=>{
  const message=await timeoutMessage(source());
  expect(message).toBe('映像の復号がタイムアウトしました。再試行してください');
});

it('プレビュー配信の読込元ヘッダーを読む（映像専用の読み口への引き継ぎは videoOnlyMp4Bytes.test.ts）',async()=>{
  vi.useRealTimers();
  const fetchMock=vi.fn(async()=>new Response(new Uint8Array(1),{status:206,headers:{'content-range':'bytes 0-0/16','x-harness-preview-source':'proxy'}}));
  vi.stubGlobal('fetch',fetchMock);
  const bytes=await httpByteSource('/api/sequence/asset?id=p&asset=a&preview=1');
  expect(bytes.origin).toBe('proxy');
});

it.each(['stalled','flush-stalled'] as const)('releases a %s decoder on timeout and rejects late output before a successful retry',async stalledMode=>{
  mode=stalledMode;
  const value=source();
  expect(await timeoutMessage(value)).toContain('タイムアウト');
  expect(decoders).toHaveLength(1);
  expect(decoders[0]!.state).toBe('closed');
  expect(vi.getTimerCount()).toBe(0);
  const close=vi.fn();
  decoders[0]!.callbacks.output({timestamp:0,close} as unknown as VideoFrame);
  expect(close).toHaveBeenCalledTimes(1);
  mode='working';
  const retry=await value.acquire(r(0));
  expect(retry.identity.sample).toBe(0);
  expect(decoders).toHaveLength(2);
  retry.frame.close();value.dispose();
  expect(decoders.every(decoder=>decoder.state==='closed')).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it('aborts a stalled byte read on timeout and can read the same source on retry',async()=>{
  const signals:AbortSignal[]=[];
  const value=source({read:(start,end,signal)=>{
    if(signal)signals.push(signal);
    return signals.length===1?new Promise(()=>{}):Promise.resolve(new ArrayBuffer(end-start));
  }});
  expect(await timeoutMessage(value)).toContain('読み込み');
  expect(signals[0]?.aborted).toBe(true);
  expect(decoders).toHaveLength(0);
  mode='working';
  const retry=await value.acquire(r(0));
  expect(retry.identity.sample).toBe(0);retry.frame.close();
  expect(signals).toHaveLength(2);
});

it('settles a pending frame request immediately when disposed instead of waiting for its timeout',async()=>{
  const value=source();
  const work=value.acquire(r(0)).then(()=>'',(error:Error)=>error.message);
  await microtasks();value.dispose();
  expect(await work).toContain('閉じられています');
  expect(decoders.every(decoder=>decoder.state==='closed')).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});
