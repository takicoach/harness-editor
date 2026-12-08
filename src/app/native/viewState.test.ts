/** @vitest-environment jsdom */
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {DEFAULT_NATIVE_ARRANGEMENT,NATIVE_WORKSPACE_PRESETS_KEY,deleteNativeWorkspacePreset,readNativeWorkspacePresetState,readNativeWorkspacePresets,saveNativeWorkspacePreset,readNativeView,writeNativeView} from './viewState';

beforeEach(()=>{
  Object.defineProperty(navigator,'locks',{configurable:true,value:{request:async (_name:string,update:()=>unknown)=>update()}});
});
afterEach(()=>{Reflect.deleteProperty(navigator,'locks');});

it('カラムの折りたたみ状態は保存・復元される',()=>{
  writeNativeView('p1',{...readNativeView('p1'),leftHidden:true,rightHidden:true});
  expect(readNativeView('p1')).toMatchObject({leftHidden:true,rightHidden:true});
});

it('旧 tab 値を新しい 4 タブへ移行する',()=>{
  for(const [before,after] of [['assets','video'],['music','bgm'],['transcript','video'],['captions','video'],['script','video'],['なんでもない','video']] as const){
    sessionStorage.setItem('harness-native-view:p2',JSON.stringify({tab:before}));
    expect(readNativeView('p2').tab).toBe(after);
  }
});
it('新しい 4 タブはそのまま復元する',()=>{
  for(const tab of ['video','image','bgm','se'] as const){
    sessionStorage.setItem('harness-native-view:p3',JSON.stringify({tab}));
    expect(readNativeView('p3').tab).toBe(tab);
  }
});
it('詰めるの既定は ON で、保存と読み出しを往復する',()=>{
  expect(readNativeView('p1').ripple).toBe(true);
  writeNativeView('p1',{...readNativeView('p1'),ripple:false});
  expect(readNativeView('p1').ripple).toBe(false);
  sessionStorage.setItem('harness-native-view:p2',JSON.stringify({mode:'edit'}));
  expect(readNativeView('p2').ripple).toBe(true);   // 旧い保存に無ければ ON
});
it('タイムライン行の自動（bottomAuto）は既定 true、false は往復する',()=>{
  expect(readNativeView('p-bottom-auto').bottomAuto).toBe(true);
  writeNativeView('p-bottom-auto',{...readNativeView('p-bottom-auto'),bottom:300,bottomAuto:false});
  expect(readNativeView('p-bottom-auto').bottomAuto).toBe(false);
  expect(readNativeView('p-bottom-auto').bottom).toBe(300);
});
// M-1: 旧データ（bottomAuto を持たない）に bottom があるなら、それはドラッグで決めた高さ。
// 既定 true に落とすと、その高さを 1 回だけ自動（窓の 34%）で上書きして捨てる。
it('bottomAuto の無い旧データに保存済みの bottom があれば手動（false）として読む',()=>{
  sessionStorage.setItem('harness-native-view:p-legacy-bottom',JSON.stringify({mode:'edit',bottom:300}));
  expect(readNativeView('p-legacy-bottom').bottomAuto).toBe(false);
  expect(readNativeView('p-legacy-bottom').bottom).toBe(300);
  // bottom も無い（本当に未設定）なら既定の自動。不正な値も自動へ落とす。
  sessionStorage.setItem('harness-native-view:p-legacy-none',JSON.stringify({mode:'edit'}));
  expect(readNativeView('p-legacy-none').bottomAuto).toBe(true);
  sessionStorage.setItem('harness-native-view:p-legacy-bad',JSON.stringify({mode:'edit',bottom:'300'}));
  expect(readNativeView('p-legacy-bad').bottomAuto).toBe(true);
});
// 保存は自動の時も bottom（直前の手動値）を一緒に書く。旧データの救済（上の M-1）を bottomAuto:true の保存にまで当てると、
// 開き直すたびに自動が手動に化け、タイムラインが直前の手動値（初回は既定の 280）に戻っていた（2026-10-15）。
it('保存した bottomAuto:true は、一緒に保存した bottom があっても自動のまま読む',()=>{
  writeNativeView('p-bottom-auto-saved',{...readNativeView('p-bottom-auto-saved'),bottom:420,bottomAuto:true});
  expect(readNativeView('p-bottom-auto-saved').bottomAuto).toBe(true);
  expect(readNativeView('p-bottom-auto-saved').bottom).toBe(420);
  sessionStorage.setItem('harness-native-view:p-bottom-auto-true',JSON.stringify({mode:'edit',bottom:280,bottomAuto:true}));
  expect(readNativeView('p-bottom-auto-true').bottomAuto).toBe(true);
});
it('調整タブの群の開閉（inspectorOpen）を往復し、不正な値は捨てる',()=>{
  expect(readNativeView('p-insp').inspectorOpen).toEqual({});
  writeNativeView('p-insp',{...readNativeView('p-insp'),inspectorOpen:{'telop:look':true,'video:place':false}});
  expect(readNativeView('p-insp').inspectorOpen).toEqual({'telop:look':true,'video:place':false});
  sessionStorage.setItem('harness-native-view:p-insp2',JSON.stringify({inspectorOpen:{'telop:look':'yes',ok:true}}));
  expect(readNativeView('p-insp2').inspectorOpen).toEqual({ok:true});
});

