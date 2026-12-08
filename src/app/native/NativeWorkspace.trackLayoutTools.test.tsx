/** @vitest-environment jsdom */
// src/app/native/NativeWorkspace.trackLayoutTools.test.tsx
import {forwardRef,useImperativeHandle,useSyncExternalStore,type MouseEvent} from 'react';
import {act,cleanup,fireEvent,render,within} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativeWorkspace} from './NativeWorkspace';
import type {SequenceDocument} from '../../core/sequence/model';
import {labDocument,layout} from './editing/__fixtures__/lab';

const live=vi.hoisted(()=>({listeners:new Set<()=>void>(),busy:false,document:undefined as unknown,onFrame:(_frame:number)=>{},timeline:{} as Record<string,unknown>,preview:{} as {timecodeEntry?:boolean},sessionError:null as string|null,refusalMessage:null as string|null}));
const transport=vi.hoisted(()=>({seek:vi.fn(async(frame:number)=>{live.onFrame(frame);}),seekBy:vi.fn(),pause:vi.fn(),play:vi.fn(),toggle:vi.fn(),stop:vi.fn(),shuttle:vi.fn(),flushManipulation:vi.fn(async()=>true)}));
vi.mock('./NativePreview',()=>({NativePreview:forwardRef((props:{onFrame(frame:number):void;timecodeEntry?:boolean},ref)=>{
  live.onFrame=props.onFrame;useImperativeHandle(ref,()=>transport);live.preview=props;return <div aria-label="test monitor"><input aria-label="timecode"/></div>;
})}));
vi.mock('./NativeInspector',()=>({NativeInspector:forwardRef(()=>null)}));
vi.mock('./NativeTimeline',()=>({NativeTimeline:(props:Record<string,unknown>)=>{live.timeline=props;return null;}}));
vi.mock('./NativeScriptPanel',()=>({NativeScriptPanel:forwardRef(()=>null)}));
vi.mock('./NativeExportControl',()=>({NativeExportControl:()=>null}));
vi.mock('./NativeTranscribeControl',()=>({NativeTranscribeControl:()=>null}));
vi.mock('../useAutoSave',()=>({useAutoSave:()=>{}}));
vi.mock('../layout/useTheme',()=>({useTheme:()=>({theme:'dark',toggle:()=>{}})}));
vi.mock('../useEditorAgentConnection',()=>({useEditorAgentConnection:()=>({connection:'disconnected'})}));
vi.mock('./useNativeEditorBridge',()=>({useNativeEditorBridge:()=>({bridge:{},busy:false})}));
// 送られた命令を画面と同じ受け口（editRequest）に通し、Undo 1 回で戻ることも見てから文書へ当てる（試験の合否は当てた後の並びで見る）。
vi.mock('./useNativeSession',async()=>{
  const {throughServer}=await import('./editing/__fixtures__/lab');
  type Doc=Parameters<typeof throughServer>[0];type Command=Parameters<typeof throughServer>[1];
  // 本物の useNativeSession.run と同じ約束: 失敗は quiet が真を返さなければ error に書く。サーバーの拒否は code 付きで届く。
  const execute=async(command:Command,quiet?:(error:unknown)=>boolean)=>{
    try{const run=throughServer(live.document as Doc,command);if(!run.restoredByOneUndo)throw new Error('Undo 1 回で戻らない');live.document=run.after;live.listeners.forEach(l=>l());return true;}
    catch(error){if(live.refusalMessage!==null&&error instanceof Error)error.message=live.refusalMessage;if(!quiet?.(error))live.sessionError=error instanceof Error?error.message:String(error);return false;}
  };
  return {useNativeSession:()=>({state:{sessionId:'test',dirty:false,document:useSyncExternalStore(l=>{live.listeners.add(l);return ()=>{live.listeners.delete(l);};},()=>live.document as Doc)},busy:live.busy,error:live.sessionError,execute})};
});

