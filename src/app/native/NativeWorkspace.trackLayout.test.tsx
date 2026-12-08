/** @vitest-environment jsdom */
// Canvas text measurement is unavailable in this scoped jsdom harness, including module initialization.
vi.hoisted(()=>{HTMLCanvasElement.prototype.getContext=()=>null;});
// src/app/native/NativeWorkspace.trackLayout.test.tsx
import {enableProModeForTest} from './proModeForTest';
import {forwardRef,useImperativeHandle} from 'react';
import {act,cleanup,fireEvent,render,waitFor,within} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {NativeWorkspace} from './NativeWorkspace';
import {saveProMode} from '../layout/editStylePref';
import type {SequenceAsset} from '../../core/sequence/model';

vi.mock('./NativePreview',()=>({NativePreview:forwardRef((props:any,ref)=>{
  previewProps.current=props;
  useImperativeHandle(ref,()=>({pause:()=>{},flushManipulation:async()=>true,cancelManipulation:()=>{},audioLevels:()=>{audio.reads++;return audio.levels;}}));return <div aria-label="test monitor">{props.addBar}</div>;
})}));
vi.mock('./NativeInspector',()=>({NativeInspector:forwardRef((_props:any,ref)=>{
  inspectorProps.current=_props;
  useImperativeHandle(ref,()=>({blurDraft:()=>{},flush:async()=>true}));return null;
})}));
const timelineProps:{current:any}={current:null};
const previewProps:{current:any}={current:null};
const cutPanelProps:{current:any}={current:null};
const inspectorProps:{current:any}={current:null};
const context={sessionId:'test',source:null as object|null,assets:[] as SequenceAsset[]};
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
vi.mock('./useNativeSession',()=>({useNativeSession:()=>({state:{sessionId:context.sessionId,dirty:false,document:{
  schemaVersion:2,id:'track-layout',revision:0,name:'track-layout',fps:{num:30,den:1},resolution:{width:320,height:180},sequenceEndFrame:90,
  background:'#000',assets:context.assets,tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}
}},busy:false})}));

const PROJECT='track-layout';
beforeEach(()=>{context.sessionId='test';context.source=null;context.assets=[];localStorage.clear();enableProModeForTest();sessionStorage.clear();vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({status:'unchanged',autoSaveDefaultEnabled:false})})));});
// cleanup（アンマウント）が画面の状態を sessionStorage へ書くので、消すのはその後。
afterEach(()=>{timelineRenders.count=0;cleanup();localStorage.clear();sessionStorage.clear();vi.unstubAllGlobals();vi.clearAllMocks();});

const track=()=>{localStorage.setItem('sme-edit-style-v1','{"v":1,"style":"track"}');enableProModeForTest();};
const openView=(view:Record<string,unknown>={})=>{sessionStorage.setItem(`harness-native-view:${PROJECT}`,JSON.stringify({mode:'edit',...view}));return render(<NativeWorkspace projectId={PROJECT}/>);};
const main=(view:ReturnType<typeof render>)=>view.container.querySelector('main.native-workspace') as HTMLElement;
const toolKey=(group:HTMLElement,name:string)=>within(group).getByRole('radio',{name}).getAttribute('aria-keyshortcuts');

