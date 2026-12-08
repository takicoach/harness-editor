import type {DockTab,LeftTab} from './workspaceCarry';
import {isTrackPanelOrder} from './nativePanelTabs';
import {DEFAULT_LEFT,DEFAULT_RIGHT} from './layoutBudget';
import {getWriterId} from '../writerId';

export interface NativeViewState {
  mode: 'review' | 'edit' | 'finish'; tab: 'video' | 'image' | 'bgm' | 'se'; frame: number; selected: string[];
  zoom: number; left: number; right: number; bottom: number; leftHidden: boolean; rightHidden: boolean;
  /** 「詰める」（リップル）トグル。既定 ON（設計 §6）。 */
  ripple: boolean;
  /** タイムライン行の高さを自動（窓の 34%・F1）にするか。ドラッグで決めたら false。 */
  bottomAuto: boolean;
  /** 調整タブの群の開閉。鍵は `${kind}:${group}`（F14）。 */
  inspectorOpen: Record<string, boolean>;
  activeCutId?: string | null;
  leftPanelOrder?:readonly LeftTab[];
  // サムネの画面を開いているかは覚えない。案件は常に動画のモードで開き、サムネは利用者が切り替えた時だけ開く。
}
// 既定は仕上げ（2026-11-29 段 4）。編集タブはプロモードの時だけ出る（入っていなければ NativeWorkspace が仕上げへ移す）。
const defaults: NativeViewState = {mode:'finish',tab:'video',frame:0,selected:[],zoom:1.5,left:DEFAULT_LEFT,right:DEFAULT_RIGHT,bottom:280,bottomAuto:true,inspectorOpen:{},leftHidden:false,rightHidden:false,ripple:true};
/** 旧 tab 値（T…〜B 以前）の移行表。ここに無い値はすべて 'video' に落とす。 */
const LEGACY_TABS: Record<string, NativeViewState['tab']> = {assets:'video', music:'bgm', transcript:'video', captions:'video', script:'video'};
const key = (project: string) => `harness-native-view:${project}`;
function boundViewNumber(value:unknown,min:number,max:number,fallback:number):number {
  return typeof value==='number'&&Number.isFinite(value)?Math.max(min,Math.min(max,value)):fallback;
}
export function readNativeView(project: string): NativeViewState {
  const fallback = { ...defaults, selected:[] };
  try {
    const raw = sessionStorage.getItem(key(project)); if (!raw || raw.length > 16384) return fallback;
    const value = JSON.parse(raw); if (!value || typeof value !== 'object') return fallback;
    const number = (name: 'frame' | 'zoom' | 'left' | 'right' | 'bottom', min: number, max: number) => boundViewNumber(value[name],min,max,defaults[name]);
    return {mode:['review','edit','finish'].includes(value.mode) ? value.mode : 'finish',tab:((['video','image','bgm','se'].includes(value.tab) ? value.tab : LEGACY_TABS[String(value.tab)] ?? 'video') as NativeViewState['tab']),
      frame:Math.round(number('frame',0,Number.MAX_SAFE_INTEGER)),zoom:number('zoom',.01,12),
      activeCutId:typeof value.activeCutId==='string'&&value.activeCutId.length<=256?value.activeCutId:null,
      left:number('left',190,420),right:number('right',240,460),bottom:number('bottom',170,Math.max(170,window.innerHeight*.6)),
      ripple: value.ripple === false ? false : true,   // 未保存・不正値は ON（設計の既定）
      // 保存した bottomAuto（true／false）はそのまま使う。保存は自動の時も bottom（直前の手動値）を一緒に書くので、
      // bottom の有無で決めると自動が開き直すたびに手動へ化ける（2026-10-15）。
      // 旧データ（bottomAuto を持たない）に保存済みの bottom があるなら、ユーザーがドラッグで決めた高さ。
      // 既定 true のままだと、その高さを 1 回だけ自動（窓の 34%）で上書きして捨てる（M-1）。
      bottomAuto: typeof value.bottomAuto === 'boolean' ? value.bottomAuto : typeof value.bottom === 'number' && Number.isFinite(value.bottom) ? false : true,
      inspectorOpen: value.inspectorOpen && typeof value.inspectorOpen === 'object' ? Object.fromEntries(Object.entries(value.inspectorOpen).filter(([k, v]) => k.length <= 48 && typeof v === 'boolean').slice(0, 64)) as Record<string, boolean> : {},
      ...(isTrackPanelOrder(value.leftPanelOrder)?{leftPanelOrder:value.leftPanelOrder}:{}),
      leftHidden:value.leftHidden === true,rightHidden:value.rightHidden === true,selected:Array.isArray(value.selected) ? value.selected.filter((id:unknown) => typeof id === 'string').slice(0,128) : []};
  } catch { return fallback; }
}
export function writeNativeView(project: string, view: NativeViewState): void {
  // 前の版の型（thumbnail を持つ値）が渡されても書かない。
  const { thumbnail: _thumbnail, ...rest } = view as NativeViewState & { thumbnail?: unknown };
  try { sessionStorage.setItem(key(project),JSON.stringify(rest)); } catch { /* Editing data is persisted separately on the server. */ }
}

