import {nativeExportSettings,type NativeExportSettings} from './nativeExport';
import {DEFAULT_RENDER_OPTIONS,parseRenderOptions,type RenderOptions} from './renderPreset';

export const PRESET_STORAGE_KEY='sme:render-preset';
/** Shared with the old dialog. Keep its optional ducking preference, but never
 * carry a project's output filename into a different project. Storage is optional. */
export function loadStoredRenderOptions(storage?:Pick<Storage,'getItem'>):RenderOptions {
  try{
    const raw=(storage??localStorage).getItem(PRESET_STORAGE_KEY);
    const parsed=raw?parseRenderOptions(JSON.parse(raw))??DEFAULT_RENDER_OPTIONS:DEFAULT_RENDER_OPTIONS;
    const {outputName:_previousProjectName,...settings}=parsed;
    return settings;
  }catch{return {...DEFAULT_RENDER_OPTIONS};}
}
type PresetStorage = Pick<Storage,'getItem'|'setItem'>;
export type NamedVideoPreset = {name:string;settings:Omit<NativeExportSettings,'engine'>};
export const VIDEO_PRESET_NAME_LIMIT = 48;
const VIDEO_PRESET_LIMIT = 20;

function readPresetRecord(storage:Pick<Storage,'getItem'>):Record<string,unknown> {
  const raw=storage.getItem(PRESET_STORAGE_KEY);
  if(raw===null)return {};
  const parsed:unknown=JSON.parse(raw);
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error('Invalid render preferences');
  return parsed as Record<string,unknown>;
}
function presetName(value:unknown):string|null {
  if(typeof value!=='string')return null;
  const name=value.trim();
  return name&&name.length<=VIDEO_PRESET_NAME_LIMIT&&!/[\u0000-\u001f\u007f]/.test(name)?name:null;
}
function videoSettings(value:unknown):NamedVideoPreset['settings'] {
  if(value===undefined)throw new Error('Missing preset settings');
  const {engine:_engine,...settings}=nativeExportSettings(value);
  return settings;
}
function readVideoPresets(value:unknown):NamedVideoPreset[] {
  if(!Array.isArray(value))return [];
  const result:NamedVideoPreset[]=[];
  const names=new Set<string>();
  for(const entry of value.slice(0,VIDEO_PRESET_LIMIT)){
    const name=presetName(entry?.name);
    if(!name||names.has(name))continue;
    try{
      result.push({name,settings:videoSettings(entry.settings)});
      names.add(name);
    }catch{/* Run the valid presets even if one entry is damaged. */}
  }
  return result;
}
export function saveStoredRenderOptions(options:RenderOptions,storage?:Pick<Storage,'setItem'>&Partial<Pick<Storage,'getItem'>>):void {
  try{
    const target=storage??localStorage;
    const getItem=target.getItem?.bind(target);
    let videoPresets:unknown;
    try{if(getItem)({videoPresets}=readPresetRecord({getItem}));}
    catch{/* A broken previous value can be replaced by the next ordinary save. */}
    target.setItem(PRESET_STORAGE_KEY,JSON.stringify({...options,...(videoPresets===undefined?{}:{videoPresets})}));
  }catch{/* Remembering a preference must not prevent exporting saved data. */}
}
export function loadNamedVideoPresets(storage?:Pick<Storage,'getItem'>):NamedVideoPreset[] {
  try{return readVideoPresets(readPresetRecord(storage??localStorage).videoPresets);}
  catch{return [];}
}
export function saveNamedVideoPreset(name:string,settings:NativeExportSettings,storage?:PresetStorage):boolean {
  try{
    const normalized=presetName(name);
    if(!normalized)return false;
    const target=storage??localStorage;
    const existing=readPresetRecord(target);
    const presets=readVideoPresets(existing.videoPresets);
    if(presets.length>=VIDEO_PRESET_LIMIT||presets.some(preset=>preset.name===normalized))return false;
    const lastUsed=parseRenderOptions(existing)??DEFAULT_RENDER_OPTIONS;
    target.setItem(PRESET_STORAGE_KEY,JSON.stringify({...lastUsed,videoPresets:[...presets,{name:normalized,settings:videoSettings(settings)}]}));
    return true;
  }catch{return false;}
}
