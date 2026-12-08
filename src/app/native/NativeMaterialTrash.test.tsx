/** @vitest-environment jsdom */
import {forwardRef,useEffect,useImperativeHandle,useRef,useState} from 'react';
import {cleanup,fireEvent,render,waitFor,within} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {NativeWorkspace} from './NativeWorkspace';
import {SequenceSession} from '../../core/sequence/session';
import {fixture} from '../../core/sequence/fixtures';
import type {SequenceAsset,SequenceDocument} from '../../core/sequence/model';

/**
 * 新しい編集画面の素材のゴミ箱（設計 2026-10-15）。旧画面と同じ運用:
 * 素材欄の行の「ゴミ箱へ移す」（確認つき・既定はキャンセル）→ 素材欄上部の「ゴミ箱」から「復元」「完全削除」「ゴミ箱を空にする」。
 * 編集の判定は本物の SequenceSession（remove-asset の参照判定・undo）に配線し、サーバーの素材のゴミ箱 API は fetch の偽物で受ける。
 */

const audio=(id:string,name:string,file:string):SequenceAsset=>({id,kind:'media',file,name,fingerprint:id.padEnd(64,'0'),
  streams:[{index:0,kind:'audio',codec:'pcm_s16le',duration:{num:1,den:1},sampleRate:48000,channels:2}],origin:{kind:'import',role:'effect'}});
const UNUSED=audio('unused','未使用素材','.harness/assets/'+'1'.repeat(64)+'.wav');
const LINKED=audio('linked','リンクの効果音','.harness/references/'+'2'.repeat(64)+'.wav');
const ANOTHER=audio('another','別の効果音','.harness/assets/'+'3'.repeat(64)+'.wav');
/** 取り込み済みの素材（サーバーの素材台帳の代わり）。`/register` の偽物がここから文書へ入れる。 */
const REGISTRY=[UNUSED,LINKED,ANOTHER];
/** 描画部品（素材欄に出さない種類）。サーバーの登録一覧に混ざっても「外した素材」の枠には出さない。 */
const COMPONENT:SequenceAsset={id:'component-telop',kind:'component',file:'.harness/components/'+'4'.repeat(64)+'.js',name:'字幕の部品',fingerprint:'4'.repeat(64),streams:[]} as unknown as SequenceAsset;
const h=vi.hoisted(()=>({copying:new Set<string>(),initialAssets:[] as string[],session:null as null|{execute(command:unknown):void;document:SequenceDocument}}));

