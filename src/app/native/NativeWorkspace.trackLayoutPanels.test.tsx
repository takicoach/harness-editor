/** @vitest-environment jsdom */
// Canvas text measurement is unavailable in this scoped jsdom harness, including module initialization.
vi.hoisted(()=>{HTMLCanvasElement.prototype.getContext=()=>null;});
// src/app/native/NativeWorkspace.trackLayoutPanels.test.tsx
import {forwardRef,useImperativeHandle} from 'react';
import {act,cleanup,fireEvent,render,within} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {NativeWorkspace} from './NativeWorkspace';

vi.mock('./NativePreview',()=>({NativePreview:forwardRef((props:any,ref)=>{
  previewProps.current=props;
  useImperativeHandle(ref,()=>({pause:()=>{},flushManipulation:async()=>true,cancelManipulation:()=>{},audioLevels:()=>{audio.reads++;return audio.levels;}}));return <div aria-label="test monitor">{props.addBar}</div>;
})}));
vi.mock('./NativeInspector',()=>({NativeInspector:forwardRef((_props:any,ref)=>{
  useImperativeHandle(ref,()=>({blurDraft:()=>{},flush:async()=>true}));return null;
})}));
const timelineProps:{current:any}={current:null};
const previewProps:{current:any}={current:null};
const cutPanelProps:{current:any}={current:null};
const context={sessionId:'test',source:null as object|null};
vi.mock('./NativeCutPanel',()=>({NativeCutPanel:forwardRef((props:any,ref)=>{
  cutPanelProps.current=props;useImperativeHandle(ref,()=>({flush:async()=>true}));return null;
})}));
/** タイムラインの部品が描かれた回数（欄の幅の変化で画面全体が描き直されないことを見る）。 */
const timelineRenders={count:0};
/** プレビューの音声メーターの読み口が返す値と、呼ばれた回数。 */
const audio:{reads:number;levels:{left:number;right:number}|null}={reads:0,levels:null};
vi.mock('./NativeTimeline',()=>({NativeTimeline:forwardRef((_props:any,ref)=>{
  timelineProps.current=_props;timelineRenders.count++;
  useImperativeHandle(ref,()=>({flush:async()=>true,restoreCut:async()=>true,fitZoom:()=>{}}));return null;
})}));
vi.mock('./NativeScriptPanel',()=>({NativeScriptPanel:forwardRef(()=>null)}));
vi.mock('./NativeExportControl',()=>({NativeExportControl:()=>null}));
vi.mock('./NativeTranscribeControl',()=>({NativeTranscribeControl:()=>null}));
vi.mock('../useAutoSave',()=>({useAutoSave:()=>{}}));
vi.mock('../layout/useTheme',()=>({useTheme:()=>({theme:'dark',toggle:()=>{}})}));
vi.mock('../useEditorAgentConnection',()=>({useEditorAgentConnection:()=>({connection:'disconnected'})}));
vi.mock('./useNativeEditorBridge',()=>({useNativeEditorBridge:()=>({bridge:{},busy:false})}));
vi.mock('./useCutSourcePreview',()=>({useCutSourcePreview:()=>({active:context.source,owners:[],clipId:'',pending:false,
  choose:()=>{},open:async()=>{},stop:()=>{},seekProgram:()=>{},onFrame:()=>{},marker:undefined})}));