it('サムネの画面は覚えない。前の版が残した thumbnail:true があっても、動画のモード（前回の確認/編集/仕上げ）で始める',()=>{
  sessionStorage.setItem('harness-native-view:p-thumb',JSON.stringify({mode:'finish',thumbnail:true}));
  const view=readNativeView('p-thumb');
  expect(view.mode).toBe('finish');
  expect('thumbnail' in view).toBe(false);
  writeNativeView('p-thumb',{...view,thumbnail:true} as typeof view);
  expect(JSON.parse(sessionStorage.getItem('harness-native-view:p-thumb')!)).not.toHaveProperty('thumbnail');
});

it('stores named workspaces without putting the playhead or selection into them',async()=>{
  localStorage.clear();
  const arrangement={...DEFAULT_NATIVE_ARRANGEMENT,left:320,leftTab:'effects',rightTab:'script'} as const;
  expect(await saveNativeWorkspacePreset('  色の確認  ',arrangement)).toBe(true);
  expect(readNativeWorkspacePresets()).toEqual([{name:'色の確認',arrangement}]);
  expect(await saveNativeWorkspacePreset('色の確認',{...arrangement,left:350})).toBe(true);
  expect(readNativeWorkspacePresets()[0]?.arrangement.left).toBe(350);
  expect(Object.keys(localStorage)).toHaveLength(1);
  expect(readNativeView('named').frame).toBe(0);
  expect(DEFAULT_NATIVE_ARRANGEMENT.leftTab).toBe('projects');
});

it('指定した配置だけを削除し、別の画面幅で保存した値と他の記録を保つ',async()=>{
  const keep={name:'残す',arrangement:{...DEFAULT_NATIVE_ARRANGEMENT,bottom:700}};
  localStorage.setItem(NATIVE_WORKSPACE_PRESETS_KEY,JSON.stringify([
    {name:'Cafe\u0301',arrangement:DEFAULT_NATIVE_ARRANGEMENT},keep,
  ]));
  try{
    const {fingerprints}=readNativeWorkspacePresetState();
    expect(await deleteNativeWorkspacePreset('Café',fingerprints.get('Café')!)).toBe(true);
    const remaining=JSON.stringify([keep]);
    expect(localStorage.getItem(NATIVE_WORKSPACE_PRESETS_KEY)).toBe(remaining);
    expect(await deleteNativeWorkspacePreset('Café',fingerprints.get('Café')!)).toBe('changed');
    expect(localStorage.getItem(NATIVE_WORKSPACE_PRESETS_KEY)).toBe(remaining);
    expect(await deleteNativeWorkspacePreset('残す',fingerprints.get('残す')!)).toBe(true);
    expect(readNativeWorkspacePresets()).toEqual([]);
  }finally{localStorage.removeItem(NATIVE_WORKSPACE_PRESETS_KEY);}
});