describe('編集タブの トラック型 配置',()=>{
  it('読み上げの説明に仕様が無い素材の種類も含める',async()=>{
    track();
    context.assets=[{id:'still',name:'poster.png',kind:'image',file:'public/poster.png',fingerprint:'poster',streams:[]}];
    const view=openView();
    await act(async()=>fireEvent.click(view.getByRole('tab',{name:'素材'})));
    await act(async()=>fireEvent.change(view.getByRole('searchbox',{name:'素材の名前を検索'}),{target:{value:'poster'}}));
    const row=view.getByRole('button',{name:'poster.png'});
    expect(row.getAttribute('aria-description')).toContain('種類 画像');
    expect(row.querySelector('[data-material-specification]')?.textContent).toBe('—');
  });
  it('track 編集の素材一覧だけに四列と仕様を出し、調整欄に新しい配置を渡す',async()=>{
    track();
    context.assets=[{id:'camera',name:'camera.mp4',kind:'media',file:'public/camera.mp4',fingerprint:'camera',
      streams:[{kind:'video',index:0,codec:'hevc',width:3840,height:2160,duration:{num:1,den:1},frameRate:{num:30,den:1}}]}];
    const view=openView();
    const columns=()=>Array.from(view.container.querySelectorAll('.native-edit-asset-columns [data-material-column]'),item=>item.textContent);
    const spec=()=>view.container.querySelector('[data-material-specification]')?.textContent;
    await act(async()=>fireEvent.click(view.getByRole('tab',{name:'素材'})));
    expect(columns()).toEqual(['名前','長さ','fps','使用']);
    expect(spec()).toBe('3840 × 2160 HEVC');
    expect(inspectorProps.current.trackEdit).toBe(true);
    expect(within(view.getByRole('combobox',{name:'素材の並べ替え'})).getByRole('option',{name:'大きさの昇順'})).toBeTruthy();
    await act(async()=>fireEvent.click(view.getByRole('button',{name:'仕上げ'})));
    expect(columns()).toEqual([]);
    expect(spec()).toBeUndefined();
    expect(inspectorProps.current.trackEdit).toBe(false);
    await act(async()=>fireEvent.click(view.getByRole('button',{name:'編集'})));
    expect(inspectorProps.current.trackEdit).toBe(true);
  });
  it.each(['project','session','source'] as const)('retires opt-in trim choice on %s context change',async changed=>{
    track();const view=openView();fireEvent.click(view.getByLabelText('連動せずにトリム'));expect(timelineProps.current.unlinkedTrim).toBe(true);
    if(changed==='session')context.sessionId='other-session-same-document';
    if(changed==='source')context.source={serial:1};
    view.rerender(<NativeWorkspace projectId={changed==='project'?'other-project-same-document':PROJECT}/>);
    expect(timelineProps.current.unlinkedTrim).toBe(false);
    if(changed==='source')context.source=null;
    view.rerender(<NativeWorkspace projectId={PROJECT}/>);expect(view.getByLabelText('連動せずにトリム')).toHaveProperty('checked',false);
  });
  // 配置の記録が無い（旧い Harness の値・未保存）人の編集タブもトラック配置なので対象（2026-11-29 段 5）。
  it.each([['edit',true,true],['finish',true,false],['edit',false,true]] as const)('limits end restoration and independent trim to %s / saved track style=%s',async(mode,style,eligible)=>{
    if(style)track();const view=openView({mode});
    await act(async()=>fireEvent.click(view.getByRole('tab',{name:'字幕一覧'})));
    expect(cutPanelProps.current.allowEndRestore).toBe(eligible);
    expect(view.queryByLabelText('連動せずにトリム')!==null).toBe(eligible);
    expect(timelineProps.current.unlinkedTrim).toBe(false);
    if(eligible){
      fireEvent.click(view.getByLabelText('連動せずにトリム'));expect(timelineProps.current.unlinkedTrim).toBe(true);
      await act(async()=>fireEvent.click(view.getByRole('button',{name:'仕上げ'})));
      expect(timelineProps.current.unlinkedTrim).toBe(false);
      await act(async()=>fireEvent.click(view.getByRole('tab',{name:'字幕一覧'})));
      expect(cutPanelProps.current.allowEndRestore).toBe(false);
      await act(async()=>fireEvent.click(view.getByRole('button',{name:'編集'})));
      expect(view.getByLabelText('連動せずにトリム')).toHaveProperty('checked',false);expect(timelineProps.current.unlinkedTrim).toBe(false);
    }
  });
  it.each([['記録なし',null],['旧い Harness の記録','{"v":1,"style":"harness","pro":true}']] as const)('配置が%sでも編集タブはトラック配置で、工具は縦一列（2026-11-29 段 5）',(_label,stored)=>{
    if(stored)localStorage.setItem('sme-edit-style-v1',stored);
    const view=openView();
    expect(main(view).getAttribute('data-panel-layout')).toBe('track');
    const groups=view.getAllByRole('radiogroup',{name:'工具'});
    expect(groups).toHaveLength(1);
    expect(groups[0]!.closest('.native-tool-column')).toBeTruthy();
    expect(groups[0]!.closest('.native-timeline-toolbar')).toBeNull();
    expect(within(view.getByLabelText('test monitor')).queryByRole('toolbar',{name:'追加'})).toBeNull();
    if(stored)expect(localStorage.getItem('sme-edit-style-v1')).toBe(stored);
  });

  it('track の編集では「AI に頼む」は右端の縦タブの AI の印（O7）。リキッドメタルの縁はいつも',()=>{
    track();
    const view=openView();
    const ai=view.getByRole('button',{name:'AI に頼む'});
    expect(ai.closest('.native-activity-bar')).not.toBeNull();
    expect(ai.querySelector('.ai-mark')).not.toBeNull();
    expect(ai.querySelector('[data-steel-ai-rim]')).not.toBeNull();
    expect(view.container.querySelector('.native-header .native-ai-band')).toBeNull();
  });

  it('右端の縦タブの「履歴」（束 D2）で右欄に版の履歴を開き、見出しは「履歴」。別のタブを押すと戻る',async()=>{
    track();
    const view=openView();
    fireEvent.click(view.getByRole('button',{name:'履歴'}));
    // 右欄の切り替えは入力中の値を確定してから（非同期）。
    await waitFor(()=>expect(view.getByRole('button',{name:'履歴'}).getAttribute('aria-expanded')).toBe('true'));
    expect(view.container.querySelector('.native-dock-title h2')?.textContent).toBe('履歴');
    expect(view.container.querySelector('#native-panel-versions')).not.toBeNull();
    await waitFor(()=>expect(vi.mocked(fetch).mock.calls.some(([url])=>String(url).startsWith('/api/sequence/versions?'))).toBe(true));
    fireEvent.click(view.getByRole('tab',{name:'調整'}));
    await waitFor(()=>expect(view.container.querySelector('#native-panel-versions')).toBeNull());
    expect(view.getByRole('button',{name:'履歴'}).getAttribute('aria-expanded')).toBe('false');
  });

  it('Track 配置では工具が縦一列9枠、追加はタイムライン見出しにあり、キーは吹き出しとメニューで伝える',()=>{
    track();
    const view=openView();
    expect(main(view).getAttribute('data-panel-layout')).toBe('track');
    const groups=view.getAllByRole('radiogroup',{name:'工具'});
    expect(groups).toHaveLength(1);
    const column=groups[0]!.closest('.native-tool-column') as HTMLElement;
    expect(column).toBeTruthy();
    expect(groups[0]!.closest('.native-timeline-toolbar')).toBeNull();
    expect(column.parentElement!.classList.contains('native-main')).toBe(true);
    expect(column.nextElementSibling!.classList.contains('native-edit-sequence')).toBe(true);
    const group=groups[0]!;
    expect([...group.querySelectorAll('button')].map(button=>button.dataset.toolSlot))
      .toEqual(['selection','track','edge','split','slip-slide','shape','text','mask','navigation']);
    expect(group.getAttribute('aria-orientation')).toBe('vertical');
    expect(group.querySelector('kbd')).toBeNull();
    const selection=within(group).getByRole('radio',{name:'選択'});
    act(()=>selection.focus());
    const tooltip=view.getByRole('tooltip');
    expect(tooltip.parentElement).toBe(document.body);
    expect(tooltip.textContent).toContain('選択 V');
    act(()=>selection.blur());
    for (const [name,key] of [['選択','V'],['詰めて調整','B'],['分割','C'],
      ['後ろのクリップをまとめて選ぶ','A'],['スリップ','Y'],['手のひら','H']] as const) {
      expect(toolKey(group,name)).toBe(key);
    }
    for (const [face,name,key] of [
      ['詰めて調整','つなぎ目を動かす','N'],['後ろのクリップをまとめて選ぶ','前のクリップをまとめて選ぶ','Shift+A'],
      ['スリップ','スライド','U'],['手のひら','ズーム','Z'],['分割','なぞってカット',null],
    ] as const) {
      fireEvent.contextMenu(within(group).getByRole('radio',{name:face}));
      expect(view.getByRole('menuitemradio',{name}).getAttribute('aria-keyshortcuts')).toBe(key);
      fireEvent.keyDown(view.getByRole('menu',{name:'関連する道具'}),{key:'Escape'});
    }
    const groupedSelection=view.getByRole('button',{name:'映像と音声をまとめて選ぶ'});
    expect(groupedSelection.getAttribute('aria-pressed')).toBe('false');
    expect(groupedSelection.getAttribute('data-tip')).toBe('映像と音声をまとめて選ぶ（切）');
    fireEvent.click(groupedSelection);
    expect(groupedSelection.getAttribute('aria-pressed')).toBe('true');
    expect(groupedSelection.getAttribute('data-tip')).toBe('映像と音声をまとめて選ぶ（入）');
    const additions=view.getByRole('toolbar',{name:'追加'});
    expect(additions.closest('.native-timeline-toolbar')).toBeTruthy();
    expect(within(column).queryByRole('toolbar',{name:'追加'})).toBeNull();
    const [add]=within(additions).getAllByRole('button');
    expect(within(additions).getAllByRole('button')).toHaveLength(1);
    fireEvent.click(add!);
    const addMenu=view.getByRole('menu',{name:'追加'});
    expect(within(addMenu).getAllByRole('menuitem').map(item=>item.textContent))
      .toEqual(['テロップ','タイトル','図形','画像','BGM','効果音']);
    fireEvent.keyDown(addMenu,{key:'Escape'});
    expect(within(view.getByLabelText('test monitor')).queryByRole('toolbar',{name:'追加'})).toBeNull();
    fireEvent.keyDown(document.body,{key:'n',code:'KeyN'});
    expect(within(groups[0]!).getByRole('radio',{name:'つなぎ目を動かす'}).getAttribute('aria-checked')).toBe('true');
  });

  it('編集タブは保存した既存の配置選択（縦長）があってもトラック配置、仕上げタブへ移ると仕上げの選択（ふつう）に戻る。sme-panel-layout-* は書き換えない',async()=>{
    localStorage.setItem('sme-panel-layout-edit','tall-dock');
    localStorage.setItem('sme-panel-layout-finish','standard');
    const view=openView();
    expect(main(view).getAttribute('data-panel-layout')).toBe('track');
    await act(async()=>fireEvent.click(view.getByRole('button',{name:'仕上げ'})));
    expect(main(view).getAttribute('data-panel-layout')).toBe('standard');
    await act(async()=>fireEvent.click(view.getByRole('button',{name:'編集'})));
    expect(main(view).getAttribute('data-panel-layout')).toBe('track');
    expect(localStorage.getItem('sme-panel-layout-edit')).toBe('tall-dock');
    expect(localStorage.getItem('sme-panel-layout-finish')).toBe('standard');
  });

  it('仕上げタブは Track 配置でも既存の配置（既定は縦長）で、工具は工具帯のまま',()=>{
    track();
    const view=openView({mode:'finish'});
    expect(main(view).getAttribute('data-panel-layout')).toBe('tall-dock');
    expect(view.getByRole('radiogroup',{name:'工具'}).closest('.native-timeline-toolbar')).toBeTruthy();
    expect(view.container.querySelector('.native-tool-column')).toBeNull();
    expect(within(view.getByLabelText('test monitor')).getByRole('toolbar',{name:'追加'})).toBeTruthy();
  });

  it('保存した畳み状態（左・右）は編集タブ（トラック配置）では効かず、仕上げタブへ移ると効く',async()=>{
    track();
    const view=openView({leftHidden:true,rightHidden:true});
    expect(main(view).className).not.toContain('native-hide-left');
    expect(main(view).className).not.toContain('native-hide-right');
    expect(main(view).style.getPropertyValue('--native-right')).toBe('320px');   // 既定の右欄（2026-11-30: 320px）
    const dockTabs=()=>within(view.getByRole('tablist',{name:'右パネル'})).getAllByRole('tab');
    expect(dockTabs().some(tab=>tab.getAttribute('aria-selected')==='true')).toBe(true);
    await act(async()=>fireEvent.click(view.getByRole('button',{name:'仕上げ'})));
    expect(main(view).className).toContain('native-hide-left');
    expect(main(view).className).toContain('native-hide-right');
    // 右欄を畳んでいる間も縦タブは残り、どのタブも選んでいない（押すとそのタブで開く）。
    expect(dockTabs().every(tab=>tab.getAttribute('aria-selected')==='false')).toBe(true);
  });

  it('編集タブ（トラック配置）の間に素材を開く操作（左を開く）を通しても、保存した畳み状態は書き換わらず、仕上げタブへ移ると畳みが効く',async()=>{
    track();
    const view=openView({leftHidden:true,rightHidden:true});
    fireEvent.click(within(view.getByRole('toolbar',{name:'追加'})).getByRole('button',{name:'追加'}));
    await act(async()=>{fireEvent.click(view.getByRole('menuitem',{name:'画像'}));});
    expect(within(view.getByRole('tablist',{name:'素材の種類'})).getByRole('tab',{name:/画像/}).getAttribute('aria-selected')).toBe('true');
    fireEvent(window,new Event('pagehide'));
    expect(JSON.parse(sessionStorage.getItem(`harness-native-view:${PROJECT}`)!)).toMatchObject({
      tab:'image',leftHidden:true,rightHidden:true,
    });
    await act(async()=>fireEvent.click(view.getByRole('button',{name:'仕上げ'})));
    expect(main(view).className).toContain('native-hide-left');
    expect(main(view).className).toContain('native-hide-right');
  });

  it('調整と素材のつまみは別々に動く',()=>{
    track();
    let view=openView();
    // 既定は左 264px・右 320px（2026-11-30 の添削）。キーで 20px ずつ。
    fireEvent.keyDown(view.getByRole('separator',{name:'設定パネルのサイズ'}),{key:'ArrowRight'});
    expect(main(view).style.getPropertyValue('--native-right')).toBe('300px');
    expect(main(view).style.getPropertyValue('--native-left')).toBe('264px');
    fireEvent.keyDown(view.getByRole('separator',{name:'素材パネルのサイズ'}),{key:'ArrowRight'});
    expect(main(view).style.getPropertyValue('--native-left')).toBe('284px');
    expect(main(view).style.getPropertyValue('--native-right')).toBe('300px');
    cleanup();localStorage.clear();enableProModeForTest();sessionStorage.clear();
    view=openView();
    fireEvent.keyDown(view.getByRole('separator',{name:'設定パネルのサイズ'}),{key:'ArrowRight'});
    expect(main(view).style.getPropertyValue('--native-right')).toBe('300px');
  });
});