function startDoc():SequenceDocument{
  const base=fixture();
  return {...base,assets:[...base.assets,...REGISTRY.filter(asset=>h.initialAssets.includes(asset.id))]};
}
vi.mock('./NativePreview',()=>({NativePreview:forwardRef((_p:any,ref)=>{useImperativeHandle(ref,()=>({pause(){},flushManipulation:async()=>true}));return null;})}));
vi.mock('./NativeInspector',()=>({NativeInspector:forwardRef((_p:any,ref)=>{useImperativeHandle(ref,()=>({flush:async()=>true}));return null;})}));
vi.mock('./NativeTimeline',()=>({NativeTimeline:forwardRef(()=>null)}));
vi.mock('./NativeScriptPanel',()=>({NativeScriptPanel:forwardRef(()=>null)}));
vi.mock('./NativeExportControl',()=>({NativeExportControl:()=>null}));
vi.mock('./NativeTranscribeControl',()=>({NativeTranscribeControl:()=>null}));
vi.mock('../useAutoSave',()=>({useAutoSave:()=>{}}));
vi.mock('../layout/useTheme',()=>({useTheme:()=>({theme:'dark',toggle(){}})}));
vi.mock('../useEditorAgentConnection',()=>({useEditorAgentConnection:()=>({connection:'disconnected'})}));
vi.mock('./useMediaCopyJobs',()=>({useMediaCopyJobs:()=>({jobs:[],activeAssetIds:h.copying})}));
vi.mock('./useNativeEditorBridge',()=>({useNativeEditorBridge:()=>({bridge:{},busy:false})}));
vi.mock('./useNativeSession',()=>({
  useNativeSession:(projectId:string)=>{
    const sessionRef=useRef<SequenceSession|null>(null);
    const [state,setState]=useState<{sessionId:string;dirty:boolean;document:SequenceDocument;canUndo:boolean;canRedo:boolean}|null>(null);
    const publish=()=>{const session=sessionRef.current!;setState({sessionId:'s',dirty:true,document:session.document,canUndo:session.canUndo,canRedo:session.canRedo});};
    useEffect(()=>{
      sessionRef.current=new SequenceSession('s',startDoc());
      h.session={execute:command=>{sessionRef.current!.execute({sessionId:'s',executionId:`e${Math.random()}`,expectedRevision:sessionRef.current!.document.revision,command:command as never});},get document(){return sessionRef.current!.document;}};
      setState({sessionId:'s',dirty:false,document:sessionRef.current.document,canUndo:false,canRedo:false});
    },[projectId]);
    const execute=async(command:any)=>{
      const session=sessionRef.current;if(!session)return false;
      session.execute({sessionId:'s',executionId:`e${Math.random()}`,expectedRevision:session.document.revision,command});publish();return true;
    };
    // 本物（useNativeSession.restoreFromTrash）と同じく、いまの版を付けて送り、サーバーが登録まで済ませた結果を受け取る。
    const restoreFromTrash=async(entryId:string)=>{
      const session=sessionRef.current!;
      const response=await fetch(`/api/sequence/asset-trash/restore?id=${projectId}`,{method:'POST',body:JSON.stringify({sessionId:'s',expectedRevision:session.document.revision,executionId:`r${Math.random()}`,entryId})});
      const body=await response.json() as {assetId?:string;error?:string};
      if(!response.ok)return {ok:false as const,message:body.error!};
      await execute({type:'register-assets',assets:REGISTRY.filter(asset=>asset.id===body.assetId)});
      return {ok:true as const,assetId:body.assetId!};
    };
    return {state,busy:false,execute,restoreFromTrash,readCurrent:()=>sessionRef.current&&{sessionId:'s',dirty:false,document:sessionRef.current.document},save:async()=>true};
  },
}));