const doc=()=>live.document as SequenceDocument;
const press=(init:KeyboardEventInit)=>act(async()=>{document.body.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,...init}));});
const release=(init:KeyboardEventInit)=>act(async()=>{document.body.dispatchEvent(new KeyboardEvent('keyup',{bubbles:true,cancelable:true,...init}));});
const playhead=(frame:number)=>act(async()=>{live.onFrame(frame);});
const radio=(view:ReturnType<typeof render>,name:string)=>within(view.getByRole('radiogroup',{name:'工具'})).queryByRole('radio',{name});
const checked=(view:ReturnType<typeof render>,name:string)=>radio(view,name)?.getAttribute('aria-checked')==='true';
const gotoMode=(view:ReturnType<typeof render>,name:'編集'|'仕上げ')=>act(async()=>{fireEvent.click(view.getByRole('button',{name}));});
beforeEach(()=>{
  localStorage.clear();sessionStorage.clear();localStorage.setItem('sme-edit-style-v1','{"v":1,"style":"track"}');sessionStorage.setItem('harness-native-view:lab',JSON.stringify({mode:'edit',ripple:false}));live.document=labDocument();live.sessionError=null;live.refusalMessage=null;live.busy=false;
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({status:'unchanged',autoSaveDefaultEnabled:false})})));
});
afterEach(()=>{cleanup();localStorage.clear();sessionStorage.clear();vi.unstubAllGlobals();vi.clearAllMocks();});

it('詰めて調整のまま仕上げタブへ移ると選択に戻り、編集タブへ戻っても選択のまま（タイムラインの ripple は工具に引きずられない）',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  expect(live.timeline.ripple).toBe(false);
  await press({key:'b',code:'KeyB'});expect(checked(view,'詰めて調整')).toBe(true);expect(live.timeline.ripple).toBe(true);
  await gotoMode(view,'仕上げ');
  expect(checked(view,'選択')).toBe(true);expect(radio(view,'詰めて調整')).toBeNull();expect(live.timeline.ripple).toBe(false);
  await gotoMode(view,'編集');
  expect(checked(view,'選択')).toBe(true);expect(radio(view,'詰めて調整')).not.toBeNull();expect(live.timeline.ripple).toBe(false);
});
it('つなぎ目を動かす のまま仕上げタブへ移ると選択に戻る（タイムラインの ripple は記憶した「詰める」の切替に戻る）',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await press({key:'n',code:'KeyN'});expect(checked(view,'つなぎ目を動かす')).toBe(true);expect(live.timeline.tool).toBe('roll');
  await gotoMode(view,'仕上げ');
  expect(checked(view,'選択')).toBe(true);expect(radio(view,'つなぎ目を動かす')).toBeNull();
  expect(live.timeline.tool).toBe('select');expect(live.timeline.ripple).toBe(false);
});
it('仕上げを挟んで編集へ戻った時も枠は最後に使った道具を表示する',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await press({key:'n',code:'KeyN'});
  expect(checked(view,'つなぎ目を動かす')).toBe(true);
  await gotoMode(view,'仕上げ');
  await gotoMode(view,'編集');
  expect(checked(view,'選択')).toBe(true);
  expect(radio(view,'つなぎ目を動かす')).not.toBeNull();
});
it('B を押したまま仕上げタブへ移ると、繰り返しの B は仕上げの なぞってカット になる',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await press({key:'b',code:'KeyB'});await gotoMode(view,'仕上げ');
  await press({key:'b',code:'KeyB',repeat:true});
  expect(checked(view,'なぞってカット')).toBe(true);
});
it('K を押したまま仕上げタブへ移っても、離した後の L は順再生になる',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await press({key:'k',code:'KeyK'});await gotoMode(view,'仕上げ');
  await release({key:'k',code:'KeyK'});await press({key:'l',code:'KeyL'});
  expect(transport.shuttle).toHaveBeenCalledTimes(1);expect(transport.seekBy).not.toHaveBeenCalled();
});
it('ショートカット一覧を開いている間は ; も B も効かない',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await playhead(60);await press({key:'i',code:'KeyI'});await playhead(150);await press({key:'o',code:'KeyO'});
  await press({key:'?',code:'Slash',shiftKey:true});
  expect(view.getByRole('dialog',{name:'ショートカット一覧'})).toBeTruthy();
  await press({key:';',code:'Semicolon'});await press({key:'b',code:'KeyB'});
  expect(layout(doc(),'v1')).toEqual(layout(labDocument(),'v1'));expect(checked(view,'選択')).toBe(true);
});
/** ブラウザと同じ順でマウスで押す。mousedown が止められなければ、押したボタンへフォーカスが移る（jsdom は自分では移さない）。 */
const mousePress=(el:HTMLElement)=>act(async()=>{
  if(el.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true,button:0})))el.focus();
  el.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,cancelable:true,button:0}));el.click();
});
const pressFocused=(init:KeyboardEventInit)=>act(async()=>{(document.activeElement??document.body).dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,...init}));});
it('縦の工具欄をマウスで押した後の ↓ は、工具を変えずに次のつなぎ目へ移る',async()=>{
  const view=render(<NativeWorkspace projectId="lab"/>);
  await playhead(0);await mousePress(radio(view,'詰めて調整')!);
  expect(checked(view,'詰めて調整')).toBe(true);
  await pressFocused({key:'ArrowDown',code:'ArrowDown'});
  expect(transport.seek).toHaveBeenLastCalledWith(1200);expect(checked(view,'詰めて調整')).toBe(true);
});