describe('狭い窓（幅 1090。F12 で左を畳む幅は 1100 未満）',()=>{
  /** 窓幅 1090（= narrow）を ResizeObserver 越しに知らせる。jsdom は自前で通知しない。 */
  beforeEach(()=>{
    vi.stubGlobal('ResizeObserver',class{
      constructor(private readonly callback:ResizeObserverCallback){}
      observe(){this.callback([{contentRect:{width:1090,height:800}} as ResizeObserverEntry],this as unknown as ResizeObserver);}
      disconnect(){}unobserve(){}
    });
  });
  it('仕上げタブは素材をレールに畳むが、編集タブ（トラック配置）は畳まず、調整欄と素材を別々の幅にする',()=>{
    let view=openView({mode:'finish'});
    expect(main(view).className).toContain('native-hide-left');   // 前提: 既存の自動畳み
    cleanup();sessionStorage.clear();
    track();
    view=openView();
    expect(main(view).className).not.toContain('native-hide-left');
    expect(main(view).style.getPropertyValue('--native-right')).toBe('298px');   // 320 − 窓が 1200 より 110 狭い分の 22
    expect(main(view).style.getPropertyValue('--native-left')).toBe('290px');
    expect(view.getByRole('tablist',{name:'プレビューの切り替え'})).toBeTruthy();
  });
});