it('読み取れない配置を含む場合は個別削除でも保存内容を書き換えない',async()=>{
  const raw=JSON.stringify([{name:'読める配置',arrangement:DEFAULT_NATIVE_ARRANGEMENT},{name:'壊れた配置',arrangement:{}}]);
  localStorage.setItem(NATIVE_WORKSPACE_PRESETS_KEY,raw);
  try{
    const {fingerprints}=readNativeWorkspacePresetState();
    expect(await deleteNativeWorkspacePreset('読める配置',fingerprints.get('読める配置')!)).toBe('unreadable');
    expect(localStorage.getItem(NATIVE_WORKSPACE_PRESETS_KEY)).toBe(raw);
  }finally{localStorage.removeItem(NATIVE_WORKSPACE_PRESETS_KEY);}
});

it('同名を上書きすると古い選択を拒否し、書き込み失敗でも最新の保存値を保つ',async()=>{
  localStorage.removeItem(NATIVE_WORKSPACE_PRESETS_KEY);
  try{
    expect(await saveNativeWorkspacePreset('配置',DEFAULT_NATIVE_ARRANGEMENT)).toBe(true);
    const previous=readNativeWorkspacePresetState().fingerprints.get('配置')!;
    expect(await saveNativeWorkspacePreset('配置',DEFAULT_NATIVE_ARRANGEMENT)).toBe(true);
    const current=readNativeWorkspacePresetState().fingerprints.get('配置')!;
    const raw=localStorage.getItem(NATIVE_WORKSPACE_PRESETS_KEY);
    expect(await deleteNativeWorkspacePreset('配置',previous)).toBe('changed');
    expect(localStorage.getItem(NATIVE_WORKSPACE_PRESETS_KEY)).toBe(raw);
    const blocked=vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new DOMException('保存できません','QuotaExceededError');});
    try{
      expect(await deleteNativeWorkspacePreset('配置',current)).toBe(false);
      expect(localStorage.getItem(NATIVE_WORKSPACE_PRESETS_KEY)).toBe(raw);
    }finally{blocked.mockRestore();}
    expect(await deleteNativeWorkspacePreset('配置',current)).toBe(true);
  }finally{localStorage.removeItem(NATIVE_WORKSPACE_PRESETS_KEY);}
});

it('reopens a named workspace with the left panel order and validates the saved tab IDs',async()=>{
  localStorage.clear();
  try{
    const leftPanelOrder=['info','projects','materials','history','markers','effects'] as const;
    const arrangement={...DEFAULT_NATIVE_ARRANGEMENT,leftPanelOrder};
    expect(await saveNativeWorkspacePreset('情報から',arrangement)).toBe(true);
    expect(readNativeWorkspacePresets()).toEqual([{name:'情報から',arrangement}]);
    expect(await saveNativeWorkspacePreset('重複',{...arrangement,leftPanelOrder:['info','info']})).toBe(false);
    expect(localStorage.length).toBe(1);
    expect(localStorage.key(0)).toBe(NATIVE_WORKSPACE_PRESETS_KEY);
  }finally{localStorage.clear();}
});