it('switches view tools during a pending operation while editing shortcuts still wait',async()=>{
  live.busy=true;
  const view=render(<NativeWorkspace projectId="lab"/>);
  await press({key:'h',code:'KeyH'});
  expect(checked(view,'手のひら')).toBe(true);
  await press({key:'b',code:'KeyB'});
  expect(checked(view,'手のひら')).toBe(true);
  await press({key:'z',code:'KeyZ'});
  expect(checked(view,'ズーム')).toBe(true);
  await press({key:'c',code:'KeyC'});
  expect(checked(view,'ズーム')).toBe(true);
});

it('leaves H and Z to the caption editor, search and composition events',async()=>{
  const view=render(<><NativeWorkspace projectId="lab"/><textarea aria-label="テロップ本文"/><input type="search" aria-label="素材置場を検索"/></>);
  for(const node of [view.getByRole('textbox',{name:'テロップ本文'}),view.getByRole('searchbox',{name:'素材置場を検索'}),document.body]){
    for(const key of ['h','z']){
      expect(fireEvent.keyDown(node,{key,code:key==='h'?'KeyH':'KeyZ',isComposing:node===document.body})).toBe(true);
      expect(checked(view,'選択')).toBe(true);
    }
  }
  await press({key:'h',code:'KeyH'});expect(checked(view,'手のひら')).toBe(true);
  await press({key:'z',code:'KeyZ'});expect(checked(view,'ズーム')).toBe(true);
});

it.each([false,true])('offers to ungroup a saved group only while it has a second member (%s)',async(hasPartner)=>{
  const clip=doc().clips.find(item=>item.id==='a-v')!;
  clip.editGroupId='saved-singleton';
  if(hasPartner)doc().clips.find(item=>item.id==='a-a')!.editGroupId=clip.editGroupId;
  const view=render(<NativeWorkspace projectId="lab"/>);
  const openMenu=live.timeline.onEditContextMenu as
    (event:MouseEvent<HTMLElement>,target:{kind:'clip';id:string;frame:number})=>void;
  await act(async()=>openMenu({clientX:24,clientY:24,preventDefault:vi.fn(),target:document.body} as unknown as MouseEvent<HTMLElement>,
    {kind:'clip',id:clip.id,frame:clip.startFrame}));
  const ungroup=within(view.getByRole('menu')).getByRole('menuitem',{name:'グループを解除する'});
  expect(ungroup.hasAttribute('disabled')).toBe(!hasPartner);
});
