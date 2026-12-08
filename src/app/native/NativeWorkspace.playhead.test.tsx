/** @vitest-environment jsdom */
// Canvas text measurement is unavailable in this scoped jsdom harness, including module initialization.
vi.hoisted(()=>{HTMLCanvasElement.prototype.getContext=()=>null;});
import {forwardRef,useImperativeHandle} from 'react';
import {act,cleanup,render,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativeWorkspace} from './NativeWorkspace';

// タイムラインを滑らかにする 段階 1-3: 再生中はプレビューの 1 コマごとの位置で画面全体（タイムラインを含む）を描き直さない。
// 位置は入れ物（playheadStore）にだけ書き、止まった時・止まっている時のシークで確定させる。
const previewProps:{current:any}={current:null};
const timelineProps:{current:any}={current:null};
const timelineRenders={count:0};
const player={frame:0};
vi.mock('./NativePreview',()=>({NativePreview:forwardRef((props:any,ref)=>{
  previewProps.current=props;
  useImperativeHandle(ref,()=>({pause:()=>{},frame:()=>player.frame,seek:async()=>{},flushManipulation:async()=>true,cancelManipulation:()=>{},audioLevels:()=>null}));
  return <div aria-label="test monitor"/>;
})}));
vi.mock('./NativeTimeline',()=>({NativeTimeline:forwardRef((props:any,ref)=>{
  timelineProps.current=props;timelineRenders.count++;
  useImperativeHandle(ref,()=>({flush:async()=>true,restoreCut:async()=>true,fitZoom:()=>{}}));return null;
})}));
const inspectorProps:{current:any}={current:null};
const captionProps:{current:any}={current:null};
vi.mock('./NativeInspector',()=>({NativeInspector:forwardRef((props:any,ref)=>{inspectorProps.current=props;useImperativeHandle(ref,()=>({blurDraft:()=>{},flush:async()=>true}));return null;})}));
vi.mock('./NativeCaptionPanel',()=>({NativeCaptionPanel:forwardRef((props:any,ref)=>{captionProps.current=props;useImperativeHandle(ref,()=>({flush:async()=>true}));return null;})}));
const cutPanelProps:{current:any}={current:null};
const slidesProps:{current:any}={current:null};
vi.mock('./NativeCutPanel',()=>({NativeCutPanel:forwardRef((props:any,ref)=>{cutPanelProps.current=props;useImperativeHandle(ref,()=>({flush:async()=>true}));return null;})}));
vi.mock('./slides/SlidesImportNotice',()=>({SlidesImportNotice:(props:any)=>{slidesProps.current=props;return null;}}));
vi.mock('./NativeScriptPanel',()=>({NativeScriptPanel:forwardRef(()=>null)}));
vi.mock('./NativeExportControl',()=>({NativeExportControl:()=>null}));
vi.mock('./NativeTranscribeControl',()=>({NativeTranscribeControl:()=>null}));
vi.mock('../useAutoSave',()=>({useAutoSave:()=>{}}));
vi.mock('../layout/useTheme',()=>({useTheme:()=>({theme:'dark',toggle:()=>{}})}));
vi.mock('../useEditorAgentConnection',()=>({useEditorAgentConnection:()=>({connection:'disconnected'})}));
vi.mock('./useNativeEditorBridge',()=>({useNativeEditorBridge:()=>({bridge:{},busy:false})}));
const DOC={schemaVersion:2,id:'playhead-doc',revision:0,name:'playhead',fps:{num:30,den:1},resolution:{width:320,height:180},sequenceEndFrame:900,
  background:'#000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};
const STATE={sessionId:'test',dirty:false,document:DOC};
vi.mock('./useNativeSession',()=>({useNativeSession:()=>({state:STATE,busy:false})}));

const PROJECT='playhead-project';
beforeEach(()=>{localStorage.clear();sessionStorage.clear();player.frame=0;timelineRenders.count=0;
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({status:'unchanged',autoSaveDefaultEnabled:false})})));});
afterEach(()=>{cleanup();localStorage.clear();sessionStorage.clear();vi.unstubAllGlobals();vi.clearAllMocks();});
const open=(rightTab?:'transcript')=>{sessionStorage.setItem(`harness-native-view:${PROJECT}`,JSON.stringify({mode:'finish',frame:0}));
  return render(<NativeWorkspace projectId={PROJECT} carry={rightTab?{current:{leftTab:'projects',rightTab,lastDockTab:rightTab}}:undefined}/>);};