it.each([
  '',
  '[{"name":',
  JSON.stringify({presets:[]}),
  JSON.stringify([{name:'読める配置',arrangement:DEFAULT_NATIVE_ARRANGEMENT},{name:'壊れた配置',arrangement:{}}]),
])('preserves the stored value when attempting to save over unreadable workspace presets (%s)',async raw=>{
  localStorage.setItem(NATIVE_WORKSPACE_PRESETS_KEY,raw);
  try {
    expect(await saveNativeWorkspacePreset('新しい配置',DEFAULT_NATIVE_ARRANGEMENT)).toBe('unreadable');
    expect(localStorage.getItem(NATIVE_WORKSPACE_PRESETS_KEY)).toBe(raw);
  } finally { localStorage.removeItem(NATIVE_WORKSPACE_PRESETS_KEY); }
});

it('rewrites unreadable workspace entries only on explicit recovery and keeps readable layouts',async()=>{
  const valid={name:'読める配置',arrangement:DEFAULT_NATIVE_ARRANGEMENT};
  const broken=JSON.stringify([valid,{name:'壊れた配置',arrangement:{}}]);
  localStorage.setItem(NATIVE_WORKSPACE_PRESETS_KEY,broken);
  try{
    expect(await saveNativeWorkspacePreset('追加した配置',DEFAULT_NATIVE_ARRANGEMENT)).toBe('unreadable');
    expect(localStorage.getItem(NATIVE_WORKSPACE_PRESETS_KEY)).toBe(broken);
    expect(await saveNativeWorkspacePreset('追加した配置',DEFAULT_NATIVE_ARRANGEMENT,{discardUnreadable:true,expectedUnreadableRaw:'broken'})).toBe('changed');
    expect(localStorage.getItem(NATIVE_WORKSPACE_PRESETS_KEY)).toBe(broken);
    expect(await saveNativeWorkspacePreset('追加した配置',DEFAULT_NATIVE_ARRANGEMENT,{discardUnreadable:true,expectedUnreadableRaw:broken})).toBe(true);
    expect(readNativeWorkspacePresets()).toEqual([valid,{name:'追加した配置',arrangement:DEFAULT_NATIVE_ARRANGEMENT}]);
  }finally{localStorage.removeItem(NATIVE_WORKSPACE_PRESETS_KEY);}
});

it('32件で新規保存を止めても既存の明示的な上書きはできる',async()=>{
  const stored=JSON.stringify(Array.from({length:32},(_,index)=>({name:`配置 ${index}`,arrangement:DEFAULT_NATIVE_ARRANGEMENT})));
  localStorage.setItem(NATIVE_WORKSPACE_PRESETS_KEY,stored);
  try{
    expect(await saveNativeWorkspacePreset('新規',DEFAULT_NATIVE_ARRANGEMENT)).toBe('limit');
    expect(localStorage.getItem(NATIVE_WORKSPACE_PRESETS_KEY)).toBe(stored);
    expect(await saveNativeWorkspacePreset('配置 0',DEFAULT_NATIVE_ARRANGEMENT,{expectedFingerprint:null})).toBe('changed');
    const expectedFingerprint=readNativeWorkspacePresetState().fingerprints.get('配置 0')!;
    expect(await saveNativeWorkspacePreset('配置 0',DEFAULT_NATIVE_ARRANGEMENT,{expectedFingerprint})).toBe(true);
    expect(readNativeWorkspacePresets()).toHaveLength(32);
  }finally{localStorage.removeItem(NATIVE_WORKSPACE_PRESETS_KEY);}
});

it('記録なし・壊れた値・未知のモードは仕上げで開く（2026-11-29 段 4。編集はプロモードの時だけ）', () => {
  expect(readNativeView('p-none').mode).toBe('finish');
  sessionStorage.setItem('harness-native-view:p-broken','{"mode":');
  expect(readNativeView('p-broken').mode).toBe('finish');
  sessionStorage.setItem('harness-native-view:p-unknown',JSON.stringify({mode:'thumbnail'}));
  expect(readNativeView('p-unknown').mode).toBe('finish');
  sessionStorage.setItem('harness-native-view:p-edit',JSON.stringify({mode:'edit'}));
  expect(readNativeView('p-edit').mode).toBe('edit');
});