export type NativeWorkspaceArrangement=Pick<NativeViewState,'left'|'right'|'bottom'|'bottomAuto'|'tab'|'leftPanelOrder'> & {
  leftTab:LeftTab;rightTab:Exclude<DockTab,'notes'|'mixer'>|'ai';materialSource:'project'|'library';
};
export interface NativeWorkspacePreset {name:string;arrangement:NativeWorkspaceArrangement}
export const NATIVE_WORKSPACE_PRESETS_KEY='sme-native-workspace-presets-v1';
export const DEFAULT_NATIVE_ARRANGEMENT:Readonly<NativeWorkspaceArrangement>={
  left:defaults.left,right:defaults.right,bottom:defaults.bottom,bottomAuto:defaults.bottomAuto,tab:defaults.tab,
  leftTab:'projects',rightTab:'properties',materialSource:'project',
};
const limitPresets=32;
const presetStorageLimit=32768;
let presetWriteCount=0;
type PresetMutationResult=boolean|'unreadable'|'changed'|'limit'|'unavailable';
async function mutateWorkspacePresets(update:()=>PresetMutationResult,allowLegacySave=false):Promise<PresetMutationResult>{
  try{
    const locks=navigator.locks;
    // Preserve legacy saves where locking is unavailable. Deletion requires every
    // writer in the storage area to use the same lock.
    if(!locks?.request)return allowLegacySave?update():'unavailable';
    // Use the same exclusive lock for every writer of this localStorage key.
    return await locks.request(NATIVE_WORKSPACE_PRESETS_KEY,update);
  }catch{return false;}
}
const presetName=(value:unknown)=>typeof value==='string'?value.trim().normalize('NFC'):'';

function presetArrangement(input:unknown):NativeWorkspaceArrangement|null {
  if(!input||typeof input!=='object'||Array.isArray(input))return null;
  const value=input as NativeWorkspaceArrangement;
  if(![value.left,value.right,value.bottom].every(Number.isFinite)||
    !['projects','materials','history','info','markers','effects'].includes(value.leftTab)||
    !['transcript','script','properties','ai'].includes(value.rightTab)||
    !['video','image','bgm','se'].includes(value.tab)||
    !['project','library'].includes(value.materialSource)||typeof value.bottomAuto!=='boolean'||
    (value.leftPanelOrder!==undefined&&!isTrackPanelOrder(value.leftPanelOrder)))return null;
  return {left:boundViewNumber(value.left,190,420,defaults.left),right:boundViewNumber(value.right,240,460,defaults.right),
    bottom:boundViewNumber(value.bottom,170,Math.max(170,window.innerHeight*.6),defaults.bottom),bottomAuto:value.bottomAuto,tab:value.tab,
    leftTab:value.leftTab,rightTab:value.rightTab,materialSource:value.materialSource,
    ...(value.leftPanelOrder?{leftPanelOrder:[...value.leftPanelOrder]}:{})};
}

