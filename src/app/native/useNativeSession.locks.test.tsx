/** @vitest-environment jsdom */
import {act,cleanup,fireEvent,render,renderHook,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {SequenceSession} from '../../core/sequence/session';
import {editRequest} from '../../server/sequence/editRequest';
import {sequenceContentBytes,serializeSequence} from '../../core/sequence/validate';
import {NativeCutPanel} from './NativeCutPanel';
import {F0} from '../../core/sequence/rippleScope.fixture';
import {useNativeSession} from './useNativeSession';
import {answerFormatConfirm} from './editing/__fixtures__/answerFormat';
import {applySequenceCommandDetailed,type SequenceCommand} from '../../core/sequence/commands';
import type {SequenceClip} from '../../core/sequence/model';
import {forgetRemembered} from './localApply';
import {LOCK_UNVERIFIABLE_NOTICE,MAIN_LOCKED_NOTICE,NO_LOCKS,lockedChangeNotice,type TrackLocks} from './editing/trackLock';
import {labDocument,withMusic,withV2,withoutMain} from './editing/__fixtures__/lab';
const order=vi.hoisted(()=>[] as string[]);
vi.mock('./localApply',async original=>{const real=await original<typeof import('./localApply')>();return {...real,applyLocally:(...args:Parameters<typeof real.applyLocally>)=>{order.push('apply');return real.applyLocally(...args);}};});
vi.mock('../eventBus',()=>({useEventChannel:()=>{}}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();forgetRemembered();order.length=0;});
const hashOf=(text:string)=>bytesToHex(sha256(new TextEncoder().encode(text)));
/** 動画から作った形（主の記録なし・BGM の a2・B ロールの v2）。サーバーの代わりは受けた命令を同じ核で適用し、内容ハッシュを返す。 */
function setup(locks:{current:TrackLocks},hold?:Promise<void>,initial=withoutMain(withV2(withMusic(labDocument()))),useDefaultLocks=false,prepared:object=labDocument().assets[1]!){
  let server=initial;const sent:SequenceCommand[]=[],routes:string[]=[];
  const session={sessionId:'one',savedRevision:0,savedContentHash:'saved',canUndo:true,canRedo:false,dirty:true,replayed:false};
  vi.stubGlobal('fetch',vi.fn(async(url:string,options?:RequestInit)=>{
    const body=options?.body?JSON.parse(String(options.body)) as Record<string,unknown>:{},route=new URL(url,'http://localhost').pathname.replace('/api/sequence','');routes.push(route);
    const reply=(value:unknown)=>({ok:true,status:200,json:async()=>value});
    if(route==='/command'){order.push('send');if(hold)await hold;const command=body.command as SequenceCommand;sent.push(command);const applied=applySequenceCommandDetailed(server,command);server=applied.document;
      return reply(body.omitDocument?{...session,executionId:body.executionId,appliedRevision:server.revision,changed:true,contentHash:hashOf(applied.content)}:{...session,document:server});}
    if(route==='/library/prepare')return reply({asset:prepared});
    // サーバーの place と同じ: 命令の前に素材の登録を足した 1 つの束として実行する
    if(route==='/library/place'){const command:SequenceCommand={type:'batch',commands:[{type:'register-assets',assets:[prepared as never]},...(body.commands as SequenceCommand[])]};sent.push(command);server=applySequenceCommandDetailed(server,command).document;return reply({...session,document:server});}
    return reply({...session,document:server,canUndo:false,dirty:false});
  }));
  const view=renderHook(()=>answerFormatConfirm(useNativeSession('p',false,useDefaultLocks?undefined:locks)));
  return {view,sent,routes,server:()=>server};
}
const ready=async(h:ReturnType<typeof setup>)=>waitFor(()=>expect(h.view.result.current.state).not.toBeNull());
const move:SequenceCommand={type:'move',clipIds:['b-v'],deltaFrames:30};
it('鍵が空なら今と同じ: 送信が先、手元の適用は 1 回、送る命令もそのまま（第 3 引数を省いても同じ）',async()=>{
  for(const omit of [false,true]){
    cleanup();const h=setup({current:NO_LOCKS},undefined,undefined,omit);await ready(h);order.length=0;
    let ok;await act(async()=>{ok=await h.view.result.current.execute(move);});
    expect([ok,order,h.sent]).toEqual([true,['send','apply'],[move]]);
  }
});
it('鍵がある時は手元の適用が送信より先で、その結果を照合にも使う（二重に計算しない）。触れない命令は送る',async()=>{
  const h=setup({current:new Set(['v2'])});await ready(h);order.length=0;
  await act(async()=>{await h.view.result.current.execute(move);});
  expect([order,h.sent.length]).toEqual([['apply','send'],1]);
});
it('ロック中の段が変わる命令は送らず false。知らせは quiet でも共有のエラーに出る（右の欄・字幕の欄・プレビュー・キーはこの口を通る）',async()=>{
  const h=setup({current:new Set(['a1'])});await ready(h);
  let ok;await act(async()=>{ok=await h.view.result.current.execute(move,()=>true);});
  // 保存のエラーにはしない（error にすると保存の状態が error になり、自動保存が止まる）。お知らせ（lockNotice）として出す
  expect([ok,h.sent,h.view.result.current.error,h.view.result.current.lockNotice?.message]).toEqual([false,[],null,lockedChangeNotice(['A1'])]);
});
it('lockStopped は検査で止められた直後だけ真（欄・プレビューの中の文を替えるため）。次の操作で戻る',async()=>{
  const h=setup({current:new Set(['a1'])});await ready(h);expect(h.view.result.current.lockStopped()).toBe(false);
  await act(async()=>{await h.view.result.current.execute(move);});expect(h.view.result.current.lockStopped()).toBe(true);
  await act(async()=>{await h.view.result.current.execute({type:'move',clipIds:['nope'],deltaFrames:1},()=>true);});expect(h.view.result.current.lockStopped()).toBe(false);
});
it('lockStopped は直近の失敗の理由（呼び出しごと）: 続けて 2 回実行しても、止めた失敗と普通の失敗を取り違えない。実行に届かずに false を返す道は clearLockStop で戻す',async()=>{
  const h=setup({current:new Set(['a1'])});await ready(h);
  const bad:SequenceCommand={type:'move',clipIds:['nope'],deltaFrames:1},run=(command:SequenceCommand)=>act(async()=>{await h.view.result.current.execute(command,()=>true);}),stopped=()=>h.view.result.current.lockStopped();
  await run(move);expect(stopped()).toBe(true);
  await run(bad);expect(stopped()).toBe(false);
  await run(bad);await run(move);expect(stopped()).toBe(true);
  // 続けて呼んだ 2 回: 先の止めが後の普通の失敗の理由として残らない
  await act(async()=>{const first=h.view.result.current.execute(move,()=>true),second=h.view.result.current.execute(bad,()=>true);await first;await second;});
  expect(stopped()).toBe(false);
  await act(async()=>{const first=h.view.result.current.execute(bad,()=>true),second=h.view.result.current.execute(move,()=>true);await first;await second;});
  expect(stopped()).toBe(true);
  act(()=>h.view.result.current.clearLockStop());expect(stopped()).toBe(false);
});
it('核が手元で断る命令は止めず送る（サーバーの今までの理由が出る）',async()=>{
  const h=setup({current:new Set(['a1'])});await ready(h);
  await act(async()=>{await h.view.result.current.execute({type:'move',clipIds:['nope'],deltaFrames:1});});
  expect(h.sent.length).toBe(1);
});
it('待ち行列の命令は送る時の鍵で判定する（呼んだ後に閉じた鍵でも止まる）',async()=>{
  let release=()=>{};const hold=new Promise<void>(done=>{release=done;}),locks={current:NO_LOCKS as TrackLocks};
  const h=setup(locks,hold);await ready(h);
  let first,second;await act(async()=>{first=h.view.result.current.execute({type:'move',clipIds:['overlay'],deltaFrames:10});second=h.view.result.current.execute(move);locks.current=new Set(['a1']);release();await first;await second;});
  expect([await first,await second,h.sent.length]).toEqual([true,false,1]);
});
it('試しの採用（executeAt）も止めて failed を返す。素材置場は組んだ命令で止める。末尾に追加・取り込みの確定は主の段（v-main が無いので記録の段）がロック中なら止める',async()=>{
  const h=setup({current:new Set(['a1'])});await ready(h);
  const base={sessionId:'one',revision:h.server().revision};let adopted;await act(async()=>{adopted=await h.view.result.current.executeAt(move,base);});
  const clip={...h.server().clips.find(c=>c.id==='music')!,id:'placed',startFrame:2400} as SequenceClip;
  let placed;await act(async()=>{placed=await h.view.result.current.placeFromLibrary('k',()=>({commands:[{type:'insert',clips:[{...clip,trackId:'a1'}]}],selectId:'placed'}));});
  expect([adopted,placed,h.sent]).toEqual(['failed',{ok:false,message:lockedChangeNotice(['A1'])},[]]);
  cleanup();const main=setup({current:new Set(['a1'])},undefined,withMusic(labDocument()));await ready(main);
  let appended;await act(async()=>{appended=await main.view.result.current.appendToMain(['clipA']);});
  expect([appended,main.routes.includes('/main/append')]).toEqual([{ok:false,message:MAIN_LOCKED_NOTICE},false]);
});
it('試しの採用は、試しを始めた版が手元と合わない時だけ確かめられないので止める',async()=>{
  const h=setup({current:new Set(['v2'])});await ready(h);
  let adopted;await act(async()=>{adopted=await h.view.result.current.executeAt(move,{sessionId:'one',revision:h.server().revision+5});});
  expect([adopted,h.sent,h.view.result.current.error,h.view.result.current.lockNotice?.message]).toEqual(['failed',[],null,LOCK_UNVERIFIABLE_NOTICE]);
});

it('素材置場から文書に無い素材を置く時も、サーバーと同じ登録つきの束で検査する（ロック中の段は止め、ほかの段は通す）',async()=>{
  const fresh={...labDocument().assets[0],id:'bgm-new',file:'public/bgm-new.mp4',name:'bgm-new',fingerprint:'lab-bgm-new'};
  const build=(h:ReturnType<typeof setup>)=>()=>({commands:[{type:'insert' as const,clips:[{...h.server().clips.find(c=>c.id==='music')!,id:'placed',startFrame:2400,content:{...h.server().clips.find(c=>c.id==='music')!.content,assetId:'bgm-new'}} as SequenceClip]}],selectId:'placed'});
  const locked=setup({current:new Set(['a2'])},undefined,undefined,false,fresh);await ready(locked);
  let blocked;await act(async()=>{blocked=await locked.view.result.current.placeFromLibrary('k',build(locked));});
  expect([blocked,locked.sent,locked.routes.includes('/library/place')]).toEqual([{ok:false,message:lockedChangeNotice(['A2'])},[],false]);
  cleanup();const open=setup({current:new Set(['v2'])},undefined,undefined,false,fresh);await ready(open);
  let placed;await act(async()=>{placed=await open.view.result.current.placeFromLibrary('k',build(open));});
  expect([placed,open.routes.includes('/library/place')]).toEqual([{ok:true,selectId:'placed'},true]);
  cleanup();const none=setup({current:NO_LOCKS},undefined,undefined,false,fresh);await ready(none);
  await act(async()=>{await none.view.result.current.placeFromLibrary('k',build(none));});
  expect(none.routes.includes('/library/place')).toBe(true);
});

it.each(['document','hash','unprotected','execution-id','ok-false','http','document-good','hash-good'] as const)('scope応答の不一致・拒否を成功扱いせず、必要時に再取得する（%s）',async(mode)=>{
  const initial=F0(),command:SequenceCommand={type:'ripple-delete',startFrame:30,endFrame:60,preserveTrackIds:['bgm']};
  const session={sessionId:'one',savedRevision:0,savedContentHash:'saved',canUndo:false,canRedo:false,dirty:false,replayed:false};
  let posts=0,refreshes=0;
  vi.stubGlobal('fetch',vi.fn(async(url:string,options?:RequestInit)=>{
    const route=new URL(url,'http://localhost').pathname;
    const reply=(value:unknown,ok=true)=>({ok,status:ok?200:409,json:async()=>value});
    if(route.endsWith('/command')){
      posts++;const body=JSON.parse(String(options?.body));
      if(mode==='http')return reply({error:'拒否'},false);
      if(mode==='ok-false')return reply({...session,ok:false,document:initial,executionId:body.executionId,appliedRevision:0,changed:false});
      const {preserveTrackIds:_ids,...ignored}=command,good=mode.endsWith('-good'),applied=applySequenceCommandDetailed(initial,good||mode==='unprotected'||mode==='execution-id'?command:ignored);
      if(mode==='unprotected')applied.document.clips.find(c=>c.trackId==='v')!.name='別の結果';
      return reply({...session,executionId:mode==='execution-id'?'another':body.executionId,appliedRevision:applied.document.revision,changed:true,...(mode.startsWith('document')||mode==='unprotected'?{document:applied.document}:{contentHash:hashOf(applied.content)})});
    }
    if(route.endsWith('/session/status'))refreshes++;
    return reply({...session,document:initial});
  }));
  const h=renderHook(()=>answerFormatConfirm(useNativeSession('p',false,{current:new Set(['bgm'])})));await waitFor(()=>expect(h.result.current.state).not.toBeNull());
  let ok;await act(async()=>{ok=await h.result.current.execute(command);});
  expect(ok).toBe(mode.endsWith('-good'));expect(posts).toBe(1);expect(refreshes).toBe(['document','hash','unprotected','execution-id'].includes(mode)?1:0);
});
it('新しい保護依存衝突はnullへ潰さず、送信・revision・historyを変えずに止める',async()=>{
  const initial=F0(),h=setup({current:new Set(['t'])},undefined,initial);await ready(h);
  let ok;await act(async()=>{ok=await h.view.result.current.execute({type:'ripple-delete',startFrame:30,endFrame:60,preserveTrackIds:['t']});});
  expect(ok).toBe(false);expect(h.sent).toEqual([]);expect(h.server()).toEqual(initial);
});

it('scope付きの確定待ちも送信直前の新しい鍵で止め、計画scopeを無断拡張しない',async()=>{
  let release=()=>{};const hold=new Promise<void>(done=>{release=done;}),initial=F0(),before=structuredClone(initial),locks={current:new Set(['bgm']) as TrackLocks};
  const h=setup(locks,hold,initial);await ready(h);
  const command:SequenceCommand={type:'ripple-delete',startFrame:30,endFrame:60,preserveTrackIds:['bgm']};
  let first:Promise<boolean>,second:Promise<boolean>;
  await act(async()=>{
    first=h.view.result.current.execute({type:'set-track-enabled',trackId:'t',enabled:true});
    second=h.view.result.current.execute(command);locks.current=new Set(['a','bgm']);release();await first;await second;
  });
  expect(await second!).toBe(false);expect(h.sent).toHaveLength(1);expect(h.sent[0]!.type).toBe('set-track-enabled');
  expect(command).toEqual({type:'ripple-delete',startFrame:30,endFrame:60,preserveTrackIds:['bgm']});
  expect(h.server()).toEqual(before);expect(h.view.result.current.lockNotice?.message).toContain('原音');
});

it('実sessionのUndo/Redoは現在鍵から独立し、restoreは新しく閉じた鍵で送信前に止まる',async()=>{
  const original=F0(),authority=new SequenceSession('real-history',original),locks={current:new Set(['bgm']) as TrackLocks};
  const posts:unknown[]=[];
  const snapshot=()=>({sessionId:authority.id,document:authority.document,savedRevision:0,savedContentHash:'saved',canUndo:authority.canUndo,canRedo:authority.canRedo,dirty:authority.revision!==0});
  vi.stubGlobal('fetch',vi.fn(async(url:string,options?:RequestInit)=>{
    const route=new URL(url,'http://localhost').pathname;
    if(route.endsWith('/command')){
      const body=JSON.parse(String(options?.body));posts.push(body.command);
      const receipt=authority.execute(editRequest(body));return {ok:true,status:200,json:async()=>({...snapshot(),...receipt})};
    }
    return {ok:true,status:200,json:async()=>snapshot()};
  }));
  const h=renderHook(()=>answerFormatConfirm(useNativeSession('p',false,locks)));await waitFor(()=>expect(h.result.current.state).not.toBeNull());
  await act(async()=>{expect(await h.result.current.execute({type:'ripple-delete',startFrame:30,endFrame:60,preserveTrackIds:['bgm']})).toBe(true);});
  const cut=serializeSequence(authority.document),onRestored=vi.fn(),onWorking=vi.fn();
  locks.current=new Set(['v']);
  const panel=render(<NativeCutPanel projectId="p" state={h.result.current.state!} busy={false} frame={15} activeId={null}
    read={()=>h.result.current.state} prepare={async()=>true} execute={h.result.current.execute} onRestored={onRestored} onWorking={onWorking}/>);
  fireEvent.change(panel.getByLabelText('戻す範囲の開始フレーム'),{target:{value:'10'}});
  fireEvent.change(panel.getByLabelText('戻す範囲の終了フレーム'),{target:{value:'20'}});
  fireEvent.click(panel.getByText('選択部分を戻す'));
  await waitFor(()=>expect(panel.getByRole('alert').textContent).toContain('戻せませんでした'));
  expect(posts).toHaveLength(1);expect(serializeSequence(authority.document)).toBe(cut);
  expect(serializeSequence(h.result.current.state!.document)).toBe(cut);expect([authority.canUndo,authority.canRedo]).toEqual([true,false]);
  expect(h.result.current.lockStopped()).toBe(true);expect(h.result.current.lockNotice?.message).toContain('映像');expect(h.result.current.error).toBeNull();
  expect(onRestored).not.toHaveBeenCalled();expect(onWorking).toHaveBeenLastCalledWith(false);
  expect(panel.getByLabelText('戻す範囲の開始フレーム')).toHaveProperty('value','10');
  expect(panel.getByLabelText('戻す範囲の終了フレーム')).toHaveProperty('value','20');
  panel.unmount();
  // Both history snapshots alter the now-protected video, yet history is replayed unchanged.
  await act(async()=>{expect(await h.result.current.execute({type:'undo'})).toBe(true);});
  expect(authority.document.schemaVersion).toBe(2);expect(sequenceContentBytes(authority.document)).toBe(sequenceContentBytes(original));expect([authority.canUndo,authority.canRedo]).toEqual([false,true]);
  locks.current=new Set(original.tracks.map(t=>t.id));
  await act(async()=>{expect(await h.result.current.execute({type:'redo'})).toBe(true);});
  expect(authority.document.schemaVersion).toBe(3);expect(sequenceContentBytes(authority.document)).toBe(sequenceContentBytes(JSON.parse(cut)));expect(posts).toHaveLength(3);
  expect(sequenceContentBytes(h.result.current.state!.document)).toBe(sequenceContentBytes(authority.document));
});