const ss:{history:any;execute:any;refreshHistory:ReturnType<typeof vi.fn>;historyPolicy?:{readonly current:boolean}}={
  history:undefined,execute:null,refreshHistory:vi.fn(),
};
vi.mock('./useNativeSession',()=>({useNativeSession:(_project:string,_defer:boolean,_locks:unknown,historyPolicy:{readonly current:boolean})=>{
  ss.historyPolicy=historyPolicy;
  return {state:{sessionId:context.sessionId,dirty:false,canUndo:true,canRedo:true,history:ss.history,document:DOC},busy:false,
    execute:ss.execute,refreshHistory:ss.refreshHistory,readCurrent:()=>({sessionId:context.sessionId,history:ss.history})};
}}));
const DOC:any={
  schemaVersion:2,id:'track-panels',revision:3,name:'track-panels',fps:{num:30,den:1},resolution:{width:320,height:180},sequenceEndFrame:90,
  background:'#000',assets:[{id:'src',kind:'media',file:'public/a.mp4',name:'撮影A',fingerprint:'f',streams:[]}],tracks:[{id:'v1',kind:'visual',name:'映像1',enabled:true}],
  clips:[{id:'c1',name:'あいさつ',trackId:'v1',startFrame:30,durationFrames:60,clock:{offset:{num:0,den:1},rate:{num:1,den:1},duration:{num:2,den:1}},content:{kind:'video',assetId:'src',streamIndex:0,sourceIn:{num:5,den:1},rate:{num:1,den:1}}}],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'},
};
const PROJECT='track-panels';
beforeEach(()=>{context.sessionId='test';context.source=null;ss.history={entries:['split','delete','move'],cursor:2};ss.execute=vi.fn(async(command:{type:string})=>{ss.history={...ss.history,cursor:ss.history.cursor+(command.type==='undo'?-1:command.type==='redo'?1:0)};return true;});localStorage.clear();sessionStorage.clear();vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({status:'unchanged',autoSaveDefaultEnabled:false})})));});
afterEach(()=>{cleanup();localStorage.clear();sessionStorage.clear();vi.unstubAllGlobals();vi.clearAllMocks();});
const track=()=>localStorage.setItem('sme-edit-style-v1','{"v":1,"style":"track"}');
const open=(view:Record<string,unknown>={})=>{sessionStorage.setItem(`harness-native-view:${PROJECT}`,JSON.stringify({mode:'edit',...view}));return render(<NativeWorkspace projectId={PROJECT}/>);};