function readWorkspacePresetSnapshot():{entries:{preset:NativeWorkspacePreset;stored:unknown}[];readable:boolean;raw?:string|null}{
  try{
    const raw=localStorage.getItem(NATIVE_WORKSPACE_PRESETS_KEY);
    if(raw===null)return {entries:[],readable:true,raw};
    if(raw.length>presetStorageLimit)return {entries:[],readable:false,raw};
    let stored:unknown;
    try{stored=JSON.parse(raw);}catch{return {entries:[],readable:false,raw};}
    if(!Array.isArray(stored))return {entries:[],readable:false,raw};
    const seen=new Set<string>();
    const entries=stored.slice(0,limitPresets).flatMap(item=>{
      if(!item||typeof item!=='object')return [];
      const name=presetName(item.name),arrangement=presetArrangement(item.arrangement);
      if(!name||name.length>64||!arrangement||seen.has(name))return [];
      seen.add(name);
      return [{preset:{name,arrangement},stored:item}];
    });
    return {entries,readable:entries.length===stored.length,raw};
  }catch{return {entries:[],readable:false};}
}

export function readNativeWorkspacePresetState(){
  const {entries,readable,raw}=readWorkspacePresetSnapshot();
  return {
    presets:entries.map(entry=>entry.preset),
    fingerprints:new Map(entries.map(({preset,stored})=>[preset.name,JSON.stringify(stored)])),
    readable,
    raw,
  };
}

export function readNativeWorkspacePresets():NativeWorkspacePreset[]{
  return readWorkspacePresetSnapshot().entries.map(entry=>entry.preset);
}

export async function saveNativeWorkspacePreset(nameInput:string,input:NativeWorkspaceArrangement,
  options?:{discardUnreadable?:boolean;expectedFingerprint?:string|null;expectedUnreadableRaw?:string}):Promise<PresetMutationResult> {
  const name=presetName(nameInput),arrangement=presetArrangement(input);
  if(!name||name.length>64||!arrangement)return false;
  return mutateWorkspacePresets(()=>{
    const {entries,readable,raw}=readWorkspacePresetSnapshot();
    if(options?.discardUnreadable&&(readable||raw===undefined||raw!==options.expectedUnreadableRaw))return 'changed';
    if(!readable&&!options?.discardUnreadable)return 'unreadable';
    const index=entries.findIndex(entry=>entry.preset.name===name);
    const stored=entries.map(entry=>entry.stored);
    if(!options?.discardUnreadable&&options?.expectedFingerprint!==undefined&&
      (index<0?null:JSON.stringify(stored[index]))!==options.expectedFingerprint)return 'changed';
    if(index<0&&entries.length>=limitPresets)return 'limit';
    const saved={name,arrangement,revision:`${getWriterId()}:${++presetWriteCount}`};
    if(index<0)stored.push(saved);else stored[index]=saved;
    const serialized=JSON.stringify(stored);
    if(serialized.length>presetStorageLimit)return 'limit';
    localStorage.setItem(NATIVE_WORKSPACE_PRESETS_KEY,serialized);return true;
  },true);
}

export async function deleteNativeWorkspacePreset(nameInput:string,expectedFingerprint:string):Promise<PresetMutationResult> {
  const name=presetName(nameInput);
  if(!name||name.length>64)return false;
  return mutateWorkspacePresets(()=>{
    const {entries,readable}=readWorkspacePresetSnapshot();
    if(!readable)return 'unreadable';
    const selected=entries.find(entry=>entry.preset.name===name);
    // 旧形式にも対応できるよう、画面幅で補正する前の保存レコード同士を比べる。
    if(!selected||JSON.stringify(selected.stored)!==expectedFingerprint)return 'changed';
    const remaining=entries.filter(entry=>entry!==selected).map(entry=>entry.stored);
    localStorage.setItem(NATIVE_WORKSPACE_PRESETS_KEY,JSON.stringify(remaining));return true;
  });
}
