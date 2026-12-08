/** @vitest-environment jsdom */
import {enableProModeForTest} from './proModeForTest';
import {forwardRef,useImperativeHandle} from 'react';
import {cleanup,render} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativeWorkspace} from './NativeWorkspace';

const transport=vi.hoisted(()=>({seek:vi.fn(),seekBy:vi.fn(),pause:vi.fn(),play:vi.fn(),toggle:vi.fn(),stop:vi.fn(),shuttle:vi.fn()}));
vi.mock('./NativePreview',()=>({NativePreview:forwardRef((_props,ref)=>{
  useImperativeHandle(ref,()=>transport);return <div aria-label="test monitor"/>;
})}));
vi.mock('./NativeInspector',()=>({NativeInspector:forwardRef(()=>null)}));
vi.mock('./NativeTimeline',()=>({NativeTimeline:()=>null}));
vi.mock('./NativeScriptPanel',()=>({NativeScriptPanel:forwardRef(()=>null)}));
vi.mock('./NativeExportControl',()=>({NativeExportControl:()=>null}));
vi.mock('./NativeTranscribeControl',()=>({NativeTranscribeControl:()=>null}));
vi.mock('../useAutoSave',()=>({useAutoSave:()=>{}}));
vi.mock('../layout/useTheme',()=>({useTheme:()=>({theme:'dark',toggle:()=>{}})}));
vi.mock('../useEditorAgentConnection',()=>({useEditorAgentConnection:()=>({connection:'disconnected'})}));
vi.mock('./useNativeEditorBridge',()=>({useNativeEditorBridge:()=>({bridge:{},busy:false})}));
vi.mock('./useNativeSession',()=>({useNativeSession:()=>({state:{sessionId:'test',dirty:false,document:{
  schemaVersion:2,id:'keyboard',revision:0,name:'keyboard',fps:{num:30,den:1},resolution:{width:320,height:180},sequenceEndFrame:300,
  background:'#000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}
}},busy:false})}));
// Harness のキー（J/K/L・tool-range・ripple-toggle）は仕上げタブで確かめる（2026-11-29 段 5 で編集タブは常にトラック配置のキー）。
beforeEach(()=>{localStorage.clear();enableProModeForTest();sessionStorage.setItem('harness-native-view:keyboard','{"mode":"finish"}');vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({status:'unchanged',autoSaveDefaultEnabled:false})})));});
afterEach(()=>{cleanup();localStorage.clear();sessionStorage.clear();vi.unstubAllGlobals();vi.clearAllMocks();});

const assign=(action:string)=>localStorage.setItem('sme-keymap-v1',JSON.stringify({overrides:{review:{},edit:{},finish:{[action]:['Mod+F']}},trackEdit:{}}));

// 利用者が Mod+F などブラウザの既定動作があるキーを割り当てても、操作と同時にブラウザの検索などが起きない。
it.each(['tool-select','tool-razor','tool-range','snap-toggle','ripple-toggle'])('%s に割り当てたキーはブラウザの既定動作を止める',action=>{
  assign(action);
  render(<NativeWorkspace projectId="keyboard"/>);
  const event=new KeyboardEvent('keydown',{key:'f',code:'KeyF',ctrlKey:true,bubbles:true,cancelable:true});
  document.body.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
});

// 停止（K 相当）を記号に割り当てた時。Shift を先に離すと keyup の key が '+' ではなく '=' になるので、物理キー（code）で解放を見る。
const kd=(init:KeyboardEventInit)=>document.body.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,...init}));
const ku=(init:KeyboardEventInit)=>document.body.dispatchEvent(new KeyboardEvent('keyup',{bubbles:true,cancelable:true,...init}));
const assignStop=(chord:string)=>localStorage.setItem('sme-keymap-v1',JSON.stringify({overrides:{review:{'shuttle-stop':[chord]},edit:{'shuttle-stop':[chord]},finish:{'shuttle-stop':[chord]}},trackEdit:{}}));

it('停止を + にして Shift を先に離しても、解放を検出して次の J は再生になる',()=>{
  assignStop('+');
  render(<NativeWorkspace projectId="keyboard"/>);
  kd({key:'+',code:'Equal',shiftKey:true});
  expect(transport.stop).toHaveBeenCalledTimes(1);
  ku({key:'=',code:'Equal'});
  kd({key:'j',code:'KeyJ'});
  expect(transport.shuttle).toHaveBeenCalledTimes(1);
  expect(transport.seekBy).not.toHaveBeenCalled();
});

it('停止キーを押している間の J は 1 コマ戻し、blur で解放する',()=>{
  assignStop('+');
  render(<NativeWorkspace projectId="keyboard"/>);
  kd({key:'+',code:'Equal',shiftKey:true});
  kd({key:'j',code:'KeyJ'});
  expect(transport.seekBy).toHaveBeenCalledWith(-1);
  window.dispatchEvent(new Event('blur'));
  kd({key:'j',code:'KeyJ'});
  expect(transport.shuttle).toHaveBeenCalledTimes(1);
});

it('既定の K は Shift を付けたまま離しても解放される',()=>{
  render(<NativeWorkspace projectId="keyboard"/>);
  kd({key:'k',code:'KeyK'});
  ku({key:'K',code:'KeyK',shiftKey:true});
  kd({key:'l',code:'KeyL'});
  expect(transport.shuttle).toHaveBeenCalledTimes(1);
  expect(transport.seekBy).not.toHaveBeenCalled();
});