const play=(to:number)=>{act(()=>previewProps.current.onPlaybackChanged(true));for(let at=1;at<=to;at++)act(()=>previewProps.current.onFrame(at));};

it('再生中の 1 コマごとの位置ではタイムラインを描き直さず、入れ物だけが進む。止まったら最後の位置で確定する',()=>{
  open();
  const store=timelineProps.current.playheadStore;
  expect(store).toBeTruthy();
  act(()=>previewProps.current.onPlaybackChanged(true));
  const settled=timelineRenders.count;
  for(let at=1;at<=120;at++)act(()=>previewProps.current.onFrame(at));
  expect(timelineRenders.count).toBe(settled);
  expect(store.get()).toBe(120);
  expect(timelineProps.current.frame).toBe(0);
  act(()=>previewProps.current.onPlaybackChanged(false));
  expect(timelineProps.current.frame).toBe(120);
  expect(timelineProps.current.playing).toBe(false);
});

it('止まっている時のシーク（描けた位置）は今までどおりすぐ確定し、入れ物も同じ値',()=>{
  open();
  const store=timelineProps.current.playheadStore;
  act(()=>previewProps.current.onFrame(45));
  expect(timelineProps.current.frame).toBe(45);
  expect(store.get()).toBe(45);
  act(()=>previewProps.current.onFrame(46));
  expect(timelineProps.current.frame).toBe(46);
});

it('再生中に離れる（ページを閉じる）時も、書き残す位置は今の再生位置',()=>{
  const view=open();
  act(()=>previewProps.current.onPlaybackChanged(true));
  for(let at=1;at<=30;at++)act(()=>previewProps.current.onFrame(at));
  act(()=>{window.dispatchEvent(new Event('pagehide'));});
  expect(JSON.parse(sessionStorage.getItem(`harness-native-view:${PROJECT}`)!).frame).toBe(30);
  view.unmount();
});

it('再生中に押す・送る操作（カット一覧の「再生位置に置く」・Slides の「再生位置に置く」）は、押した時の今の位置を読む',()=>{
  open('transcript');
  expect(cutPanelProps.current).toBeTruthy();
  play(75);
  expect(timelineProps.current.frame).toBe(0);
  expect(cutPanelProps.current.readFrame()).toBe(75);
  expect(slidesProps.current.readFrame()).toBe(75);
  act(()=>previewProps.current.onPlaybackChanged(false));
  expect(cutPanelProps.current.frame).toBe(75);
});

it('再生中もカット一覧に出す再生位置は 1 秒に数回追いつく（画面全体は描き直さない）',async()=>{
  open('transcript');
  play(1);
  // 開いた直後の非同期の読み込み（設定など）が落ち着くのを待ってから数える
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,300));});
  const settled=timelineRenders.count;
  for(let at=2;at<=90;at++)act(()=>previewProps.current.onFrame(at));
  await waitFor(()=>expect(cutPanelProps.current.frame).toBe(90));
  expect(timelineRenders.count).toBe(settled);
});

it('再生中に AI へ送る状況の再生位置は、送った時の今の位置',async()=>{
  const fetchMock=vi.fn(async(_url:string,_init?:RequestInit)=>({ok:true,json:async()=>({status:'unchanged',autoSaveDefaultEnabled:false}),body:null}));
  vi.stubGlobal('fetch',fetchMock);
  open();
  play(60);
  const focusBodies=()=>fetchMock.mock.calls.filter(([url])=>String(url)==='/api/ai/focus').map(([,init])=>JSON.parse(String(init!.body)));
  await waitFor(()=>expect(focusBodies().some(body=>body.screen?.playheadSec===2)).toBe(true),{timeout:4000});
});

it('再生中に押す操作（プロパティのキーフレーム・字幕の「再生位置で分割」）には、押した時の今の位置を読む口を渡す',()=>{
  open('transcript');
  expect(captionProps.current).toBeTruthy();expect(inspectorProps.current).toBeTruthy();
  play(75);
  expect(timelineProps.current.frame).toBe(0);
  expect(inspectorProps.current.readFrame()).toBe(75);
  expect(captionProps.current.readFrame()).toBe(75);
});