/** サーバーの素材のゴミ箱（/api/sequence/asset-trash）の偽物。 */
interface FakeEntry {id:string;name:string;type:string;deletedAt:string;link:boolean;assetId:string}
let registryReads=0,trash:FakeEntry[]=[],calls:Array<{route:string;body:any}>=[],failNextMove:string|null=null,failNextRestore:string|null=null,leftNextRestore:{error:string;asset:SequenceAsset}|null=null;
function fakeFetch(input:RequestInfo|URL,init?:RequestInit){
  const url=new URL(String(input),'http://localhost'),body=init?.body?JSON.parse(String(init.body)):undefined;
  const reply=(status:number,value:unknown)=>Promise.resolve({ok:status<300,status,json:async()=>value});
  // サーバーの登録済みの素材（GET /api/sequence/assets）。ゴミ箱へ移した分は台帳ごと無くなる。
  if(url.pathname==='/api/sequence/assets'){registryReads++;return reply(200,{assets:[...REGISTRY,COMPONENT].filter(asset=>!trash.some(entry=>entry.assetId===asset.id))});}
  if(!url.pathname.startsWith('/api/sequence/asset-trash'))return reply(200,{status:'unchanged',autoSaveDefaultEnabled:false});
  calls.push({route:url.pathname,body});
  if(url.pathname==='/api/sequence/asset-trash'&&!init?.method)return reply(200,{entries:trash.map(({assetId:_assetId,...entry})=>entry)});
  if(url.pathname==='/api/sequence/asset-trash'){
    if(failNextMove){const error=failNextMove;failNextMove=null;return reply(409,{error});}
    const asset=REGISTRY.find(item=>item.id===body.assetId)!;
    const entry={id:`entry-${asset.id}`,name:asset.name,type:'効果音',deletedAt:'2026-10-15T01:02:03.000Z',link:asset.file.startsWith('.harness/references/'),assetId:asset.id};
    trash=[entry,...trash];return reply(200,{entry});
  }
  if(url.pathname==='/api/sequence/asset-trash/restore'){
    if(failNextRestore){const error=failNextRestore;failNextRestore=null;return reply(409,{error});}
    if(leftNextRestore){const left=leftNextRestore;leftNextRestore=null;trash=trash.filter(item=>item.id!==body.entryId);return reply(409,left);}
    const entry=trash.find(item=>item.id===body.entryId)!;trash=trash.filter(item=>item!==entry);return reply(200,{assetId:entry.assetId});
  }
  if(url.pathname==='/api/sequence/asset-trash/purge'){
    const removed=body.all?trash.length:1;trash=body.all?[]:trash.filter(item=>item.id!==body.entryId);return reply(200,{removed});
  }
  return reply(404,{error:'unknown'});
}
const failNextRestoreMessage='「未使用素材」を文書へ入れられなかったため、ゴミ箱に戻しました（編集内容が更新されています）。もう一度「復元」を押してください';
const posted=(route:string)=>calls.filter(call=>call.route===`/api/sequence${route}`&&call.body!==undefined);
beforeEach(()=>{
  sessionStorage.clear();localStorage.clear();registryReads=0;trash=[];h.copying=new Set();failNextRestore=null;leftNextRestore=null;calls=[];failNextMove=null;h.initialAssets=['unused','linked'];
  vi.stubGlobal('fetch',vi.fn(fakeFetch));
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

async function openEffects(){
  const view=render(<NativeWorkspace projectId="trash"/>);
  fireEvent.click(view.getByRole('tab',{name:'素材'}));
  fireEvent.click(await view.findByRole('tab',{name:/^効果音 /}));
  return view;
}
/** 画面の通知（role=alert）の文をまとめて読む（リンク素材の案内など、ほかの通知も並ぶ）。 */
const alerts=(view:ReturnType<typeof render>)=>view.queryAllByRole('alert').map(item=>item.textContent??'').join('\n');
/** 素材の行の「…」を開き、メニューの項目を返す（O11: 行の文字ボタンはメニューへ移した）。 */
const rowMenuItem=async(view:ReturnType<typeof render>,asset:string,item:string)=>{
  fireEvent.click(await view.findByRole('button',{name:`${asset}のその他の操作`}));
  return view.getByRole('menuitem',{name:item}) as HTMLButtonElement;
};
const trashButton=(view:ReturnType<typeof render>)=>view.getByRole('button',{name:/^ゴミ箱（\d+件）$/});

describe('素材欄の行の「ゴミ箱へ移す」',()=>{
  it('押すと確認が開き、既定のフォーカスはキャンセルで、素材欄の「ゴミ箱」から戻せると案内する。キャンセルすると何も変わらない',async()=>{
    const view=await openEffects();
    fireEvent.click(await rowMenuItem(view,'未使用素材','ゴミ箱へ移す'));
    const dialog=await view.findByRole('dialog',{name:'削除確認'});
    expect(dialog.textContent).toContain('未使用素材 をゴミ箱へ移します。素材欄の「ゴミ箱」から戻せます。');
    expect(dialog.textContent).not.toContain('元の動画・音声ファイルは消えません');
    expect(document.activeElement).toBe(within(dialog).getByRole('button',{name:'キャンセル'}));
    fireEvent.click(within(dialog).getByRole('button',{name:'キャンセル'}));
    await waitFor(()=>expect(view.queryByRole('dialog',{name:'削除確認'})).toBeNull());
    expect(posted('/asset-trash')).toEqual([]);
    expect(h.session!.document.assets.some(asset=>asset.id==='unused')).toBe(true);
  });

  it('リンク素材の確認には、元の動画・音声ファイルは消えない（リンクを外すだけ）と足す',async()=>{
    const view=await openEffects();
    fireEvent.click(await rowMenuItem(view,'リンクの効果音','ゴミ箱へ移す'));
    const dialog=await view.findByRole('dialog',{name:'削除確認'});
    expect(dialog.textContent).toContain('リンクの効果音 をゴミ箱へ移します。素材欄の「ゴミ箱」から戻せます。元の動画・音声ファイルは消えません（リンクを外すだけです）。');
  });

  it('確定すると案件から外してからゴミ箱へ移し、行が消え、トーストで戻し方を知らせ、「ゴミ箱」の件数が増える',async()=>{
    const view=await openEffects();
    expect(trashButton(view).getAttribute('aria-label')).toBe('ゴミ箱（0件）');
    fireEvent.click(await rowMenuItem(view,'未使用素材','ゴミ箱へ移す'));
    fireEvent.click(within(await view.findByRole('dialog',{name:'削除確認'})).getByRole('button',{name:'ゴミ箱へ移動'}));
    await waitFor(()=>expect(view.getByRole('status').textContent).toBe('素材をゴミ箱へ移しました。素材欄の「ゴミ箱」から戻せます。'));
    expect(posted('/asset-trash')).toEqual([{route:'/api/sequence/asset-trash',body:{sessionId:'s',assetId:'unused'}}]);
    // 先に案件から外している（サーバーは文書に入ったままの素材を断る）。
    expect(h.session!.document.assets.some(asset=>asset.id==='unused')).toBe(false);
    expect(view.queryByRole('button',{name:'未使用素材のその他の操作'})).toBeNull();
    // ゴミ箱へ移せた素材は「外した素材」の枠に残らない（台帳ごと無くなった一覧を取り直す）。
    await waitFor(()=>expect(view.queryByRole('button',{name:'未使用素材のファイルをゴミ箱へ移す'})).toBeNull());
    await waitFor(()=>expect(trashButton(view).getAttribute('aria-label')).toBe('ゴミ箱（1件）'));
  });

  it('「外した素材」の枠は、サーバーに登録済みで文書に入っていない素材から作り（描画部品は出さない）、開き直しても出る',async()=>{
    h.initialAssets=['linked'];
    let view=await openEffects();
    expect(await view.findByRole('button',{name:'未使用素材のファイルをゴミ箱へ移す'})).toBeTruthy();
    expect(view.getByRole('button',{name:'別の効果音のファイルをゴミ箱へ移す'})).toBeTruthy();
    expect(view.queryByRole('button',{name:'リンクの効果音のファイルをゴミ箱へ移す'})).toBeNull();
    expect(view.queryByRole('button',{name:'字幕の部品のファイルをゴミ箱へ移す'})).toBeNull();
    expect(registryReads).toBeGreaterThan(0);
    // 開き直す（画面の中の覚えは消える）。サーバーの一覧から同じ枠が出る。
    cleanup();
    view=await openEffects();
    expect(await view.findByRole('button',{name:'未使用素材のファイルをゴミ箱へ移す'})).toBeTruthy();
    expect(view.getByRole('button',{name:'別の効果音のファイルをゴミ箱へ移す'})).toBeTruthy();
  });

  it('使用中の素材は確認を出さず、使用箇所と外し方を案内して止める（ゴミ箱へは送らない）',async()=>{
    const view=render(<NativeWorkspace projectId="trash"/>);
    fireEvent.click(view.getByRole('tab',{name:'素材'}));
    fireEvent.click(await view.findByRole('tab',{name:/^動画 /}));
    const name=fixture().assets.find(asset=>asset.id==='source')!.name;
    fireEvent.click(await rowMenuItem(view,name,'ゴミ箱へ移す'));
    await waitFor(()=>expect(alerts(view)).toMatch(/この素材は \d+ 箇所で使われています（.+）。先にタイムラインから外してください。/));
    expect(view.queryByRole('dialog',{name:'削除確認'})).toBeNull();
    expect(posted('/asset-trash')).toEqual([]);
    expect(h.session!.document.assets.some(asset=>asset.id==='source')).toBe(true);
  });

  it('ゴミ箱への移動だけ失敗したら理由を出し、素材は「外した素材」に残って、そこの「ゴミ箱へ移す」で移し直せる',async()=>{
    failNextMove='「未使用素材」は保存済みの内容で 1 箇所使われています。保存してから、もう一度ゴミ箱へ移してください';
    const view=await openEffects();
    fireEvent.click(await rowMenuItem(view,'未使用素材','ゴミ箱へ移す'));
    fireEvent.click(within(await view.findByRole('dialog',{name:'削除確認'})).getByRole('button',{name:'ゴミ箱へ移動'}));
    await waitFor(()=>expect(alerts(view)).toContain('保存してから、もう一度ゴミ箱へ移してください'));
    const retry=await view.findByRole('button',{name:'未使用素材のファイルをゴミ箱へ移す'});
    // 続けて 2 回押しても送るのは 1 回（2 回目が「見つからない」の 409 になって誤った案内を出さない）。
    fireEvent.click(retry);fireEvent.click(retry);
    await waitFor(()=>expect(view.getByRole('status').textContent).toBe('素材をゴミ箱へ移しました。素材欄の「ゴミ箱」から戻せます。'));
    expect(posted('/asset-trash')).toHaveLength(2);
    await waitFor(()=>expect(view.queryByRole('button',{name:'未使用素材のファイルをゴミ箱へ移す'})).toBeNull());
  });
  it('このエディターが速いドライブへコピー中の素材は、行と「外した素材」の枠の「ゴミ箱へ移す」を押せない',async()=>{
    h.copying=new Set(['linked','unused']);
    const view=await openEffects();
    expect((await rowMenuItem(view,'リンクの効果音','ゴミ箱へ移す')).disabled).toBe(true);
    fireEvent.keyDown(view.getByRole('menu'),{key:'Escape'});
    fireEvent.click(await rowMenuItem(view,'未使用素材','案件から外す'));
    expect((await view.findByRole('button',{name:'未使用素材のファイルをゴミ箱へ移す'})).hasAttribute('disabled')).toBe(true);
    expect(posted('/asset-trash')).toEqual([]);
  });
});

describe('素材欄上部の「ゴミ箱」',()=>{
  beforeEach(()=>{
    h.initialAssets=['linked'];
    trash=[{id:'entry-unused',name:'未使用素材',type:'効果音',deletedAt:'2026-10-15T01:02:03.000Z',link:false,assetId:'unused'},
      {id:'entry-another',name:'別の効果音',type:'効果音',deletedAt:'2026-10-14T01:02:03.000Z',link:false,assetId:'another'}];
  });

  it('一覧に名前・種類・捨てた日時を出し、「復元」で文書へ戻して素材の行を選んで見せ、トーストで知らせる',async()=>{
    const view=await openEffects();
    await waitFor(()=>expect(trashButton(view).getAttribute('aria-label')).toBe('ゴミ箱（2件）'));
    fireEvent.click(trashButton(view));
    const dialog=await view.findByRole('dialog',{name:'素材のゴミ箱'});
    // 開いたらフォーカスは一覧の中（戻せない操作ではない「閉じる」）へ移る。
    expect(document.activeElement).toBe(within(dialog).getByRole('button',{name:'閉じる'}));
    const row=await within(dialog).findByRole('listitem',{name:'未使用素材'});
    expect(row.textContent).toContain('効果音');
    expect(row.textContent).toContain(new Date('2026-10-15T01:02:03.000Z').toLocaleString('ja-JP'));
    fireEvent.click(within(row).getByRole('button',{name:'復元'}));
    await waitFor(()=>expect(view.getByRole('status').textContent).toBe('素材を戻しました。'));
    expect(posted('/asset-trash/restore')).toEqual([{route:'/api/sequence/asset-trash/restore',body:{sessionId:'s',expectedRevision:expect.any(Number),executionId:expect.any(String),entryId:'entry-unused'}}]);
    expect(h.session!.document.assets.some(asset=>asset.id==='unused')).toBe(true);
    await waitFor(()=>expect(view.container.querySelector('[data-native-asset-id="unused"]')?.classList.contains('is-selected')).toBe(true));
    expect(within(dialog).queryByRole('listitem',{name:'未使用素材'})).toBeNull();
    expect(within(dialog).getByRole('listitem',{name:'別の効果音'})).toBeTruthy();
  });

  it('復元が断られたら一覧にその項目が残って理由が出て、文書は変わらず、もう一度押せば戻る',async()=>{
    failNextRestore='「未使用素材」を文書へ入れられなかったため、ゴミ箱に戻しました（編集内容が更新されています）。もう一度「復元」を押してください';
    const view=await openEffects();
    await waitFor(()=>expect(trashButton(view).getAttribute('aria-label')).toBe('ゴミ箱（2件）'));
    fireEvent.click(trashButton(view));
    const dialog=await view.findByRole('dialog',{name:'素材のゴミ箱'});
    fireEvent.click(within(await within(dialog).findByRole('listitem',{name:'未使用素材'})).getByRole('button',{name:'復元'}));
    await waitFor(()=>expect(within(dialog).getByRole('alert').textContent).toBe(failNextRestoreMessage));
    expect(within(dialog).getByRole('listitem',{name:'未使用素材'})).toBeTruthy();
    expect(h.session!.document.assets.some(asset=>asset.id==='unused')).toBe(false);
    expect(view.queryByText('素材を戻しました。')).toBeNull();
    fireEvent.click(within(within(dialog).getByRole('listitem',{name:'未使用素材'})).getByRole('button',{name:'復元'}));
    await waitFor(()=>expect(view.getByRole('status').textContent).toBe('素材を戻しました。'));
    expect(h.session!.document.assets.some(asset=>asset.id==='unused')).toBe(true);
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(posted('/asset-trash/restore')).toHaveLength(2);
  });

  it('復元に失敗してファイルが元の場所に残った時は、その素材が「外した素材」の枠に入り、そこからもう一度ゴミ箱へ移せる',async()=>{
    leftNextRestore={error:'「未使用素材」は保存済みの内容が使っているため、ファイルは元の場所に残しました（編集内容が更新されています）。素材欄の「外した素材」から、もう一度ゴミ箱へ移せます',asset:UNUSED};
    const view=await openEffects();
    await waitFor(()=>expect(trashButton(view).getAttribute('aria-label')).toBe('ゴミ箱（2件）'));
    fireEvent.click(trashButton(view));
    const dialog=await view.findByRole('dialog',{name:'素材のゴミ箱'});
    fireEvent.click(within(await within(dialog).findByRole('listitem',{name:'未使用素材'})).getByRole('button',{name:'復元'}));
    await waitFor(()=>expect(within(dialog).getByRole('alert').textContent).toContain('ファイルは元の場所に残しました'));
    expect(h.session!.document.assets.some(asset=>asset.id==='unused')).toBe(false);
    fireEvent.click(within(dialog).getByRole('button',{name:'閉じる'}));
    const tray=await view.findByRole('button',{name:'未使用素材のファイルをゴミ箱へ移す'});
    fireEvent.click(tray);
    await waitFor(()=>expect(view.getByRole('status').textContent).toBe('素材をゴミ箱へ移しました。素材欄の「ゴミ箱」から戻せます。'));
    expect(posted('/asset-trash').at(-1)).toEqual({route:'/api/sequence/asset-trash',body:{sessionId:'s',assetId:'unused'}});
  });

  it('「完全削除」と「ゴミ箱を空にする」は確認を挟み（既定はキャンセル）、確定すると消える',async()=>{
    const view=await openEffects();
    await waitFor(()=>expect(trashButton(view).getAttribute('aria-label')).toBe('ゴミ箱（2件）'));
    fireEvent.click(trashButton(view));
    const dialog=await view.findByRole('dialog',{name:'素材のゴミ箱'});
    fireEvent.click(within(await within(dialog).findByRole('listitem',{name:'未使用素材'})).getByRole('button',{name:'完全削除'}));
    let confirm=await view.findByRole('dialog',{name:'削除確認'});
    expect(confirm.textContent).toContain('「未使用素材」を完全に削除します。元に戻せません。');
    expect(document.activeElement).toBe(within(confirm).getByRole('button',{name:'キャンセル'}));
    fireEvent.click(within(confirm).getByRole('button',{name:'完全に削除'}));
    await waitFor(()=>expect(within(dialog).queryByRole('listitem',{name:'未使用素材'})).toBeNull());
    expect(posted('/asset-trash/purge')).toEqual([{route:'/api/sequence/asset-trash/purge',body:{sessionId:'s',entryId:'entry-unused'}}]);
    expect(within(dialog).getByRole('listitem',{name:'別の効果音'})).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button',{name:'ゴミ箱を空にする'}));
    confirm=await view.findByRole('dialog',{name:'削除確認'});
    expect(document.activeElement).toBe(within(confirm).getByRole('button',{name:'キャンセル'}));
    fireEvent.click(within(confirm).getByRole('button',{name:'完全に削除'}));
    await waitFor(()=>expect(within(dialog).getByText('ゴミ箱は空です')).toBeTruthy());
    expect(posted('/asset-trash/purge').at(-1)).toEqual({route:'/api/sequence/asset-trash/purge',body:{sessionId:'s',all:true}});
    await waitFor(()=>expect(trashButton(view).getAttribute('aria-label')).toBe('ゴミ箱（0件）'));
    // 完全削除は文書を変えない。
    expect(h.session!.document.assets.map(asset=>asset.id)).not.toContain('unused');
  });
});