describe('track-only',()=>{
  it('track-only も編集タブだけ トラック型 配置で開く',()=>{
    localStorage.setItem('sme-edit-style-v1','{"v":1,"style":"track-only"}');enableProModeForTest();
    expect(main(openView()).dataset.panelLayout).toBe('track');
    cleanup();sessionStorage.clear();
    expect(main(openView({mode:'finish'})).dataset.panelLayout).not.toBe('track');
  });
});
describe('タイムラインの見た目の種類',()=>{
  it.each([
    ['harness','edit','track'],['track','edit','track'],['track-only','edit','track-only'],
    ['track','finish','harness'],['track-only','finish','harness'],
  ] as const)('配置 %s・%s タブ → chrome %s',(style,mode,chrome)=>{
    localStorage.setItem('sme-edit-style-v1',JSON.stringify({v:1,style}));enableProModeForTest();
    openView({mode});expect(timelineProps.current.chrome).toBe(chrome);
  });
});
describe('再生ヘッドの追従',()=>{
  it('編集タブ（トラック配置）だけで効き、仕上げタブでは効かない',()=>{
    track();
    openView();expect(timelineProps.current.followPlayhead).toBe(true);
    cleanup();sessionStorage.clear();
    openView({mode:'finish'});expect(timelineProps.current.followPlayhead).toBe(false);
  });
});