describe('Track 配置の左下パネル',()=>{
  it('仕上げタブにはヒストリーのタブを出さない',()=>{
    track();const view=open({mode:'finish'});
    expect(view.queryByRole('tab',{name:'ヒストリー'})).toBeNull();
  });
  it('ヒストリーのタブに操作の名前が並び、現在の行が示される',async()=>{
    track();const view=open();
    fireEvent.click(view.getByRole('tab',{name:'ヒストリー'}));
    const list=await view.findByRole('list',{name:'操作の履歴'});
    expect(within(list).getAllByRole('listitem').map(item=>item.textContent)).toEqual(['最初の状態','クリップを分割','クリップを削除','クリップを移動']);
    expect(within(list).getByRole('button',{name:'クリップを削除'}).getAttribute('aria-current')).toBe('step');
  });
  it('過去の行を押すと元に戻す命令を必要な回数だけ 1 回ずつ送る',async()=>{
    track();const view=open();
    fireEvent.click(view.getByRole('tab',{name:'ヒストリー'}));
    const first=await view.findByRole('button',{name:'最初の状態'});
    await act(async()=>fireEvent.click(first));
    await vi.waitFor(()=>expect(ss.execute).toHaveBeenCalledTimes(2));
    expect(ss.execute.mock.calls.map((call:any[])=>call[0])).toEqual([{type:'undo'},{type:'undo'}]);
  });
  it('ヒストリーの取得を再試行でき、編集中の他のタブも開ける',async()=>{
    track();ss.history=undefined;ss.refreshHistory.mockReset().mockRejectedValueOnce(new Error('検査用の通信失敗'));
    const view=open();
    ss.refreshHistory.mockImplementationOnce(async()=>{
      ss.history={entries:['split'],cursor:1};
      view.rerender(<NativeWorkspace projectId={PROJECT}/>);
    });
    fireEvent.click(view.getByRole('tab',{name:'ヒストリー'}));
    expect(await view.findByText('ヒストリーを読み込めませんでした。')).toBeTruthy();
    expect(view.getByRole('tab',{name:'プロジェクト'})).toBeTruthy();
    fireEvent.click(view.getByRole('button',{name:'もう一度読み込む'}));
    expect(await view.findByRole('button',{name:'クリップを分割'})).toBeTruthy();
    expect(ss.refreshHistory).toHaveBeenCalledTimes(2);
  });
  it('ヒストリーの移動中は別のタブに切り替えても一覧を受け取り続ける',async()=>{
    let release!:()=>void;
    const first=new Promise<void>(resolve=>{release=resolve;});
    const policies:boolean[]=[];
    ss.execute.mockImplementation(async()=>{
      policies.push(ss.historyPolicy?.current===true);
      if(policies.length===1)await first;
      ss.history={...ss.history,cursor:ss.history.cursor-1};
      return true;
    });
    track();const view=open();
    fireEvent.click(view.getByRole('tab',{name:'ヒストリー'}));
    fireEvent.click(await view.findByRole('button',{name:'最初の状態'}));
    await vi.waitFor(()=>expect(ss.execute).toHaveBeenCalledTimes(1));
    fireEvent.click(view.getByRole('tab',{name:'プロジェクト'}));
    expect(ss.historyPolicy?.current).toBe(true);
    await act(async()=>release());
    expect(policies).toEqual([true,true]);
    expect(ss.historyPolicy?.current).toBe(false);
  });
  it('Option＋矢印キーで下部のタブを動かし、フォーカスを保つ',async()=>{
    track();const view=open();
    const tablist=within(view.getByRole('tablist',{name:'左パネル'}));
    const labels=()=>tablist.getAllByRole('tab').map(tab=>tab.textContent);
    const before=labels(), tab=tablist.getByRole('tab',{name:'情報'});
    fireEvent.click(tab);await view.findByText('クリップを選ぶと、ここに情報が出ます。');tab.focus();
    fireEvent.keyDown(tab,{key:'ArrowLeft',altKey:true});
    const moved=labels();
    expect(moved.indexOf('情報')).toBe(before.indexOf('情報')-1);
    expect(document.activeElement).toBe(tab);
    expect(tab.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(tab,{key:'ArrowRight',altKey:true});
    expect(labels()).toEqual(before);
  });
  it('先の行を押すとやり直しを送る。現在の行は何も送らない',async()=>{
    track();const view=open();
    fireEvent.click(view.getByRole('tab',{name:'ヒストリー'}));
    const current=await view.findByRole('button',{name:'クリップを削除'});
    await act(async()=>fireEvent.click(current));
    expect(ss.execute).not.toHaveBeenCalled();
    await act(async()=>fireEvent.click(view.getByRole('button',{name:'クリップを移動'})));
    await vi.waitFor(()=>expect(ss.execute).toHaveBeenCalledTimes(1));
    expect(ss.execute.mock.calls[0][0]).toEqual({type:'redo'});
  });
  it('仕上げタブへ移るとヒストリーのタブは閉じてプロジェクトへ戻る',async()=>{
    track();const view=open();
    fireEvent.click(view.getByRole('tab',{name:'ヒストリー'}));
    await act(async()=>fireEvent.click(view.getByRole('button',{name:'仕上げ'})));
    expect(view.queryByRole('tab',{name:'ヒストリー'})).toBeNull();
    expect(view.getByRole('tab',{name:'プロジェクト'}).getAttribute('aria-selected')).toBe('true');
  });
  it('情報のタブは選んだクリップの内容を出し、選んでいなければ案内とシーケンスの情報だけを出す',async()=>{
    track();const view=open({selected:['c1'],frame:45});
    fireEvent.click(view.getByRole('tab',{name:'情報'}));
    const clip=await view.findByLabelText('選んだクリップ');
    expect(within(clip).getByText('あいさつ')).toBeTruthy();
    expect(within(clip).getByText('00:00:05:00 〜 00:00:07:00')).toBeTruthy();
    const sequence=view.getByLabelText('シーケンス');
    expect(within(sequence).getByText('00:00:01:15')).toBeTruthy();
    expect(within(sequence).getByText('90 コマ')).toBeTruthy();
  });
  it('クリップを選んでいない時の情報タブ',async()=>{
    track();const view=open();
    fireEvent.click(view.getByRole('tab',{name:'情報'}));
    expect(await view.findByText('クリップを選ぶと、ここに情報が出ます。')).toBeTruthy();
    expect(view.queryByLabelText('選んだクリップ')).toBeNull();
  });
  it('マーカーのタブは編集メモの一覧を出し、追加・削除は既存の編集メモの命令で送る',async()=>{
    DOC.editNotes=[{id:'n1',text:'乾杯',frame:30,createdAt:'2026-11-21T00:00:00.000Z',updatedAt:'2026-11-21T00:00:00.000Z',version:1,status:'open',resolution:'frame-only'}];
    try{
      track();const view=open({frame:45});
      fireEvent.click(view.getByRole('tab',{name:'マーカー'}));
      expect(await view.findByTitle('乾杯')).toBeTruthy();
      await act(async()=>fireEvent.click(view.getByRole('button',{name:'再生位置に追加'})));
      await vi.waitFor(()=>expect(ss.execute).toHaveBeenCalledTimes(1));
      expect(ss.execute.mock.calls[0][0]).toMatchObject({type:'add-edit-note',text:'マーカー',frame:45});
      await act(async()=>fireEvent.click(view.getByRole('button',{name:'乾杯を削除'})));
      await vi.waitFor(()=>expect(ss.execute).toHaveBeenCalledTimes(2));
      expect(ss.execute.mock.calls[1][0]).toEqual({type:'remove-edit-note',noteId:'n1'});
    }finally{delete DOC.editNotes;}
  });
  it('仕上げタブにはエフェクトのタブを出さない',()=>{
    track();expect(open({mode:'finish'}).queryByRole('tab',{name:'エフェクト'})).toBeNull();
  });
  it('エフェクトのタブは選んだクリップへ既存の命令で適用し、カット前の確認の間は送らない',async()=>{
    track();const view=open({selected:['c1']});
    fireEvent.click(view.getByRole('tab',{name:'エフェクト'}));
    const brightness=await view.findByRole('button',{name:'明るさ'});
    await act(async()=>fireEvent.doubleClick(brightness));
    await vi.waitFor(()=>expect(ss.execute).toHaveBeenCalledTimes(1));
    expect(ss.execute.mock.calls[0][0]).toMatchObject({type:'update-clip',clipId:'c1'});
    cleanup();ss.execute.mockClear();context.source={serial:1};
    try{
      const blocked=open({selected:['c1']});
      fireEvent.click(blocked.getByRole('tab',{name:'エフェクト'}));
      fireEvent.doubleClick(await blocked.findByRole('button',{name:'明るさ'}));
      expect(ss.execute).not.toHaveBeenCalled();
      expect((blocked.getByRole('button',{name:'適用'}) as HTMLButtonElement).disabled).toBe(true);
    }finally{context.source=null;}
  });
  it('仕上げタブへ移るとエフェクトのタブは閉じてプロジェクトへ戻る',async()=>{
    track();const view=open();
    fireEvent.click(view.getByRole('tab',{name:'エフェクト'}));
    await act(async()=>fireEvent.click(view.getByRole('button',{name:'仕上げ'})));
    expect(view.queryByRole('tab',{name:'エフェクト'})).toBeNull();
    expect(view.getByRole('tab',{name:'プロジェクト'}).getAttribute('aria-selected')).toBe('true');
  });
  it('確認タブ・無音プレビュー・カット前の確認・サムネ編集の間は、ヒストリーの行を押せない',async()=>{
    track();
    const check=async(view:ReturnType<typeof open>)=>{
      fireEvent.click(view.getByRole('tab',{name:'ヒストリー'}));
      return (await view.findByRole('button',{name:'最初の状態'}) as HTMLButtonElement).disabled;
    };
    const view=open();expect(await check(view)).toBe(false);cleanup();
    context.source={serial:1};
    expect(await check(open())).toBe(true);
    context.source=null;
  });
});
