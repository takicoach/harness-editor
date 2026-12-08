/** @vitest-environment jsdom */
import {act,cleanup,renderHook,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {useNativeSession} from './useNativeSession';
import type {NativeSession} from './api';
import {applySequenceCommandDetailed,type SequenceCommand} from '../../core/sequence/commands';
import {sequenceContentBytes} from '../../core/sequence/validate';
import {fixture} from '../../core/sequence/fixtures';
import {forgetRemembered} from './localApply';
import {opTimingRecords,resetOpTimings} from './opTiming';
vi.mock('../eventBus',()=>({useEventChannel:()=>{}}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();forgetRemembered();resetOpTimings();});

const hashOf=(text:string)=>bytesToHex(sha256(new TextEncoder().encode(text)));
/** サーバーの代わり: 受けた命令を同じレデューサーで適用し、omitDocument なら文書を省いて contentHash を返す。元に戻すは履歴の直前の文書へ戻す。 */
function setup(config:{wrongHash?:boolean;wrongUndoHash?:boolean;historyVisible?:{current:boolean}}={}){
  const state:NativeSession={sessionId:'one',document:fixture(),savedRevision:0,savedContentHash:'saved',canUndo:false,canRedo:false,dirty:false};
  let server=fixture();const history:ReturnType<typeof fixture>[]=[];const bodies:Array<{url:string;body:Record<string,unknown>}>=[];
  vi.stubGlobal('fetch',vi.fn(async(url:string,options?:RequestInit)=>{
    const body=options?.body?JSON.parse(String(options.body)) as Record<string,unknown>:{};bodies.push({url,body});
    const reply=(value:unknown)=>({ok:true,json:async()=>value});
    if(url.includes('/session/history'))return reply({sessionId:'one',revision:server.revision,history:{entries:['delete'],cursor:history.length}});
    if(url.includes('/session/status'))return reply({...state,document:{...server,name:'server truth'},dirty:server.revision>0,canUndo:server.revision>0});
    if(url.includes('/command')){
      const command=body.command as SequenceCommand|{type:'undo'};
      const common=(changed:boolean,redo:boolean)=>({sessionId:'one',savedRevision:0,savedContentHash:'saved',canUndo:history.length>0,canRedo:redo,dirty:true,executionId:body.executionId,appliedRevision:server.revision,changed,replayed:false,
        ...(config.historyVisible && body.omitHistory!==true?{history:{entries:['delete'],cursor:history.length}}:{})});
      if(command.type==='undo'){
        const previous=history.pop();
        if(previous)server={...previous,revision:server.revision+1};
        if(body.omitDocument===true)return reply({...common(!!previous,true),contentHash:config.wrongUndoHash?'0'.repeat(64):hashOf(sequenceContentBytes(server))});
        return reply({...common(!!previous,true),document:server});
      }
      history.push(server);const applied=applySequenceCommandDetailed(server,command);server=applied.document;
      if(body.omitDocument===true)return reply({...common(true,false),contentHash:config.wrongHash?'0'.repeat(64):hashOf(applied.content)});
      return reply({...common(true,false),document:server});
    }
    return reply(state);
  }));
  const view=renderHook(()=>useNativeSession('a',false,undefined,config.historyVisible));
  return {view,state,bodies};
}

it('requests history only while the panel needs it and fills it without fetching the document',async()=>{
  const historyVisible={current:false},h=setup({historyVisible});
  await waitFor(()=>expect(h.view.result.current.state).not.toBeNull());
  await act(async()=>{await h.view.result.current.execute({type:'delete',clipIds:['music']});});
  expect(h.bodies.find(entry=>entry.url.includes('/command'))?.body.omitHistory).toBe(true);
  expect(h.view.result.current.state?.history).toBeUndefined();
  historyVisible.current=true;
  const document=h.view.result.current.state?.document;
  await act(async()=>{await h.view.result.current.refreshHistory(new AbortController().signal);});
  expect(h.view.result.current.state?.history).toEqual({entries:['delete'],cursor:1});
  expect(h.view.result.current.state?.document).toBe(document);
  await act(async()=>{await h.view.result.current.execute({type:'undo'});});
  expect(h.bodies.filter(entry=>entry.url.includes('/command')).at(-1)?.body.omitHistory).toBeUndefined();
  expect(h.view.result.current.state?.history).toEqual({entries:['delete'],cursor:0});
});

it('applies the command locally, keeps untouched objects, and never receives the document when the hashes agree',async()=>{
  const h=setup();await waitFor(()=>expect(h.view.result.current.state).not.toBeNull());
  const before=h.view.result.current.state!.document;
  let ok=false;await act(async()=>{ok=await h.view.result.current.execute({type:'delete',clipIds:['music']});});
  expect(ok).toBe(true);
  const sent=h.bodies.find(b=>b.url.includes('/command'))!;
  expect(sent.body.omitDocument).toBe(true);expect(sent.body.expectedRevision).toBe(0);
  const after=h.view.result.current.state!;
  expect(after.document.revision).toBe(1);
  expect(after.document.clips.map(c=>c.id)).toEqual(['video','audio','telop']);
  // 文書は受信していないので、触っていない部分は前の状態と同じオブジェクト。
  expect(after.document.transcripts).toBe(before.transcripts);
  expect(after.document.clips.find(c=>c.id==='video')).toBe(before.clips.find(c=>c.id==='video'));
  expect(after.canUndo).toBe(true);expect(after.dirty).toBe(true);
  expect(h.bodies.some(b=>b.url.includes('/session/status'))).toBe(false);
  expect(opTimingRecords().at(-1)?.counts.documentRefetch).toBeUndefined();
});
it('fetches the whole state when the server hash differs from the local result',async()=>{
  const h=setup({wrongHash:true});await waitFor(()=>expect(h.view.result.current.state).not.toBeNull());
  await act(async()=>{await h.view.result.current.execute({type:'delete',clipIds:['music']});});
  await waitFor(()=>expect(h.view.result.current.state?.document.name).toBe('server truth'));
  expect(h.view.result.current.state?.document.revision).toBe(1);
  expect(h.bodies.filter(b=>b.url.includes('/session/status')).at(-1)?.body).toEqual({sessionId:'one'});
  // 第7弾: 計測の記録に全文の取り直しが残る（手元の適用が使えなかった操作を数値で見分ける）。
  expect(opTimingRecords().at(-1)?.counts.documentRefetch).toBe(1);
});
// 第5弾: 元に戻すの応答も文書を省き、画面が直近に持っていた文書（内容ハッシュが一致）を版だけ付け替えて採用する。
it('undo adopts the remembered document when the hash matches, keeping its objects, and does not fetch the whole state',async()=>{
  const h=setup();await waitFor(()=>expect(h.view.result.current.state).not.toBeNull());
  const original=h.view.result.current.state!.document;
  await act(async()=>{await h.view.result.current.execute({type:'delete',clipIds:['music']});});
  expect(h.view.result.current.state?.document.clips.map(c=>c.id)).toEqual(['video','audio','telop']);
  await act(async()=>{await h.view.result.current.execute({type:'undo'});});
  const after=h.view.result.current.state!;
  expect(after.document.revision).toBe(2);
  expect(after.document.clips).toBe(original.clips);
  expect(after.document.clips.map(c=>c.id)).toEqual(['video','audio','telop','music']);
  expect(after.canRedo).toBe(true);
  expect(h.bodies.filter(b=>b.url.includes('/command')).at(-1)!.body.omitDocument).toBe(true);
  expect(h.bodies.some(b=>b.url.includes('/session/status'))).toBe(false);
});
it('undo falls back to the whole state when no remembered document matches the hash',async()=>{
  const h=setup({wrongUndoHash:true});await waitFor(()=>expect(h.view.result.current.state).not.toBeNull());
  await act(async()=>{await h.view.result.current.execute({type:'delete',clipIds:['music']});});
  await act(async()=>{await h.view.result.current.execute({type:'undo'});});
  await waitFor(()=>expect(h.view.result.current.state?.document.name).toBe('server truth'));
  expect(h.view.result.current.state?.document.revision).toBe(2);
  expect(h.view.result.current.state?.document.clips).toHaveLength(4);
  expect(opTimingRecords().at(-1)?.counts.documentRefetch).toBe(1);
});