describe('プロモードの案内（2026-11-29 段 4）',()=>{
  const name='編集タブの案内';
  const intro=(view:ReturnType<typeof render>)=>view.queryByRole('region',{name});
  it('プロモードで初めて編集タブを開くと 1 回だけ出し、出したことを sme-pro-mode-intro-v1 に記録する（旧い配置の案内の記録は見ない）',async()=>{
    localStorage.setItem('sme-edit-style-intro-v1','{"v":1,"shown":true}');
    let view=openView();
    expect(await view.findByRole('region',{name})).toBeTruthy();
    expect(localStorage.getItem('sme-pro-mode-intro-v1')).toBe('{"v":1,"shown":true}');
    expect(intro(view)!.contains(document.activeElement)).toBe(false);
    cleanup();sessionStorage.clear();
    view=openView();
    await act(async()=>{await new Promise((r)=>setTimeout(r,20));});
    expect(intro(view)).toBeNull();
  });
  it('0.9.0 より前の pro:false（Harness の配置）は編集タブを出す側へ移し、初めて開いた時に案内を出す',async()=>{
    localStorage.setItem('sme-edit-style-v1','{"v":1,"style":"harness","pro":false}');
    const view=openView();
    expect(await view.findByRole('region',{name})).toBeTruthy();
    expect(view.queryByRole('radio',{name:'編集'})??view.queryByRole('button',{name:'編集'})).toBeTruthy();
  });
  it('設定で編集タブを明示で切っていれば出さず、記録もしない（編集のまま閉じた案件も仕上げで開く）',async()=>{
    localStorage.setItem('sme-edit-style-v1','{"v":1,"style":"harness","pro":false,"editTab":{"v":1,"shown":false,"by":"user"}}');
    const view=openView();
    await act(async()=>{await new Promise((r)=>setTimeout(r,20));});
    expect(intro(view)).toBeNull();
    expect(localStorage.getItem('sme-pro-mode-intro-v1')).toBeNull();
    expect(view.queryByRole('radio',{name:'編集'})??view.queryByRole('button',{name:'編集'})).toBeNull();
  });
  it('編集タブにいる間に設定でプロモードを切ると、仕上げへ移り案内も閉じる',async()=>{
    const view=openView();
    expect(await view.findByRole('region',{name})).toBeTruthy();
    expect(main(view).className).toContain('native-mode-edit');
    await act(async()=>{saveProMode(false);});
    await waitFor(()=>expect(main(view).className).toContain('native-mode-finish'));
    expect(intro(view)).toBeNull();
  });
  it('チュートリアルの有無が決まるまでは出さず、記録もしない。閉じた後に出して記録する',async()=>{
    vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({tutorialEnabled:true,autoSaveDefaultEnabled:false})})));
    const view=openView();
    await act(async()=>{await new Promise((r)=>setTimeout(r,50));});
    expect(intro(view)).toBeNull();
    expect(localStorage.getItem('sme-pro-mode-intro-v1')).toBeNull();
    fireEvent.click(view.getByRole('button',{name:'チュートリアルを閉じる'}));
    expect(await view.findByRole('region',{name})).toBeTruthy();
    expect(localStorage.getItem('sme-pro-mode-intro-v1')).toBe('{"v":1,"shown":true}');
  });
  it('仕上げタブで開いた時は出さず、記録もしない',async()=>{
    const view=openView({mode:'finish'});
    await act(async()=>{await new Promise((r)=>setTimeout(r,20));});
    expect(intro(view)).toBeNull();
    expect(localStorage.getItem('sme-pro-mode-intro-v1')).toBeNull();
  });
});

describe('音声メーター（第 2 段 a）',()=>{
  /** ResizeObserver が、見た要素（窓・タイムラインの欄）の幅を width として知らせる。jsdom は自前で通知しない。 */
  const observeWidth=(width:number)=>vi.stubGlobal('ResizeObserver',class{
    constructor(private readonly callback:ResizeObserverCallback){}
    observe(){this.callback([{contentRect:{width,height:800}} as ResizeObserverEntry],this as unknown as ResizeObserver);}
    disconnect(){}unobserve(){}
  });
  const panel=(view:ReturnType<typeof render>)=>view.container.querySelector('.native-edit-sequence') as HTMLElement;
  const meterOf=(view:ReturnType<typeof render>)=>panel(view).querySelector<HTMLElement>(':scope > .native-audio-meter');
  afterEach(()=>{audio.reads=0;audio.levels=null;});

  it('編集タブ（トラック配置）だけ、タイムラインの隣に独立して出す。仕上げタブには出さない',()=>{
    observeWidth(1600);
    track();
    let view=openView();
    expect(panel(view).dataset.audioMeter).toBe('true');
    expect(meterOf(view)!.previousElementSibling!.classList.contains('native-timeline-panel')).toBe(true);
    cleanup();sessionStorage.clear();
    view=openView({mode:'finish'});
    expect(meterOf(view)).toBeNull();expect(panel(view).dataset.audioMeter).toBeUndefined();
    cleanup();sessionStorage.clear();localStorage.setItem('sme-edit-style-v1','{"v":1,"style":"track-only"}');enableProModeForTest();
    view=openView();
    expect(meterOf(view)).toBeTruthy();
  });

  it('時間の領域（欄の幅 − 見出し 204 − メーター 110）が 360 未満なら畳む: 枠と間隔を含め 681 では出さず、682 では出す',()=>{
    track();observeWidth(681);
    let view=openView();
    expect(meterOf(view)).toBeNull();
    cleanup();sessionStorage.clear();observeWidth(682);
    view=openView();
    expect(meterOf(view)).toBeTruthy();
  });

  it('幅が分からない間（最初の描画）は出す側で描き、測った幅が狭ければ畳む（最初の全体表示をメーター込みの幅で決める）。仕上げタブでは出さない', () => {
    const callbacks: ResizeObserverCallback[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) { callbacks.push(callback); }
      observe() {} disconnect() {} unobserve() {}
    });
    const notify = (width: number) => act(() => { for (const callback of callbacks) callback([{ contentRect: { width, height: 800 } } as ResizeObserverEntry], {} as ResizeObserver); });
    track();
    const view = openView();
    expect(panel(view).dataset.audioMeter).toBe('true');
    expect(meterOf(view)).toBeTruthy();
    notify(681);
    expect(meterOf(view)).toBeNull();
    expect(panel(view).dataset.audioMeter).toBeUndefined();
    notify(1600);
    expect(meterOf(view)).toBeTruthy();
    cleanup(); sessionStorage.clear();
    const finish = openView({mode:'finish'});
    expect(meterOf(finish)).toBeNull();
  });

  it('欄の幅が 1px ずつ変わっても描き直さない。畳む／出すの境目（681／682）をまたぐ時だけ 1 回変わる', () => {
    const panelCallbacks: ResizeObserverCallback[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(host: Element) { if (host.classList.contains('native-edit-sequence')) panelCallbacks.push(this.callback); } disconnect() {} unobserve() {}
    });
    const notify = (width: number) => act(() => { for (const callback of panelCallbacks) callback([{ contentRect: { width, height: 800 } } as ResizeObserverEntry], {} as ResizeObserver); });
    track();
    const view = openView();
    notify(1600);
    const settled = timelineRenders.count;
    for (let width = 1601; width < 1611; width++) notify(width);
    expect(timelineRenders.count).toBe(settled);
    notify(682);
    expect(timelineRenders.count).toBe(settled);
    expect(meterOf(view)).toBeTruthy();
    notify(681);
    const crossed = timelineRenders.count;
    expect(crossed).toBeGreaterThan(settled);
    expect(meterOf(view)).toBeNull();
    for (let width = 680; width > 660; width--) notify(width);
    expect(timelineRenders.count).toBe(crossed);
  });

  it('再生中だけプレビューの読み口から毎コマ読む。仕上げタブでは読まない。止めると棒を消す',()=>{
    const frames=new Map<number,FrameRequestCallback>();let id=0;
    vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>{frames.set(++id,callback);return id;});
    vi.stubGlobal('cancelAnimationFrame',(handle:number)=>{frames.delete(handle);});
    const step=()=>act(()=>{const pending=[...frames.values()];frames.clear();for(const callback of pending)callback(0);});
    observeWidth(1600);audio.levels={left:.5,right:.5};
    let view=openView({mode:'finish'});
    act(()=>previewProps.current.onPlaybackChanged(true));step();
    expect(audio.reads).toBe(0);
    cleanup();frames.clear();sessionStorage.clear();track();
    view=openView();
    const cover=()=>view.container.querySelector<HTMLElement>('.native-audio-meter-bar[data-channel=left] > .native-audio-meter-cover')!;
    expect(cover().style.height).toBe('100%');
    act(()=>previewProps.current.onPlaybackChanged(true));
    expect(meterOf(view)!.dataset.playing).toBe('true');
    step();
    expect(audio.reads).toBe(1);
    expect(Number.parseFloat(cover().style.height)).toBeCloseTo(100*(1-(20*Math.log10(.5)+60)/60),3);
    act(()=>previewProps.current.onPlaybackChanged(false));
    expect(cover().style.height).toBe('100%');
  });
});
